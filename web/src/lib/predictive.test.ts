import { describe, expect, it, vi } from "vitest";
import { PublicKey, SYSVAR_CLOCK_PUBKEY, type Connection } from "@solana/web3.js";
import { BN } from "@anchor-lang/core";
import type { MarketAccount } from "@pm-amm/sdk";
import {
  decodeMarketName,
  fetchMarkets,
  fetchOnChainClockSeconds,
  isMarketTradeable,
  marketState,
  minOutput,
  quoteSwap,
  type MarketListItem,
} from "./predictive";

const Q48 = BigInt(2) ** BigInt(48);
/** Q64.64 raw from a raw 6-dp amount (e.g. 1_000_000 = 1 USDC). */
const q = (rawUnits: number) => new BN(BigInt(Math.round(rawUnits)) * Q48);
const pk = (n: number) => new PublicKey(new Uint8Array(32).fill(n));

const NOW = 1_800_000_000;
const HORIZON = 86_400;
const UNIT = 1_000_000; // raw units per collateral token
/** lEff at t0 = lZero·√(T−t0), with lZero = 1000 tokens. */
const L_EFF = 1_000 * Math.sqrt(HORIZON);
/** The curve seeds a 50/50 market at x = y = L_eff·φ(0). */
const X0 = L_EFF * 0.3989422804014327;

/** A market whose accrual is current at NOW, priced at 50/50 by default. */
function market(overrides: Partial<Record<string, unknown>> = {}): MarketAccount {
  const base = {
    authority: pk(1),
    marketId: new BN(1),
    collateralMint: pk(2),
    yesMint: pk(3),
    noMint: pk(4),
    vault: pk(5),
    startTs: new BN(NOW),
    endTs: new BN(NOW + HORIZON),
    lZero: q(1_000 * UNIT),
    reserveYes: q(X0 * UNIT),
    reserveNo: q(X0 * UNIT),
    lastAccrualTs: new BN(NOW),
    cumYesPerShare: new BN(0),
    cumNoPerShare: new BN(0),
    totalYesDistributed: new BN(0),
    totalNoDistributed: new BN(0),
    totalLpShares: new BN(0),
    resolved: false,
    winningSide: 0,
    bump: 255,
    name: [],
    initialPriceBps: 5000,
    group: pk(6),
    unclaimedExcessYes: new BN(0),
    unclaimedExcessNo: new BN(0),
  };
  return { ...base, ...overrides } as unknown as MarketAccount;
}

describe("decodeMarketName", () => {
  it("falls back on null/undefined/empty", () => {
    expect(decodeMarketName(null, "fallback")).toBe("fallback");
    expect(decodeMarketName(undefined, "fallback")).toBe("fallback");
    expect(decodeMarketName([], "fallback")).toBe("fallback");
    expect(decodeMarketName("", "fallback")).toBe("fallback");
  });

  it("strips trailing NULs and trims strings", () => {
    expect(decodeMarketName("SOL >= $135\0\0\0", "f")).toBe("SOL >= $135");
    expect(decodeMarketName("   ", "f")).toBe("f");
  });

  it("decodes byte arrays and Uint8Array as UTF-8", () => {
    const bytes = Array.from(Buffer.from("ETH >= $4000\0\0", "utf8"));
    expect(decodeMarketName(bytes, "f")).toBe("ETH >= $4000");
    expect(decodeMarketName(new Uint8Array(bytes), "f")).toBe("ETH >= $4000");
  });

  it("falls back when bytes decode to NULs only", () => {
    expect(decodeMarketName([0, 0, 0], "f")).toBe("f");
  });
});

describe("marketState", () => {
  it("prices a fresh seeded market at 0.5", () => {
    const st = marketState(market(), NOW);
    expect(st.price).toBeCloseTo(0.5, 6);
    expect(st.secondsLeft).toBe(HORIZON);
    expect(st.expired).toBe(false);
    expect(st.resolved).toBe(false);
    expect(st.winner).toBeNull();
  });

  it("decays L_eff as sqrt(time left) and rescales reserves by the same factor", () => {
    const st = marketState(market(), NOW + HORIZON / 2);
    expect(st.lEff).toBeCloseTo(1_000 * UNIT * Math.sqrt(HORIZON / 2), 0);
    expect(st.x / ((X0 * UNIT) / Math.SQRT2)).toBeCloseTo(1, 9);
    expect(st.y / ((X0 * UNIT) / Math.SQRT2)).toBeCloseTo(1, 9);
  });

  it("keeps the stored reserves when accrual is current", () => {
    const st = marketState(market(), NOW);
    expect(Math.abs(st.x - X0 * UNIT)).toBeLessThan(1);
    expect(Math.abs(st.y - X0 * UNIT)).toBeLessThan(1);
  });

  it("reports 0 seconds left and expired for a past endTs", () => {
    const st = marketState(market({ endTs: new BN(NOW - 60) }), NOW);
    expect(st.secondsLeft).toBe(0);
    expect(st.expired).toBe(true);
  });

  it("moves the price away from 0.5 as one reserve grows", () => {
    const moreNo = marketState(market({ reserveNo: q((X0 + 200_000) * UNIT) }), NOW);
    const moreYes = marketState(market({ reserveYes: q((X0 + 200_000) * UNIT) }), NOW);
    expect(moreNo.price).toBeGreaterThan(0.5);
    expect(moreYes.price).toBeLessThan(0.5);
    expect(moreNo.price + moreYes.price).toBeCloseTo(1, 3);
  });

  it("pins the price to the winning side once resolved", () => {
    const yes = marketState(market({ resolved: true, winningSide: 1 }), NOW);
    const no = marketState(market({ resolved: true, winningSide: 2 }), NOW);
    expect(yes.winner).toBe("yes");
    expect(yes.price).toBe(1);
    expect(no.winner).toBe("no");
    expect(no.price).toBe(0);
  });
});

describe("isMarketTradeable", () => {
  it("accepts a live market with real reserves", () => {
    expect(isMarketTradeable(market(), NOW)).toBe(true);
  });

  it("rejects resolved, expired, and emptied markets", () => {
    expect(isMarketTradeable(market({ resolved: true }), NOW)).toBe(false);
    expect(isMarketTradeable(market({ endTs: new BN(NOW) }), NOW)).toBe(false);
    expect(isMarketTradeable(market({ reserveYes: new BN(0), reserveNo: new BN(0) }), NOW)).toBe(false);
  });

  it("rejects reserves at or below the 0.1 USDC dust threshold", () => {
    expect(isMarketTradeable(market({ reserveYes: q(100_000) }), NOW)).toBe(false);
    expect(isMarketTradeable(market({ reserveYes: q(100_001) }), NOW)).toBe(true);
  });
});

describe("quoteSwap", () => {
  const amount = 100 * UNIT;

  it("charges the 2% fee on USDC input only", () => {
    const res = quoteSwap(market(), "usdcToYes", amount, NOW);
    expect(res.fee).toBe(Math.floor((amount * 200) / 10_000));
  });

  it("charges the 2% fee on USDC output only", () => {
    expect(quoteSwap(market(), "yesToUsdc", amount, NOW).fee).toBeGreaterThan(0);
  });

  it("charges nothing on YES<->NO legs", () => {
    expect(quoteSwap(market(), "yesToNo", amount, NOW).fee).toBe(0);
    expect(quoteSwap(market(), "noToYes", amount, NOW).fee).toBe(0);
  });

  it("quotes a balanced YES->NO swap at roughly par", () => {
    const res = quoteSwap(market(), "yesToNo", amount, NOW);
    expect(res.out).toBeGreaterThan(0);
    expect(res.out).toBeLessThan(amount);
    expect(res.avgPrice).toBeGreaterThan(0.95);
    expect(res.avgPrice).toBeLessThan(1);
  });

  it("keeps every direction monotonic in size and never negative", () => {
    const directions = ["usdcToYes", "usdcToNo", "yesToUsdc", "noToUsdc", "yesToNo", "noToYes"] as const;
    for (const dir of directions) {
      const small = quoteSwap(market(), dir, UNIT, NOW).out;
      const large = quoteSwap(market(), dir, 10 * UNIT, NOW).out;
      expect(small).toBeGreaterThan(0);
      expect(large).toBeGreaterThan(small);
    }
  });

  it("returns 0 for a zero-size swap instead of NaN", () => {
    const res = quoteSwap(market(), "usdcToYes", 0, NOW);
    expect(res.out).toBe(0);
    expect(res.avgPrice).toBe(0);
    expect(Number.isNaN(res.out)).toBe(false);
  });

  it("refuses to quote a resolved or expired market", () => {
    expect(() => quoteSwap(market({ resolved: true }), "usdcToYes", amount, NOW)).toThrow(/resolved or expired/);
    expect(() => quoteSwap(market({ endTs: new BN(NOW) }), "usdcToYes", amount, NOW)).toThrow(/resolved or expired/);
  });

  it("clamps the sell-side z so a huge swap stays finite and non-negative", () => {
    const res = quoteSwap(market(), "yesToUsdc", 1e15, NOW);
    expect(Number.isFinite(res.out)).toBe(true);
    expect(res.out).toBeGreaterThanOrEqual(0);
  });

  it("never returns more than the pool can pay on a sell", () => {
    const st = marketState(market(), NOW);
    const res = quoteSwap(market(), "yesToUsdc", 50_000 * UNIT, NOW);
    expect(res.out).toBeLessThanOrEqual(st.y);
  });
});

describe("minOutput", () => {
  it("applies the default 1% tolerance", () => {
    expect(minOutput({ out: 1_000_000, fee: 0, avgPrice: 1 })).toBe(990_000);
  });

  it("floors instead of rounding up", () => {
    expect(minOutput({ out: 1_000_003, fee: 0, avgPrice: 1 }, 100)).toBe(990_002);
    expect(minOutput({ out: 1, fee: 0, avgPrice: 1 }, 9_999)).toBe(0);
  });

  it("accepts zero and max tolerance", () => {
    expect(minOutput({ out: 123_456, fee: 0, avgPrice: 1 }, 0)).toBe(123_456);
    expect(minOutput({ out: 123_456, fee: 0, avgPrice: 1 }, 10_000)).toBe(0);
  });
});

describe("fetchOnChainClockSeconds", () => {
  const clockAccount = (ts: number) => {
    const data = Buffer.alloc(40);
    data.writeBigInt64LE(BigInt(ts), 32);
    return { data, executable: false, lamports: 1, owner: PublicKey.default };
  };

  it("reads the Clock sysvar unix timestamp at offset 32", async () => {
    const connection = {
      getAccountInfo: vi.fn().mockResolvedValue(clockAccount(1_700_000_123)),
    } as unknown as Connection;
    await expect(fetchOnChainClockSeconds(connection)).resolves.toBe(1_700_000_123);
    expect((connection.getAccountInfo as any).mock.calls[0][0]).toEqual(SYSVAR_CLOCK_PUBKEY);
  });

  it("falls back to blockTime when the clock account is missing", async () => {
    const connection = {
      getAccountInfo: vi.fn().mockResolvedValue(null),
      getSlot: vi.fn().mockResolvedValue(42),
      getBlockTime: vi.fn().mockResolvedValue(1_690_000_000),
    } as unknown as Connection;
    await expect(fetchOnChainClockSeconds(connection)).resolves.toBe(1_690_000_000);
  });

  it("falls back to blockTime when the clock read throws", async () => {
    const connection = {
      getAccountInfo: vi.fn().mockRejectedValue(new Error("rpc down")),
      getSlot: vi.fn().mockResolvedValue(42),
      getBlockTime: vi.fn().mockResolvedValue(1_690_000_001),
    } as unknown as Connection;
    await expect(fetchOnChainClockSeconds(connection)).resolves.toBe(1_690_000_001);
  });

  it("ignores a zero timestamp in the clock account", async () => {
    const connection = {
      getAccountInfo: vi.fn().mockResolvedValue(clockAccount(0)),
      getSlot: vi.fn().mockResolvedValue(7),
      getBlockTime: vi.fn().mockResolvedValue(1_680_000_000),
    } as unknown as Connection;
    await expect(fetchOnChainClockSeconds(connection)).resolves.toBe(1_680_000_000);
  });

  it("uses local time when both RPC paths fail", async () => {
    const connection = {
      getAccountInfo: vi.fn().mockRejectedValue(new Error("no")),
      getSlot: vi.fn().mockRejectedValue(new Error("no")),
      getBlockTime: vi.fn().mockRejectedValue(new Error("no")),
    } as unknown as Connection;
    const before = Math.floor(Date.now() / 1000);
    const ts = await fetchOnChainClockSeconds(connection);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1);
  });
});

describe("fetchMarkets", () => {
  const clientWith = (fetchMultiple: (a: PublicKey[]) => Promise<(MarketAccount | null)[]>) =>
    ({ program: { account: { market: { fetchMultiple } } } }) as any;

  it("hands the PDA list straight to fetchMultiple and keeps null slots", async () => {
    const m = market();
    const fetchMultiple = vi.fn().mockResolvedValue([m, null]);
    const pdas = [pk(21), pk(22)];

    const out = await fetchMarkets(clientWith(fetchMultiple), pdas);

    expect(fetchMultiple).toHaveBeenCalledWith(pdas);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(m);
    expect(out[1]).toBeNull();
  });

  it("returns an empty array for an empty PDA list", async () => {
    const fetchMultiple = vi.fn().mockResolvedValue([]);

    expect(await fetchMarkets(clientWith(fetchMultiple), [])).toEqual([]);
    expect(fetchMultiple).toHaveBeenCalledWith([]);
  });

  it("propagates an RPC rejection instead of swallowing it", async () => {
    const fetchMultiple = vi.fn().mockRejectedValue(new Error("rpc down"));

    await expect(fetchMarkets(clientWith(fetchMultiple), [pk(23)])).rejects.toThrow(/rpc down/);
  });
});

describe("fetchAllPmAmmMarkets", () => {
  const item = (n: number): MarketListItem => ({ publicKey: pk(n), account: market() });

  function clientWith(all: () => Promise<MarketListItem[]>) {
    return { program: { account: { market: { all } } } } as any;
  }

  /** The TTL cache is module state, so every case needs its own module instance. */
  async function freshFetch() {
    vi.resetModules();
    return (await import("./predictive")).fetchAllPmAmmMarkets;
  }

  it("shares one in-flight RPC call between concurrent readers", async () => {
    const fetchAll = await freshFetch();
    let resolveAll!: (v: MarketListItem[]) => void;
    const all = vi.fn().mockImplementation(() => new Promise<MarketListItem[]>((r) => (resolveAll = r)));
    const client = clientWith(all);

    const a = fetchAll(client);
    const b = fetchAll(client);
    resolveAll([item(7)]);

    const [ra, rb] = await Promise.all([a, b]);
    expect(all).toHaveBeenCalledTimes(1);
    expect(ra).toBe(rb);
    expect(ra[0].publicKey).toEqual(pk(7));
  });

  it("caches for the TTL", async () => {
    const fetchAll = await freshFetch();
    const all = vi.fn().mockResolvedValue([item(9)]);
    const client = clientWith(all);

    const first = await fetchAll(client);
    const second = await fetchAll(client);
    expect(all).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it("refetches after the TTL elapses", async () => {
    const fetchAll = await freshFetch();
    const all = vi.fn().mockResolvedValueOnce([item(9)]).mockResolvedValueOnce([item(10)]);
    const client = clientWith(all);

    await fetchAll(client);
    const realNow = Date.now;
    Date.now = () => realNow() + 21_000;
    try {
      const after = await fetchAll(client);
      expect(all).toHaveBeenCalledTimes(2);
      expect(after[0].publicKey).toEqual(pk(10));
    } finally {
      Date.now = realNow;
    }
  });

  it("clears the in-flight slot after a rejection so a retry can run", async () => {
    const fetchAll = await freshFetch();
    const all = vi.fn().mockRejectedValueOnce(new Error("rpc down")).mockResolvedValueOnce([item(11)]);
    const client = clientWith(all);

    await expect(fetchAll(client)).rejects.toThrow(/rpc down/);
    const ok = await fetchAll(client);
    expect(ok[0].publicKey).toEqual(pk(11));
    expect(all).toHaveBeenCalledTimes(2);
  });
});

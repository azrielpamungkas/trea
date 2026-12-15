import { describe, expect, it } from "vitest";
import { evaluatePriceCollar, PriceCollarGuard } from "../priceCollar";

describe("PriceCollarGuard (Multi-Venue Consensus + LULD Price Collar)", () => {
  it("computes multi-venue consensus and rejects a single outlier venue when 2+ venues agree", () => {
    const guard = new PriceCollarGuard({ assetClass: "crypto" });
    const res = guard.evaluatePreTrade({
      venues: [
        { venue: "Pyth", priceUsd: 150.0, weight: 0.45 },
        { venue: "VelocityOracle", priceUsd: 150.3, weight: 0.35 },
        { venue: "CoinGecko", priceUsd: 168.0, weight: 0.2 }, // Outlier (+11.8%)
      ],
      orderPriceUsd: 151.0,
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe("verified");
    expect(res.usedVenues).toEqual(["Pyth", "VelocityOracle"]);
    expect(res.outlierVenues).toHaveLength(1);
    expect(res.outlierVenues[0].venue).toBe("CoinGecko");
    expect(res.consensusPriceUsd).toBeGreaterThan(150);
    expect(res.consensusPriceUsd).toBeLessThan(151);
  });

  it("blocks execution when venues diverge without consensus", () => {
    const guard = new PriceCollarGuard({ assetClass: "crypto", maxSourceDeviationPct: 2.0 });
    const res = guard.evaluatePreTrade({
      venues: [
        { venue: "Pyth", priceUsd: 150.0 },
        { venue: "CoinGecko", priceUsd: 158.0 },
      ],
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe("deviation_breach");
    expect(res.reason).toContain("Multi-venue spread");
  });

  it("blocks fat-finger limit orders outside the stock LULD collar band (3%)", () => {
    const res = evaluatePriceCollar({
      assetClass: "stock",
      venues: [
        { venue: "Pyth", priceUsd: 125.0 },
        { venue: "CoinGecko", priceUsd: 125.5 },
      ],
      orderPriceUsd: 140, // +12% away from $125 consensus
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe("collar_breach");
    expect(res.collarBandUsd).toBeDefined();
    expect(res.reason).toContain("LULD Price Collar Blocked Tx");
  });

  it("blocks execution when all venue feeds are stale and falls back to single_source if 1 fresh remains", () => {
    const now = 1_700_000_200_000;
    const guard = new PriceCollarGuard({ assetClass: "crypto", maxStalenessMs: 60_000 });

    const allStale = guard.evaluatePreTrade({
      venues: [
        { venue: "Pyth", priceUsd: 150, timestampMs: now - 90_000 },
        { venue: "CoinGecko", priceUsd: 150, timestampMs: now - 95_000 },
      ],
      nowMs: now,
    });
    expect(allStale.ok).toBe(false);
    expect(allStale.status).toBe("stale_feed");
    expect(allStale.staleVenues).toEqual(["Pyth", "CoinGecko"]);

    const oneFresh = guard.evaluatePreTrade({
      venues: [
        { venue: "Pyth", priceUsd: 150, timestampMs: now - 5_000 },
        { venue: "CoinGecko", priceUsd: 150, timestampMs: now - 95_000 },
      ],
      nowMs: now,
    });
    expect(oneFresh.ok).toBe(true);
    expect(oneFresh.status).toBe("single_source");
    expect(oneFresh.usedVenues).toEqual(["Pyth"]);
    expect(oneFresh.staleVenues).toEqual(["CoinGecko"]);
  });
});

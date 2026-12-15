import { Connection, PublicKey } from "@solana/web3.js";
import { SOLANA_RPC_URL, TREA_ORACLE_PROGRAM_ID } from "../config";
import { fetchCgProxy, fetchCoinGeckoCatalog, type CoinGeckoMarketAsset } from "./coingecko";
import { PriceCollarGuard } from "./priceCollar";

export interface TrackedOracleSpec {
  symbol: string;
  name: string;
  category: "CRYPTO" | "STOCK";
  cgId: string;
  image: string;
  marketCapRank: number | null;
  cgPriceUsd: number | null;
}

export const TRACKED_ORACLE_FEEDS: TrackedOracleSpec[] = [
  { symbol: "SOL", name: "Solana", category: "CRYPTO", cgId: "solana", image: "", marketCapRank: 6, cgPriceUsd: null },
  { symbol: "BTC", name: "Bitcoin", category: "CRYPTO", cgId: "bitcoin", image: "", marketCapRank: 1, cgPriceUsd: null },
  { symbol: "NVDAX", name: "NVIDIA xStock", category: "STOCK", cgId: "nvidia-xstock", image: "", marketCapRank: null, cgPriceUsd: null },
  { symbol: "GOOGLX", name: "Alphabet xStock", category: "STOCK", cgId: "alphabet-xstock", image: "", marketCapRank: null, cgPriceUsd: null },
];

export interface OracleTrackerRow {
  symbol: string;
  name: string;
  image: string;
  category: "CRYPTO" | "STOCK";
  cgId: string;
  marketCapRank: number | null;
  feedPda: string;
  cgPriceUsd: number | null;
  onChainPriceUsd: number | null;
  onChainPublishTime: number | null;
  onChainSource: "CoinGecko" | null;
  collarStatus: "verified" | "single_source" | "deviation_breach" | "stale_feed";
  spreadPct: number | null;
}

const PRICE_FEED_SEED = new TextEncoder().encode("price_feed");
const OUTCOME_FEED_SEED = new TextEncoder().encode("outcome_feed");

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return new Uint8Array(digest);
}

export async function cgFeedIdFromCgId(cgId: string): Promise<Uint8Array> {
  return sha256Bytes(`coingecko:${cgId.trim().toLowerCase()}`);
}

export async function deriveTreaOraclePriceFeedPda(cgId: string): Promise<PublicKey> {
  const feedId = await cgFeedIdFromCgId(cgId);
  return PublicKey.findProgramAddressSync(
    [PRICE_FEED_SEED, feedId],
    new PublicKey(TREA_ORACLE_PROGRAM_ID)
  )[0];
}

export async function deriveTreaOracleOutcomeFeedPda(cgId: string): Promise<PublicKey> {
  const feedId = await cgFeedIdFromCgId(cgId);
  return PublicKey.findProgramAddressSync(
    [OUTCOME_FEED_SEED, feedId],
    new PublicKey(TREA_ORACLE_PROGRAM_ID)
  )[0];
}

export function decodeOutcomeFeedAccount(data: Uint8Array): {
  feedIdHex: string;
  winningIndex: number;
  numOutcomes: number;
  publishTime: number;
  source: "CoinGecko";
} | null {
  // 8 disc + 32 feed_id + 2 winning_index + 2 num_outcomes + 32 condition_hash + 8 publish_time + 1 source_kind + 1 bump = 86
  if (data.length < 86) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const feedIdHex = Array.from(data.subarray(8, 40))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const winningIndex = view.getUint16(40, true);
  const numOutcomes = view.getUint16(42, true);
  const publishTime = Number(view.getBigInt64(76, true));
  if (numOutcomes !== 2 || winningIndex >= numOutcomes) return null;
  return {
    feedIdHex,
    winningIndex,
    numOutcomes,
    publishTime,
    source: "CoinGecko",
  };
}

export function decodePriceFeedAccount(data: Uint8Array): {
  feedIdHex: string;
  priceUsd: number;
  publishTime: number;
  source: "CoinGecko";
} | null {
  // 8 disc + 32 feed_id + 8 price_e8 + 8 publish_time + 1 source_kind + 1 bump = 58
  if (data.length < 58) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const feedIdHex = Array.from(data.subarray(8, 40))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const priceE8 = Number(view.getBigInt64(40, true));
  const publishTime = Number(view.getBigInt64(48, true));
  if (!Number.isFinite(priceE8) || priceE8 <= 0) return null;
  return {
    feedIdHex,
    priceUsd: priceE8 / 1e8,
    publishTime,
    source: "CoinGecko",
  };
}

async function getMultipleAccountsBatched(
  conn: Connection,
  pdas: PublicKey[]
) {
  const chunks: PublicKey[][] = [];
  for (let i = 0; i < pdas.length; i += 100) {
    chunks.push(pdas.slice(i, i + 100));
  }
  const chunkResults = await Promise.all(
    chunks.map((chunk) =>
      conn.getMultipleAccountsInfo(chunk, "confirmed").catch(() => chunk.map(() => null))
    )
  );
  return chunkResults.flat();
}

function catalogToSpec(item: CoinGeckoMarketAsset): TrackedOracleSpec {
  return {
    symbol: item.symbol,
    name: item.name,
    category: item.category,
    cgId: item.id,
    image: item.image,
    marketCapRank: item.marketCapRank,
    cgPriceUsd: item.currentPrice,
  };
}

export async function fetchTreaOracleTrackerRows(
  devnetRpcUrl = SOLANA_RPC_URL,
  forceRefresh = false
): Promise<OracleTrackerRow[]> {
  const conn = new Connection(devnetRpcUrl, "confirmed");
  const catalog = await fetchCoinGeckoCatalog(forceRefresh).catch(() => [] as CoinGeckoMarketAsset[]);
  const specs: TrackedOracleSpec[] =
    catalog.length > 0 ? catalog.map(catalogToSpec) : TRACKED_ORACLE_FEEDS;

  const pdas = await Promise.all(specs.map((f) => deriveTreaOraclePriceFeedPda(f.cgId)));
  const onChainAccounts = await getMultipleAccountsBatched(conn, pdas);

  const cryptoGuard = new PriceCollarGuard({ assetClass: "crypto" });
  const stockGuard = new PriceCollarGuard({ assetClass: "stock" });

  const rows = specs.map((spec, idx) => {
    const cgPriceUsd = spec.cgPriceUsd;
    const acc = onChainAccounts[idx];
    const decoded = acc?.data ? decodePriceFeedAccount(acc.data) : null;

    const guard = spec.category === "STOCK" ? stockGuard : cryptoGuard;
    const evalRes = guard.evaluatePreTrade({
      venues: [
        { venue: "CoinGecko", priceUsd: cgPriceUsd },
        { venue: "TreaOracle", priceUsd: decoded?.priceUsd ?? null },
      ],
    });

    return {
      symbol: spec.symbol,
      name: spec.name,
      image: spec.image,
      category: spec.category,
      cgId: spec.cgId,
      marketCapRank: spec.marketCapRank,
      feedPda: pdas[idx].toBase58(),
      cgPriceUsd,
      onChainPriceUsd: decoded?.priceUsd ?? null,
      onChainPublishTime: decoded?.publishTime ?? null,
      onChainSource: decoded?.source ?? null,
      collarStatus: evalRes.status === "collar_breach" ? "deviation_breach" : evalRes.status,
      spreadPct: evalRes.deviationPct,
    };
  });

  // Sort pulled on-chain PDAs first, then Crypto by rank / Stocks by market cap order
  return rows.sort((a, b) => {
    const aPulled = a.onChainPriceUsd != null ? 1 : 0;
    const bPulled = b.onChainPriceUsd != null ? 1 : 0;
    if (aPulled !== bPulled) return bPulled - aPulled;
    return 0;
  });
}

export interface TrackedEventSpec {
  symbol: string;
  title: string;
  cgId: string;
}

export interface OutcomeOracleTrackerRow {
  symbol: string;
  title: string;
  cgId: string;
  feedPda: string;
  liveMetricLabel: string;
  livePasses: boolean | null;
  onChainOutcome: "YES" | "NO" | null;
  onChainPublishTime: number | null;
}

export const TRACKED_EVENT_FEEDS: TrackedEventSpec[] = [
  { symbol: "SOL", title: "SOL stays in CoinGecko Top 5 Rank?", cgId: "event:rank:solana:<=5" },
  { symbol: "XRP", title: "XRP holds CoinGecko Top 3 Rank?", cgId: "event:rank:ripple:<=3" },
  { symbol: "HYPE", title: "HYPE breaks into Top 10 Rank?", cgId: "event:rank:hyperliquid:<=10" },
  { symbol: "DOGE", title: "DOGE stays in Top 10 Market Cap?", cgId: "event:rank:dogecoin:<=10" },
  { symbol: "BTC", title: "BTC Dominance >= 55% at expiry?", cgId: "event:btcdom:>=55" },
  { symbol: "ETH", title: "ETH Dominance >= 12% at expiry?", cgId: "event:ethdom:>=12" },
  { symbol: "EVENT", title: "Global Crypto MCap >= $3.0T?", cgId: "event:mcap:>=3000" },
  { symbol: "SOL", title: "SOL in CoinGecko Top 7 Trending?", cgId: "event:trend:solana" },
  { symbol: "HYPE", title: "HYPE in CoinGecko Top 7 Trending?", cgId: "event:trend:hyperliquid" },
  { symbol: "SOL", title: "SOL 24h Volume >= $2.0B?", cgId: "event:vol:solana:>=2000" },
];

function evaluateLiveEventMetric(
  cgId: string,
  marketById: Map<string, { rank: number; volumeUsd: number }>,
  globalData: any,
  trendingTop7Ids: Set<string>
): { label: string; passes: boolean | null } {
  const parts = cgId.split(":");
  const kind = parts[1];
  if (kind === "rank" && parts.length === 4 && parts[3].startsWith("<=")) {
    const info = marketById.get(parts[2]);
    const maxRank = Number(parts[3].slice(2));
    if (!info || !Number.isFinite(info.rank) || info.rank <= 0) return { label: "-", passes: null };
    return { label: `Rank #${info.rank}`, passes: info.rank <= maxRank };
  }
  if ((kind === "btcdom" || kind === "ethdom") && parts.length === 3 && parts[2].startsWith(">=")) {
    const sym = kind === "btcdom" ? "btc" : "eth";
    const pct = Number(globalData?.market_cap_percentage?.[sym]);
    const threshold = Number(parts[2].slice(2));
    if (!Number.isFinite(pct)) return { label: "-", passes: null };
    return { label: `${pct.toFixed(2)}%`, passes: pct >= threshold };
  }
  if (kind === "mcap" && parts.length === 3 && parts[2].startsWith(">=")) {
    const mcapUsd = Number(globalData?.total_market_cap?.usd);
    const thresholdBillions = Number(parts[2].slice(2));
    if (!Number.isFinite(mcapUsd) || mcapUsd <= 0) return { label: "-", passes: null };
    const mcapBillions = mcapUsd / 1e9;
    return { label: `$${(mcapBillions / 1000).toFixed(2)}T`, passes: mcapBillions >= thresholdBillions };
  }
  if (kind === "trend" && parts.length === 3) {
    if (trendingTop7Ids.size === 0) return { label: "-", passes: null };
    const inTop7 = trendingTop7Ids.has(parts[2]);
    return { label: inTop7 ? "Top 7" : "Outside Top 7", passes: inTop7 };
  }
  if (kind === "vol" && parts.length === 4 && parts[3].startsWith(">=")) {
    const info = marketById.get(parts[2]);
    const thresholdMillions = Number(parts[3].slice(2));
    if (!info || !Number.isFinite(info.volumeUsd) || info.volumeUsd <= 0) return { label: "-", passes: null };
    const volMillions = info.volumeUsd / 1e6;
    return { label: `$${(volMillions / 1000).toFixed(2)}B`, passes: volMillions >= thresholdMillions };
  }
  return { label: "-", passes: null };
}

export async function fetchTreaOracleEventRows(
  devnetRpcUrl = SOLANA_RPC_URL
): Promise<OutcomeOracleTrackerRow[]> {
  const conn = new Connection(devnetRpcUrl, "confirmed");
  const [pdas, marketsRes, globalRes, trendingRes] = await Promise.all([
    Promise.all(TRACKED_EVENT_FEEDS.map((e) => deriveTreaOracleOutcomeFeedPda(e.cgId))),
    fetchCgProxy("/coins/markets", {
      vs_currency: "usd",
      ids: "solana,ripple,hyperliquid,dogecoin",
      per_page: "10",
      page: "1",
      sparkline: "false",
    }),
    fetchCgProxy("/global", {}),
    fetchCgProxy("/search/trending", {}),
  ]);

  const onChainAccounts = await getMultipleAccountsBatched(conn, pdas);

  const marketById = new Map<string, { rank: number; volumeUsd: number }>();
  if (Array.isArray(marketsRes?.data)) {
    for (const row of marketsRes.data) {
      if (row?.id) {
        marketById.set(String(row.id), {
          rank: Number(row.market_cap_rank),
          volumeUsd: Number(row.total_volume),
        });
      }
    }
  }
  const globalData = globalRes?.data?.data ?? null;
  const trendingTop7Ids = new Set<string>(
    Array.isArray(trendingRes?.data?.coins)
      ? trendingRes.data.coins
          .slice(0, 7)
          .map((c: { item?: { id?: string } }) => String(c?.item?.id || ""))
          .filter(Boolean)
      : []
  );

  const rows: OutcomeOracleTrackerRow[] = TRACKED_EVENT_FEEDS.map((spec, idx) => {
    const acc = onChainAccounts[idx];
    const decoded = acc?.data ? decodeOutcomeFeedAccount(acc.data) : null;
    const live = evaluateLiveEventMetric(spec.cgId, marketById, globalData, trendingTop7Ids);

    return {
      symbol: spec.symbol,
      title: spec.title,
      cgId: spec.cgId,
      feedPda: pdas[idx].toBase58(),
      liveMetricLabel: live.label,
      livePasses: live.passes,
      onChainOutcome: decoded ? (decoded.winningIndex === 1 ? "YES" : "NO") : null,
      onChainPublishTime: decoded?.publishTime ?? null,
    };
  });

  return rows.sort((a, b) => {
    const aPulled = a.onChainOutcome != null ? 1 : 0;
    const bPulled = b.onChainOutcome != null ? 1 : 0;
    return bPulled - aPulled;
  });
}

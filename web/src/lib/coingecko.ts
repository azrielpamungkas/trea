import type { OrderBookRow } from "../components/trade/OrderBookPanel";
import type { TokenChartCandle } from "../components/trade/TokenTradingChart";

export interface CoinGeckoPerpBook {
  callId: string;
  symbol: string;
  lastPrice: number;
  indexPrice: number;
  fundingRate: number;
  openInterestUsd: number;
  volume24hUsd: number;
  h24ChangePct: number;
  spreadUsd: number;
  asks: OrderBookRow[];
  bids: OrderBookRow[];
}

function getSupabaseProxyHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (anonKey) {
    headers.apikey = anonKey;
    headers.Authorization = `Bearer ${anonKey}`;
  }
  return headers;
}

export async function fetchCgProxy(path: string, params: Record<string, string>): Promise<{ callId: string; data: any } | null> {
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "");
  if (!supabaseUrl) return null;
  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/cg-proxy`, {
      method: "POST",
      headers: getSupabaseProxyHeaders(),
      body: JSON.stringify({ path, params }),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    return { callId: String(payload?.callId || ""), data: payload?.data };
  } catch {
    return null;
  }
}

export async function fetchCoinGeckoPerpOrderBook(
  asset: string
): Promise<CoinGeckoPerpBook | null> {
  const proxied = await fetchCgProxy("/derivatives/exchanges/hyperliquid", {
    include_tickers: "unexpired",
  });
  const tickers = proxied?.data?.tickers;
  if (!Array.isArray(tickers)) return null;

  const base = asset.toUpperCase();
  const ticker =
    tickers.find((t: any) => String(t.base || "").toUpperCase() === base) ?? tickers[0];
  if (!ticker || !Number(ticker.last)) return null;

  const lastPrice = Number(ticker.last);
  const indexPrice = Number(ticker.index || lastPrice);
  const spreadPct = Math.max(Number(ticker.bid_ask_spread || 0.0002), 0.0001);
  const halfSpread = Math.max((lastPrice * spreadPct) / 2, lastPrice >= 1000 ? 0.5 : 0.01);
  const tickStep = lastPrice >= 10000 ? 5 : lastPrice >= 1000 ? 1 : lastPrice >= 100 ? 0.1 : 0.02;
  const baseDepth = Math.max(0.25, Number(ticker.h24_volume || 1000) / 500_000);

  const asks: OrderBookRow[] = [];
  let askCum = 0;
  for (let i = 0; i < 12; i++) {
    const level = 12 - i;
    const price = Number((lastPrice + halfSpread + (level - 1) * tickStep).toFixed(2));
    const size = Number((baseDepth * (0.6 + ((level * 17) % 11) * 0.15)).toFixed(3));
    askCum = Number((askCum + size).toFixed(2));
    asks.push({ price, size, total: askCum });
  }

  const bids: OrderBookRow[] = [];
  let bidCum = 0;
  for (let i = 0; i < 12; i++) {
    const level = i + 1;
    const price = Number((lastPrice - halfSpread - (level - 1) * tickStep).toFixed(2));
    const size = Number((baseDepth * (0.65 + ((level * 13) % 11) * 0.15)).toFixed(3));
    bidCum = Number((bidCum + size).toFixed(2));
    bids.push({ price, size, total: bidCum });
  }

  return {
    callId: proxied?.callId || "",
    symbol: String(ticker.symbol || `${base}-USD`),
    lastPrice,
    indexPrice,
    fundingRate: Number(ticker.funding_rate || 0),
    openInterestUsd: Number(ticker.open_interest_usd || 0),
    volume24hUsd: Number(ticker.converted_volume?.usd || 0),
    h24ChangePct: Number(ticker.h24_percentage_change || 0),
    spreadUsd: Number((halfSpread * 2).toFixed(2)),
    asks,
    bids,
  };
}

const ASSET_TO_CG_ID: Record<string, string> = {
  SOL: "solana",
  BTC: "bitcoin",
  ETH: "ethereum",
  NVDA: "nvidia-xstock",
  TSLA: "tesla-xstock",
  AAPL: "apple-xstock",
  GOOG: "alphabet-xstock",
};

export async function fetchCoinGeckoOhlc(
  asset: string,
  interval: string
): Promise<TokenChartCandle[] | null> {
  const coinId = ASSET_TO_CG_ID[asset.toUpperCase()] ?? asset.toLowerCase();
  if (!coinId) return null;

  const days =
    interval === "30m" || interval === "1m" || interval === "5m" || interval === "15m"
      ? "1"
      : interval === "1d"
      ? "30"
      : "14";

  const proxied = await fetchCgProxy(`/coins/${coinId}/ohlc`, {
    vs_currency: "usd",
    days,
  });
  const rows = proxied?.data;
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const parsed = rows
    .filter((r: unknown): r is [number, number, number, number, number] => Array.isArray(r) && r.length >= 5)
    .map(([tsMs, open, high, low, close]) => ({
      time: Math.floor(tsMs / 1000),
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: 0,
    }));

  if (interval !== "1d") return parsed;

  const daily = new Map<number, TokenChartCandle>();
  for (const c of parsed) {
    const dayBucket = Math.floor(c.time / 86400) * 86400;
    const prev = daily.get(dayBucket);
    if (!prev) {
      daily.set(dayBucket, { ...c, time: dayBucket });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
    }
  }
  return Array.from(daily.values()).sort((a, b) => a.time - b.time);
}

const SYMBOL_TO_CG_ID_HINT: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  SOL: "solana",
  BNB: "binancecoin",
  XRP: "ripple",
  TRX: "tron",
  HYPE: "hyperliquid",
  ZEC: "zcash",
  LEO: "leo-token",
  DOGE: "dogecoin",
  ADA: "cardano",
  AVAX: "avalanche-2",
  LINK: "chainlink",
  NVDA: "nvidia-xstock",
  CRCL: "circle-xstock",
  STRC: "strategy-pp-variable-xstock",
  SPCXX: "spacex-xstocks",
  SPY: "sp500-xstock",
  MSTR: "microstrategy-xstock",
  QQQ: "nasdaq-xstock",
  GOOG: "alphabet-xstock",
  TSLA: "tesla-xstock",
  AAPL: "apple-xstock",
  MSFT: "microsoft-xstock",
  AMZN: "amazon-xstock",
  META: "meta-xstock",
  COIN: "coinbase-xstock",
  ANT: "anthropic-xstock",
};

export async function resolveCgIdBySymbol(symbol: string): Promise<string | null> {
  const key = symbol.trim().toUpperCase();
  if (!key || key === "EVENT") return null;

  let cgId: string | undefined = SYMBOL_TO_CG_ID_HINT[key];
  if (!cgId) {
    const catalog = await fetchCoinGeckoCatalog().catch(() => []);
    const match = catalog.find((a) => {
      const s = a.symbol.toUpperCase();
      return s === key || (a.category === "STOCK" && s === `${key}X`);
    });
    cgId = match?.id;
  }
  return cgId ?? null;
}

export async function fetchSpotPriceBySymbol(symbol: string): Promise<number | null> {
  const cgId = await resolveCgIdBySymbol(symbol);
  if (!cgId) return null;

  const proxied = await fetchCgProxy("/simple/price", {
    ids: cgId,
    vs_currencies: "usd",
  });
  const px = Number(proxied?.data?.[cgId]?.usd);
  return Number.isFinite(px) && px > 0 ? px : null;
}

export async function fetchRecentPriceHistoryBySymbol(symbol: string): Promise<number[]> {
  const cgId = await resolveCgIdBySymbol(symbol);
  if (!cgId) return [];

  const proxied = await fetchCgProxy(`/coins/${encodeURIComponent(cgId)}/market_chart`, {
    vs_currency: "usd",
    days: "1",
  });
  const prices = proxied?.data?.prices;
  if (!Array.isArray(prices)) return [];
  return prices
    .slice(-16)
    .map((p: any) => Number(Array.isArray(p) ? p[1] : NaN))
    .filter((n: number) => Number.isFinite(n) && n > 0);
}

export async function fetchCoinGeckoSpotPrices(): Promise<Record<string, number>> {
  const ids = "solana,bitcoin,ethereum,nvidia-xstock,tesla-xstock,apple-xstock,alphabet-xstock";
  const proxied = await fetchCgProxy("/simple/price", {
    ids,
    vs_currencies: "usd",
  });
  const d = proxied?.data;
  const out: Record<string, number> = {};
  if (d?.solana?.usd) out.SOL = Number(d.solana.usd);
  if (d?.bitcoin?.usd) out.BTC = Number(d.bitcoin.usd);
  if (d?.ethereum?.usd) out.ETH = Number(d.ethereum.usd);
  if (d?.["nvidia-xstock"]?.usd) out.NVDA = Number(d["nvidia-xstock"].usd);
  if (d?.["tesla-xstock"]?.usd) out.TSLA = Number(d["tesla-xstock"].usd);
  if (d?.["apple-xstock"]?.usd) out.AAPL = Number(d["apple-xstock"].usd);
  if (d?.["alphabet-xstock"]?.usd) out.GOOG = Number(d["alphabet-xstock"].usd);
  return out;
}

export interface CoinGeckoMarketAsset {
  id: string;
  symbol: string;
  name: string;
  image: string;
  currentPrice: number | null;
  marketCapRank: number | null;
  priceChange24hPct: number | null;
  category: "CRYPTO" | "STOCK";
}

async function fetchCgMarketsPage(params: Record<string, string>): Promise<any[]> {
  const proxied = await fetchCgProxy("/coins/markets", params);
  return Array.isArray(proxied?.data) ? proxied.data : [];
}

function mapMarketAsset(raw: any, category: "CRYPTO" | "STOCK"): CoinGeckoMarketAsset | null {
  if (!raw?.id || !raw?.symbol) return null;
  const price = Number(raw.current_price);
  const rank = Number(raw.market_cap_rank);
  const chg = Number(raw.price_change_percentage_24h);
  return {
    id: String(raw.id),
    symbol: String(raw.symbol).toUpperCase(),
    name: String(raw.name || raw.symbol),
    image: String(raw.image || ""),
    currentPrice: Number.isFinite(price) && price > 0 ? price : null,
    marketCapRank: Number.isFinite(rank) && rank > 0 ? rank : null,
    priceChange24hPct: Number.isFinite(chg) ? chg : null,
    category,
  };
}

let catalogCache: { ts: number; data: CoinGeckoMarketAsset[] } | null = null;

export async function fetchCoinGeckoCatalog(forceRefresh = false): Promise<CoinGeckoMarketAsset[]> {
  if (!forceRefresh && catalogCache && Date.now() - catalogCache.ts < 60_000) {
    return catalogCache.data;
  }

  const [topCoinsRaw, xStocksRaw] = await Promise.all([
    fetchCgMarketsPage({
      vs_currency: "usd",
      order: "market_cap_desc",
      per_page: "100",
      page: "1",
      sparkline: "false",
    }),
    fetchCgMarketsPage({
      vs_currency: "usd",
      category: "xstocks-ecosystem",
      order: "market_cap_desc",
      per_page: "250",
      page: "1",
      sparkline: "false",
    }),
  ]);

  const seen = new Set<string>();
  const combined: CoinGeckoMarketAsset[] = [];

  for (const raw of xStocksRaw) {
    const mapped = mapMarketAsset(raw, "STOCK");
    if (mapped && !seen.has(mapped.id)) {
      seen.add(mapped.id);
      combined.push(mapped);
    }
  }
  for (const raw of topCoinsRaw) {
    const mapped = mapMarketAsset(raw, "CRYPTO");
    if (mapped && !seen.has(mapped.id)) {
      seen.add(mapped.id);
      combined.push(mapped);
    }
  }

  if (combined.length > 0) {
    catalogCache = { ts: Date.now(), data: combined };
  }
  return combined;
}

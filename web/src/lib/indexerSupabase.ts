import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface PerpTradeHistoryRow {
  id: string;
  tx_signature: string;
  slot: number | null;
  block_time: string;
  pool_address: string;
  market_address: string;
  symbol: string;
  trader_address: string;
  direction: "Open Long" | "Close Long" | "Open Short" | "Close Short" | "Liquidate";
  price_usd: number;
  size_usd: number;
  collateral_usd: number;
  fee_usd: number;
  closed_pnl_usd: number;
}

export interface PerpFundingHistoryRow {
  id: string;
  tx_signature: string;
  block_time: string;
  pool_address: string;
  market_address: string;
  symbol: string;
  trader_address: string;
  side: "Long" | "Short";
  size_usd: number;
  payment_usd: number;
  rate_bps: number;
}

let cachedClient: SupabaseClient | null = null;

/**
 * Dedicated Supabase client for the Perps/Vault Indexer project.
 * Uses VITE_INDEXER_SUPABASE_URL / VITE_INDEXER_SUPABASE_ANON_KEY so it stays
 * isolated from the existing cg-proxy Supabase project.
 */
export function getIndexerSupabaseClient(): SupabaseClient | null {
  if (cachedClient) return cachedClient;
  const url = (import.meta.env.VITE_INDEXER_SUPABASE_URL as string | undefined)?.trim();
  const anonKey = (import.meta.env.VITE_INDEXER_SUPABASE_ANON_KEY as string | undefined)?.trim();
  if (!url || !anonKey) return null;
  cachedClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedClient;
}

export async function fetchPoolTradeHistory(
  poolAddress: string,
  limit = 50
): Promise<PerpTradeHistoryRow[]> {
  const client = getIndexerSupabaseClient();
  if (!client) return [];
  const { data, error } = await client
    .from("perp_trade_history")
    .select("*")
    .eq("pool_address", poolAddress)
    .order("block_time", { ascending: false })
    .limit(limit);
  if (error || !Array.isArray(data)) return [];
  return data as PerpTradeHistoryRow[];
}

export async function fetchPoolFundingHistory(
  poolAddress: string,
  limit = 50
): Promise<PerpFundingHistoryRow[]> {
  const client = getIndexerSupabaseClient();
  if (!client) return [];
  const { data, error } = await client
    .from("perp_funding_history")
    .select("*")
    .eq("pool_address", poolAddress)
    .order("block_time", { ascending: false })
    .limit(limit);
  if (error || !Array.isArray(data)) return [];
  return data as PerpFundingHistoryRow[];
}

export interface LeaderboardRpcRow {
  trader_address: string;
  trades_count: number;
  wins_count: number;
  volume_usd: number;
  realized_pnl: number;
  fees_usd: number;
}

export async function fetchLeaderboardFromIndexer(params: {
  windowHours: number;
  sortBy: string;
  search?: string;
  limit?: number;
}): Promise<LeaderboardRpcRow[]> {
  const client = getIndexerSupabaseClient();
  if (!client) return [];
  const { data, error } = await client.rpc("get_leaderboard", {
    p_window_hours: params.windowHours,
    p_sort_by: params.sortBy,
    p_limit: params.limit ?? 100,
    p_search: params.search ?? "",
  });
  if (error || !Array.isArray(data)) return [];
  return data.map((row: any) => ({
    trader_address: String(row.trader_address || ""),
    trades_count: Number(row.trades_count || 0),
    wins_count: Number(row.wins_count || 0),
    volume_usd: Number(row.volume_usd || 0),
    realized_pnl: Number(row.realized_pnl || 0),
    fees_usd: Number(row.fees_usd || 0),
  }));
}

export async function fetchMarket24hVolumeUsd(symbol: string): Promise<number | null> {
  const client = getIndexerSupabaseClient();
  if (!client) return null;
  const sinceIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const cleanSymbol = symbol.trim().toUpperCase().replace(/-PERP$/i, "");
  const { data, error } = await client
    .from("perp_trade_history")
    .select("size_usd")
    .eq("symbol", cleanSymbol)
    .gte("block_time", sinceIso)
    .limit(1000);
  if (error || !Array.isArray(data)) return null;
  return data.reduce((acc, row: any) => acc + Number(row.size_usd || 0), 0);
}

export async function fetchMarketRecentTrades(
  symbol: string,
  limit = 30
): Promise<PerpTradeHistoryRow[]> {
  const client = getIndexerSupabaseClient();
  if (!client) return [];
  const cleanSymbol = symbol.trim().toUpperCase().replace(/-PERP$/i, "");
  const { data, error } = await client
    .from("perp_trade_history")
    .select("*")
    .eq("symbol", cleanSymbol)
    .order("block_time", { ascending: false })
    .limit(limit);
  if (error || !Array.isArray(data)) return [];
  return data as PerpTradeHistoryRow[];
}

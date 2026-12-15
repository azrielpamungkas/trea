import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Connection, PublicKey } from "@solana/web3.js";
import { createClient } from "@supabase/supabase-js";
import {
  buildHeliusRpcUrls,
  TREA_ORACLE_PROGRAM_ID,
} from "../web/src/config";
import {
  buildPoolOrderBookLadder,
  fetchAllTreaPools,
  fetchPerpMarket,
} from "../web/src/lib/trea-perps";
import {
  cgFeedIdFromCgId,
  decodeOutcomeFeedAccount,
  decodePriceFeedAccount,
  deriveTreaOracleOutcomeFeedPda,
  deriveTreaOraclePriceFeedPda,
  TRACKED_EVENT_FEEDS,
} from "../web/src/lib/trea-oracle";
import { loadRootEnv } from "./env";

loadRootEnv();

function loadWebEnv(): void {
  for (const name of [".env.local", ".env"]) {
    const webEnv = path.resolve(__dirname, "../web", name);
    if (!fs.existsSync(webEnv)) continue;
    for (const line of fs.readFileSync(webEnv, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
      }
    }
  }
}
loadWebEnv();

async function fetchCgProxy(cgPath: string, params: Record<string, string>): Promise<any> {
  const supaUrl = (process.env.VITE_SUPABASE_URL || "").replace(/\/+$/, "");
  const supaKey = process.env.VITE_SUPABASE_ANON_KEY || "";
  assert.ok(supaUrl, "VITE_SUPABASE_URL must be configured");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (supaKey) {
    headers.apikey = supaKey;
    headers.Authorization = `Bearer ${supaKey}`;
  }
  const res = await fetch(`${supaUrl}/functions/v1/cg-proxy`, {
    method: "POST",
    headers,
    body: JSON.stringify({ path: cgPath, params }),
  });
  assert.ok(res.ok, `cg-proxy ${cgPath} failed with HTTP ${res.status}`);
  const payload = (await res.json()) as { data?: any };
  return payload?.data ?? null;
}

async function main() {
  const helius = buildHeliusRpcUrls(
    process.env.HELIUS_URL || "devnet.helius-rpc.com",
    process.env.HELIUS_API_KEY
  );
  const rpcUrl =
    process.env.SOLANA_RPC_URL ||
    (process.env.HELIUS_API_KEY ? helius.rpcUrl : "https://api.devnet.solana.com");
  const conn = new Connection(rpcUrl, "confirmed");

  console.log("=== 1. CoinGecko Live Proxy Check ===");
  const [marketsData, globalData, trendingData] = await Promise.all([
    fetchCgProxy("/coins/markets", {
      vs_currency: "usd",
      ids: "solana,bitcoin,ethereum,ripple,hyperliquid,dogecoin",
      per_page: "10",
      page: "1",
      sparkline: "false",
    }),
    fetchCgProxy("/global", {}),
    fetchCgProxy("/search/trending", {}),
  ]);
  assert.ok(Array.isArray(marketsData) && marketsData.length >= 3, "CoinGecko /coins/markets returned data");
  const solRow = marketsData.find((r: any) => r.id === "solana");
  assert.ok(solRow && Number(solRow.current_price) > 0, "SOL live price > 0");
  const solPrice = Number(solRow.current_price);
  const sol24hChange = Number(solRow.price_change_percentage_24h);
  assert.ok(Number.isFinite(sol24hChange), "SOL 24h change % is finite");
  assert.ok(Number(globalData?.data?.total_market_cap?.usd) > 0, "Global MCap > 0");
  assert.ok(Array.isArray(trendingData?.coins) && trendingData.coins.length > 0, "Trending coins non-empty");
  console.log(
    `[OK] CoinGecko live: SOL=$${solPrice} (24h ${sol24hChange.toFixed(2)}%), BTC Dom=${Number(
      globalData?.data?.market_cap_percentage?.btc
    ).toFixed(2)}%`
  );

  console.log("\n=== 2. On-Chain TreaPool & OrderBook Ladder Check ===");
  const pools = await fetchAllTreaPools(conn);
  assert.ok(pools.length > 0, "At least 1 TreaPool exists on Devnet");
  const pool0 = pools.find((p) => p.poolId === 0) ?? pools[0];
  assert.ok(pool0.totalUsdc >= 0 && pool0.availableUsdc >= 0, "TreaPool balances non-negative");
  const ladder = buildPoolOrderBookLadder({
    spotPriceUsd: solPrice,
    availableLiquidityUsd: pool0.availableUsdc,
  });
  if (pool0.availableUsdc > 0) {
    assert.equal(ladder.asks.length, 12, "Orderbook asks has 12 levels");
    assert.equal(ladder.bids.length, 12, "Orderbook bids has 12 levels");
    assert.ok(ladder.spreadUsd > 0, "Orderbook spread > 0");
    assert.ok(ladder.asks[ladder.asks.length - 1].price > ladder.bids[0].price, "Lowest ask > highest bid");
  }
  console.log(
    `[OK] TreaPool #${pool0.poolId}: TVL=$${pool0.totalUsdc.toFixed(2)}, Available=$${pool0.availableUsdc.toFixed(
      2
    )}, Reserved=$${pool0.reservedUsdc.toFixed(2)}, Spread=$${ladder.spreadUsd}`
  );

  console.log("\n=== 3. On-Chain PerpMarket (OI & Borrow/Funding Rate) Check ===");
  for (const cgId of ["solana", "bitcoin", "ethereum"]) {
    const mkt = await fetchPerpMarket(conn, cgId);
    assert.ok(mkt !== null, `PerpMarket exists on Devnet for ${cgId}`);
    const totalOi = mkt.oiLongUsd + mkt.oiShortUsd;
    const funding1h = (mkt.borrowRatePerSecE9 / 1e9) * 3600;
    assert.ok(Number.isFinite(totalOi) && totalOi >= 0, `${cgId} OI non-negative`);
    assert.ok(Number.isFinite(funding1h) && funding1h >= 0, `${cgId} 1h borrow/funding rate finite`);
    console.log(
      `[OK] PerpMarket ${cgId}: OI=$${totalOi.toFixed(2)} (Long $${mkt.oiLongUsd.toFixed(
        2
      )} / Short $${mkt.oiShortUsd.toFixed(2)}), 1h Rate=${(funding1h * 100).toFixed(4)}%, MaxLev=${mkt.maxLeverage}x`
    );
  }

  console.log("\n=== 4. On-Chain TreaOracle PriceFeed & OutcomeFeed Check ===");
  const pricePda = await deriveTreaOraclePriceFeedPda("solana");
  const priceAcc = await conn.getAccountInfo(pricePda, "confirmed");
  const decodedPrice = priceAcc?.data ? decodePriceFeedAccount(priceAcc.data) : null;
  console.log(
    decodedPrice
      ? `[OK] PriceFeed SOL (${pricePda.toBase58()}): $${decodedPrice.priceUsd.toFixed(2)} @ ${new Date(
          decodedPrice.publishTime * 1000
        ).toISOString()}`
      : `[INFO] PriceFeed SOL (${pricePda.toBase58()}): not pulled yet`
  );

  const eventPdas = await Promise.all(
    TRACKED_EVENT_FEEDS.map((e) => deriveTreaOracleOutcomeFeedPda(e.cgId))
  );
  const eventAccs = await conn.getMultipleAccountsInfo(eventPdas, "confirmed");
  let pulledEvents = 0;
  for (let i = 0; i < TRACKED_EVENT_FEEDS.length; i++) {
    const ev = TRACKED_EVENT_FEEDS[i];
    const acc = eventAccs[i];
    const decoded = acc?.data ? decodeOutcomeFeedAccount(acc.data) : null;
    if (decoded) {
      pulledEvents++;
      const expectedFeedHex = Buffer.from(await cgFeedIdFromCgId(ev.cgId)).toString("hex");
      assert.equal(decoded.feedIdHex, expectedFeedHex, `Feed ID matches for ${ev.cgId}`);
    }
  }
  console.log(
    `[OK] OutcomeFeed PDAs (${TREA_ORACLE_PROGRAM_ID}): ${pulledEvents}/${TRACKED_EVENT_FEEDS.length} pulled on-chain`
  );

  console.log("\n=== 5. Supabase Indexer (Trades, 24h Volume, Funding, Leaderboard) Check ===");
  const idxUrl = (process.env.VITE_INDEXER_SUPABASE_URL || "").trim();
  const idxKey = (process.env.VITE_INDEXER_SUPABASE_ANON_KEY || "").trim();
  assert.ok(idxUrl && idxKey, "VITE_INDEXER_SUPABASE_URL & VITE_INDEXER_SUPABASE_ANON_KEY must be set");
  const sb = createClient(idxUrl, idxKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const sinceIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [tradesRes, vol24Res, fundingRes, lbRes] = await Promise.all([
    sb.from("perp_trade_history").select("*").order("block_time", { ascending: false }).limit(20),
    sb.from("perp_trade_history").select("symbol,size_usd,block_time").gte("block_time", sinceIso).limit(1000),
    sb.from("perp_funding_history").select("*").order("block_time", { ascending: false }).limit(10),
    sb.rpc("get_leaderboard", { p_window_hours: 720, p_sort_by: "realized_pnl", p_limit: 20, p_search: "" }),
  ]);

  assert.equal(tradesRes.error, null, `perp_trade_history query error: ${tradesRes.error?.message}`);
  assert.equal(vol24Res.error, null, `perp_trade_history 24h query error: ${vol24Res.error?.message}`);
  assert.equal(fundingRes.error, null, `perp_funding_history query error: ${fundingRes.error?.message}`);
  assert.equal(lbRes.error, null, `get_leaderboard RPC error: ${lbRes.error?.message}`);

  const trades = tradesRes.data || [];
  const volRows = vol24Res.data || [];
  const solVol24h = volRows
    .filter((r: any) => String(r.symbol).toUpperCase() === "SOL")
    .reduce((acc: number, r: any) => acc + Number(r.size_usd || 0), 0);
  const totalVol24h = volRows.reduce((acc: number, r: any) => acc + Number(r.size_usd || 0), 0);

  for (const t of trades) {
    assert.ok(t.symbol && t.symbol !== "PERP", `Trade ${t.tx_signature} has resolved symbol (${t.symbol})`);
    assert.ok(Number(t.price_usd) > 0 && Number(t.price_usd) < 1_000_000, `Trade ${t.tx_signature} has realistic price_usd (${t.price_usd})`);
    assert.ok(Number(t.size_usd) >= 0 && Number(t.size_usd) < 10_000_000, `Trade ${t.tx_signature} has realistic size_usd (${t.size_usd})`);
  }

  console.log(
    `[OK] Supabase perp_trade_history: recent=${trades.length}, 24h_total_vol=$${totalVol24h.toFixed(
      2
    )}, 24h_SOL_vol=$${solVol24h.toFixed(2)}`
  );
  console.log(
    `[OK] Supabase perp_funding_history: recent=${(fundingRes.data || []).length} | get_leaderboard rows=${
      (lbRes.data || []).length
    }`
  );
  if (trades.length > 0) {
    const latest = trades[0];
    console.log(
      `     Latest trade: ${latest.symbol} ${latest.direction} $${Number(latest.size_usd).toFixed(2)} @ $${Number(
        latest.price_usd
      ).toFixed(2)} (${latest.tx_signature.slice(0, 10)}...)`
    );
  }

  console.log("\n=== ALL E2E REAL-DATA VALIDATIONS PASSED ===");
}

main().catch((err) => {
  console.error("[E2E FAIL]", err);
  process.exit(1);
});

/**
 * Off-chain Perps Indexer Worker for `trea_perps` -> Supabase (`perp_trade_history` & `perp_funding_history`).
 *
 * Polls `getSignaturesForAddress(TREA_PERPS_PROGRAM_ID)` every `INDEXER_POLL_MS` (default 25s),
 * decodes `open_position`, `fill_limit_intent`, `close_position`, and `liquidate_position`
 * instructions, and idempotently upserts rows into the dedicated Indexer Supabase project.
 *
 * Run standalone:
 *   npx tsx scripts/perps-indexer.ts --once
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  buildHeliusRpcUrls,
  TREA_PERPS_PROGRAM_ID as DEFAULT_TREA_PERPS_PROGRAM_ID,
} from "../web/src/config";
import { envNum, envStr, loadRootEnv } from "./env";

loadRootEnv();

function loadWebEnvFallback(): void {
  const webEnv = path.resolve(__dirname, "../web/.env");
  if (!fs.existsSync(webEnv)) return;
  for (const line of fs.readFileSync(webEnv, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
    }
  }
}
loadWebEnvFallback();

const TREA_PERPS_PROGRAM_ID = new PublicKey(DEFAULT_TREA_PERPS_PROGRAM_ID);
const POLL_MS = envNum("INDEXER_POLL_MS", 25_000);
const RUN_ONCE = process.argv.includes("--once");

const DISC_OPEN = crypto.createHash("sha256").update("global:open_position").digest().subarray(0, 8);
const DISC_FILL = crypto.createHash("sha256").update("global:fill_limit_intent").digest().subarray(0, 8);
const DISC_CLOSE = crypto.createHash("sha256").update("global:close_position").digest().subarray(0, 8);
const DISC_LIQUIDATE = crypto.createHash("sha256").update("global:liquidate_position").digest().subarray(0, 8);
const PERP_MARKET_DISC = crypto.createHash("sha256").update("account:PerpMarket").digest().subarray(0, 8);
const PERP_POS_DISC = crypto.createHash("sha256").update("account:PerpPosition").digest().subarray(0, 8);

const seenSigs = new Set<string>();
const marketCache = new Map<string, { symbol: string; feeBps: number }>();

const KNOWN_PERP_ASSETS: Array<[string, string]> = [
  ["solana", "SOL"],
  ["bitcoin", "BTC"],
  ["ethereum", "ETH"],
  ["ripple", "XRP"],
  ["binancecoin", "BNB"],
  ["dogecoin", "DOGE"],
  ["cardano", "ADA"],
  ["tron", "TRX"],
  ["avalanche-2", "AVAX"],
  ["chainlink", "LINK"],
  ["sui", "SUI"],
  ["hyperliquid", "HYPE"],
  ["nvidia-xstock", "NVDA"],
  ["tesla-xstock", "TSLA"],
  ["apple-xstock", "AAPL"],
  ["alphabet-xstock", "GOOG"],
  ["microsoft-xstock", "MSFT"],
  ["amazon-xstock", "AMZN"],
  ["meta-xstock", "META"],
  ["coinbase-xstock", "COIN"],
  ["microstrategy-xstock", "MSTR"],
  ["sp500-xstock", "SPY"],
];

const FEED_HEX_TO_SYMBOL = new Map<string, string>(
  KNOWN_PERP_ASSETS.map(([cgId, symbol]) => [
    crypto.createHash("sha256").update(cgId).digest("hex"),
    symbol,
  ])
);

async function loadMarkets(conn: Connection): Promise<void> {
  const accs = await conn.getProgramAccounts(TREA_PERPS_PROGRAM_ID, {
    commitment: "confirmed",
    filters: [{ memcmp: { offset: 0, bytes: PERP_MARKET_DISC.toString("base64"), encoding: "base64" } }],
  });
  for (const acc of accs) {
    const d = Buffer.from(acc.account.data);
    // PerpMarket::LEN = 105: 8 disc + 32 cg_feed_id + 32 collateral_mint + 1 max_lev + 2 maint + 2 fee_bps + ...
    if (d.length < 105) continue;
    const feedHex = d.subarray(8, 40).toString("hex");
    const symbol = FEED_HEX_TO_SYMBOL.get(feedHex) ?? "PERP";
    const feeBps = d.readUInt16LE(75);
    marketCache.set(acc.pubkey.toBase58(), { symbol, feeBps });
  }
}

async function decodePositionSnapshot(
  conn: Connection,
  posPubkey: PublicKey
): Promise<{
  owner: string;
  isLong: boolean;
  collateralUsdc: number;
  sizeUsd: number;
  entryPriceUsd: number;
} | null> {
  const info = await conn.getAccountInfo(posPubkey, "confirmed").catch(() => null);
  // PerpPosition::LEN = 163
  if (!info || info.data.length < 163) return null;
  const d = Buffer.from(info.data);
  if (!d.subarray(0, 8).equals(PERP_POS_DISC)) return null;
  const owner = new PublicKey(d.subarray(8, 40)).toBase58();
  const isLong = d[112] === 1;
  const collateralUsdc = Number(d.readBigUInt64LE(113)) / 1e6;
  const sizeUsd = Number(d.readBigUInt64LE(121)) / 1e6;
  const entryPriceUsd = Number(d.readBigInt64LE(129)) / 1e8;
  return { owner, isLong, collateralUsdc, sizeUsd, entryPriceUsd };
}

function getSupabaseAdminHeaders(): { url: string; headers: Record<string, string> } | null {
  const url = (process.env.VITE_INDEXER_SUPABASE_URL || process.env.INDEXER_SUPABASE_URL || "").replace(/\/+$/, "");
  const key = (
    process.env.INDEXER_SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_INDEXER_SUPABASE_ANON_KEY ||
    ""
  ).trim();
  if (!url || !key) return null;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: key,
    Prefer: "resolution=merge-duplicates,return=minimal",
  };
  // Legacy JWT keys (eyJ...) require Authorization: Bearer; new sb_secret_ keys use apikey only.
  if (key.startsWith("eyJ")) {
    headers.Authorization = `Bearer ${key}`;
  }
  return { url, headers };
}

async function upsertTradeRows(rows: Array<Record<string, any>>): Promise<boolean> {
  if (rows.length === 0) return true;
  const cfg = getSupabaseAdminHeaders();
  if (!cfg) return false;
  const res = await fetch(`${cfg.url}/rest/v1/perp_trade_history?on_conflict=tx_signature`, {
    method: "POST",
    headers: cfg.headers,
    body: JSON.stringify(rows),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    console.error(`[indexer] Supabase upsert failed (${res.status}): ${txt.slice(0, 180)}`);
    return false;
  }
  return true;
}

function findTraderUsdcDelta(tx: any, traderOwner: string): number {
  const pre = tx?.meta?.preTokenBalances ?? [];
  const post = tx?.meta?.postTokenBalances ?? [];
  const sumForOwner = (list: any[]) =>
    list
      .filter((b) => b?.owner === traderOwner)
      .reduce((acc, b) => acc + Number(b?.uiTokenAmount?.uiAmountString || 0), 0);
  return sumForOwner(post) - sumForOwner(pre);
}

async function runTick(conn: Connection): Promise<void> {
  if (marketCache.size === 0) {
    await loadMarkets(conn);
  }

  const sigs = await conn.getSignaturesForAddress(
    TREA_PERPS_PROGRAM_ID,
    { limit: 25 },
    "confirmed"
  );

  const pending = sigs.filter((s) => !s.err && !seenSigs.has(s.signature));
  if (pending.length === 0) {
    console.log(`[indexer] Tick complete: 0 new txs (cached=${seenSigs.size})`);
    return;
  }

  const rowsToUpsert: Array<Record<string, any>> = [];

  for (const sigInfo of pending.reverse()) {
    seenSigs.add(sigInfo.signature);
    const tx = await conn
      .getTransaction(sigInfo.signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      })
      .catch(() => null);
    if (!tx || !tx.transaction) continue;

    const msg = tx.transaction.message;
    const keys = msg.getAccountKeys({
      accountKeysFromLookups: tx.meta?.loadedAddresses,
    });
    const compiled = msg.compiledInstructions;

    for (const ix of compiled) {
      const progId = keys.get(ix.programIdIndex);
      if (!progId || !progId.equals(TREA_PERPS_PROGRAM_ID)) continue;
      const data = Buffer.from(ix.data);
      if (data.length < 8) continue;
      const disc = data.subarray(0, 8);
      const acct = (idx: number) => keys.get(ix.accountKeyIndexes[idx]);

      const blockTimeIso = sigInfo.blockTime
        ? new Date(sigInfo.blockTime * 1000).toISOString()
        : new Date().toISOString();

      if ((disc.equals(DISC_OPEN) || disc.equals(DISC_FILL)) && data.length >= 33) {
        const isFill = disc.equals(DISC_FILL);
        const traderPk = acct(isFill ? 1 : 0);
        const marketPk = acct(isFill ? 3 : 2);
        const posPk = acct(isFill ? 4 : 3);
        const poolPk = acct(isFill ? 6 : 5);
        if (!traderPk || !marketPk || !posPk || !poolPk) continue;

        const isLong = data[16] === 1;
        const collateralUsd = Number(data.readBigUInt64LE(17)) / 1e6;
        const sizeUsd = Number(data.readBigUInt64LE(25)) / 1e6;
        const mktInfo = marketCache.get(marketPk.toBase58()) ?? { symbol: "PERP", feeBps: 10 };
        const snap = await decodePositionSnapshot(conn, posPk);
        const priceUsd = snap?.entryPriceUsd ?? 0;
        const feeUsd = sizeUsd * (mktInfo.feeBps / 10_000);

        rowsToUpsert.push({
          tx_signature: sigInfo.signature,
          slot: sigInfo.slot,
          block_time: blockTimeIso,
          pool_address: poolPk.toBase58(),
          market_address: marketPk.toBase58(),
          symbol: mktInfo.symbol,
          trader_address: traderPk.toBase58(),
          direction: isLong ? "Open Long" : "Open Short",
          price_usd: priceUsd,
          size_usd: sizeUsd,
          collateral_usd: collateralUsd,
          fee_usd: feeUsd,
          closed_pnl_usd: 0,
        });
      } else if (disc.equals(DISC_CLOSE) || disc.equals(DISC_LIQUIDATE)) {
        const isLiq = disc.equals(DISC_LIQUIDATE);
        const marketPk = acct(1);
        const posPk = acct(2);
        const poolPk = acct(4);
        if (!marketPk || !posPk || !poolPk) continue;

        const snap = await decodePositionSnapshot(conn, posPk);
        const traderAddr = snap?.owner ?? acct(0)?.toBase58() ?? "";
        if (!traderAddr) continue;
        const mktInfo = marketCache.get(marketPk.toBase58()) ?? { symbol: "PERP", feeBps: 10 };
        const sizeUsd = snap?.sizeUsd ?? 0;
        const collateralUsd = snap?.collateralUsdc ?? 0;
        const feeUsd = sizeUsd * (mktInfo.feeBps / 10_000);
        const usdcReturned = findTraderUsdcDelta(tx, traderAddr);
        const closedPnlUsd = isLiq ? -collateralUsd : usdcReturned - collateralUsd;
        const direction = isLiq
          ? "Liquidate"
          : snap?.isLong === false
          ? "Close Short"
          : "Close Long";

        rowsToUpsert.push({
          tx_signature: sigInfo.signature,
          slot: sigInfo.slot,
          block_time: blockTimeIso,
          pool_address: poolPk.toBase58(),
          market_address: marketPk.toBase58(),
          symbol: mktInfo.symbol,
          trader_address: traderAddr,
          direction,
          price_usd: snap?.entryPriceUsd ?? 0,
          size_usd: sizeUsd,
          collateral_usd: collateralUsd,
          fee_usd: feeUsd,
          closed_pnl_usd: closedPnlUsd,
        });
      }
    }
  }

  if (rowsToUpsert.length > 0) {
    const ok = await upsertTradeRows(rowsToUpsert);
    console.log(
      `[indexer] Indexed ${rowsToUpsert.length} perp trade(s) -> Supabase (${ok ? "ok" : "skipped/err"})`
    );
  } else {
    console.log(`[indexer] Tick complete: scanned ${pending.length} tx(s), 0 trade instructions`);
  }
}

async function main() {
  const helius = buildHeliusRpcUrls(process.env.HELIUS_URL || "devnet.helius-rpc.com", process.env.HELIUS_API_KEY);
  const rpcUrl = envStr(["SOLANA_RPC_URL"], process.env.HELIUS_API_KEY ? helius.rpcUrl : "https://api.devnet.solana.com");
  const conn = new Connection(rpcUrl, "confirmed");
  const hasSupa = Boolean(getSupabaseAdminHeaders());

  console.log(
    `[indexer] Watching ${TREA_PERPS_PROGRAM_ID.toBase58()} on ${rpcUrl.replace(/\?api-key=[^&\s]+/gi, "?api-key=***")} | supabase=${hasSupa ? "ready" : "missing env"}`
  );

  do {
    try {
      await runTick(conn);
    } catch (err) {
      console.error("[indexer] Tick error:", err instanceof Error ? err.message : err);
    }
    if (!RUN_ONCE) {
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } while (!RUN_ONCE);
}

main().catch((err) => {
  console.error("[indexer] Fatal:", err);
  process.exit(1);
});

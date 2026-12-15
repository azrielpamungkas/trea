/**
 * Populate curated TreaOracle prediction markets on Devnet:
 *   - Top 10 Crypto (excluding stablecoins & wrapped duplicates) from CoinGecko
 *   - Top 10 Stocks (xstocks-ecosystem) from CoinGecko
 *
 * Uses `TREA_TEST_USDC_MINT` as collateral so users can trade with tUSDC from the Portfolio Faucet.
 * Skips any feed that already has an active (unresolved, unexpired) market unless `--force` is passed.
 *
 * Usage:
 *   pnpm populate:markets
 *   pnpm populate:markets -- --dry-run
 *   pnpm populate:markets -- --crypto-limit 10 --stock-limit 10 --crypto-duration 3600 --stock-duration 86400
 */
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import {
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  deriveMarketPda,
  deriveMarketVault,
  deriveMetadataPda,
  deriveNoMint,
  deriveYesMint,
  METAPLEX_PROGRAM_ID,
  PmAmmClient,
  randomU48,
} from "@pm-amm/sdk";
import { i80f48ToNumber } from "@pm-amm/sdk/math";
import {
  buildHeliusRpcUrls,
  PERP_PM_RESOLVER_PROGRAM_ID,
  PM_AMM_PROGRAM_ID as DEFAULT_PM_AMM_PROGRAM_ID,
  TREA_ORACLE_PROGRAM_ID as DEFAULT_TREA_ORACLE_PROGRAM_ID,
  TREA_TEST_USDC_MINT,
} from "../web/src/config";
import { cgFeedIdFromCgId } from "../web/src/lib/trea-oracle";
import { loadRootEnv } from "./env";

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

const TREA_ORACLE_PROGRAM_ID = new PublicKey(DEFAULT_TREA_ORACLE_PROGRAM_ID);
const TREA_HEDGE_PROGRAM_ID = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
const PM_AMM_PROGRAM_ID = new PublicKey(DEFAULT_PM_AMM_PROGRAM_ID);

const MARKET_RULE_SEED = Buffer.from("market_rule");
const AUTHORITY_SEED = Buffer.from("authority");
const TREA_ORACLE_CONFIG_SEED = Buffer.from("trea_oracle_config");
const RULE_KIND_TREA_ORACLE = 3;

const EXCLUDED_CRYPTO_SYMBOLS = new Set([
  "USDT",
  "USDC",
  "DAI",
  "FDUSD",
  "TUSD",
  "BUSD",
  "USDS",
  "USDE",
  "PYUSD",
  "BSC-USD",
  "WBTC",
  "WETH",
  "STETH",
  "WSTETH",
  "WEETH",
  "CBBTC",
  "RETH",
  "USDD",
  "USD1",
  "SUSDS",
  "FIGR_HELOC",
]);

interface MarketCandidate {
  category: "CRYPTO" | "STOCK" | "EVENT";
  symbol: string;
  cgId: string;
  priceUsd: number;
  title?: string;
}

const EVENT_MARKET_CANDIDATES: MarketCandidate[] = [
  { category: "EVENT", symbol: "SOL", cgId: "event:rank:solana:<=5", priceUsd: 1, title: "SOL stays in CoinGecko Top 5 Rank?" },
  { category: "EVENT", symbol: "XRP", cgId: "event:rank:ripple:<=3", priceUsd: 1, title: "XRP holds CoinGecko Top 3 Rank?" },
  { category: "EVENT", symbol: "HYPE", cgId: "event:rank:hyperliquid:<=10", priceUsd: 1, title: "HYPE breaks into Top 10 Rank?" },
  { category: "EVENT", symbol: "DOGE", cgId: "event:rank:dogecoin:<=10", priceUsd: 1, title: "DOGE stays in Top 10 Market Cap?" },
  { category: "EVENT", symbol: "BTC", cgId: "event:btcdom:>=55", priceUsd: 1, title: "BTC Dominance >= 55% at expiry?" },
  { category: "EVENT", symbol: "ETH", cgId: "event:ethdom:>=12", priceUsd: 1, title: "ETH Dominance >= 12% at expiry?" },
  { category: "EVENT", symbol: "EVENT", cgId: "event:mcap:>=3000", priceUsd: 1, title: "Global Crypto MCap >= $3.0T?" },
  { category: "EVENT", symbol: "SOL", cgId: "event:trend:solana", priceUsd: 1, title: "SOL in CoinGecko Top 7 Trending?" },
  { category: "EVENT", symbol: "HYPE", cgId: "event:trend:hyperliquid", priceUsd: 1, title: "HYPE in CoinGecko Top 7 Trending?" },
  { category: "EVENT", symbol: "SOL", cgId: "event:vol:solana:>=2000", priceUsd: 1, title: "SOL 24h Volume >= $2.0B?" },
];

const FALLBACK_CRYPTO: MarketCandidate[] = [
  { category: "CRYPTO", symbol: "BTC", cgId: "bitcoin", priceUsd: 95000 },
  { category: "CRYPTO", symbol: "ETH", cgId: "ethereum", priceUsd: 3400 },
  { category: "CRYPTO", symbol: "XRP", cgId: "ripple", priceUsd: 2.3 },
  { category: "CRYPTO", symbol: "SOL", cgId: "solana", priceUsd: 150 },
  { category: "CRYPTO", symbol: "BNB", cgId: "binancecoin", priceUsd: 650 },
  { category: "CRYPTO", symbol: "DOGE", cgId: "dogecoin", priceUsd: 0.32 },
  { category: "CRYPTO", symbol: "ADA", cgId: "cardano", priceUsd: 0.9 },
  { category: "CRYPTO", symbol: "TRX", cgId: "tron", priceUsd: 0.25 },
  { category: "CRYPTO", symbol: "AVAX", cgId: "avalanche-2", priceUsd: 35 },
  { category: "CRYPTO", symbol: "LINK", cgId: "chainlink", priceUsd: 22 },
];

const FALLBACK_STOCKS: MarketCandidate[] = [
  { category: "STOCK", symbol: "NVDA", cgId: "nvidia-xstock", priceUsd: 135 },
  { category: "STOCK", symbol: "AAPL", cgId: "apple-xstock", priceUsd: 240 },
  { category: "STOCK", symbol: "GOOG", cgId: "alphabet-xstock", priceUsd: 270 },
  { category: "STOCK", symbol: "MSFT", cgId: "microsoft-xstock", priceUsd: 430 },
  { category: "STOCK", symbol: "AMZN", cgId: "amazon-xstock", priceUsd: 220 },
  { category: "STOCK", symbol: "META", cgId: "meta-xstock", priceUsd: 610 },
  { category: "STOCK", symbol: "TSLA", cgId: "tesla-xstock", priceUsd: 350 },
  { category: "STOCK", symbol: "SPY", cgId: "sp500-xstock", priceUsd: 600 },
  { category: "STOCK", symbol: "COIN", cgId: "coinbase-xstock", priceUsd: 290 },
  { category: "STOCK", symbol: "MSTR", cgId: "microstrategy-xstock", priceUsd: 360 },
];

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function argNum(flag: string, fallback: number): number {
  const raw = argValue(flag);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function loadKeypair(filePath: string): Keypair {
  const resolved = filePath.startsWith("~/") ? path.join(os.homedir(), filePath.slice(2)) : filePath;
  const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function anchorDisc(name: string): Buffer {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function deriveTreaOracleConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync([TREA_ORACLE_CONFIG_SEED], TREA_ORACLE_PROGRAM_ID)[0];
}

function deriveMarketRulePda(marketPda: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([MARKET_RULE_SEED, marketPda.toBuffer()], TREA_HEDGE_PROGRAM_ID)[0];
}

function deriveResolverAuthorityPda(marketPda: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([AUTHORITY_SEED, marketPda.toBuffer()], TREA_HEDGE_PROGRAM_ID)[0];
}

async function getChainUnixSec(conn: Connection): Promise<number> {
  const clockInfo = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (clockInfo && clockInfo.data.length >= 40) {
    return Number(clockInfo.data.readBigInt64LE(32));
  }
  return Math.floor(Date.now() / 1000);
}

async function fetchCgProxy(cgPath: string, params: Record<string, string>): Promise<any | null> {
  const supaUrl = (process.env.VITE_SUPABASE_URL || "").replace(/\/+$/, "");
  const supaKey = process.env.VITE_SUPABASE_ANON_KEY || "";
  if (!supaUrl) return null;
  try {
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
    if (!res.ok) return null;
    const payload = (await res.json()) as { data?: any };
    return payload?.data ?? null;
  } catch {
    return null;
  }
}

function normalizeStockSymbol(rawSymbol: string, cgId: string): string {
  let sym = rawSymbol.trim().toUpperCase();
  if (cgId.endsWith("-xstock") && sym.endsWith("X") && sym.length > 2) {
    sym = sym.slice(0, -1);
  }
  if (sym === "GOOGL") return "GOOG";
  if (sym === "SP500" || sym === "SPX") return "SPY";
  return sym;
}

async function fetchTopCandidates(
  cryptoLimit: number,
  stockLimit: number,
  eventLimit: number
): Promise<MarketCandidate[]> {
  const [cryptoRows, stockRows] = await Promise.all([
    cryptoLimit > 0
      ? fetchCgProxy("/coins/markets", {
          vs_currency: "usd",
          order: "market_cap_desc",
          per_page: "50",
          page: "1",
          sparkline: "false",
        })
      : Promise.resolve(null),
    stockLimit > 0
      ? fetchCgProxy("/coins/markets", {
          vs_currency: "usd",
          category: "xstocks-ecosystem",
          order: "market_cap_desc",
          per_page: "50",
          page: "1",
          sparkline: "false",
        })
      : Promise.resolve(null),
  ]);

  const cryptos: MarketCandidate[] = [];
  const seenCrypto = new Set<string>();
  if (cryptoLimit > 0 && Array.isArray(cryptoRows)) {
    for (const row of cryptoRows) {
      if (cryptos.length >= cryptoLimit) break;
      const cgId = String(row?.id || "").trim().toLowerCase();
      const sym = String(row?.symbol || "").trim().toUpperCase();
      const px = Number(row?.current_price);
      if (!cgId || !sym || !Number.isFinite(px) || px <= 0) continue;
      if (EXCLUDED_CRYPTO_SYMBOLS.has(sym) || seenCrypto.has(sym)) continue;
      seenCrypto.add(sym);
      cryptos.push({ category: "CRYPTO", symbol: sym, cgId, priceUsd: px });
    }
  }

  const stocks: MarketCandidate[] = [];
  const seenStock = new Set<string>();
  if (stockLimit > 0 && Array.isArray(stockRows)) {
    for (const row of stockRows) {
      if (stocks.length >= stockLimit) break;
      const cgId = String(row?.id || "").trim().toLowerCase();
      const rawSym = String(row?.symbol || "").trim().toUpperCase();
      const sym = normalizeStockSymbol(rawSym, cgId);
      const px = Number(row?.current_price);
      if (!cgId || !sym || !Number.isFinite(px) || px <= 0) continue;
      if (seenStock.has(sym)) continue;
      seenStock.add(sym);
      stocks.push({ category: "STOCK", symbol: sym, cgId, priceUsd: px });
    }
  }

  const finalCrypto = cryptoLimit > 0 ? (cryptos.length > 0 ? cryptos : FALLBACK_CRYPTO.slice(0, cryptoLimit)) : [];
  const finalStocks = stockLimit > 0 ? (stocks.length > 0 ? stocks : FALLBACK_STOCKS.slice(0, stockLimit)) : [];
  const finalEvents = eventLimit > 0 ? EVENT_MARKET_CANDIDATES.slice(0, eventLimit) : [];
  return [...finalCrypto, ...finalStocks, ...finalEvents];
}

function formatTargetUsd(priceUsd: number): { targetUsd: number; formatted: string } {
  if (priceUsd >= 1000) {
    const rounded = Math.round(priceUsd);
    return { targetUsd: rounded, formatted: `$${rounded.toLocaleString("en-US")}` };
  }
  if (priceUsd >= 10) {
    const rounded = Math.round(priceUsd * 100) / 100;
    return { targetUsd: rounded, formatted: `$${rounded.toFixed(2)}` };
  }
  const rounded = Math.round(priceUsd * 10000) / 10000;
  return { targetUsd: rounded, formatted: `$${rounded}` };
}

function formatDurationLabel(durationSec: number): string {
  if (durationSec < 3600) return `${Math.max(1, Math.round(durationSec / 60))}-min`;
  if (durationSec < 86400) return `${Math.max(1, Math.round(durationSec / 3600))}-hr`;
  return `${Math.max(1, Math.round(durationSec / 86400))}-day`;
}

function truncateUtf8(str: string, maxBytes: number): string {
  let out = str;
  while (Buffer.byteLength(out, "utf8") > maxBytes && out.length > 0) {
    out = out.slice(0, -1);
  }
  return out;
}

async function ensureTreaOracleConfig(conn: Connection, signerKp: Keypair): Promise<void> {
  const configPda = deriveTreaOracleConfigPda();
  const existing = await conn.getAccountInfo(configPda, "confirmed");
  if (existing) return;

  const data = Buffer.alloc(8 + 32 + 32 + 2);
  let o = 0;
  anchorDisc("init_config").copy(data, o); o += 8;
  signerKp.publicKey.toBuffer().copy(data, o); o += 32;
  signerKp.publicKey.toBuffer().copy(data, o); o += 32;
  data.writeUInt16LE(200, o);

  const ix = new TransactionInstruction({
    programId: TREA_ORACLE_PROGRAM_ID,
    keys: [
      { pubkey: signerKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [signerKp], {
    commitment: "confirmed",
  });
  console.log(`[populate] initialized TreaOracleConfig: ${sig}`);
}

async function fetchActiveFeedMarkets(conn: Connection, nowSec: number): Promise<Map<string, PublicKey>> {
  const accounts = await conn.getProgramAccounts(TREA_HEDGE_PROGRAM_ID, {
    commitment: "confirmed",
    filters: [{ dataSize: 382 }],
  });
  const active = new Map<string, PublicKey>();
  for (const acc of accounts) {
    const data = acc.account.data;
    if (data.length < 148) continue;
    const ruleKind = data[146];
    const resolved = data[126] === 1;
    const expiry = Number(data.readBigInt64LE(118));
    if (ruleKind === RULE_KIND_TREA_ORACLE && !resolved && expiry > nowSec) {
      const marketPda = new PublicKey(data.subarray(8, 40));
      active.set(data.subarray(72, 104).toString("hex"), marketPda);
    }
  }
  return active;
}

async function createTreaOracleMarket(params: {
  conn: Connection;
  payerKp: Keypair;
  collateralMint: PublicKey;
  cgId: string;
  title: string;
  targetUsd: number;
  expirySec: number;
}): Promise<{ marketPda: PublicKey; sig: string }> {
  const marketId = randomU48();
  const marketPda = deriveMarketPda(PM_AMM_PROGRAM_ID, marketId);
  const yesMint = deriveYesMint(PM_AMM_PROGRAM_ID, marketPda);
  const noMint = deriveNoMint(PM_AMM_PROGRAM_ID, marketPda);
  const vault = deriveMarketVault(PM_AMM_PROGRAM_ID, marketPda);
  const yesMetadata = deriveMetadataPda(yesMint);
  const noMetadata = deriveMetadataPda(noMint);
  const marketRulePda = deriveMarketRulePda(marketPda);
  const resolverAuthorityPda = deriveResolverAuthorityPda(marketPda);
  const feedId = Buffer.from(await cgFeedIdFromCgId(params.cgId));

  const safeTitle = truncateUtf8(params.title, 64);
  const nameBytes = Buffer.from(safeTitle, "utf8");
  const cgIdBuf = Buffer.alloc(32);
  Buffer.from(params.cgId.trim().toLowerCase(), "utf8").copy(cgIdBuf, 0, 0, 32);
  const data = Buffer.alloc(8 + 8 + 8 + 4 + nameBytes.length + 2 + 32 + 8 + 1 + 8 + 32);
  let o = 0;
  anchorDisc("create_trea_oracle_market").copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(marketId), o); o += 8;
  data.writeBigInt64LE(BigInt(params.expirySec), o); o += 8;
  data.writeUInt32LE(nameBytes.length, o); o += 4;
  nameBytes.copy(data, o); o += nameBytes.length;
  data.writeUInt16LE(5000, o); o += 2;
  feedId.copy(data, o); o += 32;
  data.writeBigInt64LE(BigInt(Math.round(params.targetUsd * 1e8)), o); o += 8;
  data[o++] = 1; // isGreaterOrEqual
  data.writeBigUInt64LE(50_000_000n, o); o += 8;
  cgIdBuf.copy(data, o);

  const ix = new TransactionInstruction({
    programId: TREA_HEDGE_PROGRAM_ID,
    keys: [
      { pubkey: params.payerKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthorityPda, isSigner: false, isWritable: true },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: params.collateralMint, isSigner: false, isWritable: false },
      { pubkey: yesMint, isSigner: false, isWritable: true },
      { pubkey: noMint, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: yesMetadata, isSigner: false, isWritable: true },
      { pubkey: noMetadata, isSigner: false, isWritable: true },
      { pubkey: PM_AMM_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: METAPLEX_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });

  const sig = await sendAndConfirmTransaction(connWrap(params.conn), new Transaction().add(ix), [params.payerKp], {
    commitment: "confirmed",
  });
  return { marketPda, sig };
}

function connWrap(conn: Connection): Connection {
  return conn;
}

async function seedLiquidityIfEmpty(
  pmClient: PmAmmClient,
  marketPda: PublicKey,
  seedUsdc: number,
  label: string
): Promise<boolean> {
  if (seedUsdc <= 0) return false;
  try {
    const mkt = await pmClient.accounts.market.fetch(marketPda);
    const lZero = i80f48ToNumber(mkt.lZero);
    if (lZero > 0) return false;
    await pmClient.send.depositLiquidity(marketPda, seedUsdc);
    console.log(`[populate] SEEDED ${label}: +${seedUsdc} tUSDC -> ${marketPda.toBase58()}`);
    return true;
  } catch (err) {
    console.error(`[populate] SEED FAILED ${label}:`, err instanceof Error ? err.message : err);
    return false;
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");
  const cryptoLimit = argNum("--crypto-limit", 10);
  const stockLimit = argNum("--stock-limit", 10);
  const eventLimit = argNum("--event-limit", 10);
  const cryptoDurationSec = Math.max(305, argNum("--crypto-duration", 3600));
  const stockDurationSec = Math.max(305, argNum("--stock-duration", 86400));
  const eventDurationSec = Math.max(305, argNum("--event-duration", 86400));
  const seedRaw = argValue("--seed-usdc");
  const seedUsdc = seedRaw !== undefined ? Math.max(0, Number(seedRaw) || 0) : 200;

  const helius = buildHeliusRpcUrls(process.env.HELIUS_URL || "devnet.helius-rpc.com", process.env.HELIUS_API_KEY);
  const rpcUrl = argValue("--rpc") || process.env.SOLANA_RPC_URL || (process.env.HELIUS_API_KEY ? helius.rpcUrl : "https://api.devnet.solana.com");
  const keypairPath = argValue("--keypair") || process.env.KEEPER_KEYPAIR_PATH || "~/.config/solana/id.json";
  const collateralMint = new PublicKey(argValue("--mint") || TREA_TEST_USDC_MINT);

  const conn = new Connection(rpcUrl, "confirmed");
  const payerKp = loadKeypair(keypairPath);
  const provider = new AnchorProvider(conn, new Wallet(payerKp), { commitment: "confirmed" });
  const pmClient = PmAmmClient.fromProvider(provider, PM_AMM_PROGRAM_ID, collateralMint, {
    commitment: "confirmed",
  });

  console.log(`[populate] RPC=${rpcUrl.replace(/\?api-key=[^&\s]+/gi, "?api-key=***")}`);
  console.log(
    `[populate] Payer=${payerKp.publicKey.toBase58()} | Collateral=${collateralMint.toBase58()} | seedUsdc=${seedUsdc} | dryRun=${dryRun}`
  );

  const candidates = await fetchTopCandidates(cryptoLimit, stockLimit, eventLimit);
  const nowSec = await getChainUnixSec(conn);
  const startMs = Date.now();
  const activeFeeds = force ? new Map<string, PublicKey>() : await fetchActiveFeedMarkets(conn, nowSec);

  if (!dryRun) {
    await ensureTreaOracleConfig(conn, payerKp);
  }

  let createdCount = 0;
  let seededCount = 0;
  let skippedCount = 0;

  for (const item of candidates) {
    const feedHex = Buffer.from(await cgFeedIdFromCgId(item.cgId)).toString("hex");
    const existingMarket = activeFeeds.get(feedHex);
    if (existingMarket) {
      if (!dryRun && (await seedLiquidityIfEmpty(pmClient, existingMarket, seedUsdc, `${item.category} ${item.symbol}`))) {
        seededCount++;
      } else {
        console.log(`[populate] SKIP ${item.category} ${item.symbol} (${item.cgId}) - active market already exists`);
        skippedCount++;
      }
      continue;
    }

    const durationSec =
      item.category === "CRYPTO"
        ? cryptoDurationSec
        : item.category === "STOCK"
        ? stockDurationSec
        : eventDurationSec;
    const elapsedSec = Math.floor((Date.now() - startMs) / 1000);
    // Add 15s buffer so sequential market creation does not trip pm_amm's 300s minimum duration check
    const expirySec = nowSec + elapsedSec + durationSec + 15;
    const { targetUsd, formatted } = formatTargetUsd(item.priceUsd);
    const title = truncateUtf8(
      item.title ?? `${item.symbol} ${formatDurationLabel(durationSec)} up/down · ${formatted} target`,
      64
    );

    if (dryRun) {
      console.log(`[populate] DRY-RUN ${item.category} | ${title} | cgId=${item.cgId} | expiry=${expirySec}`);
      createdCount++;
      continue;
    }

    try {
      const res = await createTreaOracleMarket({
        conn,
        payerKp,
        collateralMint,
        cgId: item.cgId,
        title,
        targetUsd,
        expirySec,
      });
      console.log(`[populate] CREATED ${item.category} ${item.symbol}: "${title}" -> ${res.marketPda.toBase58()} (${res.sig})`);
      createdCount++;
      if (await seedLiquidityIfEmpty(pmClient, res.marketPda, seedUsdc, `${item.category} ${item.symbol}`)) {
        seededCount++;
      }
    } catch (err) {
      console.error(`[populate] FAILED ${item.category} ${item.symbol}:`, err instanceof Error ? err.message : err);
    }
  }

  console.log(`[populate] Done. created=${createdCount}, seeded=${seededCount}, skipped=${skippedCount}, total=${candidates.length}`);
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error("[populate] Fatal:", err);
    process.exit(1);
  });

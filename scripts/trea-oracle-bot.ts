import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import {
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { createMint, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  deriveMarketPda,
  deriveMarketVault,
  deriveMetadataPda,
  deriveNoMint,
  deriveYesMint,
  METAPLEX_PROGRAM_ID,
  randomU48,
} from "@pm-amm/sdk";
import {
  PERP_PM_RESOLVER_PROGRAM_ID,
  PM_AMM_PROGRAM_ID as DEFAULT_PM_AMM_PROGRAM_ID,
  TREA_ORACLE_PROGRAM_ID as DEFAULT_TREA_ORACLE_PROGRAM_ID,
} from "../web/src/config";
import { cgFeedIdFromCgId } from "../web/src/lib/trea-oracle";

const DEFAULT_DEVNET_RPC = "https://api.devnet.solana.com";
const TREA_ORACLE_PROGRAM_ID = new PublicKey(DEFAULT_TREA_ORACLE_PROGRAM_ID);
const TREA_HEDGE_PROGRAM_ID = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
const PM_AMM_PROGRAM_ID = new PublicKey(DEFAULT_PM_AMM_PROGRAM_ID);

const MARKET_RULE_SEED = Buffer.from("market_rule");
const AUTHORITY_SEED = Buffer.from("authority");
const TREA_ORACLE_CONFIG_SEED = Buffer.from("trea_oracle_config");
const PRICE_FEED_SEED = Buffer.from("price_feed");
const OUTCOME_FEED_SEED = Buffer.from("outcome_feed");
const TREA_ORACLE_DOMAIN = Buffer.from("TREA_ORACLE_V1");
const TREA_OUTCOME_DOMAIN = Buffer.from("TREA_OUTCOME_V1");
const RULE_KIND_TREA_ORACLE = 3;

const skippedUnknownRules = new Set<string>();

let dynamicFeedCache: {
  ts: number;
  byFeedHex: Map<string, { symbol: string; cgId: string; fallbackUsd: number }>;
} | null = null;

async function getDynamicFeedIndex(): Promise<Map<string, { symbol: string; cgId: string; fallbackUsd: number }>> {
  if (dynamicFeedCache && Date.now() - dynamicFeedCache.ts < 300_000) {
    return dynamicFeedCache.byFeedHex;
  }
  const byFeedHex = new Map<string, { symbol: string; cgId: string; fallbackUsd: number }>();
  try {
    const [topJson, stockJson] = await Promise.all([
      fetchCgProxyFromBot("/coins/markets", {
        vs_currency: "usd",
        order: "market_cap_desc",
        per_page: "100",
        page: "1",
        sparkline: "false",
      }),
      fetchCgProxyFromBot("/coins/markets", {
        vs_currency: "usd",
        category: "xstocks-ecosystem",
        order: "market_cap_desc",
        per_page: "250",
        page: "1",
        sparkline: "false",
      }),
    ]);
    for (const row of [...(Array.isArray(stockJson) ? stockJson : []), ...(Array.isArray(topJson) ? topJson : [])]) {
      if (row?.id) {
        const cgId = String(row.id);
        const hex = Buffer.from(await cgFeedIdFromCgId(cgId)).toString("hex");
        if (!byFeedHex.has(hex)) {
          byFeedHex.set(hex, {
            symbol: String(row.symbol || cgId).toUpperCase(),
            cgId,
            fallbackUsd: Number(row.current_price) || 1,
          });
        }
      }
    }
    dynamicFeedCache = { ts: Date.now(), byFeedHex };
  } catch {
    // Keep static catalog index
  }
  return byFeedHex;
}

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function loadKeypair(filePath: string): Keypair {
  const resolved = filePath.startsWith("~/")
    ? path.join(os.homedir(), filePath.slice(2))
    : filePath;
  const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function anchorDisc(name: string): Buffer {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function computeTreaOracleMsgHash(feedId: Buffer, priceE8: bigint, publishTime: bigint): Buffer {
  const priceBuf = Buffer.alloc(8);
  priceBuf.writeBigInt64LE(priceE8, 0);
  const tsBuf = Buffer.alloc(8);
  tsBuf.writeBigInt64LE(publishTime, 0);
  return crypto.createHash("sha256").update(Buffer.concat([TREA_ORACLE_DOMAIN, feedId, priceBuf, tsBuf])).digest();
}

function computeTreaOutcomeMsgHash(
  feedId: Buffer,
  winningIndex: number,
  numOutcomes: number,
  conditionHash: Buffer,
  publishTime: bigint
): Buffer {
  const winBuf = Buffer.alloc(2);
  winBuf.writeUInt16LE(winningIndex, 0);
  const numBuf = Buffer.alloc(2);
  numBuf.writeUInt16LE(numOutcomes, 0);
  const tsBuf = Buffer.alloc(8);
  tsBuf.writeBigInt64LE(publishTime, 0);
  return crypto
    .createHash("sha256")
    .update(Buffer.concat([TREA_OUTCOME_DOMAIN, feedId, winBuf, numBuf, conditionHash, tsBuf]))
    .digest();
}

function signEd25519(msgHash: Buffer, kp: Keypair): Uint8Array {
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const seed = Buffer.from(kp.secretKey.subarray(0, 32));
  const privKey = crypto.createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
  return new Uint8Array(crypto.sign(null, msgHash, privKey));
}

function deriveTreaOracleConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync([TREA_ORACLE_CONFIG_SEED], TREA_ORACLE_PROGRAM_ID)[0];
}

function derivePriceFeedPda(feedId: Buffer): PublicKey {
  return PublicKey.findProgramAddressSync([PRICE_FEED_SEED, feedId], TREA_ORACLE_PROGRAM_ID)[0];
}

function deriveOutcomeFeedPda(feedId: Buffer): PublicKey {
  return PublicKey.findProgramAddressSync([OUTCOME_FEED_SEED, feedId], TREA_ORACLE_PROGRAM_ID)[0];
}

function deriveMarketRulePda(marketPda: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([MARKET_RULE_SEED, marketPda.toBuffer()], TREA_HEDGE_PROGRAM_ID)[0];
}

function deriveResolverAuthorityPda(marketPda: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([AUTHORITY_SEED, marketPda.toBuffer()], TREA_HEDGE_PROGRAM_ID)[0];
}

function explorerTxUrl(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

async function getChainUnixSec(conn: Connection): Promise<number> {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "processed");
  if (info?.data && info.data.length >= 40) {
    return Number(info.data.readBigInt64LE(32));
  }
  return Math.floor(Date.now() / 1000);
}

function readDotEnvVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const file of [".env", "web/.env"]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) {
        vars[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
      }
    }
  }
  return vars;
}

const DOTENV = readDotEnvVars();
const spotPriceCache = new Map<string, { price: number; ts: number }>();

async function fetchCgProxyFromBot(cgPath: string, params: Record<string, string>): Promise<any | null> {
  const supaUrl = (process.env.VITE_SUPABASE_URL || DOTENV.VITE_SUPABASE_URL || "").replace(/\/+$/, "");
  const supaKey = process.env.VITE_SUPABASE_ANON_KEY || DOTENV.VITE_SUPABASE_ANON_KEY || "";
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

async function fetchCoinGeckoUsd(cgId: string, fallbackUsd: number): Promise<number> {
  const cached = spotPriceCache.get(cgId);
  if (cached && Date.now() - cached.ts < 15_000) {
    return cached.price;
  }

  const data = await fetchCgProxyFromBot("/simple/price", {
    ids: cgId,
    vs_currencies: "usd",
  });
  const px = Number(data?.[cgId]?.usd);
  if (Number.isFinite(px) && px > 0) {
    spotPriceCache.set(cgId, { price: px, ts: Date.now() });
    return px;
  }
  if (cached && Date.now() - cached.ts < 120_000) {
    return cached.price;
  }
  return fallbackUsd;
}

async function ensureTreaOracleConfig(conn: Connection, signerKp: Keypair): Promise<PublicKey> {
  const configPda = deriveTreaOracleConfigPda();
  const data = Buffer.alloc(8 + 32 + 32 + 2);
  let o = 0;
  anchorDisc("init_config").copy(data, o); o += 8;
  signerKp.publicKey.toBuffer().copy(data, o); o += 32;
  signerKp.publicKey.toBuffer().copy(data, o); o += 32; // default reclaim_witness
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

  const tx = new Transaction().add(ix);
  const sig = await sendAndConfirmTransaction(conn, tx, [signerKp], { commitment: "confirmed" });
  console.log(`[trea-oracle-bot] TreaOracleConfig ready (${configPda.toBase58()}): ${explorerTxUrl(sig)}`);
  return configPda;
}

async function createTreaOracleDemoMarket(params: {
  conn: Connection;
  payerKp: Keypair;
  collateralMint: PublicKey;
  cgId: string;
  symbol: string;
  targetPriceUsd: number;
  expirySec: number;
  isGreaterOrEqual: boolean;
}): Promise<{ marketPda: PublicKey; marketRulePda: PublicKey; feedId: Buffer; sig: string }> {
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

  const op = params.isGreaterOrEqual ? ">=" : "<";
  const name = `${params.symbol} ${op} $${params.targetPriceUsd} (TreaOracle)`.slice(0, 64);
  const nameBytes = Buffer.from(name, "utf8");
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
  data.writeBigInt64LE(BigInt(Math.round(params.targetPriceUsd * 1e8)), o); o += 8;
  data[o++] = params.isGreaterOrEqual ? 1 : 0;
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

  const tx = new Transaction().add(ix);
  const sig = await sendAndConfirmTransaction(params.conn, tx, [params.payerKp], { commitment: "confirmed" });
  return { marketPda, marketRulePda, feedId, sig };
}

async function resolveWithTreaOracle(params: {
  conn: Connection;
  signerKp: Keypair;
  marketPda: PublicKey;
  marketRulePda: PublicKey;
  feedId: Buffer;
  priceUsd: number;
  publishTimeSec: number;
}): Promise<string> {
  const priceE8 = BigInt(Math.round(params.priceUsd * 1e8));
  const publishTime = BigInt(params.publishTimeSec);
  const msgHash = computeTreaOracleMsgHash(params.feedId, priceE8, publishTime);
  const signature = signEd25519(msgHash, params.signerKp);
  const priceFeedPda = derivePriceFeedPda(params.feedId);

  const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
    publicKey: params.signerKp.publicKey.toBytes(),
    message: msgHash,
    signature,
  });

  const postData = Buffer.alloc(8 + 32 + 8 + 8 + 64);
  let o = 0;
  anchorDisc("post_coingecko_price").copy(postData, o); o += 8;
  params.feedId.copy(postData, o); o += 32;
  postData.writeBigInt64LE(priceE8, o); o += 8;
  postData.writeBigInt64LE(publishTime, o); o += 8;
  Buffer.from(signature).copy(postData, o);

  const postOracleIx = new TransactionInstruction({
    programId: TREA_ORACLE_PROGRAM_ID,
    keys: [
      { pubkey: params.signerKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: deriveTreaOracleConfigPda(), isSigner: false, isWritable: false },
      { pubkey: priceFeedPda, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: postData,
  });

  const resolveIx = new TransactionInstruction({
    programId: TREA_HEDGE_PROGRAM_ID,
    keys: [
      { pubkey: params.marketRulePda, isSigner: false, isWritable: true },
      { pubkey: priceFeedPda, isSigner: false, isWritable: false },
      { pubkey: deriveResolverAuthorityPda(params.marketPda), isSigner: false, isWritable: false },
      { pubkey: params.marketPda, isSigner: false, isWritable: true },
      { pubkey: PM_AMM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: anchorDisc("resolve_with_trea_oracle"),
  });

  const tx = new Transaction().add(ed25519Ix, postOracleIx, resolveIx);
  return await sendAndConfirmTransaction(params.conn, tx, [params.signerKp], { commitment: "confirmed" });
}

async function evaluateCoinGeckoEvent(
  cgId: string
): Promise<{ winningIndex: number; summary: string } | null> {
  const parts = cgId.split(":");
  const kind = parts[1];
  try {
    if (kind === "rank" && parts.length === 4 && parts[3].startsWith("<=")) {
      const coinId = parts[2];
      const maxRank = Number(parts[3].slice(2));
      const rows = await fetchCgProxyFromBot("/coins/markets", {
        vs_currency: "usd",
        ids: coinId,
        per_page: "1",
        page: "1",
        sparkline: "false",
      });
      const rank = Number(Array.isArray(rows) ? rows[0]?.market_cap_rank : NaN);
      if (!Number.isFinite(rank) || rank <= 0) return null;
      return {
        winningIndex: rank <= maxRank ? 1 : 0,
        summary: `rank #${rank} <= #${maxRank}`,
      };
    }

    if ((kind === "btcdom" || kind === "ethdom") && parts.length === 3 && parts[2].startsWith(">=")) {
      const sym = kind === "btcdom" ? "btc" : "eth";
      const thresholdPct = Number(parts[2].slice(2));
      const payload = await fetchCgProxyFromBot("/global", {});
      const dom = Number(payload?.data?.market_cap_percentage?.[sym]);
      if (!Number.isFinite(dom)) return null;
      return {
        winningIndex: dom >= thresholdPct ? 1 : 0,
        summary: `${sym.toUpperCase()} dom ${dom.toFixed(2)}% >= ${thresholdPct}%`,
      };
    }

    if (kind === "mcap" && parts.length === 3 && parts[2].startsWith(">=")) {
      const thresholdBillions = Number(parts[2].slice(2));
      const payload = await fetchCgProxyFromBot("/global", {});
      const mcapUsd = Number(payload?.data?.total_market_cap?.usd);
      if (!Number.isFinite(mcapUsd) || mcapUsd <= 0) return null;
      const mcapBillions = mcapUsd / 1e9;
      return {
        winningIndex: mcapBillions >= thresholdBillions ? 1 : 0,
        summary: `mcap $${(mcapBillions / 1000).toFixed(2)}T >= $${(thresholdBillions / 1000).toFixed(2)}T`,
      };
    }

    if (kind === "trend" && parts.length === 3) {
      const coinId = parts[2];
      const payload = await fetchCgProxyFromBot("/search/trending", {});
      const coins = Array.isArray(payload?.coins) ? payload.coins.slice(0, 7) : [];
      if (coins.length === 0) return null;
      const found = coins.some((entry: { item?: { id?: string } }) => entry?.item?.id === coinId);
      return {
        winningIndex: found ? 1 : 0,
        summary: `${coinId} ${found ? "in" : "not in"} top 7 trending`,
      };
    }

    if (kind === "vol" && parts.length === 4 && parts[3].startsWith(">=")) {
      const coinId = parts[2];
      const thresholdMillions = Number(parts[3].slice(2));
      const rows = await fetchCgProxyFromBot("/coins/markets", {
        vs_currency: "usd",
        ids: coinId,
        per_page: "1",
        page: "1",
        sparkline: "false",
      });
      const volUsd = Number(Array.isArray(rows) ? rows[0]?.total_volume : NaN);
      if (!Number.isFinite(volUsd) || volUsd <= 0) return null;
      const volMillions = volUsd / 1e6;
      return {
        winningIndex: volMillions >= thresholdMillions ? 1 : 0,
        summary: `${coinId} 24h vol $${volMillions.toFixed(1)}M >= $${thresholdMillions}M`,
      };
    }
  } catch (err) {
    console.warn(`[trea-oracle-bot] CoinGecko event eval failed for ${cgId}:`, err);
    return null;
  }
  return null;
}

async function resolveOutcomeWithTreaOracle(params: {
  conn: Connection;
  signerKp: Keypair;
  marketPda: PublicKey;
  marketRulePda: PublicKey;
  feedId: Buffer;
  cgId: string;
  winningIndex: number;
  publishTimeSec: number;
  marketExpirySec?: number;
}): Promise<string> {
  const numOutcomes = 2;
  const conditionHash = crypto.createHash("sha256").update(params.cgId).digest();
  const publishTime = BigInt(params.publishTimeSec);
  const msgHash = computeTreaOutcomeMsgHash(
    params.feedId,
    params.winningIndex,
    numOutcomes,
    conditionHash,
    publishTime
  );
  const signature = signEd25519(msgHash, params.signerKp);
  const outcomeFeedPda = deriveOutcomeFeedPda(params.feedId);
  const existingFeedInfo = await params.conn.getAccountInfo(outcomeFeedPda, "confirmed").catch(() => null);
  const existingPublishTime =
    existingFeedInfo && existingFeedInfo.data.length >= 84
      ? Number(existingFeedInfo.data.readBigInt64LE(76))
      : 0;
  const alreadyFinalized = existingPublishTime !== 0;
  if (alreadyFinalized && params.marketExpirySec && existingPublishTime < params.marketExpirySec) {
    throw new Error(
      `OutcomeFeed ${outcomeFeedPda.toBase58()} already finalized at ${existingPublishTime} < market expiry ${params.marketExpirySec}`
    );
  }

  const tx = new Transaction();
  if (!alreadyFinalized) {
    const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
      publicKey: params.signerKp.publicKey.toBytes(),
      message: msgHash,
      signature,
    });

    const postData = Buffer.alloc(8 + 32 + 2 + 2 + 32 + 8 + 1 + 64);
    let o = 0;
    anchorDisc("post_outcome_update").copy(postData, o); o += 8;
    params.feedId.copy(postData, o); o += 32;
    postData.writeUInt16LE(params.winningIndex, o); o += 2;
    postData.writeUInt16LE(numOutcomes, o); o += 2;
    conditionHash.copy(postData, o); o += 32;
    postData.writeBigInt64LE(publishTime, o); o += 8;
    postData[o++] = 0; // use_zktls_witness = false
    Buffer.from(signature).copy(postData, o);

    const postOutcomeIx = new TransactionInstruction({
      programId: TREA_ORACLE_PROGRAM_ID,
      keys: [
        { pubkey: params.signerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: deriveTreaOracleConfigPda(), isSigner: false, isWritable: false },
        { pubkey: outcomeFeedPda, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: postData,
    });
    tx.add(ed25519Ix, postOutcomeIx);
  }

  const resolveIx = new TransactionInstruction({
    programId: TREA_HEDGE_PROGRAM_ID,
    keys: [
      { pubkey: params.marketRulePda, isSigner: false, isWritable: true },
      { pubkey: outcomeFeedPda, isSigner: false, isWritable: false },
      { pubkey: deriveResolverAuthorityPda(params.marketPda), isSigner: false, isWritable: false },
      { pubkey: params.marketPda, isSigner: false, isWritable: true },
      { pubkey: PM_AMM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: anchorDisc("resolve_with_trea_oracle"),
  });

  tx.add(resolveIx);
  return await sendAndConfirmTransaction(params.conn, tx, [params.signerKp], { commitment: "confirmed" });
}

async function postTrackedFeeds(conn: Connection, signerKp: Keypair) {
  const tracked = [
    { symbol: "SOL", cgId: "solana", fallbackUsd: 150 },
    { symbol: "BTC", cgId: "bitcoin", fallbackUsd: 95000 },
    { symbol: "NVDA", cgId: "nvidia-xstock", fallbackUsd: 125 },
    { symbol: "GOOG", cgId: "alphabet-xstock", fallbackUsd: 270 },
  ];

  await ensureTreaOracleConfig(conn, signerKp);
  const nowSec = await getChainUnixSec(conn);

  let pricesJson: Record<string, { usd?: number }> = {};
  const ids = tracked.map((t) => t.cgId).join(",");
  const data = await fetchCgProxyFromBot("/simple/price", { ids, vs_currencies: "usd" });
  if (data && typeof data === "object") {
    pricesJson = data as Record<string, { usd?: number }>;
  }

  for (const item of tracked) {
    const rawUsd = Number(pricesJson?.[item.cgId]?.usd);
    const priceUsd = Number.isFinite(rawUsd) && rawUsd > 0 ? rawUsd : item.fallbackUsd;
    const feedId = Buffer.from(await cgFeedIdFromCgId(item.cgId));
    const priceFeedPda = derivePriceFeedPda(feedId);
    const priceE8 = BigInt(Math.round(priceUsd * 1e8));
    const publishTime = BigInt(nowSec);
    const msgHash = computeTreaOracleMsgHash(feedId, priceE8, publishTime);
    const signature = signEd25519(msgHash, signerKp);

    const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
      publicKey: signerKp.publicKey.toBytes(),
      message: msgHash,
      signature,
    });

    const postData = Buffer.alloc(8 + 32 + 8 + 8 + 64);
    let o = 0;
    anchorDisc("post_coingecko_price").copy(postData, o); o += 8;
    feedId.copy(postData, o); o += 32;
    postData.writeBigInt64LE(priceE8, o); o += 8;
    postData.writeBigInt64LE(publishTime, o); o += 8;
    Buffer.from(signature).copy(postData, o);

    const postIx = new TransactionInstruction({
      programId: TREA_ORACLE_PROGRAM_ID,
      keys: [
        { pubkey: signerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: deriveTreaOracleConfigPda(), isSigner: false, isWritable: false },
        { pubkey: priceFeedPda, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: postData,
    });

    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ed25519Ix, postIx), [signerKp], {
      commitment: "confirmed",
    });
    console.log(
      `[trea-oracle-bot] posted ${item.symbol} ($${priceUsd}) -> PDA ${priceFeedPda.toBase58()}: ${explorerTxUrl(sig)}`
    );
  }
}

function decodeMarketRule(pubkey: PublicKey, data: Buffer) {
  if (data.length < 148) return null;
  const market = new PublicKey(data.subarray(8, 40));
  const feedId = data.subarray(72, 104);
  const targetPrice = Number(data.readBigInt64LE(104));
  const expiry = Number(data.readBigInt64LE(118));
  const resolved = data[126] === 1;
  const winningYes = data[127] === 1;
  const ruleKind = data[146];
  const cgId = data.length >= 382 ? data.subarray(350, 382).toString("utf8").replace(/\0+$/, "").trim() : "";
  return { pubkey, market, feedId, targetPrice, expiry, resolved, winningYes, ruleKind, cgId };
}

async function resolveExpiredTreaOracleMarkets(
  conn: Connection,
  signerKp: Keypair
): Promise<{ resolvedCount: number; nextExpirySec: number | null; pendingCount: number }> {
  const accounts = await conn.getProgramAccounts(TREA_HEDGE_PROGRAM_ID, {
    commitment: "confirmed",
    filters: [{ dataSize: 382 }],
  });
  const nowSec = await getChainUnixSec(conn);
  let resolvedCount = 0;
  let pendingCount = 0;
  let nextExpirySec: number | null = null;

  for (const acc of accounts) {
    const rule = decodeMarketRule(acc.pubkey, acc.account.data);
    if (!rule || rule.resolved || rule.ruleKind !== RULE_KIND_TREA_ORACLE) continue;
    if (nowSec < rule.expiry) {
      pendingCount++;
      if (nextExpirySec === null || rule.expiry < nextExpirySec) {
        nextExpirySec = rule.expiry;
      }
      continue;
    }

    if (rule.cgId && rule.cgId.startsWith("event:")) {
      const ruleKey = rule.pubkey.toBase58();
      if (skippedUnknownRules.has(ruleKey)) continue;
      const evalRes = await evaluateCoinGeckoEvent(rule.cgId);
      if (!evalRes) {
        console.log(`[trea-oracle-bot] skip event ${rule.cgId} (${ruleKey}): CoinGecko event data unavailable`);
        continue;
      }
      try {
        const sig = await resolveOutcomeWithTreaOracle({
          conn,
          signerKp,
          marketPda: rule.market,
          marketRulePda: rule.pubkey,
          feedId: rule.feedId,
          cgId: rule.cgId,
          winningIndex: evalRes.winningIndex,
          publishTimeSec: Math.max(nowSec, rule.expiry),
          marketExpirySec: rule.expiry,
        });
        console.log(
          `[trea-oracle-bot] resolved EVENT ${rule.cgId} -> ${evalRes.winningIndex === 1 ? "YES" : "NO"} (${evalRes.summary}, ${rule.market.toBase58()}): ${explorerTxUrl(sig)}`
        );
        resolvedCount++;
      } catch (err) {
        skippedUnknownRules.add(ruleKey);
        console.warn(
          `[trea-oracle-bot] skip event ${rule.cgId} (${rule.market.toBase58()}):`,
          err instanceof Error ? err.message : err
        );
      }
      continue;
    }

    let spec: { symbol: string; cgId: string; fallbackUsd: number } | undefined;
    if (rule.cgId) {
      spec = { symbol: rule.cgId.toUpperCase(), cgId: rule.cgId, fallbackUsd: 0 };
    } else {
      const feedHex = rule.feedId.toString("hex");
      const feedIndex = await getDynamicFeedIndex();
      spec = feedIndex.get(feedHex);
    }
    if (!spec) {
      const ruleKey = rule.pubkey.toBase58();
      if (!skippedUnknownRules.has(ruleKey)) {
        skippedUnknownRules.add(ruleKey);
        console.log(`[trea-oracle-bot] skip unknown feedId for rule ${ruleKey}`);
      }
      continue;
    }

    const spotUsd = await fetchCoinGeckoUsd(spec.cgId, spec.fallbackUsd);
    if (!Number.isFinite(spotUsd) || spotUsd <= 0) {
      console.log(`[trea-oracle-bot] skip ${spec.cgId} (${rule.pubkey.toBase58()}): no CoinGecko spot price`);
      continue;
    }
    try {
      const sig = await resolveWithTreaOracle({
        conn,
        signerKp,
        marketPda: rule.market,
        marketRulePda: rule.pubkey,
        feedId: rule.feedId,
        priceUsd: spotUsd,
        publishTimeSec: Math.max(nowSec, rule.expiry),
      });
      console.log(
        `[trea-oracle-bot] resolved ${spec.symbol} (${rule.market.toBase58()}) at $${spotUsd}: ${explorerTxUrl(sig)}`
      );
      resolvedCount++;
    } catch (err) {
      console.warn(
        `[trea-oracle-bot] skip ${spec.symbol} (${rule.market.toBase58()}):`,
        err instanceof Error ? err.message : err
      );
    }
  }
  return { resolvedCount, nextExpirySec, pendingCount };
}

async function runDemoE2e(conn: Connection, signerKp: Keypair) {
  console.log(`[trea-oracle-bot] Devnet E2E demo using wallet ${signerKp.publicKey.toBase58()}`);
  await ensureTreaOracleConfig(conn, signerKp);

  const mint = await createMint(conn, signerKp, signerKp.publicKey, null, 6);
  console.log(`[trea-oracle-bot] created devnet test collateral mint: ${mint.toBase58()}`);

  const spec = { symbol: "GOOG", cgId: "alphabet-xstock", fallbackUsd: 270 };
  const spotUsd = await fetchCoinGeckoUsd(spec.cgId, spec.fallbackUsd);
  const targetUsd = Math.round((spotUsd * 0.95) * 100) / 100;
  const nowSec = await getChainUnixSec(conn);
  const expirySec = nowSec + 305;

  const created = await createTreaOracleDemoMarket({
    conn,
    payerKp: signerKp,
    collateralMint: mint,
    cgId: spec.cgId,
    symbol: spec.symbol,
    targetPriceUsd: targetUsd,
    expirySec,
    isGreaterOrEqual: true,
  });
  console.log(
    `[trea-oracle-bot] created TreaOracleFeed market ${spec.symbol} >= $${targetUsd} (market=${created.marketPda.toBase58()}): ${explorerTxUrl(created.sig)}`
  );

  if (process.argv.includes("--create-only")) {
    console.log(`[trea-oracle-bot] --create-only set; run bot after expiry (${expirySec}) to resolve.`);
    return;
  }

  console.log("[trea-oracle-bot] waiting 308s for Devnet clock to pass expiry (pm_amm min duration = 300s)...");
  await new Promise((r) => setTimeout(r, 308_000));

  const chainNow = await getChainUnixSec(conn);
  const finalSpotUsd = await fetchCoinGeckoUsd(spec.cgId, spotUsd);
  const resolveSig = await resolveWithTreaOracle({
    conn,
    signerKp,
    marketPda: created.marketPda,
    marketRulePda: created.marketRulePda,
    feedId: created.feedId,
    priceUsd: finalSpotUsd,
    publishTimeSec: Math.max(chainNow, expirySec),
  });
  console.log(
    `[trea-oracle-bot] resolved with TreaOracleFeed at $${finalSpotUsd}: ${explorerTxUrl(resolveSig)}`
  );

  const ruleInfo = await conn.getAccountInfo(created.marketRulePda, "confirmed");
  const decoded = ruleInfo ? decodeMarketRule(created.marketRulePda, ruleInfo.data) : null;
  if (!decoded?.resolved) {
    throw new Error("MarketRule was not marked resolved after resolve_with_trea_oracle");
  }
  console.log(
    `[trea-oracle-bot] verified on-chain MarketRule: resolved=${decoded.resolved}, winningYes=${decoded.winningYes}`
  );
}

function startPullQuoteServer(conn: Connection, signerKp: Keypair, port = 8787) {
  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== "/pull-quote") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }
    const cgId = (url.searchParams.get("cgId") || "").trim().toLowerCase();
    if (!cgId || !/^[a-z0-9-]+$/.test(cgId)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid cgId" }));
      return;
    }
    try {
      const priceUsd = await fetchCoinGeckoUsd(cgId, 0);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `No CoinGecko price for ${cgId}` }));
        return;
      }
      const publishTime = await getChainUnixSec(conn);
      const feedId = Buffer.from(await cgFeedIdFromCgId(cgId));
      const priceE8 = BigInt(Math.round(priceUsd * 1e8));
      const msgHash = computeTreaOracleMsgHash(feedId, priceE8, BigInt(publishTime));
      const signature = signEd25519(msgHash, signerKp);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          cgId,
          priceUsd,
          priceE8: priceE8.toString(),
          publishTime,
          feedIdHex: feedId.toString("hex"),
          msgHashHex: msgHash.toString("hex"),
          signatureHex: Buffer.from(signature).toString("hex"),
          signerPubkey: signerKp.publicKey.toBase58(),
        })
      );
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[trea-oracle-bot] Atomic Pull-Quote signer listening on http://127.0.0.1:${port}/pull-quote`);
  });
}

async function main() {
  const heliusHost = (process.env.HELIUS_URL || DOTENV.HELIUS_URL || "devnet.helius-rpc.com")
    .replace(/^https?:\/\//i, "")
    .replace(/^wss?:\/\//i, "")
    .replace(/\/+$/, "");
  const heliusKey = (process.env.HELIUS_API_KEY || DOTENV.HELIUS_API_KEY || "").trim();
  const heliusRpc = heliusKey ? `https://${heliusHost}/?api-key=${heliusKey}` : DEFAULT_DEVNET_RPC;
  const rpcUrl = argValue("--rpc") || process.env.TREA_ORACLE_RPC_URL || heliusRpc;
  const keypairPath =
    argValue("--keypair") ||
    process.env.TREA_ORACLE_KEYPAIR ||
    process.env.KEEPER_KEYPAIR_PATH ||
    "~/.config/solana/id.json";
  const conn = new Connection(rpcUrl, "confirmed");
  const signerKp = loadKeypair(keypairPath);

  if (process.argv.includes("--init-config")) {
    await ensureTreaOracleConfig(conn, signerKp);
    return;
  }
  if (process.argv.includes("--post-tracked")) {
    await postTrackedFeeds(conn, signerKp);
    return;
  }
  if (process.argv.includes("--demo-e2e")) {
    await runDemoE2e(conn, signerKp);
    return;
  }

  const once = process.argv.includes("--once");
  if (!once) {
    const port = Number(argValue("--port") || process.env.TREA_ORACLE_PORT || 8787);
    startPullQuoteServer(conn, signerKp, port);
  }
  const safeRpc = rpcUrl.replace(/\?api-key=[^&\s]+/gi, "?api-key=***");
  console.log(`[trea-oracle-bot] pull-mode watching ${safeRpc} (once=${once}) as ${signerKp.publicKey.toBase58()}`);
  do {
    let waitMs = 30_000;
    try {
      const { nextExpirySec, pendingCount } = await resolveExpiredTreaOracleMarkets(conn, signerKp);
      if (nextExpirySec !== null) {
        const nowSec = await getChainUnixSec(conn);
        const secsUntilExpiry = Math.max(2, nextExpirySec - nowSec + 1);
        waitMs = Math.min(30_000, secsUntilExpiry * 1000);
      } else if (pendingCount === 0) {
        waitMs = 30_000;
      }
    } catch (err) {
      console.error("[trea-oracle-bot] poll error:", err instanceof Error ? err.message : err);
    }
    if (!once) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
  } while (!once);
}

main().catch((err) => {
  console.error("[trea-oracle-bot] failed:", err);
  process.exit(1);
});

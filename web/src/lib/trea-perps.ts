import {
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PM_AMM_PROGRAM_ID, TREA_ORACLE_PROGRAM_ID } from "../config";
import type { OrderBookRow } from "../components/trade/OrderBookPanel";

export type SupportedPerpAsset = string;
export type MarginMode = "isolated" | "cross" | "Isolated" | "Cross";

export interface ActivePerpItem {
  kind: "position" | "order";
  asset: SupportedPerpAsset;
  marketIndex: number;
  subAccountId?: number;
  marginMode?: MarginMode;
  side: "long" | "short";
  baseAssetAmount: bigint;
  sizeUnits: number;
  orderId?: number;
  entryNotionalUsd?: number;
  limitPriceUsd?: number;
  triggerPriceUsd?: number;
  orderType?: "market" | "limit" | "trigger_market" | "trigger_limit" | "oracle";
  reduceOnly?: boolean;
}

export interface PerpHedgeQuote {
  asset: SupportedPerpAsset;
  side: "long" | "short";
  entryPriceUsd: number;
  leverage: number;
  collateralUsdc: number;
  notionalUsd: number;
  estimatedLiquidationPriceUsd: number;
  recommendedStrikeUsd: number;
  recommendedOutcome: "yes" | "no";
}

export function computePerpHedgeQuote(params: {
  asset: SupportedPerpAsset;
  side: "long" | "short";
  entryPriceUsd: number;
  leverage: number;
  collateralUsdc: number;
}): PerpHedgeQuote {
  const { asset, side, entryPriceUsd, leverage, collateralUsdc } = params;
  const lev = Math.max(1, Math.min(20, leverage));
  const notionalUsd = collateralUsdc * lev;
  const maintenanceRatio = 0.03125;

  const estimatedLiquidationPriceUsd =
    side === "long"
      ? entryPriceUsd * Math.max(0.01, 1 - 1 / lev + maintenanceRatio)
      : entryPriceUsd * (1 + 1 / lev - maintenanceRatio);

  const recommendedStrikeUsd =
    side === "long"
      ? Math.round(estimatedLiquidationPriceUsd * 1.02 * 100) / 100
      : Math.round(estimatedLiquidationPriceUsd * 0.98 * 100) / 100;

  return {
    asset,
    side,
    entryPriceUsd,
    leverage: lev,
    collateralUsdc,
    notionalUsd,
    estimatedLiquidationPriceUsd: Math.round(estimatedLiquidationPriceUsd * 100) / 100,
    recommendedStrikeUsd,
    recommendedOutcome: side === "long" ? "no" : "yes",
  };
}

export const TREA_POOLS_PROGRAM_ID = "Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es";
export const TREA_PERPS_PROGRAM_ID = "8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW";

const TREA_POOL_SEED = Buffer.from("trea_pool");
const POOLS_REGISTRY_SEED = Buffer.from("pools_registry");
const POOL_DEPOSITOR_SEED = Buffer.from("pool_depositor");
const VAULT_SIGNER_SEED = Buffer.from("vault_signer");
const PERP_MARKET_SEED = Buffer.from("perp_market");
const PERP_POS_SEED = Buffer.from("perp_pos");
const PERPS_POOL_AUTH_SEED = Buffer.from("perps_pool_auth");
const PERPS_CONFIG_SEED = Buffer.from("perps_config");
const POOL_MARKET_ALLOC_SEED = Buffer.from("pool_alloc");
const PRICE_FEED_SEED = Buffer.from("price_feed");
const TREA_LIMIT_DOMAIN = Buffer.from("TREA_PERP_LIMIT_V1");

export function derivePerpsConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync([PERPS_CONFIG_SEED], new PublicKey(TREA_PERPS_PROGRAM_ID))[0];
}

export function derivePoolsRegistryPda(): PublicKey {
  return PublicKey.findProgramAddressSync([POOLS_REGISTRY_SEED], new PublicKey(TREA_POOLS_PROGRAM_ID))[0];
}

export interface TreaPoolState {
  publicKey: PublicKey;
  poolId: number;
  poolKind: 0 | 1 | 2;
  operator: PublicKey;
  collateralMint: PublicKey;
  usdcVault: PublicKey;
  totalUsdc: number;
  reservedUsdc: number;
  availableUsdc: number;
  totalShares: bigint;
  operatorFeeBps: number;
  accruedOperatorFees: number;
  realizedPnl: number;
  paused: boolean;
  createdAt?: number;
}

export interface PoolMarketAllocationState {
  publicKey: PublicKey;
  pool: PublicKey;
  market: PublicKey;
  allocatedUsdc: number;
}

export interface PoolDepositorState {
  publicKey: PublicKey;
  pool: PublicKey;
  owner: PublicKey;
  shares: bigint;
  depositedUsdc: number;
  lastDepositTs: number;
}

export interface PerpMarketState {
  publicKey: PublicKey;
  cgFeedIdHex: string;
  symbol?: string;
  collateralMint: PublicKey;
  maxLeverage: number;
  maintMarginBps: number;
  feeBps: number;
  spreadBps: number;
  borrowRatePerSecE9: number;
  oiLongUsd: number;
  oiShortUsd: number;
  active: boolean;
}

export interface PerpPositionState {
  publicKey: PublicKey;
  owner: PublicKey;
  market: PublicKey;
  pool: PublicKey;
  posId: number;
  isLong: boolean;
  collateralUsdc: number;
  sizeUsd: number;
  entryPriceUsd: number;
  liqPriceUsd: number;
  reservedUsdc: number;
  openedAt: number;
  closed: boolean;
}

async function anchorDisc(name: string): Promise<Buffer> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`global:${name}`));
  return Buffer.from(new Uint8Array(digest).slice(0, 8));
}

async function accountDisc(name: string): Promise<Buffer> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`account:${name}`));
  return Buffer.from(new Uint8Array(digest).slice(0, 8));
}

export async function cgFeedIdBytes(cgId: string): Promise<Buffer> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cgId));
  return Buffer.from(new Uint8Array(digest));
}

function u64Le(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  return b;
}

export function deriveTreaPoolPda(poolId: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [TREA_POOL_SEED, u64Le(poolId)],
    new PublicKey(TREA_POOLS_PROGRAM_ID)
  )[0];
}

export function derivePoolVaultSignerPda(poolPda: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [VAULT_SIGNER_SEED, poolPda.toBuffer()],
    new PublicKey(TREA_POOLS_PROGRAM_ID)
  )[0];
}

export function derivePoolDepositorPda(poolPda: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [POOL_DEPOSITOR_SEED, poolPda.toBuffer(), owner.toBuffer()],
    new PublicKey(TREA_POOLS_PROGRAM_ID)
  )[0];
}

export async function derivePerpMarketPda(cgId: string): Promise<PublicKey> {
  const feedId = await cgFeedIdBytes(cgId);
  return PublicKey.findProgramAddressSync(
    [PERP_MARKET_SEED, feedId],
    new PublicKey(TREA_PERPS_PROGRAM_ID)
  )[0];
}

export function derivePerpPositionPda(owner: PublicKey, market: PublicKey, posId: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PERP_POS_SEED, owner.toBuffer(), market.toBuffer(), u64Le(posId)],
    new PublicKey(TREA_PERPS_PROGRAM_ID)
  )[0];
}

export function derivePerpsPoolAuthPda(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PERPS_POOL_AUTH_SEED],
    new PublicKey(TREA_PERPS_PROGRAM_ID)
  )[0];
}

export async function deriveOraclePriceFeedPda(cgId: string): Promise<PublicKey> {
  const feedId = await cgFeedIdBytes(cgId);
  return PublicKey.findProgramAddressSync(
    [PRICE_FEED_SEED, feedId],
    new PublicKey(TREA_ORACLE_PROGRAM_ID)
  )[0];
}

/**
 * Generates a real 12-level Bid/Ask Orderbook ladder anchored around CoinGecko spot price,
 * with depth scaled directly to the on-chain PerpPool's available (unreserved) USDC liquidity.
 */
export function buildPoolOrderBookLadder(params: {
  spotPriceUsd: number;
  availableLiquidityUsd: number;
  spreadBps?: number;
  levels?: number;
}): { asks: OrderBookRow[]; bids: OrderBookRow[]; spreadUsd: number } {
  const { spotPriceUsd, availableLiquidityUsd, spreadBps = 10, levels = 12 } = params;
  if (!Number.isFinite(spotPriceUsd) || spotPriceUsd <= 0) {
    return { asks: [], bids: [], spreadUsd: 0 };
  }

  const usablePool = Math.max(0, availableLiquidityUsd);
  const halfSpread = Math.max((spotPriceUsd * (spreadBps / 10_000)) / 2, spotPriceUsd >= 1000 ? 0.5 : 0.01);
  const tickStep =
    spotPriceUsd >= 10_000
      ? 5
      : spotPriceUsd >= 1_000
      ? 1
      : spotPriceUsd >= 100
      ? 0.1
      : spotPriceUsd >= 10
      ? 0.02
      : 0.002;

  // Allocate available pool liquidity across levels (tighter near mid, deeper further out)
  const perSideUsd = usablePool * 0.5;
  const weightSum = (levels * (levels + 1)) / 2;
  const asksFromInside: OrderBookRow[] = [];
  let askCum = 0;

  for (let distIdx = 1; distIdx <= levels; distIdx++) {
    const price = Number((spotPriceUsd + halfSpread + (distIdx - 1) * tickStep).toFixed(spotPriceUsd < 10 ? 4 : 2));
    const levelUsd = perSideUsd > 0 ? (perSideUsd * distIdx) / weightSum : 0;
    const size = Number((levelUsd / price).toFixed(3));
    askCum = Number((askCum + size).toFixed(3));
    asksFromInside.push({ price, size, total: askCum });
  }
  const asks = asksFromInside.reverse();

  const bids: OrderBookRow[] = [];
  let bidCum = 0;
  for (let i = 0; i < levels; i++) {
    const distIdx = i + 1; // 1 up to 12
    const price = Number(Math.max(0.0001, spotPriceUsd - halfSpread - (distIdx - 1) * tickStep).toFixed(spotPriceUsd < 10 ? 4 : 2));
    const levelUsd = perSideUsd > 0 ? (perSideUsd * distIdx) / weightSum : 0;
    const size = Number((levelUsd / price).toFixed(3));
    bidCum = Number((bidCum + size).toFixed(3));
    bids.push({ price, size, total: bidCum });
  }

  return {
    asks,
    bids,
    spreadUsd: Number((halfSpread * 2).toFixed(spotPriceUsd < 10 ? 4 : 2)),
  };
}

export function computePerpLiquidationPrice(params: {
  entryPriceUsd: number;
  collateralUsdc: number;
  sizeUsd: number;
  maintMarginBps: number;
  isLong: boolean;
}): number {
  const { entryPriceUsd, collateralUsdc, sizeUsd, maintMarginBps, isLong } = params;
  if (entryPriceUsd <= 0 || sizeUsd <= 0) return 0;
  const maintMargin = (sizeUsd * maintMarginBps) / 10_000;
  const maxLoss = collateralUsdc - maintMargin;
  const move = (entryPriceUsd * maxLoss) / sizeUsd;
  const liq = isLong ? entryPriceUsd - move : entryPriceUsd + move;
  return Math.max(0.0001, Number(liq.toFixed(4)));
}

export function computePerpPnlAndEquity(params: {
  isLong: boolean;
  collateralUsdc: number;
  sizeUsd: number;
  entryPriceUsd: number;
  markPriceUsd: number;
  elapsedSecs?: number;
  borrowRatePerSecE9?: number;
  closeFeeBps?: number;
}): { pnlUsd: number; feesUsd: number; equityUsd: number; roePct: number } {
  const {
    isLong,
    collateralUsdc,
    sizeUsd,
    entryPriceUsd,
    markPriceUsd,
    elapsedSecs = 0,
    borrowRatePerSecE9 = 0,
    closeFeeBps = 10,
  } = params;
  if (entryPriceUsd <= 0 || sizeUsd <= 0) {
    return { pnlUsd: 0, feesUsd: 0, equityUsd: collateralUsdc, roePct: 0 };
  }
  const delta = isLong ? markPriceUsd - entryPriceUsd : entryPriceUsd - markPriceUsd;
  const pnlUsd = (sizeUsd * delta) / entryPriceUsd;
  const borrowFee = (sizeUsd * borrowRatePerSecE9 * Math.max(0, elapsedSecs)) / 1_000_000_000;
  const closeFee = (sizeUsd * closeFeeBps) / 10_000;
  const feesUsd = borrowFee + closeFee;
  const equityUsd = Math.max(0, collateralUsdc + pnlUsd - feesUsd);
  const roePct = collateralUsdc > 0 ? ((pnlUsd - feesUsd) / collateralUsdc) * 100 : 0;
  return { pnlUsd, feesUsd, equityUsd, roePct };
}

export async function computeLimitIntentHash(params: {
  owner: PublicKey;
  market: PublicKey;
  posId: number;
  isLong: boolean;
  collateralUsdc: number;
  leverage: number;
  limitPriceUsd: number;
  expiryTs: number;
}): Promise<Buffer> {
  const colRaw = BigInt(Math.round(params.collateralUsdc * 1e6));
  const limitE8 = BigInt(Math.round(params.limitPriceUsd * 1e8));
  const colBuf = Buffer.alloc(8);
  colBuf.writeBigUInt64LE(colRaw, 0);
  const limitBuf = Buffer.alloc(8);
  limitBuf.writeBigInt64LE(limitE8, 0);
  const expBuf = Buffer.alloc(8);
  expBuf.writeBigInt64LE(BigInt(params.expiryTs), 0);

  const preimage = Buffer.concat([
    TREA_LIMIT_DOMAIN,
    params.owner.toBuffer(),
    params.market.toBuffer(),
    u64Le(params.posId),
    Buffer.from([params.isLong ? 1 : 0]),
    colBuf,
    Buffer.from([params.leverage]),
    limitBuf,
    expBuf,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", preimage);
  return Buffer.from(new Uint8Array(digest));
}

export function decodeTreaPool(pubkey: PublicKey, data: Buffer): TreaPoolState | null {
  if (data.length < 166) return null;
  const poolId = Number(data.readBigUInt64LE(8));
  const poolKind = data[16] as 0 | 1 | 2;
  const operator = new PublicKey(data.subarray(17, 49));
  const collateralMint = new PublicKey(data.subarray(49, 81));
  const usdcVault = new PublicKey(data.subarray(81, 113));
  const totalUsdc = Number(data.readBigUInt64LE(113)) / 1e6;
  const reservedUsdc = Number(data.readBigUInt64LE(121)) / 1e6;
  const lo = data.readBigUInt64LE(129);
  const hi = data.readBigUInt64LE(137);
  const totalShares = (hi << 64n) | lo;
  const operatorFeeBps = data.readUInt16LE(145);
  const accruedOperatorFees = Number(data.readBigUInt64LE(147)) / 1e6;
  const realizedPnl = Number(data.readBigInt64LE(155)) / 1e6;
  const paused = data[163] === 1;
  return {
    publicKey: pubkey,
    poolId,
    poolKind,
    operator,
    collateralMint,
    usdcVault,
    totalUsdc,
    reservedUsdc,
    availableUsdc: Math.max(0, totalUsdc - reservedUsdc),
    totalShares,
    operatorFeeBps,
    accruedOperatorFees,
    realizedPnl,
    paused,
    createdAt: data.length >= 172 ? Number(data.readBigInt64LE(164)) : undefined,
  };
}

export function decodePerpPosition(pubkey: PublicKey, data: Buffer): PerpPositionState | null {
  if (data.length < 162) return null;
  const owner = new PublicKey(data.subarray(8, 40));
  const market = new PublicKey(data.subarray(40, 72));
  const pool = new PublicKey(data.subarray(72, 104));
  const posId = Number(data.readBigUInt64LE(104));
  const isLong = data[112] === 1;
  const collateralUsdc = Number(data.readBigUInt64LE(113)) / 1e6;
  const sizeUsd = Number(data.readBigUInt64LE(121)) / 1e6;
  const entryPriceUsd = Number(data.readBigInt64LE(129)) / 1e8;
  const liqPriceUsd = Number(data.readBigInt64LE(137)) / 1e8;
  const reservedUsdc = Number(data.readBigUInt64LE(145)) / 1e6;
  const openedAt = Number(data.readBigInt64LE(153));
  const closed = data[161] === 1;
  return {
    publicKey: pubkey,
    owner,
    market,
    pool,
    posId,
    isLong,
    collateralUsdc,
    sizeUsd,
    entryPriceUsd,
    liqPriceUsd,
    reservedUsdc,
    openedAt,
    closed,
  };
}

export function decodePerpMarketAccount(
  pubkey: PublicKey,
  raw: Uint8Array | Buffer
): PerpMarketState | null {
  const data = Buffer.from(raw);
  // 8 disc + 32 cg_feed_id + 32 collateral_mint + 1 max_lev + 2 maint_margin + 2 fee + 2 spread + 8 borrow_rate + 8 oi_long + 8 oi_short + 1 active + 1 bump = 105
  if (data.length < 105) return null;
  let o = 8;
  const cgFeedIdHex = data.subarray(o, o + 32).toString("hex"); o += 32;
  const collateralMint = new PublicKey(data.subarray(o, o + 32)); o += 32;
  const maxLeverage = data[o++];
  const maintMarginBps = data.readUInt16LE(o); o += 2;
  const feeBps = data.readUInt16LE(o); o += 2;
  const spreadBps = data.readUInt16LE(o); o += 2;
  const borrowRatePerSecE9 = Number(data.readBigUInt64LE(o)); o += 8;
  const oiLongUsd = Number(data.readBigUInt64LE(o)) / 1e6; o += 8;
  const oiShortUsd = Number(data.readBigUInt64LE(o)) / 1e6; o += 8;
  const active = data[o++] === 1;
  return {
    publicKey: pubkey,
    cgFeedIdHex,
    collateralMint,
    maxLeverage,
    maintMarginBps,
    feeBps,
    spreadBps,
    borrowRatePerSecE9,
    oiLongUsd,
    oiShortUsd,
    active,
  };
}

export async function fetchPerpMarket(
  connection: Connection,
  cgId: string
): Promise<PerpMarketState | null> {
  const marketPda = await derivePerpMarketPda(cgId);
  const acc = await connection.getAccountInfo(marketPda, "confirmed").catch(() => null);
  if (!acc?.data) return null;
  return decodePerpMarketAccount(marketPda, acc.data);
}

export async function fetchPerpMarketsByPool(
  connection: Connection,
  _poolPda: PublicKey
): Promise<PerpMarketState[]> {
  const programId = new PublicKey(TREA_PERPS_PROGRAM_ID);
  const discHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("account:PerpMarket"));
  const discBuf = Buffer.from(new Uint8Array(discHash).slice(0, 8));
  const accounts = await connection.getProgramAccounts(programId, {
    commitment: "confirmed",
    filters: [
      { memcmp: { offset: 0, bytes: discBuf.toString("base64"), encoding: "base64" } },
    ],
  });

  const out: PerpMarketState[] = [];
  for (const { pubkey, account } of accounts) {
    const decoded = decodePerpMarketAccount(pubkey, account.data);
    if (decoded) out.push(decoded);
  }
  return out.sort((a, b) => (b.oiLongUsd + b.oiShortUsd) - (a.oiLongUsd + a.oiShortUsd));
}

export async function fetchAllTreaPools(connection: Connection): Promise<TreaPoolState[]> {
  const disc = await accountDisc("TreaPool");
  const accs = await connection.getProgramAccounts(new PublicKey(TREA_POOLS_PROGRAM_ID), {
    commitment: "confirmed",
    filters: [{ memcmp: { offset: 0, bytes: disc.toString("base64"), encoding: "base64" } }],
  });
  return accs
    .map((a) => decodeTreaPool(a.pubkey, Buffer.from(a.account.data)))
    .filter((p): p is TreaPoolState => p !== null)
    .sort((a, b) => a.poolId - b.poolId);
}

export async function fetchPoolDepositor(
  connection: Connection,
  poolPda: PublicKey,
  owner: PublicKey
): Promise<PoolDepositorState | null> {
  const depPda = derivePoolDepositorPda(poolPda, owner);
  const info = await connection.getAccountInfo(depPda, "confirmed").catch(() => null);
  if (!info || info.data.length < 105) return null;
  const data = Buffer.from(info.data);
  const lo = data.readBigUInt64LE(72);
  const hi = data.readBigUInt64LE(80);
  return {
    publicKey: depPda,
    pool: new PublicKey(data.subarray(8, 40)),
    owner: new PublicKey(data.subarray(40, 72)),
    shares: (hi << 64n) | lo,
    depositedUsdc: Number(data.readBigUInt64LE(88)) / 1e6,
    lastDepositTs: Number(data.readBigInt64LE(96)),
  };
}

export function computeTreaPoolSharePrice(pool: TreaPoolState): number {
  const lpAssets = Math.max(0, pool.totalUsdc - pool.accruedOperatorFees);
  const totalRaw = BigInt(Math.round(lpAssets * 1e6));
  const num = Number(totalRaw + 1_000n);
  const den = Number(pool.totalShares + 1_000n);
  return den > 0 ? num / den : 1;
}

export async function fetchPoolAllocations(
  connection: Connection,
  poolPda: PublicKey
): Promise<PoolMarketAllocationState[]> {
  const disc = await accountDisc("PoolMarketAllocation");
  const accs = await connection.getProgramAccounts(new PublicKey(TREA_POOLS_PROGRAM_ID), {
    commitment: "confirmed",
    filters: [
      { memcmp: { offset: 0, bytes: disc.toString("base64"), encoding: "base64" } },
      { memcmp: { offset: 8, bytes: poolPda.toBase58() } },
    ],
  });
  return accs
    .filter((a) => a.account.data.length >= 81)
    .map((a) => {
      const data = Buffer.from(a.account.data);
      return {
        publicKey: a.pubkey,
        pool: new PublicKey(data.subarray(8, 40)),
        market: new PublicKey(data.subarray(40, 72)),
        allocatedUsdc: Number(data.readBigUInt64LE(72)) / 1e6,
      };
    });
}

export async function fetchUserPerpPositions(
  connection: Connection,
  owner: PublicKey
): Promise<PerpPositionState[]> {
  const disc = await accountDisc("PerpPosition");
  const accs = await connection.getProgramAccounts(new PublicKey(TREA_PERPS_PROGRAM_ID), {
    commitment: "confirmed",
    filters: [
      { memcmp: { offset: 0, bytes: disc.toString("base64"), encoding: "base64" } },
      { memcmp: { offset: 8, bytes: owner.toBase58() } },
    ],
  });
  return accs
    .map((a) => decodePerpPosition(a.pubkey, Buffer.from(a.account.data)))
    .filter((p): p is PerpPositionState => p !== null && !p.closed);
}

export async function buildDepositPoolTx(params: {
  connection: Connection;
  owner: PublicKey;
  poolId: number;
  collateralMint: PublicKey;
  amountUsdc: number;
}): Promise<Transaction> {
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const registryPda = derivePoolsRegistryPda();
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const depositor = derivePoolDepositorPda(poolPda, params.owner);
  const usdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const userUsdc = getAssociatedTokenAddressSync(params.collateralMint, params.owner);

  const disc = await anchorDisc("deposit_pool");
  const data = Buffer.alloc(16);
  disc.copy(data, 0);
  data.writeBigUInt64LE(BigInt(Math.round(params.amountUsdc * 1e6)), 8);

  const ix = new TransactionInstruction({
    programId: poolsPid,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: poolPda, isSigner: false, isWritable: true },
      { pubkey: vaultSigner, isSigner: false, isWritable: false },
      { pubkey: depositor, isSigner: false, isWritable: true },
      { pubkey: userUsdc, isSigner: false, isWritable: true },
      { pubkey: usdcVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
  const tx = new Transaction().add(ix);
  tx.feePayer = params.owner;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return tx;
}

const TREA_ORACLE_CONFIG_SEED = Buffer.from("trea_oracle_config");
const ENV_SUPABASE_URL = ((import.meta as any).env?.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "");
const ENV_SUPABASE_ANON = ((import.meta as any).env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const DEFAULT_PULL_QUOTE_URL =
  ((import.meta as any).env?.VITE_PULL_QUOTE_URL as string | undefined)?.trim() ||
  (ENV_SUPABASE_URL ? `${ENV_SUPABASE_URL}/functions/v1/pull-quote` : "http://127.0.0.1:8787/pull-quote");

export async function fetchTreaOraclePullIxs(params: {
  payer: PublicKey;
  cgId: string;
  pullQuoteUrl?: string;
}): Promise<{ ixs: TransactionInstruction[]; priceUsd: number } | null> {
  const baseUrl = params.pullQuoteUrl || DEFAULT_PULL_QUOTE_URL;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const headers: Record<string, string> = {};
    if (ENV_SUPABASE_ANON && baseUrl.includes(".supabase.co/functions/v1/")) {
      headers.apikey = ENV_SUPABASE_ANON;
      headers.Authorization = `Bearer ${ENV_SUPABASE_ANON}`;
    }
    const res = await fetch(`${baseUrl}?cgId=${encodeURIComponent(params.cgId)}`, {
      signal: controller.signal,
      headers,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`TreaOracle pull-quote failed (${res.status}): ${body || res.statusText}`);
    }
    const payload = (await res.json()) as {
      priceUsd: number;
      priceE8: string;
      publishTime: number;
      feedIdHex: string;
      msgHashHex: string;
      signatureHex: string;
      signerPubkey: string;
    };
    const feedId = Buffer.from(payload.feedIdHex, "hex");
    const msgHash = Buffer.from(payload.msgHashHex, "hex");
    const signature = Uint8Array.from(Buffer.from(payload.signatureHex, "hex"));
    const signerPk = new PublicKey(payload.signerPubkey);
    const oraclePid = new PublicKey(TREA_ORACLE_PROGRAM_ID);
    const [configPda] = PublicKey.findProgramAddressSync([TREA_ORACLE_CONFIG_SEED], oraclePid);
    const [priceFeedPda] = PublicKey.findProgramAddressSync([PRICE_FEED_SEED, feedId], oraclePid);

    const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
      publicKey: signerPk.toBytes(),
      message: msgHash,
      signature,
    });

    const disc = await anchorDisc("post_coingecko_price");
    const postData = Buffer.alloc(8 + 32 + 8 + 8 + 64);
    let o = 0;
    disc.copy(postData, o); o += 8;
    feedId.copy(postData, o); o += 32;
    postData.writeBigInt64LE(BigInt(payload.priceE8), o); o += 8;
    postData.writeBigInt64LE(BigInt(payload.publishTime), o); o += 8;
    Buffer.from(signature).copy(postData, o);

    const postIx = new TransactionInstruction({
      programId: oraclePid,
      keys: [
        { pubkey: params.payer, isSigner: true, isWritable: true },
        { pubkey: configPda, isSigner: false, isWritable: false },
        { pubkey: priceFeedPda, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: postData,
    });

    return { ixs: [ed25519Ix, postIx], priceUsd: payload.priceUsd };
  } catch (err) {
    throw err instanceof Error
      ? err
      : new Error(`TreaOracle pull-quote signer unreachable at ${baseUrl}`);
  }
}

export async function buildCreatePerpMarketIx(params: {
  payer: PublicKey;
  collateralMint: PublicKey;
  cgId: string;
  maxLeverage?: number;
  maintMarginBps?: number;
  feeBps?: number;
  spreadBps?: number;
  borrowRatePerSecE9?: number;
}): Promise<TransactionInstruction> {
  const perpsPid = new PublicKey(TREA_PERPS_PROGRAM_ID);
  const perpsConfigPda = derivePerpsConfigPda();
  const feed = await cgFeedIdBytes(params.cgId);
  const marketPda = PublicKey.findProgramAddressSync([PERP_MARKET_SEED, feed], perpsPid)[0];
  const disc = await anchorDisc("create_perp_market");
  const data = Buffer.alloc(8 + 32 + 1 + 2 + 2 + 2 + 8);
  let o = 0;
  disc.copy(data, o); o += 8;
  feed.copy(data, o); o += 32;
  data[o++] = params.maxLeverage ?? 20;
  data.writeUInt16LE(params.maintMarginBps ?? 100, o); o += 2;
  data.writeUInt16LE(params.feeBps ?? 10, o); o += 2;
  data.writeUInt16LE(params.spreadBps ?? 5, o); o += 2;
  data.writeBigUInt64LE(BigInt(params.borrowRatePerSecE9 ?? 100), o);

  return new TransactionInstruction({
    programId: perpsPid,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: perpsConfigPda, isSigner: false, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: params.collateralMint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export async function buildOpenPerpPositionTx(params: {
  connection: Connection;
  owner: PublicKey;
  poolId: number;
  collateralMint: PublicKey;
  cgId: string;
  posId: number;
  isLong: boolean;
  collateralUsdc: number;
  leverage: number;
  acceptablePriceUsd?: number;
  includeOraclePull?: boolean;
}): Promise<{ tx: Transaction; positionPda: PublicKey; marketPda: PublicKey }> {
  const perpsPid = new PublicKey(TREA_PERPS_PROGRAM_ID);
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const perpsConfigPda = derivePerpsConfigPda();
  const marketPda = await derivePerpMarketPda(params.cgId);
  const positionPda = derivePerpPositionPda(params.owner, marketPda, params.posId);
  const priceFeedPda = await deriveOraclePriceFeedPda(params.cgId);
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const poolUsdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const traderUsdc = getAssociatedTokenAddressSync(params.collateralMint, params.owner);
  const perpsPoolAuth = derivePerpsPoolAuthPda();

  const preIxs: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(
      params.owner,
      traderUsdc,
      params.owner,
      params.collateralMint
    ),
  ];

  // Verify market is initialized on-chain (gated to PerpsConfig.admin)
  if (typeof (params.connection as any).getAccountInfo === "function") {
    const mktInfo = await params.connection.getAccountInfo(marketPda, "confirmed").catch(() => null);
    if (!mktInfo) {
      throw new Error(`PerpMarket for ${params.cgId} is not initialized yet. Admin must create it first.`);
    }
  }

  if (params.includeOraclePull) {
    const pull = await fetchTreaOraclePullIxs({ payer: params.owner, cgId: params.cgId });
    if (!pull) {
      throw new Error("TreaOracle pull-quote unavailable. Ensure trea-oracle-bot.ts is running.");
    }
    preIxs.push(...pull.ixs);
  }

  const disc = await anchorDisc("open_position");
  const data = Buffer.alloc(8 + 8 + 1 + 8 + 1 + 8);
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(params.posId), o); o += 8;
  data[o++] = params.isLong ? 1 : 0;
  data.writeBigUInt64LE(BigInt(Math.round(params.collateralUsdc * 1e6)), o); o += 8;
  data[o++] = params.leverage;
  data.writeBigInt64LE(BigInt(Math.round((params.acceptablePriceUsd ?? 0) * 1e8)), o);

  const ix = new TransactionInstruction({
    programId: perpsPid,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: perpsConfigPda, isSigner: false, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: positionPda, isSigner: false, isWritable: true },
      { pubkey: priceFeedPda, isSigner: false, isWritable: false },
      { pubkey: poolPda, isSigner: false, isWritable: true },
      { pubkey: poolUsdcVault, isSigner: false, isWritable: true },
      { pubkey: traderUsdc, isSigner: false, isWritable: true },
      { pubkey: perpsPoolAuth, isSigner: false, isWritable: false },
      { pubkey: poolsPid, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(...preIxs, ix);
  tx.feePayer = params.owner;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, positionPda, marketPda };
}

export async function buildClosePerpPositionTx(params: {
  connection: Connection;
  owner: PublicKey;
  poolId: number;
  collateralMint: PublicKey;
  cgId: string;
  positionPda: PublicKey;
  acceptablePriceUsd?: number;
  includeOraclePull?: boolean;
}): Promise<Transaction> {
  const perpsPid = new PublicKey(TREA_PERPS_PROGRAM_ID);
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const marketPda = await derivePerpMarketPda(params.cgId);
  const priceFeedPda = await deriveOraclePriceFeedPda(params.cgId);
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const poolUsdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const traderUsdc = getAssociatedTokenAddressSync(params.collateralMint, params.owner);
  const perpsPoolAuth = derivePerpsPoolAuthPda();

  const preIxs: TransactionInstruction[] = [];
  const [pull, latestBlockhash] = await Promise.all([
    params.includeOraclePull
      ? fetchTreaOraclePullIxs({ payer: params.owner, cgId: params.cgId })
      : Promise.resolve(null),
    params.connection.getLatestBlockhash("confirmed"),
  ]);
  if (params.includeOraclePull) {
    if (!pull) {
      throw new Error("TreaOracle pull-quote unavailable. Ensure trea-oracle-bot.ts is running.");
    }
    preIxs.push(...pull.ixs);
  }

  const disc = await anchorDisc("close_position");
  const closeData = Buffer.alloc(16);
  disc.copy(closeData, 0);
  closeData.writeBigInt64LE(BigInt(Math.round((params.acceptablePriceUsd ?? 0) * 1e8)), 8);
  const ix = new TransactionInstruction({
    programId: perpsPid,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: params.positionPda, isSigner: false, isWritable: true },
      { pubkey: priceFeedPda, isSigner: false, isWritable: false },
      { pubkey: poolPda, isSigner: false, isWritable: true },
      { pubkey: vaultSigner, isSigner: false, isWritable: false },
      { pubkey: poolUsdcVault, isSigner: false, isWritable: true },
      { pubkey: traderUsdc, isSigner: false, isWritable: true },
      { pubkey: perpsPoolAuth, isSigner: false, isWritable: false },
      { pubkey: poolsPid, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: closeData,
  });

  const tx = new Transaction().add(...preIxs, ix);
  tx.feePayer = params.owner;
  tx.recentBlockhash = latestBlockhash.blockhash;
  return tx;
}

export async function buildFillLimitIntentTx(params: {
  connection: Connection;
  relayer: PublicKey;
  traderKp: Keypair;
  poolId: number;
  collateralMint: PublicKey;
  cgId: string;
  posId: number;
  isLong: boolean;
  collateralUsdc: number;
  leverage: number;
  limitPriceUsd: number;
  expiryTs: number;
  traderIsSigner?: boolean;
}): Promise<{ tx: Transaction; positionPda: PublicKey }> {
  const perpsPid = new PublicKey(TREA_PERPS_PROGRAM_ID);
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const perpsConfigPda = derivePerpsConfigPda();
  const marketPda = await derivePerpMarketPda(params.cgId);
  const positionPda = derivePerpPositionPda(params.traderKp.publicKey, marketPda, params.posId);
  const priceFeedPda = await deriveOraclePriceFeedPda(params.cgId);
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const poolUsdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const traderUsdc = getAssociatedTokenAddressSync(params.collateralMint, params.traderKp.publicKey);
  const perpsPoolAuth = derivePerpsPoolAuthPda();

  const msgHash = await computeLimitIntentHash({
    owner: params.traderKp.publicKey,
    market: marketPda,
    posId: params.posId,
    isLong: params.isLong,
    collateralUsdc: params.collateralUsdc,
    leverage: params.leverage,
    limitPriceUsd: params.limitPriceUsd,
    expiryTs: params.expiryTs,
  });

  const ed25519Ix = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: params.traderKp.secretKey,
    message: msgHash,
  });

  const disc = await anchorDisc("fill_limit_intent");
  const data = Buffer.alloc(8 + 8 + 1 + 8 + 1 + 8 + 8);
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(params.posId), o); o += 8;
  data[o++] = params.isLong ? 1 : 0;
  data.writeBigUInt64LE(BigInt(Math.round(params.collateralUsdc * 1e6)), o); o += 8;
  data[o++] = params.leverage;
  data.writeBigInt64LE(BigInt(Math.round(params.limitPriceUsd * 1e8)), o); o += 8;
  data.writeBigInt64LE(BigInt(params.expiryTs), o);

  const ix = new TransactionInstruction({
    programId: perpsPid,
    keys: [
      { pubkey: params.relayer, isSigner: true, isWritable: true },
      { pubkey: params.traderKp.publicKey, isSigner: params.traderIsSigner ?? false, isWritable: false },
      { pubkey: perpsConfigPda, isSigner: false, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: positionPda, isSigner: false, isWritable: true },
      { pubkey: priceFeedPda, isSigner: false, isWritable: false },
      { pubkey: poolPda, isSigner: false, isWritable: true },
      { pubkey: poolUsdcVault, isSigner: false, isWritable: true },
      { pubkey: traderUsdc, isSigner: false, isWritable: true },
      { pubkey: perpsPoolAuth, isSigner: false, isWritable: false },
      { pubkey: poolsPid, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

const tx = new Transaction().add(ed25519Ix, ix);
  tx.feePayer = params.relayer;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, positionPda };
}

export async function buildMintTestUsdcTx(params: {
  connection: Connection;
  payer: PublicKey;
  destinationOwner: PublicKey;
  tusdcMint: PublicKey;
  amountUsdc: number;
}): Promise<Transaction> {
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const [faucetAuth] = PublicKey.findProgramAddressSync([Buffer.from("tusdc_faucet")], poolsPid);
  const destAta = getAssociatedTokenAddressSync(params.tusdcMint, params.destinationOwner);
  const disc = await anchorDisc("mint_test_usdc");
  const data = Buffer.alloc(16);
  disc.copy(data, 0);
  data.writeBigUInt64LE(BigInt(Math.round(params.amountUsdc * 1e6)), 8);

  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      params.payer,
      destAta,
      params.destinationOwner,
      params.tusdcMint
    ),
    new TransactionInstruction({
      programId: poolsPid,
      keys: [
        { pubkey: params.payer, isSigner: true, isWritable: false },
        { pubkey: params.tusdcMint, isSigner: false, isWritable: true },
        { pubkey: destAta, isSigner: false, isWritable: true },
        { pubkey: faucetAuth, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
  tx.feePayer = params.payer;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return tx;
}

export async function buildCreatePoolTx(params: {
  connection: Connection;
  operator: PublicKey;
  poolId: number;
  poolKind: 0 | 1 | 2;
  collateralMint: PublicKey;
  operatorFeeBps?: number;
}): Promise<{ tx: Transaction; poolPda: PublicKey }> {
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const registryPda = derivePoolsRegistryPda();
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const usdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const disc = await anchorDisc("create_pool");
  const data = Buffer.alloc(19);
  disc.copy(data, 0);
  data.writeBigUInt64LE(BigInt(params.poolId), 8);
  data[16] = params.poolKind;
  data.writeUInt16LE(params.operatorFeeBps ?? 1000, 17);

  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      params.operator,
      usdcVault,
      vaultSigner,
      params.collateralMint
    ),
    new TransactionInstruction({
      programId: poolsPid,
      keys: [
        { pubkey: params.operator, isSigner: true, isWritable: true },
        { pubkey: registryPda, isSigner: false, isWritable: true },
        { pubkey: poolPda, isSigner: false, isWritable: true },
        { pubkey: vaultSigner, isSigner: false, isWritable: false },
        { pubkey: params.collateralMint, isSigner: false, isWritable: false },
        { pubkey: usdcVault, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
  tx.feePayer = params.operator;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, poolPda };
}

export async function buildWithdrawPoolTx(params: {
  connection: Connection;
  owner: PublicKey;
  poolId: number;
  collateralMint: PublicKey;
  shares: bigint;
}): Promise<Transaction> {
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const registryPda = derivePoolsRegistryPda();
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const depositor = derivePoolDepositorPda(poolPda, params.owner);
  const usdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const userUsdc = getAssociatedTokenAddressSync(params.collateralMint, params.owner);

  const disc = await anchorDisc("withdraw_pool");
  const data = Buffer.alloc(24);
  disc.copy(data, 0);
  data.writeBigUInt64LE(params.shares & 0xffff_ffff_ffff_ffffn, 8);
  data.writeBigUInt64LE(params.shares >> 64n, 16);

  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      params.owner,
      userUsdc,
      params.owner,
      params.collateralMint
    ),
    new TransactionInstruction({
      programId: poolsPid,
      keys: [
        { pubkey: params.owner, isSigner: true, isWritable: true },
        { pubkey: poolPda, isSigner: false, isWritable: true },
        { pubkey: vaultSigner, isSigner: false, isWritable: false },
        { pubkey: depositor, isSigner: false, isWritable: true },
        { pubkey: userUsdc, isSigner: false, isWritable: true },
        { pubkey: usdcVault, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
  tx.feePayer = params.owner;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return tx;
}

export async function buildAllocateToPmAmmTx(params: {
  connection: Connection;
  operator: PublicKey;
  poolId: number;
  collateralMint: PublicKey;
  pmMarket: PublicKey;
  amountUsdc: number;
}): Promise<Transaction> {
  const { deriveMarketVault, deriveLpPosition } = await import("@pm-amm/sdk");
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const pmPid = new PublicKey(PM_AMM_PROGRAM_ID);
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const [allocPda] = PublicKey.findProgramAddressSync(
    [POOL_MARKET_ALLOC_SEED, poolPda.toBuffer(), params.pmMarket.toBuffer()],
    poolsPid
  );
  const usdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const marketVault = deriveMarketVault(pmPid, params.pmMarket);
  const lpPosition = deriveLpPosition(pmPid, params.pmMarket, vaultSigner);

  const disc = await anchorDisc("allocate_to_pm_amm");
  const data = Buffer.alloc(16);
  disc.copy(data, 0);
  data.writeBigUInt64LE(BigInt(Math.round(params.amountUsdc * 1e6)), 8);

  const tx = new Transaction().add(
    new TransactionInstruction({
      programId: poolsPid,
      keys: [
        { pubkey: params.operator, isSigner: true, isWritable: true },
        { pubkey: poolPda, isSigner: false, isWritable: true },
        { pubkey: vaultSigner, isSigner: false, isWritable: true },
        { pubkey: allocPda, isSigner: false, isWritable: true },
        { pubkey: params.pmMarket, isSigner: false, isWritable: true },
        { pubkey: params.collateralMint, isSigner: false, isWritable: false },
        { pubkey: marketVault, isSigner: false, isWritable: true },
        { pubkey: usdcVault, isSigner: false, isWritable: true },
        { pubkey: lpPosition, isSigner: false, isWritable: true },
        { pubkey: pmPid, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
  tx.feePayer = params.operator;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return tx;
}

export async function buildDeallocateFromPmAmmTx(params: {
  connection: Connection;
  operator: PublicKey;
  poolId: number;
  collateralMint: PublicKey;
  pmMarket: PublicKey;
  sharesToBurn: bigint;
  isResolved: boolean;
}): Promise<Transaction> {
  const { deriveYesMint, deriveNoMint, deriveMarketVault, deriveLpPosition } = await import("@pm-amm/sdk");
  const poolsPid = new PublicKey(TREA_POOLS_PROGRAM_ID);
  const pmPid = new PublicKey(PM_AMM_PROGRAM_ID);
  const poolPda = deriveTreaPoolPda(params.poolId);
  const vaultSigner = derivePoolVaultSignerPda(poolPda);
  const [allocPda] = PublicKey.findProgramAddressSync(
    [POOL_MARKET_ALLOC_SEED, poolPda.toBuffer(), params.pmMarket.toBuffer()],
    poolsPid
  );
  const yesMint = deriveYesMint(pmPid, params.pmMarket);
  const noMint = deriveNoMint(pmPid, params.pmMarket);
  const marketVault = deriveMarketVault(pmPid, params.pmMarket);
  const usdcVault = getAssociatedTokenAddressSync(params.collateralMint, vaultSigner, true);
  const lpPosition = deriveLpPosition(pmPid, params.pmMarket, vaultSigner);
  const vaultYes = getAssociatedTokenAddressSync(yesMint, vaultSigner, true);
  const vaultNo = getAssociatedTokenAddressSync(noMint, vaultSigner, true);

  const disc = await anchorDisc("deallocate_from_pm_amm");
  const data = Buffer.alloc(25);
  disc.copy(data, 0);
  data.writeBigUInt64LE(params.sharesToBurn & 0xffff_ffff_ffff_ffffn, 8);
  data.writeBigUInt64LE(params.sharesToBurn >> 64n, 16);
  data.writeUInt8(params.isResolved ? 1 : 0, 24);

  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(params.operator, vaultYes, vaultSigner, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(params.operator, vaultNo, vaultSigner, noMint),
    new TransactionInstruction({
      programId: poolsPid,
      keys: [
        { pubkey: params.operator, isSigner: true, isWritable: true },
        { pubkey: poolPda, isSigner: false, isWritable: true },
        { pubkey: vaultSigner, isSigner: false, isWritable: true },
        { pubkey: allocPda, isSigner: false, isWritable: true },
        { pubkey: params.pmMarket, isSigner: false, isWritable: true },
        { pubkey: params.collateralMint, isSigner: false, isWritable: false },
        { pubkey: yesMint, isSigner: false, isWritable: true },
        { pubkey: noMint, isSigner: false, isWritable: true },
        { pubkey: marketVault, isSigner: false, isWritable: true },
        { pubkey: usdcVault, isSigner: false, isWritable: true },
        { pubkey: lpPosition, isSigner: false, isWritable: true },
        { pubkey: vaultYes, isSigner: false, isWritable: true },
        { pubkey: vaultNo, isSigner: false, isWritable: true },
        { pubkey: pmPid, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
  tx.feePayer = params.operator;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return tx;
}

import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { deriveLpPosition, deriveMarketVault, deriveNoMint, deriveYesMint } from "@pm-amm/sdk";
import { PERP_PM_RESOLVER_PROGRAM_ID, PM_AMM_COLLATERAL_MINT, PM_AMM_PROGRAM_ID } from "../config";
import { deriveMarketRulePda } from "./trea-hedge";

const LP_VAULT_SEED = Buffer.from("lp_vault");
const LP_SIGNER_SEED = Buffer.from("lp_signer");
const VAULT_DEPOSITOR_SEED = Buffer.from("vault_depositor");
const VAULT_ALLOC_SEED = Buffer.from("vault_alloc");

export const VIRTUAL_SHARES_OFFSET = 1_000n;
export const VIRTUAL_ASSETS_OFFSET = 1_000n;
export const VAULT_HEAVY_CU = 1_400_000;

export interface LpVaultState {
  publicKey: PublicKey;
  vaultId: number;
  name: string;
  adminAuthority: PublicKey;
  keeperAuthority: PublicKey;
  collateralMint: PublicKey;
  vaultUsdc: PublicKey;
  totalShares: bigint;
  idleUsdcRaw: bigint;
  allocatedUsdcRaw: bigint;
  totalAssetsRaw: bigint;
  realizedPnlRaw: bigint;
  sharePrice: number;
  maxAllocationPerMarketBps: number;
  minIdleBufferBps: number;
  minSecondsToExpiry: number;
  allocCooldownSecs: number;
  operatorFeeBps: number;
  accruedOperatorFeesRaw: bigint;
  isProtocol: boolean;
  createdAt: number;
  paused: boolean;
  bump: number;
}

export interface VaultDepositorState {
  publicKey: PublicKey;
  vault: PublicKey;
  owner: PublicKey;
  shares: bigint;
  depositedUsdcRaw: bigint;
  lastDepositTs: number;
  bump: number;
}

export interface VaultMarketAllocationState {
  publicKey: PublicKey;
  vault: PublicKey;
  market: PublicKey;
  principalUsdcRaw: bigint;
  lastActionTs: number;
  active: boolean;
  bump: number;
}

async function anchorDiscriminator(name: string): Promise<Buffer> {
  const preimage = new TextEncoder().encode(`global:${name}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", preimage);
  return Buffer.from(new Uint8Array(hashBuffer).slice(0, 8));
}

async function accountDiscriminator(name: string): Promise<Buffer> {
  const preimage = new TextEncoder().encode(`account:${name}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", preimage);
  return Buffer.from(new Uint8Array(hashBuffer).slice(0, 8));
}

function readU128LE(buf: Buffer, offset: number): bigint {
  const lo = buf.readBigUInt64LE(offset);
  const hi = buf.readBigUInt64LE(offset + 8);
  return lo + (hi << 64n);
}

function writeU128LE(buf: Buffer, val: bigint, offset: number): void {
  const mask = (1n << 64n) - 1n;
  buf.writeBigUInt64LE(val & mask, offset);
  buf.writeBigUInt64LE((val >> 64n) & mask, offset + 8);
}

function u64LE(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  return b;
}

export function encodeFixedName32(name: string): Buffer {
  const b = Buffer.alloc(32);
  const bytes = new TextEncoder().encode(name.trim().slice(0, 32));
  Buffer.from(bytes).copy(b, 0);
  return b;
}

export function deriveLpVaultPda(
  vaultId = 0,
  collateralMint: PublicKey = new PublicKey(PM_AMM_COLLATERAL_MINT)
): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [LP_VAULT_SEED, collateralMint.toBuffer(), u64LE(vaultId)],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

export function deriveVaultLpSignerPda(vault: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [LP_SIGNER_SEED, vault.toBuffer()],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

export function deriveVaultDepositorPda(vault: PublicKey, owner: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [VAULT_DEPOSITOR_SEED, vault.toBuffer(), owner.toBuffer()],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

export function deriveVaultAllocPda(vault: PublicKey, market: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [VAULT_ALLOC_SEED, vault.toBuffer(), market.toBuffer()],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

export function computeDepositShares(amountRaw: bigint, totalAssetsRaw: bigint, totalShares: bigint): bigint {
  if (amountRaw <= 0n) return 0n;
  return (amountRaw * (totalShares + VIRTUAL_SHARES_OFFSET)) / (totalAssetsRaw + VIRTUAL_ASSETS_OFFSET);
}

export function computeWithdrawAmount(shares: bigint, totalAssetsRaw: bigint, totalShares: bigint): bigint {
  if (shares <= 0n) return 0n;
  return (shares * (totalAssetsRaw + VIRTUAL_ASSETS_OFFSET)) / (totalShares + VIRTUAL_SHARES_OFFSET);
}

export function decodeLpVault(publicKey: PublicKey, data: Buffer): LpVaultState {
  const vaultId = Number(data.readBigUInt64LE(8));
  const adminAuthority = new PublicKey(data.subarray(16, 48));
  const keeperAuthority = new PublicKey(data.subarray(48, 80));
  const collateralMint = new PublicKey(data.subarray(80, 112));
  const vaultUsdc = new PublicKey(data.subarray(112, 144));
  const totalShares = readU128LE(data, 144);
  const idleUsdcRaw = data.readBigUInt64LE(160);
  const allocatedUsdcRaw = data.readBigUInt64LE(168);
  const realizedPnlRaw = data.readBigInt64LE(176);
  const maxAllocationPerMarketBps = data.readUInt16LE(184);
  const minIdleBufferBps = data.readUInt16LE(186);
  const minSecondsToExpiry = Number(data.readBigInt64LE(188));
  const allocCooldownSecs = Number(data.readBigInt64LE(196));
  const operatorFeeBps = data.readUInt16LE(204);
  const accruedOperatorFeesRaw = data.readBigUInt64LE(206);
  const isProtocol = data[214] === 1;
  const createdAt = Number(data.readBigInt64LE(215));
  const rawName = Buffer.from(data.subarray(223, 255)).toString("utf8").replace(/\0+$/, "").trim();
  const name = rawName || (vaultId === 0 ? "Trea Auto-LP Vault" : `Community Vault #${vaultId}`);
  const paused = data[255] === 1;
  const bump = data[256];
  const totalAssetsRaw = idleUsdcRaw + allocatedUsdcRaw;
  const sharePrice =
    Number(totalAssetsRaw + VIRTUAL_ASSETS_OFFSET) / Number(totalShares + VIRTUAL_SHARES_OFFSET);

  return {
    publicKey,
    vaultId,
    name,
    adminAuthority,
    keeperAuthority,
    collateralMint,
    vaultUsdc,
    totalShares,
    idleUsdcRaw,
    allocatedUsdcRaw,
    totalAssetsRaw,
    realizedPnlRaw,
    sharePrice,
    maxAllocationPerMarketBps,
    minIdleBufferBps,
    minSecondsToExpiry,
    allocCooldownSecs,
    operatorFeeBps,
    accruedOperatorFeesRaw,
    isProtocol,
    createdAt,
    paused,
    bump,
  };
}

export async function fetchLpVault(
  connection: Connection,
  vaultId = 0,
  collateralMint: PublicKey = new PublicKey(PM_AMM_COLLATERAL_MINT)
): Promise<LpVaultState | null> {
  const vaultPda = deriveLpVaultPda(vaultId, collateralMint);
  const info = await connection.getAccountInfo(vaultPda, "confirmed");
  if (!info || info.data.length < 257) return null;
  return decodeLpVault(vaultPda, Buffer.from(info.data));
}

export async function fetchAllLpVaults(connection: Connection): Promise<LpVaultState[]> {
  const disc = await accountDiscriminator("LpVault");
  const accounts = await connection.getProgramAccounts(new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID), {
    commitment: "confirmed",
    filters: [{ memcmp: { offset: 0, bytes: disc.toString("base64"), encoding: "base64" } }],
  });
  return accounts
    .filter((a) => a.account.data.length >= 257)
    .map((a) => decodeLpVault(a.pubkey, Buffer.from(a.account.data)))
    .sort((a, b) => {
      if (a.isProtocol !== b.isProtocol) return a.isProtocol ? -1 : 1;
      if (b.totalAssetsRaw !== a.totalAssetsRaw) return b.totalAssetsRaw > a.totalAssetsRaw ? 1 : -1;
      return a.vaultId - b.vaultId;
    });
}

export async function fetchVaultDepositor(
  connection: Connection,
  vault: PublicKey,
  owner: PublicKey
): Promise<VaultDepositorState | null> {
  const depPda = deriveVaultDepositorPda(vault, owner);
  const info = await connection.getAccountInfo(depPda, "confirmed");
  if (!info || info.data.length < 105) return null;
  const data = Buffer.from(info.data);
  return {
    publicKey: depPda,
    vault: new PublicKey(data.subarray(8, 40)),
    owner: new PublicKey(data.subarray(40, 72)),
    shares: readU128LE(data, 72),
    depositedUsdcRaw: data.readBigUInt64LE(88),
    lastDepositTs: Number(data.readBigInt64LE(96)),
    bump: data[104],
  };
}

export async function fetchAllVaultAllocations(
  connection: Connection,
  vault: PublicKey
): Promise<VaultMarketAllocationState[]> {
  const disc = await accountDiscriminator("VaultMarketAllocation");
  const accounts = await connection.getProgramAccounts(new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID), {
    commitment: "confirmed",
    filters: [
      { memcmp: { offset: 0, bytes: disc.toString("base64"), encoding: "base64" } },
      { memcmp: { offset: 8, bytes: vault.toBase58() } },
    ],
  });
  return accounts
    .filter((a) => {
      if (a.account.data.length < 90) return false;
      const buf = Buffer.from(a.account.data);
      return buf.subarray(0, 8).equals(disc) && new PublicKey(buf.subarray(8, 40)).equals(vault);
    })
    .map((a) => {
      const data = Buffer.from(a.account.data);
      return {
        publicKey: a.pubkey,
        vault: new PublicKey(data.subarray(8, 40)),
        market: new PublicKey(data.subarray(40, 72)),
        principalUsdcRaw: data.readBigUInt64LE(72),
        lastActionTs: Number(data.readBigInt64LE(80)),
        active: data[88] === 1,
        bump: data[89],
      };
    });
}

export async function buildInitializeLpVaultTx(params: {
  vaultId?: number;
  name?: string;
  operatorFeeBps?: number;
  adminAuthority: PublicKey;
  keeperAuthority: PublicKey;
  collateralMint?: PublicKey;
  maxAllocationPerMarketBps?: number;
  minIdleBufferBps?: number;
  minSecondsToExpiry?: number;
  allocCooldownSecs?: number;
}): Promise<{ tx: Transaction; vaultPda: PublicKey; vaultUsdc: PublicKey }> {
  const vaultId = params.vaultId ?? 0;
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const vaultPda = deriveLpVaultPda(vaultId, collateralMint);
  const vaultUsdc = getAssociatedTokenAddressSync(collateralMint, vaultPda, true);
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);

  const disc = await anchorDiscriminator("initialize_lp_vault");
  const data = Buffer.alloc(8 + 8 + 32 + 2 + 2 + 2 + 8 + 8);
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(vaultId), o); o += 8;
  encodeFixedName32(params.name ?? (vaultId === 0 ? "Trea Auto-LP Vault" : `Vault #${vaultId}`)).copy(data, o); o += 32;
  data.writeUInt16LE(params.operatorFeeBps ?? 0, o); o += 2;
  data.writeUInt16LE(params.maxAllocationPerMarketBps ?? 2500, o); o += 2;
  data.writeUInt16LE(params.minIdleBufferBps ?? 2000, o); o += 2;
  data.writeBigInt64LE(BigInt(params.minSecondsToExpiry ?? 300), o); o += 8;
  data.writeBigInt64LE(BigInt(params.allocCooldownSecs ?? 60), o);

  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      params.adminAuthority,
      vaultUsdc,
      vaultPda,
      collateralMint
    ),
    new TransactionInstruction({
      programId: resolverProgramId,
      keys: [
        { pubkey: params.adminAuthority, isSigner: true, isWritable: true },
        { pubkey: params.keeperAuthority, isSigner: false, isWritable: false },
        { pubkey: collateralMint, isSigner: false, isWritable: false },
        { pubkey: vaultUsdc, isSigner: false, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
  return { tx, vaultPda, vaultUsdc };
}

export async function buildUpdateLpVaultConfigTx(params: {
  vaultId?: number;
  adminAuthority: PublicKey;
  newKeeper?: PublicKey;
  paused?: boolean;
  collateralMint?: PublicKey;
}): Promise<Transaction> {
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const vaultPda = deriveLpVaultPda(params.vaultId ?? 0, collateralMint);
  const disc = await anchorDiscriminator("update_lp_vault_config");
  const chunks: Buffer[] = [disc];

  if (params.newKeeper) {
    const b = Buffer.alloc(33);
    b[0] = 1;
    params.newKeeper.toBuffer().copy(b, 1);
    chunks.push(b);
  } else {
    chunks.push(Buffer.from([0]));
  }
  // 4 x Option::None (max_allocation, min_idle_buffer, min_seconds_to_expiry, alloc_cooldown_secs)
  chunks.push(Buffer.from([0, 0, 0, 0]));
  if (typeof params.paused === "boolean") {
    chunks.push(Buffer.from([1, params.paused ? 1 : 0]));
  } else {
    chunks.push(Buffer.from([0]));
  }

  return new Transaction().add(
    new TransactionInstruction({
      programId: new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID),
      keys: [
        { pubkey: params.adminAuthority, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
      ],
      data: Buffer.concat(chunks),
    })
  );
}

export async function buildClaimOperatorFeesTx(params: {
  vaultId?: number;
  adminAuthority: PublicKey;
  collateralMint?: PublicKey;
}): Promise<Transaction> {
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const vaultPda = deriveLpVaultPda(params.vaultId ?? 0, collateralMint);
  const vaultUsdc = getAssociatedTokenAddressSync(collateralMint, vaultPda, true);
  const adminUsdc = getAssociatedTokenAddressSync(collateralMint, params.adminAuthority, false);
  const disc = await anchorDiscriminator("claim_operator_fees");

  return new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    createAssociatedTokenAccountIdempotentInstruction(
      params.adminAuthority,
      adminUsdc,
      params.adminAuthority,
      collateralMint
    ),
    new TransactionInstruction({
      programId: new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID),
      keys: [
        { pubkey: params.adminAuthority, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: adminUsdc, isSigner: false, isWritable: true },
        { pubkey: vaultUsdc, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: disc,
    })
  );
}

export async function buildDepositVaultTx(params: {
  vaultId?: number;
  owner: PublicKey;
  amountUsdc: number;
  collateralMint?: PublicKey;
}): Promise<Transaction> {
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const vaultPda = deriveLpVaultPda(params.vaultId ?? 0, collateralMint);
  const depositorPda = deriveVaultDepositorPda(vaultPda, params.owner);
  const userUsdc = getAssociatedTokenAddressSync(collateralMint, params.owner, false);
  const vaultUsdc = getAssociatedTokenAddressSync(collateralMint, vaultPda, true);

  const disc = await anchorDiscriminator("deposit_vault");
  const data = Buffer.alloc(16);
  disc.copy(data, 0);
  data.writeBigUInt64LE(BigInt(Math.round(params.amountUsdc * 1_000_000)), 8);

  return new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
    new TransactionInstruction({
      programId: new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID),
      keys: [
        { pubkey: params.owner, isSigner: true, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: depositorPda, isSigner: false, isWritable: true },
        { pubkey: userUsdc, isSigner: false, isWritable: true },
        { pubkey: vaultUsdc, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
}

export async function buildWithdrawVaultTx(params: {
  vaultId?: number;
  owner: PublicKey;
  sharesToBurn: bigint;
  collateralMint?: PublicKey;
}): Promise<Transaction> {
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const vaultPda = deriveLpVaultPda(params.vaultId ?? 0, collateralMint);
  const depositorPda = deriveVaultDepositorPda(vaultPda, params.owner);
  const userUsdc = getAssociatedTokenAddressSync(collateralMint, params.owner, false);
  const vaultUsdc = getAssociatedTokenAddressSync(collateralMint, vaultPda, true);

  const disc = await anchorDiscriminator("withdraw_vault");
  const data = Buffer.alloc(24);
  disc.copy(data, 0);
  writeU128LE(data, params.sharesToBurn, 8);

  return new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
    createAssociatedTokenAccountIdempotentInstruction(params.owner, userUsdc, params.owner, collateralMint),
    new TransactionInstruction({
      programId: new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID),
      keys: [
        { pubkey: params.owner, isSigner: true, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: depositorPda, isSigner: false, isWritable: true },
        { pubkey: userUsdc, isSigner: false, isWritable: true },
        { pubkey: vaultUsdc, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
}

export async function buildAllocateToMarketTx(params: {
  vaultId?: number;
  keeperAuthority: PublicKey;
  market: PublicKey;
  amountUsdc: number;
  collateralMint?: PublicKey;
}): Promise<Transaction> {
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const vaultPda = deriveLpVaultPda(params.vaultId ?? 0, collateralMint);
  const lpSignerPda = deriveVaultLpSignerPda(vaultPda);
  const marketRulePda = deriveMarketRulePda(params.market);
  const allocPda = deriveVaultAllocPda(vaultPda, params.market);
  const marketVault = deriveMarketVault(pmProgramId, params.market);
  const vaultUsdc = getAssociatedTokenAddressSync(collateralMint, vaultPda, true);
  const lpSignerUsdc = getAssociatedTokenAddressSync(collateralMint, lpSignerPda, true);
  const lpPosition = deriveLpPosition(pmProgramId, params.market, lpSignerPda);

  const disc = await anchorDiscriminator("allocate_to_market");
  const data = Buffer.alloc(16);
  disc.copy(data, 0);
  data.writeBigUInt64LE(BigInt(Math.round(params.amountUsdc * 1_000_000)), 8);

  return new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: VAULT_HEAVY_CU }),
    createAssociatedTokenAccountIdempotentInstruction(
      params.keeperAuthority,
      lpSignerUsdc,
      lpSignerPda,
      collateralMint
    ),
    new TransactionInstruction({
      programId: new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID),
      keys: [
        { pubkey: params.keeperAuthority, isSigner: true, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: marketRulePda, isSigner: false, isWritable: false },
        { pubkey: allocPda, isSigner: false, isWritable: true },
        { pubkey: lpSignerPda, isSigner: false, isWritable: true },
        { pubkey: params.market, isSigner: false, isWritable: true },
        { pubkey: collateralMint, isSigner: false, isWritable: false },
        { pubkey: marketVault, isSigner: false, isWritable: true },
        { pubkey: vaultUsdc, isSigner: false, isWritable: true },
        { pubkey: lpSignerUsdc, isSigner: false, isWritable: true },
        { pubkey: lpPosition, isSigner: false, isWritable: true },
        { pubkey: pmProgramId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
}

export async function buildDeallocateFromMarketTx(params: {
  vaultId?: number;
  caller: PublicKey;
  market: PublicKey;
  sharesToBurn: bigint;
  redeemAmountRaw: bigint;
  isClaimWinnings: boolean;
  collateralMint?: PublicKey;
}): Promise<Transaction> {
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const vaultPda = deriveLpVaultPda(params.vaultId ?? 0, collateralMint);
  const lpSignerPda = deriveVaultLpSignerPda(vaultPda);
  const marketRulePda = deriveMarketRulePda(params.market);
  const allocPda = deriveVaultAllocPda(vaultPda, params.market);
  const yesMint = deriveYesMint(pmProgramId, params.market);
  const noMint = deriveNoMint(pmProgramId, params.market);
  const marketVault = deriveMarketVault(pmProgramId, params.market);
  const lpPosition = deriveLpPosition(pmProgramId, params.market, lpSignerPda);
  const vaultUsdc = getAssociatedTokenAddressSync(collateralMint, vaultPda, true);
  const lpSignerUsdc = getAssociatedTokenAddressSync(collateralMint, lpSignerPda, true);
  const vaultYes = getAssociatedTokenAddressSync(yesMint, lpSignerPda, true);
  const vaultNo = getAssociatedTokenAddressSync(noMint, lpSignerPda, true);

  const disc = await anchorDiscriminator("deallocate_from_market");
  const data = Buffer.alloc(8 + 16 + 8 + 1);
  let o = 0;
  disc.copy(data, o); o += 8;
  writeU128LE(data, params.sharesToBurn, o); o += 16;
  data.writeBigUInt64LE(params.redeemAmountRaw, o); o += 8;
  data[o] = params.isClaimWinnings ? 1 : 0;

  return new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: VAULT_HEAVY_CU }),
    createAssociatedTokenAccountIdempotentInstruction(params.caller, lpSignerUsdc, lpSignerPda, collateralMint),
    createAssociatedTokenAccountIdempotentInstruction(params.caller, vaultYes, lpSignerPda, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(params.caller, vaultNo, lpSignerPda, noMint),
    new TransactionInstruction({
      programId: new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID),
      keys: [
        { pubkey: params.caller, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: marketRulePda, isSigner: false, isWritable: false },
        { pubkey: allocPda, isSigner: false, isWritable: true },
        { pubkey: lpSignerPda, isSigner: false, isWritable: true },
        { pubkey: params.market, isSigner: false, isWritable: true },
        { pubkey: collateralMint, isSigner: false, isWritable: false },
        { pubkey: yesMint, isSigner: false, isWritable: true },
        { pubkey: noMint, isSigner: false, isWritable: true },
        { pubkey: marketVault, isSigner: false, isWritable: true },
        { pubkey: lpPosition, isSigner: false, isWritable: true },
        { pubkey: vaultUsdc, isSigner: false, isWritable: true },
        { pubkey: lpSignerUsdc, isSigner: false, isWritable: true },
        { pubkey: vaultYes, isSigner: false, isWritable: true },
        { pubkey: vaultNo, isSigner: false, isWritable: true },
        { pubkey: pmProgramId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    })
  );
}

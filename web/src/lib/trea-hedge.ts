import {
  AddressLookupTableAccount,
  Connection,
  Ed25519Program,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import { buildPmAmmSwapPreIxs } from "./pmAmmExec";
import { fetchOnChainClockSeconds, isMarketTradeable, minOutput, quoteSwap } from "./predictive";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  PM_AMM_PROGRAM_ID,
  PERP_PM_RESOLVER_PROGRAM_ID,
} from "../config";
import { TREA_PERPS_PROGRAM_ID } from "./trea-perps";

const MARKET_RULE_SEED = Buffer.from("market_rule");
const HEDGE_POLICY_SEED = Buffer.from("hedge_policy");

async function anchorDiscriminator(name: string): Promise<Buffer> {
  const preimage = new TextEncoder().encode(`global:${name}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", preimage);
  return Buffer.from(new Uint8Array(hashBuffer).slice(0, 8));
}

export function deriveMarketRulePda(pmMarket: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [MARKET_RULE_SEED, pmMarket.toBuffer()],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

function deriveHedgePolicyPda(user: PublicKey, marketRule: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [HEDGE_POLICY_SEED, user.toBuffer(), marketRule.toBuffer()],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

export function deriveResolverAuthorityPda(pmMarket: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("authority"), pmMarket.toBuffer()],
    new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID)
  );
  return pda;
}

function deriveReclaimVerifierPda(): PublicKey {
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("reclaim_verifier")],
    resolverProgramId
  );
  return pda;
}

export type VelocityRuleAsset = "SOL" | "BTC" | "ETH";

const VELOCITY_ORACLE_TO_ASSET: Record<string, VelocityRuleAsset> = {
  "2k3UHX6ehRFzx5fTVvbL6FwXhMjkucjJDL9MuVKLo8TV": "SOL",
  J7Fp8iTKuKdCM7PnzqHXTdTo5Jr7ykAmiDyvpz58GJGZ: "BTC",
  "6wQ5RiQ7usJ3TqYZSiuAPZHrVCeSWNrvace84khDKEmH": "ETH",
};

const CG_ID_TO_ASSET: Record<string, string> = {
  solana: "SOL",
  bitcoin: "BTC",
  ethereum: "ETH",
  "nvidia-xstock": "NVDAX",
  "tesla-xstock": "TSLAX",
  "apple-xstock": "AAPLX",
  ripple: "XRP",
  binancecoin: "BNB",
  dogecoin: "DOGE",
  cardano: "ADA",
  tron: "TRX",
  "avalanche-2": "AVAX",
  chainlink: "LINK",
};

export interface MarketRuleInfo {
  rulePda: string;
  market: string;
  ruleKind: 0 | 1 | 2 | 3; // 0 = Pyth, 1 = VelocityOracle, 2 = EventZkTls, 3 = TreaOracle
  targetPriceUsd: number;
  isGreaterOrEqual: boolean;
  asset?: VelocityRuleAsset | string;
  velocityOracle?: string;
  sourceUrl?: string;
  conditionHashHex?: string;
  eventYesOnMatch?: boolean;
  cgId?: string;
  expiry: number;
  resolved: boolean;
  winningYes?: boolean;
  resolvedAt?: number;
}

export async function fetchMarketRulesMap(connection: Connection): Promise<Map<string, MarketRuleInfo>> {
  const map = new Map<string, MarketRuleInfo>();
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const discHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("account:MarketRule"));
  const discBuf = Buffer.from(new Uint8Array(discHash).slice(0, 8));
  const discB64 = discBuf.toString("base64");

  const accounts = await connection.getProgramAccounts(resolverProgramId, {
    commitment: "confirmed",
    filters: [{ memcmp: { offset: 0, bytes: discB64, encoding: "base64" } }],
  });

  for (const { pubkey, account } of accounts) {
    const data = Buffer.from(account.data);
    if (data.length < 146 || !data.subarray(0, 8).equals(discBuf)) continue;
    const market = new PublicKey(data.subarray(8, 40)).toBase58();
    const targetRaw = Number(data.readBigInt64LE(104));
    const targetExp = data.readInt32LE(112);
    const targetPriceUsd = targetRaw > 0 ? targetRaw / Math.pow(10, Math.abs(targetExp)) : 0;
    const expiry = Number(data.readBigInt64LE(118));
    const resolved = data[126] === 1;
    const winningYes = data[127] === 1;
    const resolvedAt = Number(data.readBigInt64LE(136));
    const ruleKind = (data.length >= 148 ? data[146] : 0) as 0 | 1 | 2 | 3;
    const isGreaterOrEqual = data.length >= 148 ? data[147] === 1 : true;
    const velocityOracle = data.length >= 180 ? new PublicKey(data.subarray(148, 180)).toBase58() : undefined;
    let sourceUrl: string | undefined;
    if (data.length >= 317) {
      const urlLen = Math.min(data[188], 128);
      if (urlLen > 0) {
        sourceUrl = data.subarray(189, 189 + urlLen).toString("utf8");
      }
    }
    const conditionHashHex =
      data.length >= 349 ? data.subarray(317, 349).toString("hex") : undefined;
    const eventYesOnMatch = data.length >= 350 ? data[349] === 1 : undefined;
    const cgId =
      data.length >= 382
        ? data.subarray(350, 382).toString("utf8").replace(/\0+$/, "").trim() || undefined
        : undefined;
    const asset =
      (velocityOracle ? VELOCITY_ORACLE_TO_ASSET[velocityOracle] : undefined) ??
      (cgId && !cgId.startsWith("event:") ? CG_ID_TO_ASSET[cgId.toLowerCase()] : undefined);

    map.set(market, {
      rulePda: pubkey.toBase58(),
      market,
      ruleKind,
      targetPriceUsd,
      isGreaterOrEqual,
      asset,
      velocityOracle,
      sourceUrl,
      conditionHashHex,
      eventYesOnMatch,
      cgId,
      expiry,
      resolved,
      winningYes,
      resolvedAt,
    });
  }
  return map;
}

export async function fetchTreaPmAmmMarkets(
  connection: Connection,
  client: import("@pm-amm/sdk").PmAmmClient
): Promise<Array<{ publicKey: PublicKey; account: import("@pm-amm/sdk").MarketAccount }>> {
  const rulesMap = await fetchMarketRulesMap(connection);
  const pdas = Array.from(rulesMap.keys()).map((addr) => new PublicKey(addr));
  if (pdas.length === 0) return [];

  const ns = client.program.account as unknown as {
    market: {
      fetchMultiple(a: PublicKey[]): Promise<(import("@pm-amm/sdk").MarketAccount | null)[]>;
    };
  };

  const chunks: PublicKey[][] = [];
  for (let i = 0; i < pdas.length; i += 100) {
    chunks.push(pdas.slice(i, i + 100));
  }
  const chunkAccounts = await Promise.all(chunks.map((chunk) => ns.market.fetchMultiple(chunk)));
  const out: Array<{ publicKey: PublicKey; account: import("@pm-amm/sdk").MarketAccount }> = [];
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    const accounts = chunkAccounts[c];
    for (let j = 0; j < chunk.length; j++) {
      const account = accounts[j];
      if (account) out.push({ publicKey: chunk[j], account });
    }
  }
  return out;
}

export interface HedgePolicyInfo {
  pubkey: string;
  user: string;
  marketRule: string;
  pmMarket: string;
  perpUser: string;
  perpMarketIndex: number;
  isLong: boolean;
  hedgeIsYes: boolean;
  entryPriceUsd: number;
  liquidationPriceUsd: number;
  hedgeStakeUsdc: number;
  createdAt: number;
}

export async function fetchAllHedgePolicies(connection: Connection): Promise<HedgePolicyInfo[]> {
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const discHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("account:HedgePolicy"));
  const discB64 = Buffer.from(new Uint8Array(discHash).slice(0, 8)).toString("base64");

  const accounts = await connection.getProgramAccounts(resolverProgramId, {
    filters: [{ memcmp: { offset: 0, bytes: discB64, encoding: "base64" } }],
  });

  const policies: HedgePolicyInfo[] = [];
  for (const { pubkey, account } of accounts) {
    const data = Buffer.from(account.data);
    if (data.length < 173) continue;
    const user = new PublicKey(data.subarray(8, 40)).toBase58();
    const marketRule = new PublicKey(data.subarray(40, 72)).toBase58();
    const pmMarket = new PublicKey(data.subarray(72, 104)).toBase58();
    const perpUser = new PublicKey(data.subarray(104, 136)).toBase58();
    const perpMarketIndex = data.readUInt16LE(136);
    const isLong = data[138] === 1;
    const hedgeIsYes = data[139] === 1;
    const entryPriceUsd = Number(data.readBigInt64LE(140)) / 1e6;
    const liquidationPriceUsd = Number(data.readBigInt64LE(148)) / 1e6;
    const hedgeStakeUsdc = Number(data.readBigUInt64LE(156)) / 1e6;
    const createdAt = Number(data.readBigInt64LE(164));

    policies.push({
      pubkey: pubkey.toBase58(),
      user,
      marketRule,
      pmMarket,
      perpUser,
      perpMarketIndex,
      isLong,
      hedgeIsYes,
      entryPriceUsd,
      liquidationPriceUsd,
      hedgeStakeUsdc,
      createdAt,
    });
  }
  return policies;
}

const VELOCITY_ASSET_CODE: Record<VelocityRuleAsset, number> = { SOL: 0, BTC: 1, ETH: 2 };

export async function buildCreateVelocityMarketTx(params: {
  connection: Connection;
  payer: PublicKey;
  collateralMint: PublicKey;
  marketId: number;
  expiry: number;
  name: string;
  initialPriceBps: number;
  asset: VelocityRuleAsset;
  targetPriceUsd: number;
  isGreaterOrEqual: boolean;
  initialLiquidityUsdc: number;
}): Promise<{ tx: Transaction; marketPda: PublicKey; marketRulePda: PublicKey }> {
  const { deriveMarketPda, deriveYesMint, deriveNoMint, deriveMarketVault, deriveMetadataPda, METAPLEX_PROGRAM_ID } =
    await import("@pm-amm/sdk");
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const marketPda = deriveMarketPda(pmProgramId, params.marketId);
  const yesMint = deriveYesMint(pmProgramId, marketPda);
  const noMint = deriveNoMint(pmProgramId, marketPda);
  const vault = deriveMarketVault(pmProgramId, marketPda);
  const yesMetadata = deriveMetadataPda(yesMint);
  const noMetadata = deriveMetadataPda(noMint);
  const marketRulePda = deriveMarketRulePda(marketPda);
  const resolverAuthorityPda = deriveResolverAuthorityPda(marketPda);

  const disc = await anchorDiscriminator("create_velocity_market");
  const nameBytes = Buffer.from(params.name.slice(0, 64), "utf8");
  const data = Buffer.alloc(8 + 8 + 8 + 4 + nameBytes.length + 2 + 1 + 8 + 1 + 8 + 8);
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(params.marketId), o); o += 8;
  data.writeBigInt64LE(BigInt(params.expiry), o); o += 8;
  data.writeUInt32LE(nameBytes.length, o); o += 4;
  nameBytes.copy(data, o); o += nameBytes.length;
  data.writeUInt16LE(params.initialPriceBps, o); o += 2;
  data[o++] = VELOCITY_ASSET_CODE[params.asset];
  data.writeBigInt64LE(BigInt(Math.round(params.targetPriceUsd * 1e8)), o); o += 8;
  data[o++] = params.isGreaterOrEqual ? 1 : 0;
  data.writeBigUInt64LE(BigInt(Math.round(params.initialLiquidityUsdc * 1e6)), o); o += 8;
  data.writeBigUInt64LE(50_000_000n, o);

  const ix = new TransactionInstruction({
    programId: resolverProgramId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthorityPda, isSigner: false, isWritable: true },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: params.collateralMint, isSigner: false, isWritable: false },
      { pubkey: yesMint, isSigner: false, isWritable: true },
      { pubkey: noMint, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: yesMetadata, isSigner: false, isWritable: true },
      { pubkey: noMetadata, isSigner: false, isWritable: true },
      { pubkey: pmProgramId, isSigner: false, isWritable: false },
      { pubkey: METAPLEX_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(ix);
  tx.feePayer = params.payer;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, marketPda, marketRulePda };
}

export async function buildCreateEventMarketTx(params: {
  connection: Connection;
  payer: PublicKey;
  collateralMint: PublicKey;
  marketId: number;
  expiry: number;
  name: string;
  initialPriceBps: number;
  sourceUrl: string;
  conditionText: string;
  eventYesOnMatch: boolean;
  initialLiquidityUsdc: number;
}): Promise<{ tx: Transaction; marketPda: PublicKey; marketRulePda: PublicKey }> {
  const { deriveMarketPda, deriveYesMint, deriveNoMint, deriveMarketVault, deriveMetadataPda, METAPLEX_PROGRAM_ID } =
    await import("@pm-amm/sdk");
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const marketPda = deriveMarketPda(pmProgramId, params.marketId);
  const yesMint = deriveYesMint(pmProgramId, marketPda);
  const noMint = deriveNoMint(pmProgramId, marketPda);
  const vault = deriveMarketVault(pmProgramId, marketPda);
  const yesMetadata = deriveMetadataPda(yesMint);
  const noMetadata = deriveMetadataPda(noMint);
  const marketRulePda = deriveMarketRulePda(marketPda);
  const resolverAuthorityPda = deriveResolverAuthorityPda(marketPda);

  const condDigest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${params.sourceUrl}|${params.conditionText}`)
  );
  const conditionHash = Buffer.from(new Uint8Array(condDigest));
  const disc = await anchorDiscriminator("create_event_market");
  const nameBytes = Buffer.from(params.name.slice(0, 64), "utf8");
  const urlBytes = Buffer.from(params.sourceUrl.slice(0, 128), "utf8");

  const data = Buffer.alloc(
    8 + 8 + 8 + 4 + nameBytes.length + 2 + 4 + urlBytes.length + 32 + 1 + 8 + 8
  );
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(params.marketId), o); o += 8;
  data.writeBigInt64LE(BigInt(params.expiry), o); o += 8;
  data.writeUInt32LE(nameBytes.length, o); o += 4;
  nameBytes.copy(data, o); o += nameBytes.length;
  data.writeUInt16LE(params.initialPriceBps, o); o += 2;
  data.writeUInt32LE(urlBytes.length, o); o += 4;
  urlBytes.copy(data, o); o += urlBytes.length;
  conditionHash.copy(data, o); o += 32;
  data[o++] = params.eventYesOnMatch ? 1 : 0;
  data.writeBigUInt64LE(BigInt(Math.round(params.initialLiquidityUsdc * 1e6)), o); o += 8;
  data.writeBigUInt64LE(50_000_000n, o);

  const ix = new TransactionInstruction({
    programId: resolverProgramId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthorityPda, isSigner: false, isWritable: true },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: params.collateralMint, isSigner: false, isWritable: false },
      { pubkey: yesMint, isSigner: false, isWritable: true },
      { pubkey: noMint, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: yesMetadata, isSigner: false, isWritable: true },
      { pubkey: noMetadata, isSigner: false, isWritable: true },
      { pubkey: pmProgramId, isSigner: false, isWritable: false },
      { pubkey: METAPLEX_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(ix);
  tx.feePayer = params.payer;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, marketPda, marketRulePda };
}

export async function buildResolveWithZkTlsTx(params: {
  connection: Connection;
  payer: PublicKey;
  pmMarket: PublicKey;
  claimInfoHash: Uint8Array;
  proofSignature: Uint8Array;
  proofPayload: Uint8Array;
  conditionMatched: boolean;
  witnessPublicKey?: PublicKey;
  reclaimVerifier?: PublicKey;
}): Promise<{ tx: Transaction; marketRulePda: PublicKey }> {
  if (params.claimInfoHash.length !== 32) {
    throw new Error(`claimInfoHash must be 32 bytes, got ${params.claimInfoHash.length}`);
  }
  if (params.proofSignature.length !== 64) {
    throw new Error(`proofSignature must be 64 bytes, got ${params.proofSignature.length}`);
  }
  if (params.proofPayload.length === 0) {
    throw new Error("proofPayload must not be empty");
  }

  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const marketRulePda = deriveMarketRulePda(params.pmMarket);
  const resolverAuthorityPda = deriveResolverAuthorityPda(params.pmMarket);
  const reclaimVerifier = params.reclaimVerifier ?? deriveReclaimVerifierPda();
  const witnessPubkey = params.witnessPublicKey ?? params.payer;

  const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
    publicKey: witnessPubkey.toBytes(),
    message: params.claimInfoHash,
    signature: params.proofSignature,
  });

  const disc = await anchorDiscriminator("resolve_with_zktls");
  const payloadLen = params.proofPayload.length;
  const data = Buffer.alloc(8 + 32 + 64 + 4 + payloadLen + 1);
  let o = 0;
  disc.copy(data, o); o += 8;
  Buffer.from(params.claimInfoHash).copy(data, o); o += 32;
  Buffer.from(params.proofSignature).copy(data, o); o += 64;
  data.writeUInt32LE(payloadLen, o); o += 4;
  Buffer.from(params.proofPayload).copy(data, o); o += payloadLen;
  data[o] = params.conditionMatched ? 1 : 0;

  const ix = new TransactionInstruction({
    programId: resolverProgramId,
    keys: [
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: params.pmMarket, isSigner: false, isWritable: true },
      { pubkey: reclaimVerifier, isSigner: false, isWritable: false },
      { pubkey: pmProgramId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(ed25519Ix, ix);
  tx.feePayer = params.payer;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, marketRulePda };
}

/** Builds `admin_resolve_after_grace` tx for In-Review zkTLS markets after the 24h post-expiry grace period. */
export async function buildAdminResolveAfterGraceTx(params: {
  connection: Connection;
  admin: PublicKey;
  pmMarket: PublicKey;
  yesWins: boolean;
  reclaimVerifier?: PublicKey;
}): Promise<{ tx: Transaction; marketRulePda: PublicKey }> {
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const marketRulePda = deriveMarketRulePda(params.pmMarket);
  const resolverAuthorityPda = deriveResolverAuthorityPda(params.pmMarket);
  const reclaimVerifier = params.reclaimVerifier ?? deriveReclaimVerifierPda();

  const disc = await anchorDiscriminator("admin_resolve_after_grace");
  const data = Buffer.alloc(9);
  disc.copy(data, 0);
  data[8] = params.yesWins ? 1 : 0;

  const ix = new TransactionInstruction({
    programId: resolverProgramId,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: false },
      { pubkey: reclaimVerifier, isSigner: false, isWritable: false },
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: params.pmMarket, isSigner: false, isWritable: true },
      { pubkey: pmProgramId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(ix);
  tx.feePayer = params.admin;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, marketRulePda };
}

/**
 * Builds a `trea_hedge::register_hedge_policy` tx only if the pm-AMM market has a valid
 * `MarketRule` PDA, no existing `HedgePolicy` PDA for this user, and compatible strike/direction.
 */
export async function buildRegisterHedgePolicyTx(params: {
  connection: Connection;
  user: PublicKey;
  pmMarket: PublicKey;
  perpMarketIndex: number;
  isLong: boolean;
  hedgeIsYes: boolean;
  entryPriceUsd: number;
  liquidationPriceUsd: number;
  hedgeStakeRaw: bigint;
}): Promise<{ tx: Transaction; hedgePolicyPda: PublicKey } | null> {
  if (params.isLong === params.hedgeIsYes || params.hedgeStakeRaw <= 0n) {
    return null;
  }

  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const marketRulePda = deriveMarketRulePda(params.pmMarket);
  const hedgePolicyPda = deriveHedgePolicyPda(params.user, marketRulePda);

  const [marketRuleInfo, hedgePolicyInfo] = await Promise.all([
    params.connection.getAccountInfo(marketRulePda, "confirmed"),
    params.connection.getAccountInfo(hedgePolicyPda, "confirmed"),
  ]);

  if (!marketRuleInfo || marketRuleInfo.data.length < 118 || hedgePolicyInfo) {
    return null;
  }

  // MarketRule layout: 8 disc + 32 market + 32 creator + 32 feed_id + 8 target_price + 4 target_exponent + 2 max_conf_bps + 8 expiry + 1 resolved
  const ruleData = Buffer.from(marketRuleInfo.data);
  const targetPriceRaw = ruleData.readBigInt64LE(104);
  const targetExponent = ruleData.readInt32LE(112);
  const resolved = ruleData[126] === 1;
  if (resolved || targetPriceRaw <= 0n) {
    return null;
  }

  const scale = Math.pow(10, Math.abs(targetExponent));
  const entryPriceRaw = BigInt(Math.max(1, Math.round(params.entryPriceUsd * scale)));
  const liqPriceRaw = BigInt(Math.max(1, Math.round(params.liquidationPriceUsd * scale)));

  if (params.isLong && (targetPriceRaw > entryPriceRaw || liqPriceRaw > entryPriceRaw)) {
    return null;
  }
  if (!params.isLong && (targetPriceRaw < entryPriceRaw || liqPriceRaw < entryPriceRaw)) {
    return null;
  }

  const [perpUserPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("perp_pos"), params.user.toBuffer()],
    new PublicKey(TREA_PERPS_PROGRAM_ID)
  );

  const disc = await anchorDiscriminator("register_hedge_policy");
  const data = Buffer.alloc(44);
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeUInt16LE(params.perpMarketIndex, o); o += 2;
  data[o++] = params.isLong ? 1 : 0;
  data[o++] = params.hedgeIsYes ? 1 : 0;
  data.writeBigInt64LE(entryPriceRaw, o); o += 8;
  data.writeBigInt64LE(liqPriceRaw, o); o += 8;
  data.writeBigUInt64LE(params.hedgeStakeRaw, o); o += 8;
  data.writeBigUInt64LE(0n, o); // escrow_bond_lamports

  const ix = new TransactionInstruction({
    programId: resolverProgramId,
    keys: [
      { pubkey: params.user, isSigner: true, isWritable: true },
      { pubkey: marketRulePda, isSigner: false, isWritable: false },
      { pubkey: hedgePolicyPda, isSigner: false, isWritable: true },
      { pubkey: perpUserPda, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(ix);
  tx.feePayer = params.user;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, hedgePolicyPda };
}

const SOLANA_MAX_PACKET_BYTES = 1232;

export type AtomicPerpHedgeResult =
  | {
      atomicReady: true;
      tx: VersionedTransaction;
      serializedBytes: number;
      policyRegistered: boolean;
      usedAlt: boolean;
    }
  | {
      atomicReady: false;
      reason: "exceeds_1232_bytes" | "build_failed";
      serializedBytes: number;
      policyRegistered: boolean;
    };

/**
 * Combines Velocity Perps order instructions, `pm_amm::swap` raw instruction, and
 * optional `trea_hedge::register_hedge_policy` into one atomic `VersionedTransaction`.
 * Falls back cleanly if the compiled packet exceeds Solana's 1232-byte limit.
 */
export async function buildAtomicPerpHedgeTx(params: {
  connection: Connection;
  payer: PublicKey;
  perpTx: Transaction | VersionedTransaction;
  pmClient: PmAmmClient;
  pmMarket: PublicKey;
  direction: "usdcToYes" | "usdcToNo";
  amountInRaw: number;
  minOutputRaw: number;
  registerPolicyParams?: {
    perpMarketIndex: number;
    isLong: boolean;
    hedgeIsYes: boolean;
    entryPriceUsd: number;
    liquidationPriceUsd: number;
  };
  addressLookupTables?: AddressLookupTableAccount[];
}): Promise<AtomicPerpHedgeResult> {
  if ("version" in params.perpTx) {
    return {
      atomicReady: false,
      reason: "build_failed",
      serializedBytes: 0,
      policyRegistered: false,
    };
  }

  const [marketAccount, onChainNow] = await Promise.all([
    params.pmClient.fetchMarket(params.pmMarket),
    fetchOnChainClockSeconds(params.connection),
  ]);
  if (!marketAccount || !isMarketTradeable(marketAccount, onChainNow)) {
    return {
      atomicReady: false,
      reason: "build_failed",
      serializedBytes: 0,
      policyRegistered: false,
    };
  }
  let safeMinOutput = params.minOutputRaw;
  try {
    const freshQuote = quoteSwap(marketAccount, params.direction, params.amountInRaw, onChainNow);
    safeMinOutput = Math.max(1, minOutput(freshQuote, 500));
  } catch {
    return {
      atomicReady: false,
      reason: "build_failed",
      serializedBytes: 0,
      policyRegistered: false,
    };
  }

  const preSwapIxs = await buildPmAmmSwapPreIxs(
    params.connection,
    params.payer,
    params.pmMarket,
    marketAccount
  );

  const swapIx = await params.pmClient.ix.swap({
    signer: params.payer,
    market: params.pmMarket,
    direction: params.direction,
    amountIn: params.amountInRaw,
    minOutput: safeMinOutput,
    creatorAuthority: marketAccount.authority,
    collateralMint: marketAccount.collateralMint,
  });

  let policyInstructions: TransactionInstruction[] = [];
  let policyRegistered = false;
  if (params.registerPolicyParams) {
    const policyBuilt = await buildRegisterHedgePolicyTx({
      connection: params.connection,
      user: params.payer,
      pmMarket: params.pmMarket,
      perpMarketIndex: params.registerPolicyParams.perpMarketIndex,
      isLong: params.registerPolicyParams.isLong,
      hedgeIsYes: params.registerPolicyParams.hedgeIsYes,
      entryPriceUsd: params.registerPolicyParams.entryPriceUsd,
      liquidationPriceUsd: params.registerPolicyParams.liquidationPriceUsd,
      hedgeStakeRaw: BigInt(params.amountInRaw),
    }).catch(() => null);
    if (policyBuilt) {
      policyInstructions = policyBuilt.tx.instructions;
      policyRegistered = true;
    }
  }

  const allInstructions = [
    ...params.perpTx.instructions,
    ...preSwapIxs,
    swapIx,
    ...policyInstructions,
  ];
  const { blockhash } = await params.connection.getLatestBlockhash("confirmed");
  const alts = params.addressLookupTables ?? [];
  const messageV0 = new TransactionMessage({
    payerKey: params.payer,
    recentBlockhash: blockhash,
    instructions: allInstructions,
  }).compileToV0Message(alts);

  const vTx = new VersionedTransaction(messageV0);
  let serializedBytes: number;
  try {
    serializedBytes = vTx.serialize().length;
  } catch {
    return {
      atomicReady: false,
      reason: "exceeds_1232_bytes",
      serializedBytes: SOLANA_MAX_PACKET_BYTES + 1,
      policyRegistered: false,
    };
  }
  if (serializedBytes > SOLANA_MAX_PACKET_BYTES) {
    return {
      atomicReady: false,
      reason: "exceeds_1232_bytes",
      serializedBytes,
      policyRegistered: false,
    };
  }

  return {
    atomicReady: true,
    tx: vTx,
    serializedBytes,
    policyRegistered,
    usedAlt: alts.length > 0,
  };
}

export async function buildCreateTreaOracleMarketTx(params: {
  connection: Connection;
  payer: PublicKey;
  collateralMint: PublicKey;
  marketId: number;
  expiry: number;
  name: string;
  initialPriceBps: number;
  cgId: string;
  targetPriceUsd: number;
  isGreaterOrEqual?: boolean;
}): Promise<{ tx: Transaction; marketPda: PublicKey; marketRulePda: PublicKey }> {
  const { deriveMarketPda, deriveYesMint, deriveNoMint, deriveMarketVault, deriveMetadataPda, METAPLEX_PROGRAM_ID } =
    await import("@pm-amm/sdk");
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const resolverProgramId = new PublicKey(PERP_PM_RESOLVER_PROGRAM_ID);
  const marketPda = deriveMarketPda(pmProgramId, params.marketId);
  const yesMint = deriveYesMint(pmProgramId, marketPda);
  const noMint = deriveNoMint(pmProgramId, marketPda);
  const vault = deriveMarketVault(pmProgramId, marketPda);
  const yesMetadata = deriveMetadataPda(yesMint);
  const noMetadata = deriveMetadataPda(noMint);
  const marketRulePda = deriveMarketRulePda(marketPda);
  const resolverAuthorityPda = deriveResolverAuthorityPda(marketPda);

  const cgFeedDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(params.cgId));
  const feedBytes = Buffer.from(new Uint8Array(cgFeedDigest));
  const targetPriceE8 = BigInt(Math.round(params.targetPriceUsd * 1e8));
  const isGreaterOrEqual = params.isGreaterOrEqual ?? true;

  const disc = await anchorDiscriminator("create_trea_oracle_market");
  const nameBytes = Buffer.from(params.name.slice(0, 64), "utf8");
  const data = Buffer.alloc(8 + 8 + 8 + 4 + nameBytes.length + 2 + 32 + 8 + 1 + 8);
  let o = 0;
  disc.copy(data, o); o += 8;
  data.writeBigUInt64LE(BigInt(params.marketId), o); o += 8;
  data.writeBigInt64LE(BigInt(params.expiry), o); o += 8;
  data.writeUInt32LE(nameBytes.length, o); o += 4;
  nameBytes.copy(data, o); o += nameBytes.length;
  data.writeUInt16LE(params.initialPriceBps, o); o += 2;
  feedBytes.copy(data, o); o += 32;
  data.writeBigInt64LE(targetPriceE8, o); o += 8;
  data[o++] = isGreaterOrEqual ? 1 : 0;
  data.writeBigUInt64LE(50_000_000n, o);

  const ix = new TransactionInstruction({
    programId: resolverProgramId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthorityPda, isSigner: false, isWritable: true },
      { pubkey: marketPda, isSigner: false, isWritable: true },
      { pubkey: params.collateralMint, isSigner: false, isWritable: false },
      { pubkey: yesMint, isSigner: false, isWritable: true },
      { pubkey: noMint, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: yesMetadata, isSigner: false, isWritable: true },
      { pubkey: noMetadata, isSigner: false, isWritable: true },
      { pubkey: pmProgramId, isSigner: false, isWritable: false },
      { pubkey: METAPLEX_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });

  const tx = new Transaction().add(ix);
  tx.feePayer = params.payer;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash("confirmed")).blockhash;
  return { tx, marketPda, marketRulePda };
}

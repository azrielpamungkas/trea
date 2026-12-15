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
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMint,
  getAssociatedTokenAddressSync,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { AnchorProvider, type Wallet } from "@anchor-lang/core";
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
import { PM_AMM_PROGRAM_ID } from "../web/src/config";
import { minOutput, quoteSwap } from "../web/src/lib/predictive";
import {
  buildAllocateToMarketTx,
  buildDepositVaultTx,
  buildInitializeLpVaultTx,
  fetchLpVault,
  fetchVaultDepositor,
} from "../web/src/lib/lpVault";

const DEVNET_RPC = process.env.TREA_DEVNET_RPC_URL || "https://api.devnet.solana.com";
const TREA_HEDGE_PROGRAM_ID = new PublicKey("2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa");

function loadKeypair(filePath: string): Keypair {
  const resolved = filePath.startsWith("~/")
    ? path.join(os.homedir(), filePath.slice(2))
    : filePath;
  const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function makeWallet(kp: Keypair): Wallet {
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async (tx) => {
      if ("version" in tx) tx.sign([kp]);
      else tx.partialSign(kp);
      return tx;
    },
    signAllTransactions: async (txs) => {
      for (const tx of txs) {
        if ("version" in tx) tx.sign([kp]);
        else tx.partialSign(kp);
      }
      return txs;
    },
  } as unknown as Wallet;
}

function explorerTx(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

function anchorDisc(name: string): Buffer {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

async function getChainNow(conn: Connection): Promise<number> {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (info?.data && info.data.length >= 40) {
    return Number(info.data.readBigInt64LE(32));
  }
  return Math.floor(Date.now() / 1000);
}

async function createTreaOracleMarket(params: {
  conn: Connection;
  payerKp: Keypair;
  collateralMint: PublicKey;
  cgId: string;
  symbol: string;
  targetPriceUsd: number;
  expirySec: number;
}): Promise<{ marketPda: PublicKey; sig: string }> {
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const marketId = randomU48();
  const marketPda = deriveMarketPda(pmProgramId, marketId);
  const yesMint = deriveYesMint(pmProgramId, marketPda);
  const noMint = deriveNoMint(pmProgramId, marketPda);
  const vault = deriveMarketVault(pmProgramId, marketPda);
  const yesMetadata = deriveMetadataPda(yesMint);
  const noMetadata = deriveMetadataPda(noMint);
  const [marketRulePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("market_rule"), marketPda.toBuffer()],
    TREA_HEDGE_PROGRAM_ID
  );
  const [resolverAuthPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("authority"), marketPda.toBuffer()],
    TREA_HEDGE_PROGRAM_ID
  );
  const feedId = crypto.createHash("sha256").update(params.cgId).digest();

  const name = `${params.symbol} >= $${params.targetPriceUsd} (Devnet)`.slice(0, 64);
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
  data[o++] = 1;
  data.writeBigUInt64LE(50_000_000n, o); o += 8;
  cgIdBuf.copy(data, o);

  const ix = new TransactionInstruction({
    programId: TREA_HEDGE_PROGRAM_ID,
    keys: [
      { pubkey: params.payerKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: marketRulePda, isSigner: false, isWritable: true },
      { pubkey: resolverAuthPda, isSigner: false, isWritable: true },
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

  const sig = await sendAndConfirmTransaction(params.conn, new Transaction().add(ix), [params.payerKp], {
    commitment: "confirmed",
  });
  return { marketPda, sig };
}

async function main() {
  const keypairPath = process.env.KEEPER_KEYPAIR_PATH || "~/.config/solana/id.json";
  const kp = loadKeypair(keypairPath);
  const conn = new Connection(DEVNET_RPC, "confirmed");
  console.log(`[devnet-e2e] wallet: ${kp.publicKey.toBase58()} on ${DEVNET_RPC}`);

  // 1. Create Devnet 6-decimal test USDC mint and mint 1,000 USDC
  const testUsdcMint = await createMint(conn, kp, kp.publicKey, null, 6);
  const userUsdcAta = getAssociatedTokenAddressSync(testUsdcMint, kp.publicKey);
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, userUsdcAta, kp.publicKey, testUsdcMint)
    ),
    [kp],
    { commitment: "confirmed" }
  );
  await mintTo(conn, kp, testUsdcMint, userUsdcAta, kp, 1_000_000_000n);
  console.log(`[devnet-e2e] test USDC mint: ${testUsdcMint.toBase58()} (minted 1000 USDC)`);

  // 2. Initialize LpVault & deposit 500 USDC
  const vaultId = randomU48() % 1_000_000;
  const initVaultTx = await buildInitializeLpVaultTx({
    connection: conn,
    adminAuthority: kp.publicKey,
    keeperAuthority: kp.publicKey,
    collateralMint: testUsdcMint,
    vaultId,
    name: "Devnet Trea LP",
    maxAllocationPerMarketBps: 5000,
    minIdleBufferBps: 1000,
    minSecondsToExpiry: 120,
    allocCooldownSecs: 0,
    operatorFeeBps: 1000,
    isProtocol: false,
  });
  const initVaultSig = await sendAndConfirmTransaction(conn, initVaultTx.tx, [kp], { commitment: "confirmed" });
  console.log(`[devnet-e2e] 1. LpVault initialized (${initVaultTx.vaultPda.toBase58()}): ${explorerTx(initVaultSig)}`);

  const depTx = await buildDepositVaultTx({
    owner: kp.publicKey,
    collateralMint: testUsdcMint,
    vaultId,
    amountUsdc: 500,
  });
  const depSig = await sendAndConfirmTransaction(conn, depTx, [kp], { commitment: "confirmed" });
  console.log(`[devnet-e2e] 2. Deposited 500 USDC into LpVault: ${explorerTx(depSig)}`);

  const vaultState = await fetchLpVault(conn, vaultId, testUsdcMint);
  const depositorState = await fetchVaultDepositor(conn, initVaultTx.vaultPda, kp.publicKey);
  if (!vaultState || vaultState.idleUsdcRaw !== 500_000_000n || !depositorState || depositorState.shares <= 0n) {
    throw new Error("Vault deposit verification failed");
  }
  console.log(
    `[devnet-e2e]    verified LpVault idleUsdc=${Number(vaultState.idleUsdcRaw) / 1e6}, depositor shares=${depositorState.shares.toString()}`
  );

  // 3. Create Outcomes market (TreaOracleFeed) & allocate 100 USDC from LpVault into pm_amm
  const nowSec = await getChainNow(conn);
  const created = await createTreaOracleMarket({
    conn,
    payerKp: kp,
    collateralMint: testUsdcMint,
    cgId: "solana",
    symbol: "SOL",
    targetPriceUsd: 50,
    expirySec: nowSec + 3600,
  });
  console.log(`[devnet-e2e] 3. Created Outcomes market (${created.marketPda.toBase58()}): ${explorerTx(created.sig)}`);

  const allocTx = await buildAllocateToMarketTx({
    keeperAuthority: kp.publicKey,
    collateralMint: testUsdcMint,
    vaultId,
    market: created.marketPda,
    amountUsdc: 100,
  });
  const allocSig = await sendAndConfirmTransaction(conn, allocTx, [kp], { commitment: "confirmed" });
  console.log(`[devnet-e2e] 4. Allocated 100 USDC from LpVault -> pm_amm: ${explorerTx(allocSig)}`);

  const vaultAfterAlloc = await fetchLpVault(conn, vaultId, testUsdcMint);
  if (
    !vaultAfterAlloc ||
    vaultAfterAlloc.allocatedUsdcRaw !== 100_000_000n ||
    vaultAfterAlloc.idleUsdcRaw !== 400_000_000n
  ) {
    throw new Error("Vault allocation accounting mismatch");
  }
  console.log(
    `[devnet-e2e]    verified LpVault idleUsdc=${Number(vaultAfterAlloc.idleUsdcRaw) / 1e6}, allocatedUsdc=${Number(vaultAfterAlloc.allocatedUsdcRaw) / 1e6}`
  );

  // 4. Execute Outcomes pm_amm swap (10 USDC -> YES outcome tokens)
  const provider = new AnchorProvider(conn, makeWallet(kp), { commitment: "confirmed" });
  const pmClient = PmAmmClient.fromProvider(provider, new PublicKey(PM_AMM_PROGRAM_ID), testUsdcMint, {
    commitment: "confirmed",
  });
  const marketAccount = await pmClient.fetchMarket(created.marketPda);
  if (!marketAccount) throw new Error("Failed to fetch pm_amm market on Devnet");
  const quoted = quoteSwap(marketAccount, "usdcToYes", 10_000_000, await getChainNow(conn));
  const minOutSafe =
    Number.isFinite(quoted.out) && quoted.out > 0 ? Math.max(1, Math.floor(quoted.out * 0.95)) : 1;
  console.log(`[devnet-e2e]    quoteSwap usdcToYes(10 USDC) -> estOut=${quoted.out}, minOut=${minOutSafe}`);
  const swapSig = await pmClient.send.swap(created.marketPda, "usdcToYes", 10_000_000, minOutSafe);
  console.log(`[devnet-e2e] 5. Swapped 10 USDC -> YES outcome tokens: ${explorerTx(swapSig)}`);

  const yesMint = deriveYesMint(new PublicKey(PM_AMM_PROGRAM_ID), created.marketPda);
  const yesAta = getAssociatedTokenAddressSync(yesMint, kp.publicKey);
  const yesBal = await conn.getTokenAccountBalance(yesAta, "confirmed");
  console.log(`[devnet-e2e]    verified YES token balance=${yesBal.value.uiAmountString}`);
  console.log("[devnet-e2e] ALL OUTCOMES + VAULT DEVNET CHECKS PASSED.");
}

main().catch((err) => {
  console.error("[devnet-e2e] failed:", err);
  process.exit(1);
});

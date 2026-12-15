import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { confirmSignature } from "./confirmTx";
import { PROTOCOL_DAO, PmAmmClient, deriveNoMint, deriveYesMint, type MarketAccount, type SwapDirection } from "@pm-amm/sdk";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { PM_AMM_COLLATERAL_MINT, PM_AMM_PROGRAM_ID, SPL_MINTS } from "../config";
import { invalidateMarketsCache } from "./predictive";
import { parseSolanaTxError } from "./solanaErrors";
import { makeMilestones, patchMilestone, type TradeMilestone } from "./tradeMilestones";
import { airdropSol, isSurfpoolRpc, surfpoolSetTokenAccount } from "./tradingAccount";

export const MIN_PM_AMM_SOL_LAMPORTS = 10_000_000; // 0.01 SOL for rent + fees
export const MIN_CREATE_MARKET_SOL_LAMPORTS = 25_000_000; // 0.025 SOL for market + rules rent
export const PM_AMM_HEAVY_CU = 1_400_000;
export const MIN_INITIAL_LIQUIDITY_USDC = 1;
const MAX_TX_BYTES = 1232;

export class InsufficientTradingSolError extends Error {
  readonly currentLamports: number;
  readonly requiredLamports: number;

  constructor(currentLamports: number, requiredLamports: number) {
    super(
      `Insufficient SOL in Trading Account (${(currentLamports / LAMPORTS_PER_SOL).toFixed(4)} SOL). Need at least ${(requiredLamports / LAMPORTS_PER_SOL).toFixed(3)} SOL for gas & ATA rent.`
    );
    this.name = "InsufficientTradingSolError";
    this.currentLamports = currentLamports;
    this.requiredLamports = requiredLamports;
  }
}

export function createTradingKeypairPmClient(
  connection: Connection,
  signerKeypair?: Keypair | null
): PmAmmClient {
  const kp = signerKeypair ?? Keypair.generate();
  const signerWallet = {
    publicKey: kp.publicKey,
    signTransaction: async <T extends { partialSign?: (...args: any[]) => void; sign?: (...args: any[]) => void }>(
      tx: T
    ) => {
      if (signerKeypair) {
        if ("version" in tx && typeof tx.sign === "function") tx.sign([signerKeypair]);
        else if (typeof tx.partialSign === "function") tx.partialSign(signerKeypair);
      }
      return tx;
    },
    signAllTransactions: async <
      T extends { partialSign?: (...args: any[]) => void; sign?: (...args: any[]) => void }
    >(
      txs: T[]
    ) => {
      if (signerKeypair) {
        for (const tx of txs) {
          if ("version" in tx && typeof tx.sign === "function") tx.sign([signerKeypair]);
          else if (typeof tx.partialSign === "function") tx.partialSign(signerKeypair);
        }
      }
      return txs;
    },
  } as unknown as Wallet;

  const provider = new AnchorProvider(connection, signerWallet, { commitment: "confirmed" });
  return PmAmmClient.fromProvider(
    provider,
    new PublicKey(PM_AMM_PROGRAM_ID),
    new PublicKey(PM_AMM_COLLATERAL_MINT)
  );
}

/**
 * Turns an opaque `SendTransactionError` into something actionable.
 *
 * "This program may not be used for executing instructions" means an instruction
 * named a program account that is missing or not executable on this cluster, so the
 * runtime rejects the tx before invoking anything and `getLogs()` returns []. Re-check
 * every instruction's program account and say which one is unusable.
 */
async function describeSendFailure(
  connection: Connection,
  tx: Transaction | VersionedTransaction,
  err: unknown
): Promise<string | null> {
  const ixs: TransactionInstruction[] =
    "version" in tx
      ? tx.message.compiledInstructions.map((ci) => {
        const programId = tx.message.staticAccountKeys[ci.programIdIndex];
        return {
          programId,
          keys: ci.accountKeyIndexes.map((i) => ({ pubkey: tx.message.staticAccountKeys[i], isSigner: false, isWritable: false })),
          data: new Uint8Array(ci.data),
        } as TransactionInstruction;
      })
      : tx.instructions;

  const seen = new Set<string>();
  for (const ix of ixs) {
    const key = ix.programId.toBase58();
    if (seen.has(key)) continue;
    seen.add(key);
    const info = await connection.getAccountInfo(ix.programId, "confirmed").catch(() => null);
    if (!info) {
      return `Program ${key} is not deployed on this cluster. Deploy it, or point the app at the cluster that has it.`;
    }
    if (!info.executable) {
      return `Account ${key} is not an executable program on this cluster.`;
    }
  }

  const raw = err instanceof Error ? err.message : String(err);
  if (raw && !/logs:\s*\[\]/i.test(raw) && !/may not be used for executing instructions/i.test(raw)) {
    return raw;
  }
  return null;
}

async function extractAndLogSimLogs(
  connection: Connection,
  tx: Transaction | VersionedTransaction,
  err: unknown
): Promise<string | null> {
  let logs: string[] | null = null;
  if (err && typeof err === "object") {
    const anyErr = err as { logs?: string[]; getLogs?: (c: Connection) => Promise<string[]> };
    if (Array.isArray(anyErr.logs) && anyErr.logs.length > 0) {
      logs = anyErr.logs;
    } else if (typeof anyErr.getLogs === "function") {
      logs = await anyErr.getLogs(connection).catch(() => null);
    }
  }
  if (!logs || logs.length === 0) {
    const sim =
      "version" in tx
        ? await connection.simulateTransaction(tx, { sigVerify: false }).catch(() => null)
        : await connection.simulateTransaction(tx).catch(() => null);
    if (sim?.value?.logs && sim.value.logs.length > 0) {
      logs = sim.value.logs;
    }
  }
  if (logs && logs.length > 0) {
    console.error("[pmAmmExec] Transaction simulation logs (up to 45 lines):", logs.slice(0, 45));
    return parseSolanaTxError(err, logs);
  }
  console.error("[pmAmmExec] Transaction failed without simulation logs:", err);
  const described = await describeSendFailure(connection, tx, err);
  return described ? parseSolanaTxError(described) : null;
}

function asReadableSendError(err: unknown, detail: string | null): Error {
  if (!detail) return err instanceof Error ? err : new Error(String(err));
  return new Error(detail);
}

export async function signAndSendTxWithKeypair(
  connection: Connection,
  tx: Transaction | VersionedTransaction,
  signer: Keypair
): Promise<string> {
  if ("version" in tx) {
    tx.sign([signer]);
    try {
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      return sig;
    } catch (err) {
      throw asReadableSendError(err, await extractAndLogSimLogs(connection, tx, err));
    }
  }

  tx.feePayer = signer.publicKey;
  if (!tx.recentBlockhash) {
    const latest = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = latest.blockhash;
    tx.partialSign(signer);
    try {
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      return sig;
    } catch (err) {
      throw asReadableSendError(err, await extractAndLogSimLogs(connection, tx, err));
    }
  }

  tx.partialSign(signer);
  try {
    const sig = await connection.sendRawTransaction(tx.serialize());
    await confirmSignature(connection, sig, "confirmed");
    return sig;
  } catch (err) {
    throw asReadableSendError(err, await extractAndLogSimLogs(connection, tx, err));
  }
}

export async function assertTradingAccountSolBalance(
  connection: Connection,
  tradingPubkey: PublicKey,
  minLamports = MIN_PM_AMM_SOL_LAMPORTS
): Promise<number> {
  const lamports = await connection.getBalance(tradingPubkey, "confirmed");
  if (lamports < minLamports) {
    throw new InsufficientTradingSolError(lamports, minLamports);
  }
  return lamports;
}

export async function buildPmAmmSwapPreIxs(
  connection: Connection,
  payer: PublicKey,
  market: PublicKey,
  marketAccount: Pick<MarketAccount, "authority" | "collateralMint">
): Promise<TransactionInstruction[]> {
  const programId = new PublicKey(PM_AMM_PROGRAM_ID);
  const yesMint = deriveYesMint(programId, market);
  const noMint = deriveNoMint(programId, market);
  const collateralMint = marketAccount.collateralMint;
  const authority = marketAccount.authority;

  const targets: Array<{ ata: PublicKey; owner: PublicKey; mint: PublicKey }> = [
    { ata: getAssociatedTokenAddressSync(collateralMint, payer, false), owner: payer, mint: collateralMint },
    { ata: getAssociatedTokenAddressSync(yesMint, payer, false), owner: payer, mint: yesMint },
    { ata: getAssociatedTokenAddressSync(noMint, payer, false), owner: payer, mint: noMint },
    { ata: getAssociatedTokenAddressSync(collateralMint, PROTOCOL_DAO, true), owner: PROTOCOL_DAO, mint: collateralMint },
  ];

  if (!authority.equals(payer)) {
    targets.push({
      ata: getAssociatedTokenAddressSync(collateralMint, authority, true),
      owner: authority,
      mint: collateralMint,
    });
  }

  const infos = await connection.getMultipleAccountsInfo(
    targets.map((t) => t.ata),
    "confirmed"
  );

  const ixs: TransactionInstruction[] = [];
  for (let i = 0; i < targets.length; i++) {
    if (!infos[i]) {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          payer,
          targets[i].ata,
          targets[i].owner,
          targets[i].mint
        )
      );
    }
  }
  return ixs;
}

export async function executePmAmmSwapWithKeypair(params: {
  connection: Connection;
  signer: Keypair;
  market: PublicKey;
  marketAccount?: Pick<MarketAccount, "authority" | "collateralMint">;
  direction: SwapDirection;
  amountInRaw: number;
  minOutputRaw: number;
  minSolLamports?: number;
}): Promise<string> {
  const { connection, signer, market, direction, amountInRaw, minOutputRaw } = params;
  await assertTradingAccountSolBalance(
    connection,
    signer.publicKey,
    params.minSolLamports ?? MIN_PM_AMM_SOL_LAMPORTS
  );

  const pmClient = createTradingKeypairPmClient(connection, signer);
  const marketAccount =
    params.marketAccount ?? (await pmClient.fetchMarket(market));
  if (!marketAccount) {
    throw new Error("pm-AMM market not found on-chain.");
  }

  if (direction === "usdcToYes" || direction === "usdcToNo") {
    const userCollateral = getAssociatedTokenAddressSync(
      marketAccount.collateralMint,
      signer.publicKey,
      false
    );
    const balRes = await connection.getTokenAccountBalance(userCollateral, "confirmed").catch(() => null);
    const availRaw = Number(balRes?.value?.amount ?? 0);
    if (availRaw < amountInRaw) {
      throw new Error(
        `Insufficient USDC in Trading Account (${(availRaw / 1_000_000).toFixed(2)} USDC available, ${(amountInRaw / 1_000_000).toFixed(2)} USDC required).`
      );
    }
  }

  const preIxs = await buildPmAmmSwapPreIxs(
    connection,
    signer.publicKey,
    market,
    marketAccount
  );
  const swapIx = await pmClient.ix.swap({
    signer: signer.publicKey,
    market,
    direction,
    amountIn: amountInRaw,
    minOutput: minOutputRaw,
    creatorAuthority: marketAccount.authority,
    collateralMint: marketAccount.collateralMint,
  });

  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: PM_AMM_HEAVY_CU }),
    ...preIxs,
    swapIx
  );
  const sig = await signAndSendTxWithKeypair(connection, tx, signer);
  invalidateMarketsCache();
  return sig;
}

async function buildDepositLiquidityIxs(params: {
  connection: Connection;
  signer: Keypair;
  market: PublicKey;
  amountUsdc: number;
  collateralMint: PublicKey;
}): Promise<TransactionInstruction[]> {
  const { connection, signer, market, amountUsdc, collateralMint } = params;
  const userCollateral = getAssociatedTokenAddressSync(collateralMint, signer.publicKey, false);
  const rawAmount = Math.round(amountUsdc * 1_000_000);
  const [ataInfo, balRes] = await Promise.all([
    connection.getAccountInfo(userCollateral, "confirmed"),
    connection.getTokenAccountBalance(userCollateral, "confirmed").catch(() => null),
  ]);
  const availRaw = Number(balRes?.value?.amount ?? 0);
  if (availRaw < rawAmount) {
    throw new Error(
      `Insufficient USDC in Trading Account (${(availRaw / 1_000_000).toFixed(2)} USDC available, ${amountUsdc.toFixed(2)} USDC required).`
    );
  }

  const pmClient = createTradingKeypairPmClient(connection, signer);
  const ixs: TransactionInstruction[] = [];
  if (!ataInfo) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        signer.publicKey,
        userCollateral,
        signer.publicKey,
        collateralMint
      )
    );
  }
  ixs.push(
    await pmClient.ix.depositLiquidity({
      signer: signer.publicKey,
      market,
      amount: rawAmount,
      collateralMint,
    })
  );
  return ixs;
}

export async function executePmAmmDepositLiquidityWithKeypair(params: {
  connection: Connection;
  signer: Keypair;
  market: PublicKey;
  amountUsdc: number;
  collateralMint?: PublicKey;
}): Promise<string> {
  const { connection, signer, market, amountUsdc } = params;
  await assertTradingAccountSolBalance(connection, signer.publicKey, MIN_PM_AMM_SOL_LAMPORTS);

  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const depositIxs = await buildDepositLiquidityIxs({
    connection,
    signer,
    market,
    amountUsdc,
    collateralMint,
  });

  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: PM_AMM_HEAVY_CU }),
    ...depositIxs
  );
  const sig = await signAndSendTxWithKeypair(connection, tx, signer);
  invalidateMarketsCache();
  return sig;
}

/**
 * Creates a prediction market and deposits initial liquidity in one atomic v0 transaction.
 * Fails fast if the transaction exceeds 1232 bytes or simulation fails (no 2-tx fallback).
 */
export async function executeCreateMarketBundleWithKeypair(params: {
  connection: Connection;
  signer: Keypair;
  marketPda: PublicKey;
  createIxs: TransactionInstruction[];
  amountUsdc: number;
  collateralMint?: PublicKey;
  onStepUpdate?: (steps: TradeMilestone[]) => void;
}): Promise<{ marketPda: PublicKey; signatures: string[]; atomic: boolean }> {
  const { connection, signer, marketPda, createIxs, amountUsdc, onStepUpdate } = params;
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);

  let steps: TradeMilestone[] = [];
  let activeIdx = 0;
  const emit = (next: TradeMilestone[]) => {
    steps = next;
    onStepUpdate?.(steps);
  };
  const markDone = (index: number, sig?: string) => {
    emit(patchMilestone(steps, index, { status: "done", txSignature: sig }, true));
    activeIdx = Math.min(index + 1, steps.length - 1);
  };
  const fail = (err: unknown): never => {
    const message = err instanceof Error ? err.message : String(err);
    if (steps.length > 0) emit(patchMilestone(steps, activeIdx, { status: "error", error: message }));
    throw err;
  };

  emit(makeMilestones(["Building Atomic Bundle", "Confirming Market + Liquidity On-Chain"]));

  try {
    if (!Number.isFinite(amountUsdc) || amountUsdc < MIN_INITIAL_LIQUIDITY_USDC) {
      throw new Error(`Initial liquidity must be at least $${MIN_INITIAL_LIQUIDITY_USDC} USDC.`);
    }
    await assertTradingAccountSolBalance(connection, signer.publicKey, MIN_CREATE_MARKET_SOL_LAMPORTS);
    const depositIxs = await buildDepositLiquidityIxs({
      connection,
      signer,
      market: marketPda,
      amountUsdc,
      collateralMint,
    });

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: signer.publicKey,
      recentBlockhash: blockhash,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: PM_AMM_HEAVY_CU }),
        ...createIxs,
        ...depositIxs,
      ],
    }).compileToV0Message();
    const atomicTx = new VersionedTransaction(msg);
    const byteLen = atomicTx.serialize().length;
    if (byteLen > MAX_TX_BYTES) {
      throw new Error(`Atomic Create Market + Liquidity exceeds Solana limit (${byteLen}/${MAX_TX_BYTES} bytes).`);
    }

    atomicTx.sign([signer]);
    const sim = await connection.simulateTransaction(atomicTx, { sigVerify: false });
    if (sim.value.err) {
      const logs = sim.value.logs ?? [];
      throw new Error(parseSolanaTxError(sim.value.err, logs));
    }

    markDone(0);
    const sig = await connection.sendRawTransaction(atomicTx.serialize());
    await confirmSignature(connection, sig, "confirmed");
    invalidateMarketsCache();
    markDone(1, sig);
    return { marketPda, signatures: [sig], atomic: true };
  } catch (err) {
    return fail(err);
  }
}

export async function executePmAmmClaimWinningsWithKeypair(params: {
  connection: Connection;
  signer: Keypair;
  market: PublicKey;
  collateralMint?: PublicKey;
}): Promise<string> {
  const { connection, signer, market } = params;
  await assertTradingAccountSolBalance(connection, signer.publicKey, 5_000_000);

  const programId = new PublicKey(PM_AMM_PROGRAM_ID);
  const collateralMint = params.collateralMint ?? new PublicKey(PM_AMM_COLLATERAL_MINT);
  const yesMint = deriveYesMint(programId, market);
  const noMint = deriveNoMint(programId, market);
  const payer = signer.publicKey;

  const targets = [
    { ata: getAssociatedTokenAddressSync(yesMint, payer, false), mint: yesMint },
    { ata: getAssociatedTokenAddressSync(noMint, payer, false), mint: noMint },
    { ata: getAssociatedTokenAddressSync(collateralMint, payer, false), mint: collateralMint },
  ];
  const infos = await connection.getMultipleAccountsInfo(
    targets.map((t) => t.ata),
    "confirmed"
  );

  const pmClient = createTradingKeypairPmClient(connection, signer);
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: PM_AMM_HEAVY_CU }),
  ];
  for (let i = 0; i < targets.length; i++) {
    if (!infos[i]) {
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(
          payer,
          targets[i].ata,
          payer,
          targets[i].mint
        )
      );
    }
  }
  ixs.push(
    await pmClient.ix.claimWinnings({
      signer: payer,
      market,
      collateralMint,
    })
  );

  const tx = new Transaction().add(...ixs);
  return signAndSendTxWithKeypair(connection, tx, signer);
}

export async function topUpTradingAccountSolFromMainWallet(params: {
  connection: Connection;
  tradingPubkey: PublicKey;
  mainWalletPubkey: PublicKey | null;
  sendTransaction?: ((tx: Transaction, connection: Connection) => Promise<string>) | null;
  amountSol?: number;
}): Promise<string> {
  const amountSol = params.amountSol ?? 0.05;
  if (isSurfpoolRpc()) {
    return airdropSol(params.connection, params.tradingPubkey.toBase58(), Math.max(amountSol, 1));
  }
  if (!params.mainWalletPubkey || !params.sendTransaction) {
    throw new Error("Connect your main Solana wallet to top up SOL to the Trading Account.");
  }
  const lamports = Math.round(amountSol * LAMPORTS_PER_SOL);
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: params.mainWalletPubkey,
      toPubkey: params.tradingPubkey,
      lamports,
    })
  );
  const sig = await params.sendTransaction(tx, params.connection);
  await confirmSignature(params.connection, sig, "confirmed");
  return sig;
}

export async function seedSurfpoolStablecoins(
  rpcUrl: string,
  tradingPubkey: PublicKey,
  usdcAmount: number,
  usdtAmount: number
): Promise<void> {
  const owner = tradingPubkey.toBase58();
  if (usdcAmount >= 0) await surfpoolSetTokenAccount(owner, SPL_MINTS.USDC, usdcAmount, 6, rpcUrl);
  if (usdtAmount >= 0) await surfpoolSetTokenAccount(owner, SPL_MINTS.USDT, usdtAmount, 6, rpcUrl);
}

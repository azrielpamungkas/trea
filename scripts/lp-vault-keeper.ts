/**
 * Off-chain Auto-LP Vault Keeper for `trea_hedge` + `pm_amm`.
 *
 * - Initializes the `LpVault` PDA if not yet created.
 * - Allocates idle Vault USDC (above `min_idle_buffer_bps`) into active `trea_hedge` markets
 *   whose pool depth is below `TARGET_POOL_DEPTH_USDC` and `secondsLeft >= minSecondsToExpiry`.
 * - Deallocates positions when a market is resolved or within `minSecondsToExpiry` of expiry.
 *
 * Run:
 *   npx tsx scripts/lp-vault-keeper.ts
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient, deriveLpPosition } from "@pm-amm/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction } from "@solana/web3.js";
import {
  PM_AMM_COLLATERAL_MINT as DEFAULT_PM_AMM_COLLATERAL_MINT,
  PM_AMM_PROGRAM_ID as DEFAULT_PM_AMM_PROGRAM_ID,
} from "../web/src/config";
import { envNum, envStr, loadRootEnv } from "./env";
import { fetchOnChainClockSeconds, marketState } from "../web/src/lib/predictive";
import { fetchMarketRulesMap } from "../web/src/lib/trea-hedge";
import {
  buildAllocateToMarketTx,
  buildDeallocateFromMarketTx,
  buildInitializeLpVaultTx,
  deriveVaultLpSignerPda,
  fetchAllVaultAllocations,
  fetchLpVault,
} from "../web/src/lib/lpVault";

loadRootEnv();

const RPC_URL = envStr(["SOLANA_RPC_URL"], "http://127.0.0.1:8899");
const POLL_MS = envNum("LP_KEEPER_POLL_MS", 15_000);
const TARGET_POOL_DEPTH_USDC = envNum("LP_TARGET_DEPTH_USDC", 200);
const MIN_ALLOCATE_USDC = envNum("LP_MIN_ALLOCATE_USDC", 5);
const PM_AMM_PROGRAM_ID = envStr("PM_AMM_PROGRAM_ID", DEFAULT_PM_AMM_PROGRAM_ID);
const PM_AMM_COLLATERAL_MINT = envStr("PM_AMM_COLLATERAL_MINT", DEFAULT_PM_AMM_COLLATERAL_MINT);
const VAULT_ID = envNum("LP_VAULT_ID", 0);
const INIT_MAX_ALLOC_BPS = envNum("LP_VAULT_MAX_ALLOC_PER_MARKET_BPS", 2500);
const INIT_MIN_IDLE_BPS = envNum("LP_VAULT_MIN_IDLE_BUFFER_BPS", 2000);
const INIT_MIN_SECONDS_TO_EXPIRY = envNum("LP_VAULT_MIN_SECONDS_TO_EXPIRY", 300);
const INIT_COOLDOWN_SECS = envNum("LP_VAULT_ALLOC_COOLDOWN_SECS", 60);
const RUN_ONCE = process.argv.includes("--once");

function loadKeypair(filePath: string): Keypair {
  const expanded = filePath.replace(/^~/, os.homedir());
  const raw = JSON.parse(fs.readFileSync(expanded, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

async function withRpcRetry<T>(fn: () => Promise<T>, attempts = 3, baseDelayMs = 600): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || err);
      const transient =
        msg.includes("Internal error") ||
        msg.includes("429") ||
        msg.includes("502") ||
        msg.includes("503") ||
        msg.includes("timeout");
      if (!transient || i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, baseDelayMs * (i + 1)));
    }
  }
  throw lastErr;
}

async function runTick(connection: Connection, keeper: Keypair, pmClient: PmAmmClient): Promise<void> {
  const collateralMint = new PublicKey(PM_AMM_COLLATERAL_MINT);
  let vault = await fetchLpVault(connection, VAULT_ID, collateralMint);
  if (!vault) {
    console.log(`[lp-keeper] Initializing LpVault #${VAULT_ID}...`);
    const { tx, vaultPda } = await buildInitializeLpVaultTx({
      vaultId: VAULT_ID,
      name: VAULT_ID === 0 ? "Trea Auto-LP Vault" : `Community Vault #${VAULT_ID}`,
      operatorFeeBps: 0,
      adminAuthority: keeper.publicKey,
      keeperAuthority: keeper.publicKey,
      collateralMint,
      maxAllocationPerMarketBps: INIT_MAX_ALLOC_BPS,
      minIdleBufferBps: INIT_MIN_IDLE_BPS,
      minSecondsToExpiry: INIT_MIN_SECONDS_TO_EXPIRY,
      allocCooldownSecs: INIT_COOLDOWN_SECS,
    });
    const sig = await sendAndConfirmTransaction(connection, tx, [keeper]);
    console.log(`[lp-keeper] LpVault initialized: ${vaultPda.toBase58()} (${sig})`);
    vault = await fetchLpVault(connection, VAULT_ID, collateralMint);
    if (!vault) return;
  }

  if (vault.paused) {
    console.log("[lp-keeper] Vault is paused. Skipping tick.");
    return;
  }

  if (!vault.keeperAuthority.equals(keeper.publicKey)) {
    console.warn(
      `[lp-keeper] Keeper mismatch: vault.keeperAuthority=${vault.keeperAuthority.toBase58()}, ` +
        `local keeper=${keeper.publicKey.toBase58()}. Update keeper in /vaults UI to ${keeper.publicKey.toBase58()}.`
    );
    return;
  }

  // Run getProgramAccounts queries sequentially with retry to avoid hosted Surfpool Internal error bursts.
  let nowSec = await withRpcRetry(() => fetchOnChainClockSeconds(connection));
  const rulesMap = await withRpcRetry(() => fetchMarketRulesMap(connection));
  let allocations = await withRpcRetry(() => fetchAllVaultAllocations(connection, vault.publicKey));

  let allocByMarket = new Map(allocations.map((a) => [a.market.toBase58(), a]));
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const lpSignerPda = deriveVaultLpSignerPda(vault.publicKey);
  const readRawAta = async (mintPk: PublicKey): Promise<bigint> => {
    try {
      const ata = getAssociatedTokenAddressSync(mintPk, lpSignerPda, true);
      const bal = await connection.getTokenAccountBalance(ata, "confirmed");
      return BigInt(bal.value.amount ?? "0");
    } catch {
      return 0n;
    }
  };

  // 1. Deallocate resolved, expired, or near-expiry allocations (withdraw shares -> redeem/claim USDC)
  let didDeallocate = false;
  for (const alloc of allocations) {
    if (!alloc.active) continue;
    const rule = rulesMap.get(alloc.market.toBase58());
    if (!rule) continue;
    const secsLeft = rule.expiry - nowSec;
    if (!rule.resolved && secsLeft > vault.minSecondsToExpiry) continue;

    const isEnded = rule.resolved || secsLeft <= 0;
    if (!isEnded && alloc.lastActionTs > 0 && nowSec - alloc.lastActionTs < vault.allocCooldownSecs) {
      continue;
    }

    const lpPda = deriveLpPosition(pmProgramId, alloc.market, lpSignerPda);
    const [lp, mkt] = await Promise.all([
      pmClient.accounts.lpPosition.fetchNullable(lpPda).catch(() => null),
      pmClient.fetchMarket(alloc.market).catch(() => null),
    ]);
    const isResolved = rule.resolved || Boolean(mkt?.resolved);
    const sharesToBurn = !isResolved && lp ? BigInt(lp.shares.toString()) : 0n;
    let withdrewThisTick = false;

    if (sharesToBurn > 0n) {
      try {
        const withdrawTx = await buildDeallocateFromMarketTx({
          vaultId: VAULT_ID,
          caller: keeper.publicKey,
          market: alloc.market,
          sharesToBurn,
          redeemAmountRaw: 0n,
          isClaimWinnings: false,
          collateralMint,
        });
        const sig = await sendAndConfirmTransaction(connection, withdrawTx, [keeper]);
        didDeallocate = true;
        withdrewThisTick = true;
        console.log(
          `[lp-keeper] Withdrew ${sharesToBurn.toString()} LP shares from ${alloc.market.toBase58().slice(0, 8)} (${sig})`
        );
      } catch (err: any) {
        console.warn(`[lp-keeper] Withdraw shares failed for ${alloc.market.toBase58()}:`, err?.message);
        continue;
      }
    }

    // On-chain deallocate_from_market updates alloc.last_action_ts when !is_ended;
    // wait for cooldown (or expiry) before sending the follow-up redeem tx.
    if (withdrewThisTick && !isEnded && vault.allocCooldownSecs > 0) {
      continue;
    }

    const [yesBal, noBal] = await Promise.all([
      readRawAta(pmClient.yesMint(alloc.market)),
      readRawAta(pmClient.noMint(alloc.market)),
    ]);
    const canClaim = rule.resolved && Boolean(mkt?.resolved);
    const redeemAmt = canClaim
      ? mkt?.winningSide === 1
        ? yesBal
        : mkt?.winningSide === 2
          ? noBal
          : 0n
      : !isResolved
        ? yesBal < noBal
          ? yesBal
          : noBal
        : 0n;

    if (redeemAmt > 0n) {
      try {
        const redeemTx = await buildDeallocateFromMarketTx({
          vaultId: VAULT_ID,
          caller: keeper.publicKey,
          market: alloc.market,
          sharesToBurn: 0n,
          redeemAmountRaw: redeemAmt,
          isClaimWinnings: canClaim,
          collateralMint,
        });
        const sig = await sendAndConfirmTransaction(connection, redeemTx, [keeper]);
        didDeallocate = true;
        console.log(
          `[lp-keeper] ${canClaim ? "Claimed" : "Redeemed"} ${redeemAmt.toString()} raw from ${alloc.market.toBase58().slice(0, 8)} (${sig})`
        );
      } catch (err: any) {
        console.warn(`[lp-keeper] Redeem/claim failed for ${alloc.market.toBase58()}:`, err?.message);
      }
    }
  }

  // Re-fetch vault & allocations after deallocation so freed idle USDC rotates immediately in the same tick.
  if (didDeallocate) {
    const refreshedVault = await withRpcRetry(() => fetchLpVault(connection, VAULT_ID, collateralMint));
    const refreshedAllocs = await withRpcRetry(() => fetchAllVaultAllocations(connection, vault.publicKey));
    const refreshedClock = await withRpcRetry(() => fetchOnChainClockSeconds(connection));
    if (refreshedVault) vault = refreshedVault;
    allocations = refreshedAllocs;
    allocByMarket = new Map(allocations.map((a) => [a.market.toBase58(), a]));
    nowSec = refreshedClock;
  }

  // 2. Allocate idle buffer excess into thin active / new predictive markets
  const totalAssets = Number(vault.totalAssetsRaw) / 1e6;
  const minIdle = (totalAssets * vault.minIdleBufferBps) / 10_000;
  let availableToDeploy = Number(vault.idleUsdcRaw) / 1e6 - minIdle;
  if (availableToDeploy < MIN_ALLOCATE_USDC) return;

  const maxPerMarket = (totalAssets * vault.maxAllocationPerMarketBps) / 10_000;
  const ns = pmClient.program.account as unknown as {
    market: { all(): Promise<Array<{ publicKey: PublicKey; account: any }>> };
  };
  const allMarkets = await withRpcRetry(() => ns.market.all());

  const candidates = allMarkets
    .map((m) => {
      const addr = m.publicKey.toBase58();
      const rule = rulesMap.get(addr);
      if (!rule || rule.resolved) return null;

      const st = marketState(m.account, nowSec);
      const ruleSecsLeft = rule.expiry - nowSec;
      if (st.resolved || st.expired || st.secondsLeft < vault.minSecondsToExpiry || ruleSecsLeft < vault.minSecondsToExpiry) {
        return null;
      }

      const poolDepth = (st.x + st.y) / 2_000_000;
      if (poolDepth >= TARGET_POOL_DEPTH_USDC) return null;

      const existing = allocByMarket.get(addr);
      if (existing && nowSec - existing.lastActionTs < vault.allocCooldownSecs) return null;

      const existingPrincipal = existing ? Number(existing.principalUsdcRaw) / 1e6 : 0;
      const maxHeadroom = Math.min(maxPerMarket - existingPrincipal, TARGET_POOL_DEPTH_USDC - poolDepth);
      if (maxHeadroom < MIN_ALLOCATE_USDC) return null;

      return { market: m.publicKey, addr, poolDepth, secondsLeft: st.secondsLeft, maxHeadroom };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .sort((a, b) => a.poolDepth - b.poolDepth || b.secondsLeft - a.secondsLeft);

  for (const c of candidates) {
    if (availableToDeploy < MIN_ALLOCATE_USDC) break;
    const headroom = Math.min(c.maxHeadroom, availableToDeploy);
    if (headroom < MIN_ALLOCATE_USDC) continue;

    const amountUsdc = Number(headroom.toFixed(2));
    try {
      const tx = await buildAllocateToMarketTx({
        vaultId: VAULT_ID,
        keeperAuthority: keeper.publicKey,
        market: c.market,
        amountUsdc,
        collateralMint,
      });
      const sig = await sendAndConfirmTransaction(connection, tx, [keeper]);
      availableToDeploy -= amountUsdc;
      console.log(
        `[lp-keeper] Allocated $${amountUsdc} -> ${c.addr.slice(0, 8)} (depth=$${c.poolDepth.toFixed(1)}, ttl=${c.secondsLeft}s) (${sig})`
      );
    } catch (err: any) {
      console.warn(`[lp-keeper] Allocate failed for ${c.addr}:`, err?.message);
    }
  }
}

async function main() {
  const keypairPath = envStr("KEEPER_KEYPAIR_PATH", path.join(os.homedir(), ".config/solana/id.json"));
  const keeper = loadKeypair(keypairPath);
  const connection = new Connection(RPC_URL, "confirmed");
  const wallet = {
    publicKey: keeper.publicKey,
    signTransaction: async <T>(tx: T) => tx,
    signAllTransactions: async <T>(txs: T[]) => txs,
  } as unknown as Wallet;
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  const pmClient = PmAmmClient.fromProvider(
    provider,
    new PublicKey(PM_AMM_PROGRAM_ID),
    new PublicKey(PM_AMM_COLLATERAL_MINT)
  );

  console.log(`[lp-keeper] Started. Keeper=${keeper.publicKey.toBase58()} RPC=${RPC_URL}`);
  if (RUN_ONCE) {
    await runTick(connection, keeper, pmClient);
    return;
  }

  let tickRunning = false;
  const safeTick = async () => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await runTick(connection, keeper, pmClient);
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (msg.includes("fetch failed") || msg.includes("ECONNREFUSED")) {
        console.warn(`[lp-keeper] RPC unreachable at ${RPC_URL}, retrying in ${Math.round(POLL_MS / 1000)}s...`);
      } else {
        console.error("[lp-keeper] Tick error:", msg);
      }
    } finally {
      tickRunning = false;
    }
  };

  await safeTick();
  setInterval(safeTick, POLL_MS);
}

main().catch((err) => {
  console.error("[lp-keeper] Fatal:", err);
  process.exit(1);
});

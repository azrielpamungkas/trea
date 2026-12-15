/**
 * Off-chain Auto-LP Keeper for unified `trea_pools` (TreaPool #1, OutcomeLP) + `pm_amm`.
 *
 * - Allocates idle TreaPool USDC (above `MIN_IDLE_BUFFER_BPS`) into active `trea_hedge` markets
 *   whose pool depth is below `TARGET_POOL_DEPTH_USDC` and `secondsLeft >= MIN_SECONDS_TO_EXPIRY`.
 * - Deallocates positions via `trea_pools::deallocate_from_pm_amm` when a market is resolved
 *   or within `MIN_SECONDS_TO_EXPIRY` of expiry.
 *
 * Note: TreaPool #0 (PerpBackstop) is settled directly on-chain by `trea_perps` via CPI
 * (`reserve_for_perp` / `settle_perp_pnl`) and does not require an off-chain keeper.
 *
 * Run:
 *   npx tsx scripts/lp-vault-keeper.ts
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient, deriveLpPosition } from "@pm-amm/sdk";
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from "@solana/web3.js";
import {
  PM_AMM_COLLATERAL_MINT as DEFAULT_PM_AMM_COLLATERAL_MINT,
  PM_AMM_PROGRAM_ID as DEFAULT_PM_AMM_PROGRAM_ID,
} from "../web/src/config";
import { envNum, envStr, loadRootEnv } from "./env";
import { fetchOnChainClockSeconds, marketState } from "../web/src/lib/predictive";
import { fetchMarketRulesMap } from "../web/src/lib/trea-hedge";
import {
  buildAllocateToPmAmmTx,
  buildDeallocateFromPmAmmTx,
  derivePoolVaultSignerPda,
  fetchAllTreaPools,
  fetchPoolAllocations,
} from "../web/src/lib/trea-perps";

loadRootEnv();

const RPC_URL = envStr(["SOLANA_RPC_URL"], "http://127.0.0.1:8899");
const POLL_MS = envNum("LP_KEEPER_POLL_MS", 30_000);
const CLOCK_SYNC_MS = 60_000;
const EXPIRY_SAFETY_BUFFER_SECS = 15;
const ALLOC_RETRY_COOLDOWN_MS = 120_000;

let clockOffsetSec = 0;
let lastClockSyncMs = 0;
const settledAllocMarkets = new Set<string>();
const failedAllocCooldown = new Map<string, number>();

async function getCachedChainNow(connection: Connection): Promise<number> {
  const localNow = Math.floor(Date.now() / 1000);
  if (Date.now() - lastClockSyncMs >= CLOCK_SYNC_MS || lastClockSyncMs === 0) {
    const chainNow = await fetchOnChainClockSeconds(connection).catch(() => localNow);
    clockOffsetSec = chainNow - localNow;
    lastClockSyncMs = Date.now();
  }
  return localNow + clockOffsetSec;
}

const LP_POOL_ID = envNum("LP_POOL_ID", 1);
const TARGET_POOL_DEPTH_USDC = envNum("LP_TARGET_DEPTH_USDC", 500);
const MIN_ALLOCATE_USDC = envNum("LP_MIN_ALLOCATE_USDC", 5);
const PM_AMM_PROGRAM_ID = envStr("PM_AMM_PROGRAM_ID", DEFAULT_PM_AMM_PROGRAM_ID);
const PM_AMM_COLLATERAL_MINT = envStr("PM_AMM_COLLATERAL_MINT", DEFAULT_PM_AMM_COLLATERAL_MINT);
const MAX_ALLOC_PER_MARKET_BPS = envNum("LP_VAULT_MAX_ALLOC_PER_MARKET_BPS", 2500);
const MIN_IDLE_BUFFER_BPS = envNum("LP_VAULT_MIN_IDLE_BUFFER_BPS", 2000);
const MIN_SECONDS_TO_EXPIRY = envNum("LP_VAULT_MIN_SECONDS_TO_EXPIRY", 120);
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
  const pools = await withRpcRetry(() => fetchAllTreaPools(connection));
  let pool = pools.find((p) => p.poolId === LP_POOL_ID);
  if (!pool) {
    console.warn(`[lp-keeper] TreaPool #${LP_POOL_ID} not found on-chain. Skipping tick.`);
    return;
  }
  if (pool.poolKind !== 1) {
    console.warn(`[lp-keeper] TreaPool #${LP_POOL_ID} has poolKind=${pool.poolKind}, expected 1 (OutcomeLP).`);
    return;
  }
  if (pool.paused) {
    console.log(`[lp-keeper] TreaPool #${LP_POOL_ID} is paused. Skipping tick.`);
    return;
  }
  if (!pool.operator.equals(keeper.publicKey)) {
    console.warn(
      `[lp-keeper] Operator mismatch: pool.operator=${pool.operator.toBase58()}, ` +
        `local keeper=${keeper.publicKey.toBase58()}.`
    );
    return;
  }

  let nowSec = await getCachedChainNow(connection);
  const rulesMap = await withRpcRetry(() => fetchMarketRulesMap(connection));
  let allocations = await withRpcRetry(() => fetchPoolAllocations(connection, pool!.publicKey));
  let allocByMarket = new Map(allocations.map((a) => [a.market.toBase58(), a]));
  const pmProgramId = new PublicKey(PM_AMM_PROGRAM_ID);
  const vaultSigner = derivePoolVaultSignerPda(pool.publicKey);

  // 1. Deallocate resolved, expired, or near-expiry allocations
  let didDeallocate = false;
  for (const alloc of allocations) {
    if (alloc.allocatedUsdc <= 0) continue;
    const marketAddr = alloc.market.toBase58();
    if (settledAllocMarkets.has(marketAddr)) continue;
    const rule = rulesMap.get(marketAddr);
    if (!rule) continue;
    const secsLeft = rule.expiry - nowSec;
    if (!rule.resolved && secsLeft > MIN_SECONDS_TO_EXPIRY) continue;

    const lpPda = deriveLpPosition(pmProgramId, alloc.market, vaultSigner);
    const [lp, mkt] = await Promise.all([
      pmClient.accounts.lpPosition.fetchNullable(lpPda).catch(() => null),
      pmClient.fetchMarket(alloc.market).catch(() => null),
    ]);
    const isResolved = rule.resolved || Boolean(mkt?.resolved);
    const sharesToBurn = lp ? BigInt(lp.shares.toString()) : 0n;

    if (sharesToBurn > 0n) {
      try {
        const tx = await buildDeallocateFromPmAmmTx({
          connection,
          operator: keeper.publicKey,
          poolId: LP_POOL_ID,
          collateralMint,
          pmMarket: alloc.market,
          sharesToBurn,
          isResolved,
        });
        const sig = await sendAndConfirmTransaction(connection, tx, [keeper]);
        didDeallocate = true;
        console.log(
          `[lp-keeper] Deallocated ${sharesToBurn.toString()} LP shares from ${marketAddr.slice(0, 8)} (resolved=${isResolved}) (${sig})`
        );
      } catch (err: any) {
        console.warn(`[lp-keeper] Deallocate failed for ${marketAddr}:`, err?.message);
      }
    } else if (isResolved) {
      settledAllocMarkets.add(marketAddr);
    }
  }

  // Re-fetch pool & allocations after deallocation so freed USDC rotates in the same tick.
  if (didDeallocate) {
    const [refreshedPools, refreshedAllocs, refreshedClock] = await Promise.all([
      withRpcRetry(() => fetchAllTreaPools(connection)),
      withRpcRetry(() => fetchPoolAllocations(connection, pool!.publicKey)),
      getCachedChainNow(connection),
    ]);
    const refreshedPool = refreshedPools.find((p) => p.poolId === LP_POOL_ID);
    if (refreshedPool) pool = refreshedPool;
    allocations = refreshedAllocs;
    allocByMarket = new Map(allocations.map((a) => [a.market.toBase58(), a]));
    nowSec = refreshedClock;
  }

  // 2. Allocate idle buffer excess into thin active markets
  const minIdle = (pool.totalUsdc * MIN_IDLE_BUFFER_BPS) / 10_000;
  let availableToDeploy = pool.availableUsdc - minIdle;
  if (availableToDeploy < MIN_ALLOCATE_USDC) return;

  const maxPerMarket = (pool.totalUsdc * MAX_ALLOC_PER_MARKET_BPS) / 10_000;
  const ns = pmClient.program.account as unknown as {
    market: { all(): Promise<Array<{ publicKey: PublicKey; account: any }>> };
  };
  const allMarkets = await withRpcRetry(() => ns.market.all());

  const minRemainingSecs = MIN_SECONDS_TO_EXPIRY + EXPIRY_SAFETY_BUFFER_SECS;
  const candidates = allMarkets
    .map((m) => {
      const addr = m.publicKey.toBase58();
      const cooldownUntil = failedAllocCooldown.get(addr);
      if (cooldownUntil && Date.now() < cooldownUntil) return null;
      const rule = rulesMap.get(addr);
      if (!rule || rule.resolved) return null;

      const st = marketState(m.account, nowSec);
      const ruleSecsLeft = rule.expiry - nowSec;
      if (st.resolved || st.expired || st.secondsLeft < minRemainingSecs || ruleSecsLeft < minRemainingSecs) {
        return null;
      }

      const poolDepth = (st.x + st.y) / 2_000_000;
      if (poolDepth >= TARGET_POOL_DEPTH_USDC) return null;

      const existing = allocByMarket.get(addr);
      const existingPrincipal = existing ? existing.allocatedUsdc : 0;
      const maxHeadroom = Math.min(maxPerMarket - existingPrincipal, TARGET_POOL_DEPTH_USDC - poolDepth);
      if (maxHeadroom < MIN_ALLOCATE_USDC) return null;

      return { market: m.publicKey, addr, poolDepth, secondsLeft: st.secondsLeft, maxHeadroom };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .sort((a, b) => a.poolDepth - b.poolDepth || b.secondsLeft - a.secondsLeft);

  if (candidates.length > 0 && availableToDeploy >= MIN_ALLOCATE_USDC) {
    const poolVaultSigner = derivePoolVaultSignerPda(pool.publicKey);
    const signerLamports = await connection.getBalance(poolVaultSigner, "confirmed").catch(() => 0);
    if (signerLamports < 2_000_000) {
      const topUpTx = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: keeper.publicKey,
          toPubkey: poolVaultSigner,
          lamports: 10_000_000, // 0.01 SOL for pm_amm LpPosition rent
        })
      );
      const topUpSig = await sendAndConfirmTransaction(connection, topUpTx, [keeper], {
        commitment: "confirmed",
      });
      console.log(`[lp-keeper] Topped up pool_vault_signer ${poolVaultSigner.toBase58()} +0.01 SOL (${topUpSig})`);
    }
  }

  for (const c of candidates) {
    if (availableToDeploy < MIN_ALLOCATE_USDC) break;
    const headroom = Math.min(c.maxHeadroom, availableToDeploy);
    if (headroom < MIN_ALLOCATE_USDC) continue;

    const amountUsdc = Number(headroom.toFixed(2));
    try {
      const tx = await buildAllocateToPmAmmTx({
        connection,
        operator: keeper.publicKey,
        poolId: LP_POOL_ID,
        collateralMint,
        pmMarket: c.market,
        amountUsdc,
      });
      const sig = await sendAndConfirmTransaction(connection, tx, [keeper]);
      availableToDeploy -= amountUsdc;
      console.log(
        `[lp-keeper] Allocated $${amountUsdc} -> ${c.addr.slice(0, 8)} (depth=$${c.poolDepth.toFixed(1)}, ttl=${c.secondsLeft}s) (${sig})`
      );
    } catch (err: any) {
      failedAllocCooldown.set(c.addr, Date.now() + ALLOC_RETRY_COOLDOWN_MS);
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

  console.log(`[lp-keeper] Started (TreaPool #${LP_POOL_ID}). Operator=${keeper.publicKey.toBase58()} RPC=${RPC_URL}`);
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

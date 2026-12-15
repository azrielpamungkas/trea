import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { validateAgentPrefill } from "../agentPolicy";
import {
  classifyPoolHealth,
  estimateSlippagePct,
  runDexStrategyBacktest,
  SAMPLE_SOLANA_POOLS,
} from "../backtester";
import { parseCopilotIntent, runDeterministicCopilot, type CopilotOnChainContext } from "../copilot";
import { hasPersistableChatContent, makeWelcomeMsg } from "../../hooks/useChatSessions";

const SAMPLE_MARKET_PUBKEY = Keypair.generate().publicKey.toBase58();

const SAMPLE_CTX: CopilotOnChainContext = {
  oraclePrices: { SOL: 150, BTC: 95000, ETH: 3200 },
  pmMarkets: [
    {
      pubkey: SAMPLE_MARKET_PUBKEY,
      name: "SOL >= $135 (24H)",
      yesPrice: 0.72,
      noPrice: 0.28,
      secondsLeft: 7200,
      resolved: false,
    },
  ],
};

describe("DEX Strategy Backtester (without survivorship bias)", () => {
  it("computes deterministic return, drawdown, win rate, fee, and slippage on active CoinGecko OHLCV", () => {
    const pool = SAMPLE_SOLANA_POOLS.SOL_ACTIVE;
    const res = runDexStrategyBacktest({
      asset: "SOL",
      poolName: pool.poolName,
      poolAddress: pool.poolAddress,
      side: "long",
      leverage: 3,
      collateralUsdc: 100,
      timeframe: "1h",
      ohlcv: pool.ohlcv,
      reserveUsd: pool.reserveUsd,
      recentTradesCount: pool.recentTradesCount,
    });

    expect(res.poolStatus).toBe("active");
    expect(res.survivorshipBiasFree).toBe(true);
    expect(res.candlesAnalyzed).toBe(pool.ohlcv.length);
    expect(res.totalTrades).toBeGreaterThan(0);
    expect(res.feePct).toBe(0.3);
    expect(res.slippagePct).toBe(0.15);
    expect(res.equityCurve.length).toBeGreaterThanOrEqual(2);
    expect(res.equityCurve[0]).toBe(100);
    expect(res.maxDrawdownPct).toBeGreaterThanOrEqual(0);
    expect(res.winRatePct).toBeGreaterThanOrEqual(0);
    expect(res.winRatePct).toBeLessThanOrEqual(100);
    expect(res.attribution).toBe("Data provided by CoinGecko");
  });

  it("includes dead and collapsed pools without survivorship bias and widens slippage by liquidity", () => {
    const dead = SAMPLE_SOLANA_POOLS.DEAD_MEME;
    const res = runDexStrategyBacktest({
      asset: "SOL",
      poolName: dead.poolName,
      poolAddress: dead.poolAddress,
      side: "long",
      leverage: 5,
      collateralUsdc: 100,
      timeframe: "1h",
      ohlcv: dead.ohlcv,
      reserveUsd: dead.reserveUsd,
      recentTradesCount: dead.recentTradesCount,
    });

    expect(res.poolStatus).toBe("dead");
    expect(res.slippagePct).toBeGreaterThan(10);
    expect(res.netReturnPct).toBeLessThan(0);
    expect(res.maxDrawdownPct).toBeGreaterThan(50);
  });

  it("classifies illiquid vs active pools and scales slippage inversely with reserve depth", () => {
    expect(classifyPoolHealth(20_000, SAMPLE_SOLANA_POOLS.SOL_ACTIVE.ohlcv, 10)).toBe("illiquid");
    expect(classifyPoolHealth(1_000, SAMPLE_SOLANA_POOLS.DEAD_MEME.ohlcv, 0)).toBe("dead");
    expect(classifyPoolHealth(5_000_000, SAMPLE_SOLANA_POOLS.SOL_ACTIVE.ohlcv, 50)).toBe("active");

    const deepSlip = estimateSlippagePct(500, 10_000_000);
    const thinSlip = estimateSlippagePct(500, 2_000);
    expect(thinSlip).toBeGreaterThan(deepSlip);
  });

  it("routes backtest & dead-pool copilot prompts to backtest_report with policy-valid prefill", () => {
    expect(parseCopilotIntent("Backtest SOL 5x long $100 on CoinGecko OHLCV").artifactType).toBe(
      "backtest_report"
    );

    const deadRun = runDeterministicCopilot(
      "Run survivorship bias backtest on dead pool with $100 5x long",
      SAMPLE_CTX
    );
    expect(deadRun.artifact.type).toBe("backtest_report");
    if (deadRun.artifact.type === "backtest_report") {
      expect(deadRun.artifact.poolStatus).toBe("dead");
      expect(deadRun.artifact.survivorshipBiasFree).toBe(true);
      expect(deadRun.artifact.attribution).toBe("Data provided by CoinGecko");
    }
    const checked = validateAgentPrefill(deadRun.artifact.prefill!);
    expect(checked.ok).toBe(true);
  });

  it("prevents empty New Chat drafts from persisting to Supabase until user sends a message", () => {
    expect(
      hasPersistableChatContent({
        title: "New Chat",
        messages: [makeWelcomeMsg()],
      })
    ).toBe(false);

    expect(
      hasPersistableChatContent({
        title: "New Chat",
        messages: [
          makeWelcomeMsg(),
          { id: "u-1", sender: "user", text: "Backtest SOL 5x long $100", timestamp: "10:00" },
        ],
      })
    ).toBe(true);

    expect(
      hasPersistableChatContent({
        title: "SOL Strategy Notes",
        messages: [makeWelcomeMsg()],
      })
    ).toBe(true);
  });
});

import type { DecisionArtifact, TicketPrefill } from "../types";
import { runDexStrategyBacktest, SAMPLE_SOLANA_POOLS } from "./backtester";

export interface CopilotOnChainContext {
  perpPositions?: Array<{
    kind: string;
    asset: string;
    marketIndex: number;
    side: "long" | "short";
    sizeUnits: number;
    entryNotionalUsd?: number;
    orderId?: number;
  }>;
  pmMarkets?: Array<{
    pubkey: string;
    name: string;
    yesPrice: number;
    noPrice: number;
    secondsLeft: number;
    resolved: boolean;
  }>;
  oraclePrices?: Record<string, number>;
  fundingRates?: Record<string, number>;
  balances?: {
    sol?: number;
    mUsdc?: number;
    usdc?: number;
  };
}

export interface CopilotIntent {
  asset: "SOL" | "BTC" | "ETH";
  side: "long" | "short";
  leverage: number;
  collateralUsdc: number;
  hedgeStakeMusdc: number;
  artifactType: DecisionArtifact["type"];
}

function extractStrikeFromName(name: string): number | null {
  const m = name.match(/\$\s*([0-9]+(?:\.[0-9]+)?)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function formatExpiryLabel(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Expired";
  const hrs = Math.floor(secondsLeft / 3600);
  const mins = Math.floor((secondsLeft % 3600) / 60);
  if (hrs >= 24) return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

function computeHedgeSimulation(params: {
  side: "long" | "short";
  entryPriceUsd: number;
  leverage: number;
  collateralUsdc: number;
  hedgeStakeMusdc: number;
  hedgeOdds: number;
}) {
  const { side, entryPriceUsd, leverage, collateralUsdc, hedgeStakeMusdc, hedgeOdds } = params;
  const liqMovePct = Math.max(0.05, 0.9 / Math.max(1, leverage));
  const safeOdds = Math.min(0.95, Math.max(0.05, hedgeOdds));
  const netHedgeWin = hedgeStakeMusdc * (1 / safeOdds - 1);

  const moves =
    side === "long"
      ? [
          { label: "Liquidation Wick", move: -(liqMovePct + 0.02), hedgeWins: true },
          { label: "Moderate Pullback", move: -0.05, hedgeWins: false },
          { label: "Target Rally", move: 0.1, hedgeWins: false },
        ]
      : [
          { label: "Liquidation Squeeze", move: liqMovePct + 0.02, hedgeWins: true },
          { label: "Moderate Bounce", move: 0.05, hedgeWins: false },
          { label: "Target Drop", move: -0.1, hedgeWins: false },
        ];

  return moves.map((m) => {
    const targetPriceUsd = Math.round(entryPriceUsd * (1 + m.move) * 100) / 100;
    const rawPerpPnl =
      side === "long"
        ? collateralUsdc * leverage * m.move
        : collateralUsdc * leverage * -m.move;
    const unhedgedPnlUsd = Math.round(Math.max(-collateralUsdc, rawPerpPnl) * 100) / 100;
    const hedgePnl = m.hedgeWins ? netHedgeWin : -hedgeStakeMusdc;
    const hedgedPnlUsd = Math.round((unhedgedPnlUsd + hedgePnl) * 100) / 100;
    return {
      label: m.label,
      priceMovePct: Math.round(m.move * 1000) / 10,
      targetPriceUsd,
      unhedgedPnlUsd,
      hedgedPnlUsd,
    };
  });
}

export function parseCopilotIntent(message: string): CopilotIntent {
  const lower = message.toLowerCase();
  const asset: "SOL" | "BTC" | "ETH" = /\bbtc\b/.test(lower)
    ? "BTC"
    : /\beth\b/.test(lower)
      ? "ETH"
      : "SOL";
  const side: "long" | "short" = /\b(short|jual)\b/.test(lower) ? "short" : "long";
  const levMatch = lower.match(/\b(\d+(?:\.\d+)?)\s*x\b/);
  const leverage = levMatch ? Math.max(1, Math.min(20, Number(levMatch[1]))) : 5;

  // Strip leverage tokens (e.g. "5x", "10x") before extracting USD/USDC collateral amount.
  const withoutLeverage = lower.replace(/\b\d+(?:\.\d+)?\s*x\b/g, " ");
  const amtMatch = withoutLeverage.match(/(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:usdc|musdc|usd|dollar))\b/);
  const rawAmt = amtMatch ? Number(amtMatch[1] ?? amtMatch[2]) : 50;
  const collateralUsdc = Number.isFinite(rawAmt) ? Math.max(10, Math.min(500, rawAmt)) : 50;

  let artifactType: DecisionArtifact["type"] = "hedge_payoff";
  if (/\b(backtest|survivorship|dead\s*pool|illiquid|ohlcv|historical)\b/.test(lower)) {
    artifactType = "backtest_report";
  } else if (/\b(edge|odds|strike|pool|multiplier)\b/.test(lower)) {
    artifactType = "edge_finder";
  } else if (/\b(catalyst|event|news|volatil|expiry)\b/.test(lower)) {
    artifactType = "catalyst_matrix";
  } else if (/\b(vs|compare|banding|roi|verdict|perps or pm)\b/.test(lower)) {
    artifactType = "instrument_verdict";
  }

  return {
    asset,
    side,
    leverage,
    collateralUsdc,
    hedgeStakeMusdc: 10,
    artifactType,
  };
}

export function buildArtifactFromSnapshot(
  artifactType: DecisionArtifact["type"],
  params: {
    asset: "SOL" | "BTC" | "ETH";
    side: "long" | "short";
    leverage: number;
    collateralUsdc: number;
    hedgeStakeMusdc: number;
  },
  ctx: CopilotOnChainContext
): DecisionArtifact {
  const defaultSpot = params.asset === "BTC" ? 95000 : params.asset === "ETH" ? 3200 : 140;
  const spot = ctx.oraclePrices?.[params.asset] || defaultSpot;
  const activeMarkets = (ctx.pmMarkets || []).filter((m) => !m.resolved);
  const matchedMarket =
    activeMarkets.find((m) => m.name.toUpperCase().includes(params.asset)) || activeMarkets[0];

  const prefill: TicketPrefill = {
    asset: params.asset,
    side: params.side,
    leverage: params.leverage,
    collateralUsdc: params.collateralUsdc,
    hedgeAmountMusdc: params.hedgeStakeMusdc,
    pmMarketPubkey: matchedMarket?.pubkey,
  };

  if (artifactType === "instrument_verdict") {
    const pmYes = matchedMarket?.yesPrice ?? 0.5;
    const pmSidePrice = params.side === "long" ? pmYes : Math.max(0.05, 1 - pmYes);
    const pmRoi = Math.round(((1 - pmSidePrice) / Math.max(0.05, pmSidePrice)) * 100);
    const perpsRoi = Math.round(params.leverage * 10);
    return {
      type: "instrument_verdict",
      title: `${params.asset} Perps vs PM-AMM Verdict`,
      asset: params.asset,
      spotPriceUsd: spot,
      recommended: params.leverage >= 5 ? "hybrid" : "perps",
      perps: {
        roiPct: perpsRoi,
        feePct: 0.06,
        liquidationRisk: `${params.leverage}x (~${Math.round(90 / params.leverage)}% wick buffer)`,
        summary: "Continuous upside with Velocity Perps; add PM-AMM Wick Shield for tail protection.",
      },
      pmAmm: {
        roiPct: pmRoi,
        feePct: 2.0,
        liquidationRisk: "None (capped at stake)",
        summary: matchedMarket
          ? `Binary ${matchedMarket.name} (${Math.round(pmSidePrice * 100)}c)`
          : "Fixed-risk binary outcome contract.",
      },
      prefill,
    };
  }

  if (artifactType === "hedge_payoff") {
    const hedgeOdds =
      params.side === "long"
        ? (matchedMarket?.noPrice ?? 0.35)
        : (matchedMarket?.yesPrice ?? 0.35);
    return {
      type: "hedge_payoff",
      title: `${params.asset} ${params.side.toUpperCase()} ${params.leverage}x Hedge Payoff`,
      asset: params.asset,
      spotPriceUsd: spot,
      leverage: params.leverage,
      collateralUsdc: params.collateralUsdc,
      hedgeStakeMusdc: params.hedgeStakeMusdc,
      scenarios: computeHedgeSimulation({
        side: params.side,
        entryPriceUsd: spot,
        leverage: params.leverage,
        collateralUsdc: params.collateralUsdc,
        hedgeStakeMusdc: params.hedgeStakeMusdc,
        hedgeOdds,
      }),
      prefill,
    };
  }

  if (artifactType === "edge_finder") {
    return {
      type: "edge_finder",
      title: `${params.asset} PM-AMM Edge Finder`,
      asset: params.asset,
      spotPriceUsd: spot,
      markets: activeMarkets.slice(0, 4).map((m) => {
        const strike = extractStrikeFromName(m.name);
        const distancePct =
          strike && spot > 0 ? Math.round(((strike - spot) / spot) * 1000) / 10 : null;
        const yesOddsPct = Math.round(m.yesPrice * 1000) / 10;
        const noOddsPct = Math.round(m.noPrice * 1000) / 10;
        const bestSidePrice = Math.min(Math.max(0.05, m.yesPrice), Math.max(0.05, m.noPrice));
        return {
          pubkey: m.pubkey,
          name: m.name,
          strikeUsd: strike,
          distancePct,
          yesOddsPct,
          noOddsPct,
          payoutMultiplier: Math.round((1 / bestSidePrice) * 100) / 100,
          secondsLeft: m.secondsLeft,
        };
      }),
      prefill,
    };
  }

  if (artifactType === "backtest_report") {
    const sampleKey =
      params.asset === "BTC"
        ? "BTC_POOL"
        : params.asset === "ETH"
          ? "ETH_POOL"
          : "SOL_ACTIVE";
    const pool = SAMPLE_SOLANA_POOLS[sampleKey];
    const bt = runDexStrategyBacktest({
      asset: params.asset,
      poolName: pool.poolName,
      poolAddress: pool.poolAddress,
      side: params.side,
      leverage: params.leverage,
      collateralUsdc: params.collateralUsdc,
      timeframe: "1h",
      ohlcv: pool.ohlcv,
      reserveUsd: pool.reserveUsd,
      recentTradesCount: pool.recentTradesCount,
    });
    return {
      type: "backtest_report",
      ...bt,
      prefill,
    };
  }

  return {
    type: "catalyst_matrix",
    title: "Active Catalyst & Volatility Matrix",
    events: activeMarkets.slice(0, 4).map((m) => ({
      pubkey: m.pubkey,
      name: m.name,
      expiryLabel: formatExpiryLabel(m.secondsLeft),
      yesOddsPct: Math.round(m.yesPrice * 1000) / 10,
      noOddsPct: Math.round(m.noPrice * 1000) / 10,
      strategyOption:
        m.yesPrice > 0.65
          ? "Fade crowded YES or hedge long perp"
          : m.yesPrice < 0.35
            ? "Asymmetric YES tail-hedge"
            : "Straddle / Perp + opposite PM shield",
    })),
    prefill,
  };
}

export function runDeterministicCopilot(
  message: string,
  ctx: CopilotOnChainContext
): {
  reply: string;
  artifact: DecisionArtifact;
  toolCalls: Array<{ tool: string; category: string; summary: string; args: unknown; result: unknown }>;
} {
  const lower = message.toLowerCase();
  const isRiskAudit = /\b(audit|risk|exposure|position|balance|portfolio)\b/.test(lower);
  const intent = parseCopilotIntent(message);

  if (isRiskAudit) {
    const positions = ctx.perpPositions ?? [];
    const topPos = positions[0];
    const auditAsset: "SOL" | "BTC" | "ETH" =
      topPos && (topPos.asset === "BTC" || topPos.asset === "ETH" || topPos.asset === "SOL")
        ? topPos.asset
        : intent.asset;
    const auditSide = topPos?.side ?? intent.side;
    const totalNotional = positions.reduce(
      (sum, p) => sum + (p.entryNotionalUsd ?? p.sizeUnits * (ctx.oraclePrices?.[p.asset] ?? 0)),
      0
    );
    const collateralUsdc = Math.max(
      10,
      Math.min(500, Math.round((totalNotional > 0 ? totalNotional / 5 : 50)))
    );
    const hedgeStakeMusdc = Math.max(5, Math.min(50, Math.round(collateralUsdc * 0.2)));

    const artifact = buildArtifactFromSnapshot(
      "hedge_payoff",
      {
        asset: auditAsset,
        side: auditSide,
        leverage: 5,
        collateralUsdc,
        hedgeStakeMusdc,
      },
      ctx
    );

    const solBal = (ctx.balances?.sol ?? 0).toFixed(3);
    const usdcBal = (ctx.balances?.usdc ?? 0).toFixed(2);
    const reply =
      positions.length > 0
        ? `Risk Audit: **${positions.length} open perp position(s)** (~$${totalNotional.toFixed(2)} notional, ${auditAsset} ${auditSide.toUpperCase()}). Wallet: ${solBal} SOL · ${usdcBal} USDC. Click **Prefill Order Ticket** below to add a $${hedgeStakeMusdc} USDC Wick Shield.`
        : `Risk Audit: **No open perp positions** (${solBal} SOL · ${usdcBal} USDC available). Below is a starter **${auditAsset} 5x LONG + $${hedgeStakeMusdc} Shield** payoff simulation—click **Prefill Order Ticket** to load it.`;

    return {
      reply,
      artifact,
      toolCalls: [
        {
          tool: "audit_position_risk",
          category: "mcp",
          summary: `${positions.length} positions · $${totalNotional.toFixed(0)} notional`,
          args: { message },
          result: artifact,
        },
      ],
    };
  }

  const isBacktest = /\b(backtest|survivorship|dead\s*pool|illiquid|ohlcv|historical)\b/.test(lower);
  if (isBacktest) {
    const useDeadPool = /\b(dead|rug|illiquid|survivorship)\b/.test(lower);
    const pool = useDeadPool
      ? SAMPLE_SOLANA_POOLS.DEAD_MEME
      : intent.asset === "BTC"
        ? SAMPLE_SOLANA_POOLS.BTC_POOL
        : intent.asset === "ETH"
          ? SAMPLE_SOLANA_POOLS.ETH_POOL
          : SAMPLE_SOLANA_POOLS.SOL_ACTIVE;
    const bt = runDexStrategyBacktest({
      asset: pool.asset,
      poolName: pool.poolName,
      poolAddress: pool.poolAddress,
      side: intent.side,
      leverage: intent.leverage,
      collateralUsdc: intent.collateralUsdc,
      timeframe: "1h",
      ohlcv: pool.ohlcv,
      reserveUsd: pool.reserveUsd,
      recentTradesCount: pool.recentTradesCount,
    });
    const artifact: DecisionArtifact = {
      type: "backtest_report",
      ...bt,
      prefill: {
        asset: intent.asset,
        side: intent.side,
        leverage: intent.leverage,
        collateralUsdc: intent.collateralUsdc,
        hedgeAmountMusdc: intent.hedgeStakeMusdc,
        pmMarketPubkey: ctx.pmMarkets?.find((m) => !m.resolved)?.pubkey,
      },
    };
    return {
      reply: `${bt.poolName} (${bt.timeframe}): ${bt.netPnlUsd >= 0 ? "+" : "-"}$${Math.abs(bt.netPnlUsd).toFixed(2)} (${bt.netReturnPct >= 0 ? "+" : ""}${bt.netReturnPct}%).`,
      artifact,
      toolCalls: [
        {
          tool: "run_dex_strategy_backtest",
          category: "coingecko",
          summary: `${bt.poolStatus} · ${bt.netReturnPct}% return`,
          args: { asset: intent.asset, useDeadPool },
          result: artifact,
        },
      ],
    };
  }

  const artifact = buildArtifactFromSnapshot(intent.artifactType, intent, ctx);
  const spotStr =
    ctx.oraclePrices?.[intent.asset] !== undefined
      ? ` ($${ctx.oraclePrices[intent.asset].toLocaleString(undefined, { maximumFractionDigits: 2 })} oracle)`
      : "";
  const reply = `Decision analysis ready for **${intent.asset}**${spotStr} (${intent.artifactType.replace(/_/g, " ")}). Review the card below and click **Prefill Order Ticket** to load ${intent.side.toUpperCase()} ${intent.leverage}x ($${intent.collateralUsdc} USDC) into the trade ticket.`;
  return {
    reply,
    artifact,
    toolCalls: [
      {
        tool: "deterministic_copilot",
        category: "mcp",
        summary: `${intent.asset} ${intent.side.toUpperCase()} ${intent.leverage}x · ${intent.artifactType}`,
        args: { message },
        result: artifact,
      },
    ],
  };
}

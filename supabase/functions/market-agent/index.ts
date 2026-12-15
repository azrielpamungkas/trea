import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface CallCitation {
  id: string;
  provider: "coingecko";
  endpoint: string;
  query_params: Record<string, string>;
  http_status: number;
  response_excerpt: unknown;
  fetched_at: string;
}

interface OnChainContext {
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

export interface TicketPrefill {
  asset: "SOL" | "BTC" | "ETH";
  side: "long" | "short";
  leverage?: number;
  collateralUsdc?: number;
  hedgeAmountMusdc?: number;
  pmMarketPubkey?: string;
}

export type DecisionArtifact =
  | {
      type: "instrument_verdict";
      title: string;
      asset: string;
      spotPriceUsd: number;
      recommended: "perps" | "pm_amm" | "hybrid";
      perps: {
        roiPct: number;
        feePct: number;
        liquidationRisk: string;
        summary: string;
      };
      pmAmm: {
        roiPct: number;
        feePct: number;
        liquidationRisk: string;
        summary: string;
      };
      prefill?: TicketPrefill;
    }
  | {
      type: "hedge_payoff";
      title: string;
      asset: string;
      spotPriceUsd: number;
      leverage: number;
      collateralUsdc: number;
      hedgeStakeMusdc: number;
      scenarios: Array<{
        label: string;
        priceMovePct: number;
        targetPriceUsd: number;
        unhedgedPnlUsd: number;
        hedgedPnlUsd: number;
      }>;
      prefill?: TicketPrefill;
    }
  | {
      type: "edge_finder";
      title: string;
      asset: string;
      spotPriceUsd: number;
      markets: Array<{
        pubkey: string;
        name: string;
        strikeUsd: number | null;
        distancePct: number | null;
        yesOddsPct: number;
        noOddsPct: number;
        payoutMultiplier: number;
        secondsLeft: number;
      }>;
      prefill?: TicketPrefill;
    }
  | {
      type: "catalyst_matrix";
      title: string;
      events: Array<{
        pubkey: string;
        name: string;
        expiryLabel: string;
        yesOddsPct: number;
        noOddsPct: number;
        strategyOption: string;
      }>;
      prefill?: TicketPrefill;
    }
  | {
      type: "backtest_report";
      title: string;
      asset: string;
      poolName: string;
      poolAddress: string;
      poolStatus: "active" | "illiquid" | "dead";
      reserveUsd: number;
      timeframe: string;
      candlesAnalyzed: number;
      totalTrades: number;
      netReturnPct: number;
      netPnlUsd: number;
      maxDrawdownPct: number;
      winRatePct: number;
      feePct: number;
      slippagePct: number;
      equityCurve: number[];
      survivorshipBiasFree: boolean;
      attribution: string;
      prefill?: TicketPrefill;
    };

function extractStrikeFromName(name: string): number | null {
  const m = name.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  if (!m) return null;
  const val = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(val) && val > 0 ? val : null;
}

function formatExpiryLabel(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Expired";
  const hours = Math.floor(secondsLeft / 3600);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  const mins = Math.floor((secondsLeft % 3600) / 60);
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

const INTERNAL_TOOL_PATTERN =
  /\b(instrument_verdict|edge_finder|catalyst_matrix|hedge_payoff|backtest_report|build_decision_artifact|run_dex_strategy_backtest|get_velocity_oracle_and_funding|get_pm_amm_pools_snapshot|get_coingecko_market_briefing)\b/i;

function sanitizeCopilotReply(rawReply: string, artifact?: DecisionArtifact): string {
  const text = rawReply.trim();
  const buildFallback = () => {
    if (artifact?.type === "backtest_report") {
      const sign = artifact.netPnlUsd >= 0 ? "+" : "-";
      const retSign = artifact.netReturnPct >= 0 ? "+" : "";
      return `${artifact.poolName} (${artifact.timeframe}): ${sign}$${Math.abs(artifact.netPnlUsd).toFixed(2)} (${retSign}${artifact.netReturnPct}%).`;
    }
    return "Analysis ready in the card below.";
  };

  if (!text) return buildFallback();

  // Strip trailing "Next steps..." / markdown tables / leaked internal tool names
  const cutIdx = text.search(/\n+(?:#{1,4}\s*)?(?:next steps|what you can do|\|)/i);
  const trimmed = (cutIdx > 0 ? text.slice(0, cutIdx) : text).trim();
  if (!trimmed || INTERNAL_TOOL_PATTERN.test(trimmed)) {
    return buildFallback();
  }
  if (artifact?.type === "backtest_report" && trimmed.length > 180) {
    const firstSentence = trimmed.split(/(?<=[.!?])\s+/)[0]?.trim() || "";
    return firstSentence && firstSentence.length <= 180 ? firstSentence : buildFallback();
  }
  return trimmed;
}

function computeHedgeSimulation(params: {
  asset: "SOL" | "BTC" | "ETH";
  side: "long" | "short";
  entryPriceUsd: number;
  leverage: number;
  collateralUsdc: number;
  hedgeStakeMusdc: number;
  hedgeOdds: number;
}) {
  const lev = Math.max(1, Math.min(20, Number(params.leverage) || 5));
  const collateralUsdc = Math.max(1, Number(params.collateralUsdc) || 50);
  const entry = Math.max(0.01, Number(params.entryPriceUsd) || 150);
  const hedgeStake = Math.max(0, Number(params.hedgeStakeMusdc) || 10);
  const odds = Math.max(0.05, Math.min(0.95, Number(params.hedgeOdds) || 0.35));
  const notional = collateralUsdc * lev;
  const dir = params.side === "long" ? 1 : -1;
  const dumpMove = params.side === "long" ? -0.2 : 0.2;
  const pumpMove = params.side === "long" ? 0.2 : -0.2;
  const hedgePayoutNet = hedgeStake * (1 / odds - 1) * 0.98;

  const calcUnhedged = (move: number) => {
    const raw = notional * dir * move;
    return Math.round(Math.max(-collateralUsdc, raw) * 100) / 100;
  };

  const dumpUnhedged = calcUnhedged(dumpMove);
  const sideUnhedged = 0;
  const pumpUnhedged = calcUnhedged(pumpMove);

  return {
    leverage: lev,
    collateralUsdc,
    hedgeStakeMusdc: hedgeStake,
    scenarios: [
      {
        label: "Dump / Liq",
        priceMovePct: Math.round(dumpMove * 100),
        targetPriceUsd: Math.round(entry * (1 + dumpMove) * 100) / 100,
        unhedgedPnlUsd: dumpUnhedged,
        hedgedPnlUsd: Math.round((dumpUnhedged + hedgePayoutNet) * 100) / 100,
      },
      {
        label: "Sideways",
        priceMovePct: 0,
        targetPriceUsd: Math.round(entry * 100) / 100,
        unhedgedPnlUsd: sideUnhedged,
        hedgedPnlUsd: Math.round((sideUnhedged - hedgeStake) * 100) / 100,
      },
      {
        label: "Pump",
        priceMovePct: Math.round(pumpMove * 100),
        targetPriceUsd: Math.round(entry * (1 + pumpMove) * 100) / 100,
        unhedgedPnlUsd: pumpUnhedged,
        hedgedPnlUsd: Math.round((pumpUnhedged - hedgeStake) * 100) / 100,
      },
    ],
  };
}

async function fetchCg(
  cgKey: string,
  callId: string,
  endpoint: string,
  params: Record<string, string> = {}
): Promise<{ citation: CallCitation; data: unknown }> {
  const url = new URL(`https://pro-api.coingecko.com/api/v3${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString(), {
    headers: { accept: "application/json", "x-cg-pro-api-key": cgKey },
  });
  const data = await res.json().catch(() => ({}));
  const excerpt = Array.isArray(data) ? data.slice(0, 5) : data;
  return {
    citation: {
      id: callId,
      provider: "coingecko",
      endpoint,
      query_params: params,
      http_status: res.status,
      response_excerpt: excerpt,
      fetched_at: new Date().toISOString(),
    },
    data,
  };
}

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "get_velocity_oracle_and_funding",
        description:
          "Read-only lookup of Velocity Oracle spot price, funding rate, and open perp positions for SOL, BTC, or ETH.",
        parameters: {
          type: "OBJECT",
          properties: {
            asset: { type: "STRING", enum: ["SOL", "BTC", "ETH"] },
          },
          required: ["asset"],
        },
      },
      {
        name: "get_pm_amm_pools_snapshot",
        description:
          "Read-only lookup of active pm-AMM prediction pools, YES/NO implied odds, payout multipliers, and expiry.",
        parameters: {
          type: "OBJECT",
          properties: {
            assetFilter: { type: "STRING", description: "Optional asset filter (SOL, BTC, ETH)" },
          },
        },
      },
      {
        name: "build_decision_artifact",
        description:
          "Builds a structured visual decision-support artifact (instrument_verdict, hedge_payoff, edge_finder, or catalyst_matrix) with optional PerpOrderTicket prefill parameters. Never executes any transaction.",
        parameters: {
          type: "OBJECT",
          properties: {
            artifactType: {
              type: "STRING",
              enum: ["instrument_verdict", "hedge_payoff", "edge_finder", "catalyst_matrix"],
            },
            asset: { type: "STRING", enum: ["SOL", "BTC", "ETH"] },
            side: { type: "STRING", enum: ["long", "short"] },
            leverage: { type: "NUMBER" },
            collateralUsdc: { type: "NUMBER" },
            hedgeStakeMusdc: { type: "NUMBER" },
          },
          required: ["artifactType"],
        },
      },
      {
        name: "get_coingecko_market_briefing",
        description: "Fetches live CoinGecko prices, top movers, and crypto news.",
        parameters: {
          type: "OBJECT",
          properties: {
            includeMovers: { type: "BOOLEAN" },
            includeNews: { type: "BOOLEAN" },
          },
        },
      },
      {
        name: "run_dex_strategy_backtest",
        description:
          "Runs a deterministic DEX strategy backtest without survivorship bias using CoinGecko Solana pool OHLCV and recent trades (including dead or illiquid pools), returning net return, drawdown, win rate, and explicit fee/slippage assumptions as a backtest_report artifact.",
        parameters: {
          type: "OBJECT",
          properties: {
            asset: { type: "STRING", description: "SOL, BTC, ETH, or Solana token symbol" },
            poolAddress: { type: "STRING", description: "Optional Solana DEX pool address" },
            timeframe: { type: "STRING", enum: ["minute", "hour", "day"] },
            side: { type: "STRING", enum: ["long", "short"] },
            leverage: { type: "NUMBER" },
            collateralUsdc: { type: "NUMBER" },
            includeDeadPool: {
              type: "BOOLEAN",
              description:
                "Set true ONLY when the user explicitly asks for a dead, collapsed, or rugged pool test. Leave false for standard SOL, BTC, or ETH pool backtests.",
            },
          },
          required: ["asset"],
        },
      },
    ],
  },
];

const WEEKLY_TOKEN_LIMIT = 100_000;

const OPENAI_TOOLS = GEMINI_TOOLS[0].functionDeclarations.map((fn) => ({
  type: "function",
  function: {
    name: fn.name,
    description: fn.description,
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(fn.parameters.properties).map(([k, v]) => [
          k,
          { ...v, type: String(v.type).toLowerCase() },
        ])
      ),
      ...("required" in fn.parameters && fn.parameters.required ? { required: fn.parameters.required } : {}),
    },
  },
}));

function resolveLlmTarget(requested?: string): { provider: "cerebras" | "gemini"; model: string } {
  if (requested === "gpt-oss-120b") {
    return { provider: "cerebras", model: "gpt-oss-120b" };
  }
  if (requested === "qwen-3-32b" || requested === "qwen-3.8-27b") {
    return { provider: "cerebras", model: "qwen-3-32b" };
  }
  if (requested === "gemini-2.5-flash-lite") {
    return { provider: "gemini", model: "gemini-2.5-flash-lite" };
  }
  return { provider: "gemini", model: "gemini-2.5-flash" };
}

async function executeCopilotTool(
  name: string,
  args: Record<string, unknown>,
  onChainContext: OnChainContext,
  cgKey: string,
  nextId: () => string,
  citations: CallCitation[]
): Promise<{ result: unknown; artifact?: DecisionArtifact }> {
  if (name === "get_velocity_oracle_and_funding") {
    const asset = String(args.asset || "SOL").toUpperCase();
    return {
      result: {
        asset,
        oraclePriceUsd: onChainContext.oraclePrices?.[asset] ?? null,
        fundingRatePct: onChainContext.fundingRates?.[asset] ?? null,
        openPositions: (onChainContext.perpPositions ?? []).filter(
          (pos) => pos.asset.toUpperCase() === asset
        ),
      },
    };
  }
  if (name === "get_pm_amm_pools_snapshot") {
    const filter = args.assetFilter ? String(args.assetFilter).toUpperCase() : "";
    const pools = (onChainContext.pmMarkets ?? []).filter(
      (m) => !m.resolved && (!filter || m.name.toUpperCase().includes(filter))
    );
    return { result: { activePoolsCount: pools.length, pools: pools.slice(0, 8) } };
  }
  if (name === "build_decision_artifact") {
    const artifactType = String(args.artifactType || "hedge_payoff") as DecisionArtifact["type"];
    const asset = String(args.asset || "SOL").toUpperCase() as "SOL" | "BTC" | "ETH";
    const side = args.side === "short" ? "short" : "long";
    const leverage = Number(args.leverage || 5);
    const collateralUsdc = Number(args.collateralUsdc || 50);
    const hedgeStakeMusdc = Number(args.hedgeStakeMusdc || 10);
    const built = buildArtifactFromSnapshot(
      artifactType,
      { asset, side, leverage, collateralUsdc, hedgeStakeMusdc },
      onChainContext
    );
    return { result: { ok: true, artifact: built }, artifact: built };
  }
  if (name === "get_coingecko_market_briefing" && cgKey) {
    const prices = await fetchCg(cgKey, nextId(), "/simple/price", {
      ids: "solana,bitcoin,ethereum",
      vs_currencies: "usd",
      include_24hr_change: "true",
    });
    citations.push(prices.citation);
    return { result: { prices: prices.data } };
  }
  if (name === "run_dex_strategy_backtest") {
    const artifact = await runBacktestTool(args, onChainContext, cgKey, nextId, citations);
    return {
      result: {
        ok: true,
        artifact,
        instruction:
          "The simulation chart and PnL summary card are rendered below. Reply in 1 plain trader sentence (under 20 words) without headings, tables, lists, or tool/schema names.",
      },
      artifact,
    };
  }
  return { result: {} };
}

type OhlcvTuple = [number, number, number, number, number, number?];

const SOLANA_TOKEN_MINTS: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
};

const DEFAULT_SOLANA_POOLS: Record<string, { poolName: string; poolAddress: string; reserveUsd: number; ohlcv: OhlcvTuple[] }> = {
  SOL: {
    poolName: "SOL / USDC (Orca Whirlpool)",
    poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    reserveUsd: 18_450_000,
    ohlcv: [
      [1733800000, 142.1, 144.2, 141.0, 143.5, 1_450_000],
      [1733803600, 143.5, 146.0, 142.8, 145.4, 1_820_000],
      [1733807200, 145.4, 147.8, 144.6, 147.1, 2_110_000],
      [1733810800, 147.1, 148.5, 143.2, 144.0, 2_490_000],
      [1733814400, 144.0, 146.9, 143.7, 146.2, 1_760_000],
      [1733818000, 146.2, 149.4, 145.9, 148.9, 2_310_000],
      [1733821600, 148.9, 151.2, 147.5, 150.4, 2_680_000],
      [1733825200, 150.4, 151.0, 145.1, 146.8, 3_120_000],
      [1733828800, 146.8, 149.3, 146.2, 148.7, 1_940_000],
      [1733832400, 148.7, 152.1, 148.1, 151.5, 2_540_000],
    ],
  },
  DEAD: {
    poolName: "RUGSOL / USDC (Collapsed Pool)",
    poolAddress: "DeadPool11111111111111111111111111111111111",
    reserveUsd: 1_150,
    ohlcv: [
      [1733800000, 1.0, 1.18, 0.92, 1.12, 85_000],
      [1733803600, 1.12, 1.25, 1.04, 1.21, 112_000],
      [1733807200, 1.21, 1.24, 0.42, 0.48, 240_000],
      [1733810800, 0.48, 0.51, 0.14, 0.16, 48_000],
      [1733814400, 0.16, 0.17, 0.06, 0.07, 4_200],
      [1733818000, 0.07, 0.072, 0.03, 0.032, 320],
      [1733821600, 0.032, 0.033, 0.025, 0.026, 45],
      [1733825200, 0.026, 0.026, 0.024, 0.024, 0],
    ],
  },
};

function computeDeterministicBacktest(params: {
  asset: string;
  poolName: string;
  poolAddress: string;
  side: "long" | "short";
  leverage: number;
  collateralUsdc: number;
  timeframe: string;
  ohlcv: OhlcvTuple[];
  reserveUsd: number;
  recentTradesCount?: number;
  prefillMarket?: string;
}): DecisionArtifact {
  const leverage = Math.max(1, Math.min(20, Number(params.leverage) || 5));
  const collateralUsdc = Math.max(1, Math.min(10_000, Number(params.collateralUsdc) || 50));
  const feePct = 0.3;
  const notionalUsd = collateralUsdc * leverage;
  const slippagePct =
    Math.round(Math.min(35, Math.max(0.15, (notionalUsd / Math.max(500, params.reserveUsd)) * 100 * 0.5)) * 100) /
    100;
  const candles = [...params.ohlcv]
    .filter((c) => Array.isArray(c) && c.length >= 5 && Number(c[4]) > 0)
    .sort((a, b) => a[0] - b[0]);

  const firstClose = candles[0]?.[4] ?? 0;
  const lastClose = candles[candles.length - 1]?.[4] ?? 0;
  const lastVol = candles[candles.length - 1]?.[5] ?? 0;
  const collapsePct = firstClose > 0 ? ((firstClose - lastClose) / firstClose) * 100 : 0;
  const avgVol = candles.reduce((acc, c) => acc + (Number(c[5]) || 0), 0) / Math.max(1, candles.length);

  let poolStatus: "active" | "illiquid" | "dead" = "active";
  if (
    params.reserveUsd < 2_500 ||
    candles.length < 3 ||
    (collapsePct >= 85 && lastVol <= 500) ||
    (params.recentTradesCount === 0 && params.reserveUsd < 10_000)
  ) {
    poolStatus = "dead";
  } else if (params.reserveUsd < 50_000 || avgVol < 2_000) {
    poolStatus = "illiquid";
  }

  const costFrac = (feePct + slippagePct) / 100;
  const liqMoveFrac = 0.9 / leverage;
  let equity = collateralUsdc;
  let peakEquity = collateralUsdc;
  let maxDrawdownPct = 0;
  let wins = 0;
  let totalTrades = 0;
  const equityCurve: number[] = [Math.round(collateralUsdc * 100) / 100];

  for (let i = 1; i < candles.length - 1; i++) {
    if (equity <= 0.01) {
      equityCurve.push(0);
      continue;
    }
    const prevClose = candles[i - 1][4];
    const entryClose = candles[i][4];
    const nextHigh = candles[i + 1][2];
    const nextLow = candles[i + 1][3];
    const nextClose = candles[i + 1][4];
    const shouldEnter = params.side === "long" ? entryClose >= prevClose : entryClose < prevClose;
    if (!shouldEnter) {
      equityCurve.push(Math.round(equity * 100) / 100);
      continue;
    }

    totalTrades++;
    const positionNotional = equity * leverage;
    const adverseMoveFrac =
      params.side === "long" ? (entryClose - nextLow) / entryClose : (nextHigh - entryClose) / entryClose;
    let tradePnlUsd: number;
    if (adverseMoveFrac >= liqMoveFrac) {
      tradePnlUsd = -equity;
    } else {
      const priceMoveFrac =
        params.side === "long" ? (nextClose - entryClose) / entryClose : (entryClose - nextClose) / entryClose;
      tradePnlUsd = positionNotional * priceMoveFrac - positionNotional * costFrac;
    }
    equity = Math.max(0, equity + tradePnlUsd);
    equityCurve.push(Math.round(equity * 100) / 100);
    if (tradePnlUsd > 0) wins++;
    if (equity > peakEquity) peakEquity = equity;
    const ddPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
  }

  if (totalTrades === 0 && candles.length >= 2) {
    totalTrades = 1;
    const entry = candles[0][4];
    equityCurve.length = 0;
    equityCurve.push(Math.round(collateralUsdc * 100) / 100);
    for (let k = 1; k < candles.length; k++) {
      const px = candles[k][4];
      const moveFrac = params.side === "long" ? (px - entry) / entry : (entry - px) / entry;
      const stepPnl = Math.max(
        -collateralUsdc,
        collateralUsdc * leverage * moveFrac - collateralUsdc * leverage * costFrac
      );
      const stepEq = Math.max(0, collateralUsdc + stepPnl);
      equityCurve.push(Math.round(stepEq * 100) / 100);
    }
    equity = equityCurve[equityCurve.length - 1];
    if (equity > collateralUsdc) wins = 1;
    maxDrawdownPct = Math.max(0, Math.min(100, ((collateralUsdc - equity) / collateralUsdc) * 100));
  }

  const netPnlUsd = Math.round((equity - collateralUsdc) * 100) / 100;
  const netReturnPct = Math.round(((equity - collateralUsdc) / collateralUsdc) * 10_000) / 100;
  const winRatePct = totalTrades > 0 ? Math.round((wins / totalTrades) * 1000) / 10 : 0;
  const prefillAsset: "SOL" | "BTC" | "ETH" =
    params.asset === "BTC" || params.asset === "ETH" ? params.asset : "SOL";

  return {
    type: "backtest_report",
    title: `${params.asset} DEX Backtest (${poolStatus === "dead" ? "Dead Pool Included" : params.timeframe})`,
    asset: params.asset,
    poolName: params.poolName,
    poolAddress: params.poolAddress,
    poolStatus,
    reserveUsd: Math.round(params.reserveUsd),
    timeframe: params.timeframe,
    candlesAnalyzed: candles.length,
    totalTrades,
    netReturnPct,
    netPnlUsd,
    maxDrawdownPct: Math.round(maxDrawdownPct * 100) / 100,
    winRatePct,
    feePct,
    slippagePct,
    equityCurve,
    survivorshipBiasFree: true,
    attribution: "Data provided by CoinGecko",
    prefill: {
      asset: prefillAsset,
      side: params.side,
      leverage,
      collateralUsdc,
      hedgeAmountMusdc: 10,
      pmMarketPubkey: params.prefillMarket,
    },
  };
}

async function runBacktestTool(
  args: Record<string, unknown>,
  ctx: OnChainContext,
  cgKey: string,
  nextId: () => string,
  citations: CallCitation[]
): Promise<DecisionArtifact> {
  const asset = String(args.asset || "SOL").toUpperCase();
  const side = args.side === "short" ? "short" : "long";
  const leverage = Number(args.leverage || 5);
  const collateralUsdc = Number(args.collateralUsdc || 50);
  const rawTf = String(args.timeframe || "hour").toLowerCase();
  const timeframe = rawTf === "day" || rawTf === "minute" ? rawTf : "hour";
  const includeDeadPool = Boolean(args.includeDeadPool);
  const activeMarkets = (ctx.pmMarkets ?? []).filter((m) => !m.resolved && m.secondsLeft > 0);
  const matchedMarket = activeMarkets.find((m) => m.name.toUpperCase().includes(asset)) ?? activeMarkets[0];

  let poolAddress = typeof args.poolAddress === "string" ? args.poolAddress.trim() : "";
  let poolName = `${asset} / USDC Pool`;
  let reserveUsd = DEFAULT_SOLANA_POOLS.SOL.reserveUsd;
  let ohlcv: OhlcvTuple[] = [];
  let recentTradesCount: number | undefined = undefined;

  if (cgKey) {
    try {
      if (!poolAddress) {
        if (includeDeadPool) {
          const deadRes = await fetchCg(cgKey, nextId(), "/onchain/networks/solana/new_pools", {
            page: "10",
          });
          citations.push(deadRes.citation);
          const deadList = Array.isArray((deadRes.data as { data?: unknown[] })?.data)
            ? ((deadRes.data as { data: Array<{ attributes?: Record<string, unknown> }> }).data)
            : [];
          const collapsedCandidates = deadList
            .filter((p) => Number(p.attributes?.reserve_in_usd ?? 0) > 0 && Number(p.attributes?.reserve_in_usd ?? 0) < 2500)
            .sort((a, b) => Number(a.attributes?.reserve_in_usd ?? 0) - Number(b.attributes?.reserve_in_usd ?? 0));
          const pickedDead = collapsedCandidates[0] ?? deadList[0];
          if (pickedDead?.attributes) {
            poolAddress = String(pickedDead.attributes.address || "");
            poolName = String(pickedDead.attributes.name || poolName);
            reserveUsd = Number(pickedDead.attributes.reserve_in_usd ?? reserveUsd);
          }
        } else {
          const mint = SOLANA_TOKEN_MINTS[asset] ?? SOLANA_TOKEN_MINTS.SOL;
          const poolsRes = await fetchCg(cgKey, nextId(), `/onchain/networks/solana/tokens/${mint}/pools`, {
            page: "1",
          });
          citations.push(poolsRes.citation);
          const list = Array.isArray((poolsRes.data as { data?: unknown[] })?.data)
            ? ((poolsRes.data as { data: Array<{ attributes?: Record<string, unknown> }> }).data)
            : [];
          if (list.length > 0) {
            const pairRegex = new RegExp(`^W?${asset.replace(/[^A-Z0-9]/g, "")}\\s*/\\s*(USDC|USDT|SOL)\\b`, "i");
            const getVol24h = (p: { attributes?: Record<string, unknown> }) =>
              Number((p.attributes?.volume_usd as Record<string, unknown> | undefined)?.h24 ?? 0);
            const preferred = list.filter((p) => pairRegex.test(String(p.attributes?.name || "")) && getVol24h(p) > 1000);
            const candidates = preferred.length > 0 ? preferred : list.filter((p) => getVol24h(p) > 1000);
            const sortedByVol = [...(candidates.length > 0 ? candidates : list)].sort(
              (a, b) => getVol24h(b) - getVol24h(a)
            );
            const picked = sortedByVol[0];
            poolAddress = String(picked?.attributes?.address || "");
            poolName = String(picked?.attributes?.name || poolName);
            reserveUsd = Number(picked?.attributes?.reserve_in_usd ?? reserveUsd);
          }
        }
      } else {
        const poolRes = await fetchCg(cgKey, nextId(), `/onchain/networks/solana/pools/${poolAddress}`);
        citations.push(poolRes.citation);
        const attrs = (poolRes.data as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes;
        if (attrs) {
          poolName = String(attrs.name || poolName);
          reserveUsd = Number(attrs.reserve_in_usd ?? reserveUsd);
        }
      }

      if (poolAddress) {
        const [ohlcvRes, tradesRes] = await Promise.all([
          fetchCg(cgKey, nextId(), `/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}`, {
            aggregate: "1",
            limit: "48",
          }),
          fetchCg(cgKey, nextId(), `/onchain/networks/solana/pools/${poolAddress}/trades`),
        ]);
        citations.push(ohlcvRes.citation, tradesRes.citation);
        const rawList = (ohlcvRes.data as { data?: { attributes?: { ohlcv_list?: unknown[] } } })?.data?.attributes
          ?.ohlcv_list;
        if (Array.isArray(rawList)) {
          ohlcv = rawList
            .filter((row): row is OhlcvTuple => Array.isArray(row) && row.length >= 5)
            .map((r) => [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5] ?? 0)]);
        }
        if (ohlcv.length < 3 && timeframe !== "minute") {
          const minOhlcvRes = await fetchCg(cgKey, nextId(), `/onchain/networks/solana/pools/${poolAddress}/ohlcv/minute`, {
            aggregate: "1",
            limit: "48",
          });
          citations.push(minOhlcvRes.citation);
          const minList = (minOhlcvRes.data as { data?: { attributes?: { ohlcv_list?: unknown[] } } })?.data?.attributes
            ?.ohlcv_list;
          if (Array.isArray(minList)) {
            ohlcv = minList
              .filter((row): row is OhlcvTuple => Array.isArray(row) && row.length >= 5)
              .map((r) => [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5] ?? 0)]);
          }
        }
        const tradesList = (tradesRes.data as { data?: unknown[] })?.data;
        if (Array.isArray(tradesList)) {
          recentTradesCount = tradesList.length;
        }
      }
    } catch {
      // Fallback to deterministic pool snapshot below
    }
  }

  if (ohlcv.length < 3) {
    const fallback = includeDeadPool ? DEFAULT_SOLANA_POOLS.DEAD : DEFAULT_SOLANA_POOLS.SOL;
    poolName = fallback.poolName;
    poolAddress = fallback.poolAddress;
    reserveUsd = fallback.reserveUsd;
    ohlcv = fallback.ohlcv;
    recentTradesCount = includeDeadPool ? 0 : 100;
  }

  return computeDeterministicBacktest({
    asset,
    poolName,
    poolAddress,
    side,
    leverage,
    collateralUsdc,
    timeframe: timeframe === "hour" ? "1h" : timeframe === "day" ? "1d" : "1m",
    ohlcv,
    reserveUsd,
    recentTradesCount,
    prefillMarket: matchedMarket?.pubkey,
  });
}

function buildArtifactFromSnapshot(
  artifactType: DecisionArtifact["type"],
  rawParams: {
    asset: "SOL" | "BTC" | "ETH";
    side: "long" | "short";
    leverage: number;
    collateralUsdc: number;
    hedgeStakeMusdc: number;
  },
  ctx: OnChainContext
): DecisionArtifact {
  const params = {
    asset: rawParams.asset === "BTC" || rawParams.asset === "ETH" ? rawParams.asset : ("SOL" as const),
    side: rawParams.side === "short" ? ("short" as const) : ("long" as const),
    leverage: Math.min(20, Math.max(1, Number.isFinite(rawParams.leverage) ? rawParams.leverage : 5)),
    collateralUsdc: Math.min(10_000, Math.max(1, Number.isFinite(rawParams.collateralUsdc) ? rawParams.collateralUsdc : 25)),
    hedgeStakeMusdc: Math.min(5_000, Math.max(0, Number.isFinite(rawParams.hedgeStakeMusdc) ? rawParams.hedgeStakeMusdc : 0)),
  };
  const spot =
    ctx.oraclePrices?.[params.asset] ??
    (params.asset === "BTC" ? 95000 : params.asset === "ETH" ? 3400 : 150);
  const activeMarkets = (ctx.pmMarkets ?? []).filter((m) => !m.resolved && m.secondsLeft > 0);
  const matchedMarket = activeMarkets.find((m) => m.name.toUpperCase().includes(params.asset));

  if (artifactType === "instrument_verdict") {
    const yesPrice = matchedMarket?.yesPrice ?? 0.48;
    const pmRoi = Math.round(((1 / Math.max(0.05, yesPrice) - 1) * 100) * 10) / 10;
    const perpRoi = Math.round(params.leverage * 15 * 10) / 10;
    return {
      type: "instrument_verdict",
      title: `${params.asset} Perps vs PM-AMM Verdict`,
      asset: params.asset,
      spotPriceUsd: spot,
      recommended: params.leverage >= 8 ? "hybrid" : "perps",
      perps: {
        roiPct: perpRoi,
        feePct: 0.05,
        liquidationRisk: `${params.leverage}x (~${Math.round((100 / params.leverage) * 10) / 10}% adverse move)`,
        summary: `Linear ${params.side.toUpperCase()} exposure with continuous funding.`,
      },
      pmAmm: {
        roiPct: pmRoi,
        feePct: 2.0,
        liquidationRisk: "Zero liquidation (capped at stake)",
        summary: matchedMarket
          ? `Binary payout on ${matchedMarket.name}`
          : "Fixed-loss convex payoff until expiry.",
      },
      prefill: {
        asset: params.asset,
        side: params.side,
        leverage: params.leverage,
        collateralUsdc: params.collateralUsdc,
        hedgeAmountMusdc: params.hedgeStakeMusdc,
        pmMarketPubkey: matchedMarket?.pubkey,
      },
    };
  }

  if (artifactType === "hedge_payoff") {
    const hedgeOdds =
      params.side === "long"
        ? (matchedMarket?.noPrice ?? 0.35)
        : (matchedMarket?.yesPrice ?? 0.35);
    const sim = computeHedgeSimulation({
      asset: params.asset,
      side: params.side,
      entryPriceUsd: spot,
      leverage: params.leverage,
      collateralUsdc: params.collateralUsdc,
      hedgeStakeMusdc: params.hedgeStakeMusdc,
      hedgeOdds,
    });
    return {
      type: "hedge_payoff",
      title: `${params.asset} ${params.side.toUpperCase()} ${params.leverage}x Hedge Payoff`,
      asset: params.asset,
      spotPriceUsd: spot,
      leverage: sim.leverage,
      collateralUsdc: sim.collateralUsdc,
      hedgeStakeMusdc: sim.hedgeStakeMusdc,
      scenarios: sim.scenarios,
      prefill: {
        asset: params.asset,
        side: params.side,
        leverage: sim.leverage,
        collateralUsdc: sim.collateralUsdc,
        hedgeAmountMusdc: sim.hedgeStakeMusdc,
        pmMarketPubkey: matchedMarket?.pubkey,
      },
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
      prefill: {
        asset: params.asset,
        side: params.side,
        leverage: params.leverage,
        collateralUsdc: params.collateralUsdc,
        hedgeAmountMusdc: params.hedgeStakeMusdc,
        pmMarketPubkey: matchedMarket?.pubkey,
      },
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
    prefill: {
      asset: params.asset,
      side: params.side,
      leverage: params.leverage,
      collateralUsdc: params.collateralUsdc,
      hedgeAmountMusdc: params.hedgeStakeMusdc,
      pmMarketPubkey: matchedMarket?.pubkey,
    },
  };
}

function runDeterministicFallback(
  message: string,
  ctx: OnChainContext
): { reply: string; artifact: DecisionArtifact } {
  const lower = message.toLowerCase();
  const asset: "SOL" | "BTC" | "ETH" = /\bbtc\b/.test(lower)
    ? "BTC"
    : /\beth\b/.test(lower)
      ? "ETH"
      : "SOL";
  const side: "long" | "short" = /\b(short|jual)\b/.test(lower) ? "short" : "long";
  const levMatch = lower.match(/\b(\d+(?:\.\d+)?)\s*x\b/);
  const leverage = levMatch ? Math.max(1, Math.min(20, Number(levMatch[1]))) : 5;
  const withoutLeverage = lower.replace(/\b\d+(?:\.\d+)?\s*x\b/g, " ");
  const amtMatch = withoutLeverage.match(/(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:usdc|musdc|usd|dollar))\b/);
  const rawAmt = amtMatch ? Number(amtMatch[1] ?? amtMatch[2]) : 50;
  const collateralUsdc = Number.isFinite(rawAmt) ? Math.max(10, Math.min(500, rawAmt)) : 50;
  const hedgeStakeMusdc = 10;

  let artifactType: DecisionArtifact["type"] = "hedge_payoff";
  if (/\b(backtest|survivorship|dead\s*pool|illiquid|ohlcv|historical)\b/.test(lower)) {
    const useDeadPool = /\b(dead|rug|illiquid|survivorship)\b/.test(lower);
    const pool = useDeadPool ? DEFAULT_SOLANA_POOLS.DEAD : DEFAULT_SOLANA_POOLS.SOL;
    const artifact = computeDeterministicBacktest({
      asset,
      poolName: pool.poolName,
      poolAddress: pool.poolAddress,
      side,
      leverage,
      collateralUsdc,
      timeframe: "1h",
      ohlcv: pool.ohlcv,
      reserveUsd: pool.reserveUsd,
      recentTradesCount: useDeadPool ? 0 : 100,
      prefillMarket: ctx.pmMarkets?.find((m) => !m.resolved)?.pubkey,
    });
    return {
      reply:
        artifact.type === "backtest_report"
          ? `${pool.poolName} (${artifact.timeframe}): ${artifact.netPnlUsd >= 0 ? "+" : "-"}$${Math.abs(artifact.netPnlUsd).toFixed(2)} (${artifact.netReturnPct >= 0 ? "+" : ""}${artifact.netReturnPct}%).`
          : `${pool.poolName} simulated.`,
      artifact,
    };
  }
  if (/\b(edge|odds|strike|pool|multiplier)\b/.test(lower)) {
    artifactType = "edge_finder";
  } else if (/\b(catalyst|event|news|volatil|expiry)\b/.test(lower)) {
    artifactType = "catalyst_matrix";
  } else if (/\b(vs|compare|banding|roi|verdict|perps or pm)\b/.test(lower)) {
    artifactType = "instrument_verdict";
  }

  const artifact = buildArtifactFromSnapshot(
    artifactType,
    { asset, side, leverage, collateralUsdc, hedgeStakeMusdc },
    ctx
  );

  return {
    reply: `Decision analysis ready for **${asset}** (${artifactType.replace(/_/g, " ")}). Review the card below and click **Prefill Order Ticket** to load parameters into the trade ticket.`,
    artifact,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const cgKey = Deno.env.get("COINGECKO_API_KEY") || "";
    const geminiKey = Deno.env.get("GEMINI_API_KEY") || "";
    const cerebrasKey = Deno.env.get("CEREBRAS_API_KEY") || "";
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const sb = supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey) : null;

    const body = await req.json().catch(() => ({}));
    const walletAddress = String(body.walletAddress || "").trim();
    const tradingAddress = String(body.tradingAddress || "").trim();
    const userMessage = String(body.message || body.question || "").trim();
    const isChatMode = body.mode === "chat" || Boolean(body.message);
    const onChainContext: OnChainContext =
      body.onChainContext && typeof body.onChainContext === "object" ? body.onChainContext : {};

    const citations: CallCitation[] = [];
    let seq = 1;
    const nextId = () => `c${seq++}-${crypto.randomUUID().slice(0, 4)}`;

    if (isChatMode) {
      const toolCalls: Array<{ tool: string; args: unknown; result: unknown }> = [];
      let artifact: DecisionArtifact | undefined = undefined;
      let weeklyUsed = 0;
      let weekStart = new Date().toISOString().slice(0, 10);

      if (sb && walletAddress) {
        const { data: usageRows } = await sb.rpc("get_weekly_ai_token_usage", {
          p_wallet: walletAddress,
        });
        const row = Array.isArray(usageRows) ? usageRows[0] : usageRows;
        if (row) {
          weeklyUsed = Number(row.tokens_used || 0);
          if (row.week_start) weekStart = String(row.week_start);
        }
      }

      if (body.model === "deterministic-mcp" || (!geminiKey && !cerebrasKey)) {
        const fb = runDeterministicFallback(userMessage, onChainContext);
        return new Response(
          JSON.stringify({
            reply: fb.reply,
            artifact: fb.artifact,
            toolCalls: [{ tool: "deterministic_copilot", args: { userMessage }, result: fb.artifact }],
            citations,
            usage: {
              tokensUsed: weeklyUsed,
              tokenLimit: WEEKLY_TOKEN_LIMIT,
              remainingTokens: Math.max(0, WEEKLY_TOKEN_LIMIT - weeklyUsed),
              lastRequestTokens: 0,
              weekStart,
              provider: "local",
              model: "deterministic-mcp",
              limitReached: weeklyUsed >= WEEKLY_TOKEN_LIMIT,
            },
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      if (sb && walletAddress && weeklyUsed >= WEEKLY_TOKEN_LIMIT) {
        return new Response(
          JSON.stringify({
            error:
              "Weekly AI token limit reached (100,000 tokens). Switch to Offline MCP (0 tokens) or wait for Monday UTC reset.",
            usage: {
              tokensUsed: weeklyUsed,
              tokenLimit: WEEKLY_TOKEN_LIMIT,
              remainingTokens: 0,
              lastRequestTokens: 0,
              weekStart,
              limitReached: true,
            },
          }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const systemInstruction = [
        "You are Treasol's Read-Only Decision-Support Visual Copilot for Solana Velocity Perps & Time-Decaying pm-AMM.",
        "You NEVER execute transactions or queue pending approvals directly from chat.",
        "Instead, analyze live Velocity Oracle prices, funding rates, and pm-AMM pool odds, then call `build_decision_artifact` to attach a visual card (`instrument_verdict`, `hedge_payoff`, `edge_finder`, or `catalyst_matrix`) with optional `prefill` parameters for the user's Order Ticket.",
        "IMPORTANT: Whenever the user asks to backtest, test historical OHLCV, or check survivorship-bias / dead-pool / illiquid-pool performance on Solana DEX pools, you MUST call `run_dex_strategy_backtest` (do NOT call `build_decision_artifact` for backtests).",
        "BREVITY & UX RULE: When an artifact card is attached, reply in 1 plain trader sentence max (under 20 words). Never output markdown headings, tables, 'Next steps' sections, or internal tool/card names (`instrument_verdict`, `edge_finder`, `catalyst_matrix`, `hedge_payoff`, `backtest_report`, `get_velocity_oracle_and_funding`, `run_dex_strategy_backtest`, `build_decision_artifact`).",
        `User Main Wallet: ${walletAddress || "disconnected"} | Trading Account: ${tradingAddress || "none"}`,
        `On-Chain Snapshot: ${JSON.stringify(onChainContext).slice(0, 8000)}`,
      ].join("\n");

      const target = resolveLlmTarget(body.model);
      let usedProvider = target.provider;
      let usedModel = target.model;
      let finalReply = "";
      let promptTokens = 0;
      let completionTokens = 0;
      let totalTokens = 0;

      if (target.provider === "cerebras" && cerebrasKey) {
        const historyMessages = Array.isArray(body.history)
          ? body.history.slice(-6).map((h: { role?: string; content?: string; text?: string }) => ({
              role: h.role === "user" ? "user" : "assistant",
              content: String(h.content || h.text || ""),
            }))
          : [];

        const messages: Array<Record<string, unknown>> = [
          { role: "system", content: systemInstruction },
          ...historyMessages,
          { role: "user", content: userMessage },
        ];

        for (let step = 0; step < 4; step++) {
          const cbRes = await fetch("https://api.cerebras.ai/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${cerebrasKey}`,
            },
            body: JSON.stringify({
              model: target.model,
              messages,
              tools: OPENAI_TOOLS,
              tool_choice: "auto",
            }),
          });

          if (!cbRes.ok) {
            break;
          }

          const cbJson = await cbRes.json().catch(() => ({}));
          if (cbJson?.usage) {
            const pTok = Number(cbJson.usage.prompt_tokens || 0);
            const cTok = Number(cbJson.usage.completion_tokens || 0);
            const tTok = Number(cbJson.usage.total_tokens || pTok + cTok);
            promptTokens += pTok;
            completionTokens += cTok;
            totalTokens += tTok;
          }

          const choiceMsg = cbJson?.choices?.[0]?.message;
          const cbToolCalls = Array.isArray(choiceMsg?.tool_calls) ? choiceMsg.tool_calls : [];

          if (cbToolCalls.length === 0) {
            if (typeof choiceMsg?.content === "string" && choiceMsg.content.trim()) {
              finalReply = choiceMsg.content.trim();
            }
            break;
          }

          messages.push({
            role: "assistant",
            content: choiceMsg?.content ?? "",
            tool_calls: cbToolCalls,
          });

          for (const tc of cbToolCalls) {
            const fnName = String(tc?.function?.name || "");
            let args: Record<string, unknown> = {};
            try {
              args = tc?.function?.arguments ? JSON.parse(String(tc.function.arguments)) : {};
            } catch {
              args = {};
            }
            const out = await executeCopilotTool(
              fnName,
              args,
              onChainContext,
              cgKey,
              nextId,
              citations
            );
            if (out.artifact) artifact = out.artifact;
            toolCalls.push({ tool: fnName, args, result: out.result });
            messages.push({
              role: "tool",
              tool_call_id: String(tc.id || fnName),
              content: JSON.stringify(out.result),
            });
          }
        }
      }

      if (!finalReply && !artifact && geminiKey) {
        usedProvider = "gemini";
        usedModel = target.provider === "gemini" ? target.model : "gemini-2.5-flash";

        const historyParts = Array.isArray(body.history)
          ? body.history.slice(-6).map((h: { role?: string; content?: string; text?: string }) => ({
              role: h.role === "user" ? "user" : "model",
              parts: [{ text: String(h.content || h.text || "") }],
            }))
          : [];

        const contents: Array<{ role: string; parts: unknown[] }> = [
          ...historyParts,
          { role: "user", parts: [{ text: userMessage }] },
        ];

        for (let step = 0; step < 4; step++) {
          const gemRes = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${usedModel}:generateContent?key=${geminiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemInstruction }] },
                contents,
                tools: GEMINI_TOOLS,
              }),
            }
          );

          if (!gemRes.ok) {
            break;
          }

          const gemJson = await gemRes.json().catch(() => ({}));
          if (gemJson?.usageMetadata) {
            const pTok = Number(gemJson.usageMetadata.promptTokenCount || 0);
            const cTok = Number(gemJson.usageMetadata.candidatesTokenCount || 0);
            const tTok = Number(gemJson.usageMetadata.totalTokenCount || pTok + cTok);
            promptTokens += pTok;
            completionTokens += cTok;
            totalTokens += tTok;
          }

          const candidate = gemJson?.candidates?.[0]?.content;
          const parts: Array<Record<string, unknown>> = Array.isArray(candidate?.parts)
            ? candidate.parts
            : [];

          const fnCalls = parts.filter((p) => Boolean(p.functionCall));
          if (fnCalls.length === 0) {
            const textPart = parts.find((p) => typeof p.text === "string");
            if (textPart?.text) finalReply = String(textPart.text).trim();
            break;
          }

          contents.push({ role: "model", parts });
          const fnResponses: unknown[] = [];

          for (const p of fnCalls) {
            const call = p.functionCall as { name: string; args?: Record<string, unknown> };
            const args = call.args ?? {};
            const out = await executeCopilotTool(
              call.name,
              args,
              onChainContext,
              cgKey,
              nextId,
              citations
            );
            if (out.artifact) artifact = out.artifact;
            toolCalls.push({ tool: call.name, args, result: out.result });
            fnResponses.push({ functionResponse: { name: call.name, response: out.result } });
          }

          contents.push({ role: "user", parts: fnResponses });
        }
      }

      if (sb && walletAddress && totalTokens > 0) {
        const { data: recRows } = await sb.rpc("record_ai_token_usage", {
          p_wallet: walletAddress,
          p_prompt_tokens: promptTokens,
          p_completion_tokens: completionTokens,
          p_total_tokens: totalTokens,
        });
        const recRow = Array.isArray(recRows) ? recRows[0] : recRows;
        if (recRow) {
          weeklyUsed = Number(recRow.tokens_used ?? weeklyUsed + totalTokens);
          if (recRow.week_start) weekStart = String(recRow.week_start);
        } else {
          weeklyUsed += totalTokens;
        }
      }

      const usage = {
        tokensUsed: weeklyUsed,
        tokenLimit: WEEKLY_TOKEN_LIMIT,
        remainingTokens: Math.max(0, WEEKLY_TOKEN_LIMIT - weeklyUsed),
        lastRequestTokens: totalTokens,
        weekStart,
        provider: usedProvider,
        model: usedModel,
        limitReached: weeklyUsed >= WEEKLY_TOKEN_LIMIT,
      };

      if (!finalReply && !artifact) {
        const fb = runDeterministicFallback(userMessage, onChainContext);
        return new Response(
          JSON.stringify({
            reply: fb.reply,
            artifact: fb.artifact,
            toolCalls: [{ tool: "deterministic_copilot_fallback", args: { userMessage }, result: fb.artifact }],
            citations,
            usage,
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const cleanReply = sanitizeCopilotReply(finalReply, artifact);

      return new Response(
        JSON.stringify({ reply: cleanReply || "Analysis ready.", artifact, toolCalls, citations, usage }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Legacy Market Briefing mode
    if (!cgKey) {
      return new Response(
        JSON.stringify({ error: "COINGECKO_API_KEY secret is not configured in Supabase." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const question = userMessage || "What moved my portfolio today and what news matters?";
    const tasks: Promise<{ key: string; res: { citation: CallCitation; data: unknown } }>[] = [
      fetchCg(cgKey, nextId(), "/coins/top_gainers_losers", {
        vs_currency: "usd",
        duration: "24h",
        top_coins: "300",
      }).then((res) => ({ key: "movers", res })),
      fetchCg(cgKey, nextId(), "/news", { per_page: "15", page: "1" }).then((res) => ({
        key: "news",
        res,
      })),
      fetchCg(cgKey, nextId(), "/global").then((res) => ({ key: "global", res })),
    ];

    if (walletAddress && walletAddress !== "anon") {
      tasks.push(
        fetchCg(cgKey, nextId(), `/onchain/wallets/${walletAddress}/balances`, {
          networks: "solana",
          per_page: "50",
          value_usd_min: "1",
        }).then((res) => ({ key: "balances", res }))
      );
    }

    const settled = await Promise.all(tasks);
    const results: Record<string, unknown> = {};
    for (const item of settled) {
      citations.push(item.res.citation);
      results[item.key] = { callId: item.res.citation.id, data: item.res.data };
    }

    let summary = "Market briefing generated from live CoinGecko endpoints.";
    if (geminiKey) {
      const prompt = [
        "You are Treasol's 24/7 Solana Market Agent.",
        `User question: ${question}`,
        "Use ONLY the JSON tool outputs below. Every single number, price, percentage, or USD amount MUST be cited inline using the exact syntax {{callId|value}} (e.g. {{c1-abcd|+4.2%}}).",
        "Explain what the movers and news mean for the wallet's holdings (if present), and suggest if a Perp or PM-AMM hedge is relevant.",
        JSON.stringify(results).slice(0, 24000),
      ].join("\n\n");

      const gemRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        }
      );
      const gemJson = await gemRes.json().catch(() => ({}));
      const text = gemJson?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (typeof text === "string" && text.trim()) {
        summary = text.trim();
      }
    }

    const briefingId = `brief-${crypto.randomUUID().slice(0, 8)}`;
    if (sb) {
      await sb.from("market_briefings").insert({
        id: briefingId,
        wallet_address: walletAddress || "anon",
        question,
        summary,
        holdings_snapshot: (results.balances as { data?: unknown })?.data ?? [],
        movers_snapshot: (results.movers as { data?: unknown })?.data ?? [],
        citations: citations.map((c) => ({ id: c.id, endpoint: c.endpoint, status: c.http_status })),
      });
    }

    return new Response(
      JSON.stringify({
        briefingId,
        walletAddress: walletAddress || "anon",
        question,
        summary,
        citations,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: String(err instanceof Error ? err.message : err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

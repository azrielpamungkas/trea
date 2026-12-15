export type OhlcvCandleTuple = [
  timestampSec: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volumeUsd?: number,
];

export type PoolHealthStatus = "active" | "illiquid" | "dead";

export interface BacktestInput {
  asset: string;
  poolName: string;
  poolAddress: string;
  side: "long" | "short";
  leverage: number;
  collateralUsdc: number;
  timeframe: string;
  ohlcv: OhlcvCandleTuple[];
  reserveUsd: number;
  recentTradesCount?: number;
  feePct?: number;
  baseSlippagePct?: number;
}

export interface BacktestResult {
  title: string;
  asset: string;
  poolName: string;
  poolAddress: string;
  poolStatus: PoolHealthStatus;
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
}

export interface SamplePoolHistory {
  asset: string;
  poolName: string;
  poolAddress: string;
  reserveUsd: number;
  recentTradesCount: number;
  ohlcv: OhlcvCandleTuple[];
}

/**
 * Known Solana pool snapshots (active Orca Whirlpool + collapsed/dead meme pool)
 * used only when offline/deterministic-mcp mode runs without live CoinGecko API access.
 */
export const SAMPLE_SOLANA_POOLS: Record<"SOL_ACTIVE" | "DEAD_MEME" | "BTC_POOL" | "ETH_POOL", SamplePoolHistory> = {
  SOL_ACTIVE: {
    asset: "SOL",
    poolName: "SOL / USDC (Orca Whirlpool)",
    poolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    reserveUsd: 18_450_000,
    recentTradesCount: 100,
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
  DEAD_MEME: {
    asset: "SOL",
    poolName: "RUGSOL / USDC (Collapsed Pool)",
    poolAddress: "DeadPool11111111111111111111111111111111111",
    reserveUsd: 1_150,
    recentTradesCount: 0,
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
  BTC_POOL: {
    asset: "BTC",
    poolName: "WBTC / USDC (Solana Raydium)",
    poolAddress: "7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm",
    reserveUsd: 6_200_000,
    recentTradesCount: 64,
    ohlcv: [
      [1733800000, 92_100, 93_400, 91_800, 93_100, 940_000],
      [1733803600, 93_100, 94_200, 92_700, 93_950, 1_120_000],
      [1733807200, 93_950, 95_100, 93_600, 94_800, 1_310_000],
      [1733810800, 94_800, 95_200, 92_900, 93_400, 1_650_000],
      [1733814400, 93_400, 94_700, 93_100, 94_450, 1_050_000],
      [1733818000, 94_450, 96_000, 94_200, 95_650, 1_480_000],
      [1733821600, 95_650, 96_400, 94_900, 95_300, 1_240_000],
      [1733825200, 95_300, 96_900, 95_100, 96_500, 1_510_000],
    ],
  },
  ETH_POOL: {
    asset: "ETH",
    poolName: "WETH / USDC (Solana Orca)",
    poolAddress: "HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF",
    reserveUsd: 4_850_000,
    recentTradesCount: 52,
    ohlcv: [
      [1733800000, 3_120, 3_180, 3_100, 3_165, 620_000],
      [1733803600, 3_165, 3_210, 3_145, 3_198, 740_000],
      [1733807200, 3_198, 3_240, 3_180, 3_225, 810_000],
      [1733810800, 3_225, 3_235, 3_140, 3_155, 930_000],
      [1733814400, 3_155, 3_205, 3_145, 3_192, 690_000],
      [1733818000, 3_192, 3_260, 3_188, 3_248, 870_000],
      [1733821600, 3_248, 3_285, 3_215, 3_270, 910_000],
      [1733825200, 3_270, 3_295, 3_220, 3_255, 760_000],
    ],
  },
};

export function classifyPoolHealth(
  reserveUsd: number,
  ohlcv: OhlcvCandleTuple[],
  recentTradesCount?: number
): PoolHealthStatus {
  const sorted = [...ohlcv].sort((a, b) => a[0] - b[0]);
  if (reserveUsd < 2_500 || sorted.length < 3) return "dead";

  const firstClose = sorted[0]?.[4] ?? 0;
  const lastClose = sorted[sorted.length - 1]?.[4] ?? 0;
  const lastVol = sorted[sorted.length - 1]?.[5] ?? 0;
  const collapsePct = firstClose > 0 ? ((firstClose - lastClose) / firstClose) * 100 : 0;

  if ((collapsePct >= 85 && lastVol <= 500) || (recentTradesCount === 0 && reserveUsd < 10_000)) {
    return "dead";
  }

  const avgVol =
    sorted.reduce((acc, c) => acc + (Number(c[5]) || 0), 0) / Math.max(1, sorted.length);
  if (reserveUsd < 50_000 || avgVol < 2_000) {
    return "illiquid";
  }
  return "active";
}

export function estimateSlippagePct(
  notionalUsd: number,
  reserveUsd: number,
  baseSlippagePct = 0.15
): number {
  const safeNotional = Math.max(0, notionalUsd);
  const safeReserve = Math.max(500, reserveUsd);
  const impactPct = (safeNotional / safeReserve) * 100 * 0.5;
  const raw = Math.max(baseSlippagePct, impactPct);
  return Math.round(Math.min(35, raw) * 100) / 100;
}

/**
 * Deterministic DEX strategy backtester without survivorship bias.
 * Evaluates active, illiquid, and dead pools using CoinGecko OHLCV & recent trades,
 * deducting explicit DEX fees and liquidity-scaled slippage on every fill.
 */
export function runDexStrategyBacktest(input: BacktestInput): BacktestResult {
  const leverage = Math.max(1, Math.min(20, Number(input.leverage) || 1));
  const collateralUsdc = Math.max(1, Number(input.collateralUsdc) || 50);
  const feePct = Math.max(0.05, Number(input.feePct ?? 0.3));
  const notionalUsd = collateralUsdc * leverage;
  const slippagePct = estimateSlippagePct(notionalUsd, input.reserveUsd, input.baseSlippagePct ?? 0.15);

  const candles = [...input.ohlcv]
    .filter((c) => Array.isArray(c) && c.length >= 5 && Number(c[4]) > 0)
    .sort((a, b) => a[0] - b[0]);

  const poolStatus = classifyPoolHealth(input.reserveUsd, candles, input.recentTradesCount);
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

    const momentumBull = entryClose >= prevClose;
    const shouldEnter = input.side === "long" ? momentumBull : !momentumBull;
    if (!shouldEnter) {
      equityCurve.push(Math.round(equity * 100) / 100);
      continue;
    }

    totalTrades++;
    const positionNotional = equity * leverage;
    const adverseMoveFrac =
      input.side === "long"
        ? (entryClose - nextLow) / entryClose
        : (nextHigh - entryClose) / entryClose;

    let tradePnlUsd: number;
    if (adverseMoveFrac >= liqMoveFrac) {
      tradePnlUsd = -equity;
    } else {
      const priceMoveFrac =
        input.side === "long"
          ? (nextClose - entryClose) / entryClose
          : (entryClose - nextClose) / entryClose;
      const grossPnl = positionNotional * priceMoveFrac;
      const executionCost = positionNotional * costFrac;
      tradePnlUsd = grossPnl - executionCost;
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
      const moveFrac = input.side === "long" ? (px - entry) / entry : (entry - px) / entry;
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

  return {
    title: `${input.asset} DEX Backtest (${poolStatus === "dead" ? "Dead Pool Included" : input.timeframe})`,
    asset: input.asset,
    poolName: input.poolName,
    poolAddress: input.poolAddress,
    poolStatus,
    reserveUsd: Math.round(input.reserveUsd),
    timeframe: input.timeframe,
    candlesAnalyzed: candles.length,
    totalTrades,
    netReturnPct,
    netPnlUsd,
    maxDrawdownPct: Math.round(maxDrawdownPct * 100) / 100,
    winRatePct,
    feePct: Math.round(feePct * 100) / 100,
    slippagePct,
    equityCurve,
    survivorshipBiasFree: true,
    attribution: "Data provided by CoinGecko",
  };
}

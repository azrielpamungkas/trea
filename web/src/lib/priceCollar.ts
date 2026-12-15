export type CollarAssetClass = "crypto" | "stock";

export type PriceCollarStatus =
  | "verified"
  | "single_source"
  | "stale_feed"
  | "deviation_breach"
  | "collar_breach";

export interface VenueQuote {
  venue: string;
  priceUsd: number | null | undefined;
  timestampMs?: number;
  weight?: number;
}

export interface VenueOutlier {
  venue: string;
  priceUsd: number;
  deviationPct: number;
}

export interface PriceCollarConfig {
  assetClass?: CollarAssetClass;
  /** Max allowed deviation (%) from multi-venue median consensus. */
  maxSourceDeviationPct?: number;
  /** Max allowed distance (%) between submitted order/limit price and reference price (LULD fat-finger guard). */
  maxOrderCollarPct?: number;
  /** Max allowed feed age in milliseconds before flagging stale_feed. */
  maxStalenessMs?: number;
  primaryLabel?: string;
  secondaryLabel?: string;
}

export interface PriceCollarEvaluation {
  ok: boolean;
  status: PriceCollarStatus;
  consensusPriceUsd: number | null;
  deviationPct: number | null;
  limitPct: number;
  usedVenues: string[];
  outlierVenues: VenueOutlier[];
  staleVenues: string[];
  collarBandUsd?: { lower: number; upper: number };
  reason?: string;
}

export interface ReferenceSpreadParams {
  venues?: VenueQuote[];
  primaryPriceUsd?: number | null | undefined;
  secondaryPriceUsd?: number | null | undefined;
  primaryTimestampMs?: number;
  secondaryTimestampMs?: number;
  nowMs?: number;
}

const ASSET_CLASS_DEFAULTS: Record<
  CollarAssetClass,
  { maxSourceDeviationPct: number; maxOrderCollarPct: number; maxStalenessMs: number }
> = {
  crypto: {
    maxSourceDeviationPct: 2.0,
    maxOrderCollarPct: 5.0,
    maxStalenessMs: 60_000,
  },
  stock: {
    maxSourceDeviationPct: 2.0,
    maxOrderCollarPct: 3.0,
    maxStalenessMs: 120_000,
  },
};

function computeMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Standardized LULD / Price Collar & Multi-Venue Consensus Guard.
 * Combines TradFi exchange price-collar protection (fat-finger & LULD bands)
 * with Bloomberg-style multi-venue median consensus + Web3 oracle-vs-DEX checks.
 */
export class PriceCollarGuard {
  readonly assetClass: CollarAssetClass;
  readonly maxSourceDeviationPct: number;
  readonly maxOrderCollarPct: number;
  readonly maxStalenessMs: number;
  readonly primaryLabel: string;
  readonly secondaryLabel: string;

  constructor(config: PriceCollarConfig = {}) {
    this.assetClass = config.assetClass ?? "crypto";
    const defaults = ASSET_CLASS_DEFAULTS[this.assetClass];
    this.maxSourceDeviationPct = config.maxSourceDeviationPct ?? defaults.maxSourceDeviationPct;
    this.maxOrderCollarPct = config.maxOrderCollarPct ?? defaults.maxOrderCollarPct;
    this.maxStalenessMs = config.maxStalenessMs ?? defaults.maxStalenessMs;
    this.primaryLabel = config.primaryLabel ?? "Pyth/Oracle";
    this.secondaryLabel = config.secondaryLabel ?? "CoinGecko";
  }

  evaluateReferenceSpread(params: ReferenceSpreadParams): PriceCollarEvaluation {
    const nowMs = params.nowMs ?? Date.now();
    const inputVenues: VenueQuote[] =
      params.venues && params.venues.length > 0
        ? params.venues
        : [
            {
              venue: this.primaryLabel,
              priceUsd: params.primaryPriceUsd,
              timestampMs: params.primaryTimestampMs,
            },
            {
              venue: this.secondaryLabel,
              priceUsd: params.secondaryPriceUsd,
              timestampMs: params.secondaryTimestampMs,
            },
          ];

    const staleVenues: string[] = [];
    const fresh: Array<{ venue: string; priceUsd: number; weight: number }> = [];

    for (const q of inputVenues) {
      const priceUsd = Number(q.priceUsd ?? 0);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;
      if (q.timestampMs !== undefined && nowMs - q.timestampMs > this.maxStalenessMs) {
        staleVenues.push(q.venue);
        continue;
      }
      fresh.push({
        venue: q.venue,
        priceUsd,
        weight: q.weight && q.weight > 0 ? q.weight : 1,
      });
    }

    if (fresh.length === 0) {
      if (staleVenues.length > 0) {
        return {
          ok: false,
          status: "stale_feed",
          consensusPriceUsd: null,
          deviationPct: null,
          limitPct: this.maxSourceDeviationPct,
          usedVenues: [],
          outlierVenues: [],
          staleVenues,
          reason: `Price Sanity Check Blocked Tx: All venue feeds are stale (${staleVenues.join(", ")}, > ${Math.round(this.maxStalenessMs / 1000)}s).`,
        };
      }
      return {
        ok: false,
        status: "deviation_breach",
        consensusPriceUsd: null,
        deviationPct: null,
        limitPct: this.maxSourceDeviationPct,
        usedVenues: [],
        outlierVenues: [],
        staleVenues,
        reason: "Price Sanity Check Failed: No valid venue price quotes available.",
      };
    }

    if (fresh.length === 1) {
      return {
        ok: true,
        status: "single_source",
        consensusPriceUsd: fresh[0].priceUsd,
        deviationPct: null,
        limitPct: this.maxSourceDeviationPct,
        usedVenues: [fresh[0].venue],
        outlierVenues: [],
        staleVenues,
      };
    }

    const medianUsd = computeMedian(fresh.map((v) => v.priceUsd));
    const inBand: typeof fresh = [];
    const outlierVenues: VenueOutlier[] = [];
    let maxDevPct = 0;

    for (const v of fresh) {
      const devPct = Number(((Math.abs(v.priceUsd - medianUsd) / medianUsd) * 100).toFixed(2));
      if (devPct > maxDevPct) maxDevPct = devPct;
      if (devPct > this.maxSourceDeviationPct) {
        outlierVenues.push({ venue: v.venue, priceUsd: v.priceUsd, deviationPct: devPct });
      } else {
        inBand.push(v);
      }
    }

    // With 2 venues, a spread > limit means no 2 venues agree.
    // With 3+ venues, if at least 2 venues agree within the limit, reject only the outlier(s) (BVAL pattern).
    const pairBreach =
      fresh.length === 2 &&
      Number(
        (
          (Math.abs(fresh[0].priceUsd - fresh[1].priceUsd) /
            Math.min(fresh[0].priceUsd, fresh[1].priceUsd)) *
          100
        ).toFixed(2)
      ) > this.maxSourceDeviationPct;

    if (pairBreach || inBand.length < 2) {
      const summary = fresh.map((v) => `${v.venue} ($${v.priceUsd.toFixed(2)})`).join(" vs ");
      const spreadShown =
        fresh.length === 2
          ? Number(
              (
                (Math.abs(fresh[0].priceUsd - fresh[1].priceUsd) / fresh[0].priceUsd) *
                100
              ).toFixed(2)
            )
          : maxDevPct;
      return {
        ok: false,
        status: "deviation_breach",
        consensusPriceUsd: Number(medianUsd.toFixed(4)),
        deviationPct: spreadShown,
        limitPct: this.maxSourceDeviationPct,
        usedVenues: [],
        outlierVenues,
        staleVenues,
        reason: `Price Sanity Check Blocked Tx: Multi-venue spread (${spreadShown}%) exceeds ${this.maxSourceDeviationPct}% limit [${summary}]. Possible thin-pool wick or off-hours depeg.`,
      };
    }

    let totalWeight = 0;
    let weightedSum = 0;
    for (const v of inBand) {
      totalWeight += v.weight;
      weightedSum += v.priceUsd * v.weight;
    }
    const consensusPriceUsd = Number((weightedSum / totalWeight).toFixed(4));
    const verifiedDevPct = Number(
      Math.max(
        ...inBand.map((v) => (Math.abs(v.priceUsd - consensusPriceUsd) / consensusPriceUsd) * 100)
      ).toFixed(2)
    );

    return {
      ok: true,
      status: "verified",
      consensusPriceUsd,
      deviationPct: verifiedDevPct,
      limitPct: this.maxSourceDeviationPct,
      usedVenues: inBand.map((v) => v.venue),
      outlierVenues,
      staleVenues,
    };
  }

  evaluateOrderCollar(params: {
    orderPriceUsd: number | null | undefined;
    referencePriceUsd: number | null | undefined;
  }): PriceCollarEvaluation {
    const order = Number(params.orderPriceUsd ?? 0);
    const ref = Number(params.referencePriceUsd ?? 0);
    if (!Number.isFinite(ref) || ref <= 0 || !Number.isFinite(order) || order <= 0) {
      return {
        ok: false,
        status: "collar_breach",
        consensusPriceUsd: null,
        deviationPct: null,
        limitPct: this.maxOrderCollarPct,
        usedVenues: [],
        outlierVenues: [],
        staleVenues: [],
        reason: "Order Price Collar Failed: Invalid order or reference price.",
      };
    }

    const lower = Number((ref * (1 - this.maxOrderCollarPct / 100)).toFixed(4));
    const upper = Number((ref * (1 + this.maxOrderCollarPct / 100)).toFixed(4));
    const deviationPct = Number(((Math.abs(order - ref) / ref) * 100).toFixed(2));

    if (order < lower || order > upper) {
      return {
        ok: false,
        status: "collar_breach",
        consensusPriceUsd: ref,
        deviationPct,
        limitPct: this.maxOrderCollarPct,
        usedVenues: [],
        outlierVenues: [],
        staleVenues: [],
        collarBandUsd: { lower, upper },
        reason: `LULD Price Collar Blocked Tx: Order price ($${order.toFixed(2)}) is ${deviationPct}% away from reference ($${ref.toFixed(2)}), outside ${this.maxOrderCollarPct}% band ($${lower.toFixed(2)}-$${upper.toFixed(2)}).`,
      };
    }

    return {
      ok: true,
      status: "verified",
      consensusPriceUsd: ref,
      deviationPct,
      limitPct: this.maxOrderCollarPct,
      usedVenues: [],
      outlierVenues: [],
      staleVenues: [],
      collarBandUsd: { lower, upper },
    };
  }

  evaluatePreTrade(
    params: ReferenceSpreadParams & {
      orderPriceUsd?: number | null | undefined;
    }
  ): PriceCollarEvaluation {
    const spreadCheck = this.evaluateReferenceSpread(params);
    if (!spreadCheck.ok) return spreadCheck;

    if (params.orderPriceUsd !== undefined && params.orderPriceUsd !== null) {
      const collarCheck = this.evaluateOrderCollar({
        orderPriceUsd: params.orderPriceUsd,
        referencePriceUsd: spreadCheck.consensusPriceUsd ?? params.primaryPriceUsd,
      });
      if (!collarCheck.ok) return collarCheck;
      return {
        ...spreadCheck,
        collarBandUsd: collarCheck.collarBandUsd,
      };
    }

    return spreadCheck;
  }
}

export function evaluatePriceCollar(
  params: Parameters<PriceCollarGuard["evaluatePreTrade"]>[0] & PriceCollarConfig
): PriceCollarEvaluation {
  const guard = new PriceCollarGuard(params);
  return guard.evaluatePreTrade(params);
}

import { useEffect, useId, useMemo, useState } from "react";
import { Connection } from "@solana/web3.js";
import { fetchCoinGeckoSpotPrices } from "../../lib/coingecko";
import type { MarketRuleInfo } from "../../lib/trea-hedge";
import { OutcomeProbabilityChart } from "./OutcomeProbabilityChart";

export interface OutcomeLiveChartPanelProps {
  connection: Connection;
  marketAddress: string;
  title: string;
  endTs: number;
  resolved: boolean;
  winner?: "yes" | "no" | null;
  yesPct: number;
  noPct: number;
  volumeUsd: number;
  openInterestUsd: number;
  selectedSide: "yes" | "no";
  onSelectSide: (side: "yes" | "no") => void;
  rule: MarketRuleInfo | null;
}

interface PricePoint {
  tsMs: number;
  price: number;
}

const MAX_POINTS = 60;

function formatPrice(val: number): string {
  if (!Number.isFinite(val)) return "$0.00";
  if (val >= 1000) return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
}

function formatTimeAxis(tsMs: number): string {
  return new Date(tsMs).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

function splitCountdown(secsLeft: number): Array<{ value: string; unit: string }> {
  const safe = Math.max(0, Math.floor(secsLeft));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;

  if (days > 0) {
    return [
      { value: String(days).padStart(2, "0"), unit: "DAYS" },
      { value: String(hours).padStart(2, "0"), unit: "HRS" },
      { value: String(mins).padStart(2, "0"), unit: "MINS" },
    ];
  }
  if (hours > 0) {
    return [
      { value: String(hours).padStart(2, "0"), unit: "HRS" },
      { value: String(mins).padStart(2, "0"), unit: "MINS" },
      { value: String(secs).padStart(2, "0"), unit: "SECS" },
    ];
  }
  return [
    { value: String(mins).padStart(2, "0"), unit: "MINS" },
    { value: String(secs).padStart(2, "0"), unit: "SECS" },
  ];
}

export function OutcomeLiveChartPanel({
  connection,
  marketAddress,
  title,
  endTs,
  resolved,
  winner,
  yesPct,
  noPct,
  volumeUsd,
  openInterestUsd,
  selectedSide,
  onSelectSide,
  rule,
}: OutcomeLiveChartPanelProps) {
  const isPriceMarket =
    (rule?.ruleKind === 1 || (rule?.ruleKind === 3 && !rule?.cgId?.startsWith("event:"))) &&
    (rule.asset != null || rule.cgId != null) &&
    rule.targetPriceUsd != null;
  const asset = rule?.asset ?? null;
  const targetPrice = rule?.targetPriceUsd ?? 0;
  const isGte = rule?.isGreaterOrEqual ?? true;

  const [chartTab, setChartTab] = useState<"live" | "odds">(isPriceMarket ? "live" : "odds");
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [points, setPoints] = useState<PricePoint[]>([]);
  const [streamConnected, setStreamConnected] = useState(false);
  const gradId = useId().replace(/:/g, "");

  useEffect(() => {
    setChartTab(isPriceMarket ? "live" : "odds");
  }, [marketAddress, isPriceMarket]);

  // 1-second live countdown clock
  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [endTs]);

  // Seed initial CoinGecko spot price + poll every 5s for Price markets
  useEffect(() => {
    if (!isPriceMarket || !asset) {
      setPoints([]);
      return;
    }

    const cgIdMap: Record<string, string> = {
      SOL: "solana",
      BTC: "bitcoin",
      ETH: "ethereum",
    };
    const cgId = cgIdMap[asset.toUpperCase()] ?? asset.toLowerCase();

    let cancelled = false;
    setPoints([]);

    const pushPoint = (price: number, tsMs = Date.now()) => {
      if (cancelled || !Number.isFinite(price) || price <= 0) return;
      setPoints((prev) => {
        const nextTs = prev.length > 0 && tsMs <= prev[prev.length - 1].tsMs ? prev[prev.length - 1].tsMs + 500 : tsMs;
        return [...prev, { tsMs: nextTs, price }].slice(-MAX_POINTS);
      });
    };

    const pollPrice = async (seedIfEmpty: boolean) => {
      try {
        const map = await fetchCoinGeckoSpotPrices();
        const sym = asset.toUpperCase();
        const p = map[sym] ?? map[cgId] ?? null;
        if (!cancelled && p && p > 0) {
          setStreamConnected(true);
          if (seedIfEmpty) {
            const nowMs = Date.now();
            const seeded: PricePoint[] = Array.from({ length: 12 }, (_, idx) => ({
              tsMs: nowMs - (11 - idx) * 2000,
              price: p,
            }));
            setPoints((prev) => (prev.length > 0 ? prev : seeded));
          } else {
            pushPoint(p, Date.now());
          }
        }
      } catch {
        // ignore transient errors
      }
    };

    void pollPrice(true);
    const fallbackPoll = setInterval(() => {
      void pollPrice(false);
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(fallbackPoll);
    };
  }, [isPriceMarket, asset, marketAddress]);

  const secsLeft = Math.max(0, endTs - nowSec);
  const isExpired = secsLeft <= 0;
  const isUrgent = !resolved && !isExpired && secsLeft <= 60;
  const countdownSegments = splitCountdown(secsLeft);

  const currentPrice = points.length > 0 ? points[points.length - 1].price : null;
  const deltaUsd = currentPrice != null ? currentPrice - targetPrice : null;
  const isWinningCondition =
    currentPrice != null ? (isGte ? currentPrice >= targetPrice : currentPrice < targetPrice) : null;

  const chartGeom = useMemo(() => {
    if (!isPriceMarket || points.length === 0) return null;
    const w = 600;
    const h = 175;
    const padTop = 14;
    const padBottom = 14;
    const prices = [...points.map((p) => p.price), targetPrice];
    const minRaw = Math.min(...prices);
    const maxRaw = Math.max(...prices);
    const span = Math.max(maxRaw - minRaw, targetPrice * 0.0025, 0.05);
    const yMin = minRaw - span * 0.18;
    const yMax = maxRaw + span * 0.18;
    const yRange = Math.max(yMax - yMin, 0.0001);

    const toY = (p: number) => padTop + (1 - (p - yMin) / yRange) * (h - padTop - padBottom);
    const coords = points.map((pt, idx) => ({
      x: points.length === 1 ? w : (idx / (points.length - 1)) * w,
      y: toY(pt.price),
      tsMs: pt.tsMs,
    }));

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(" ");
    const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${h} L ${coords[0].x.toFixed(1)} ${h} Z`;
    const targetY = toY(targetPrice);
    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const p = yMin + t * yRange;
      return { price: p, y: toY(p) };
    });
    const xTicks =
      points.length >= 4
        ? [0, Math.floor(points.length / 3), Math.floor((points.length * 2) / 3), points.length - 1].map((idx) => ({
            x: coords[idx].x,
            label: formatTimeAxis(coords[idx].tsMs),
          }))
        : [];

    return {
      w,
      h,
      linePath,
      areaPath,
      lastPoint: coords[coords.length - 1],
      targetY,
      yTicks,
      xTicks,
    };
  }, [isPriceMarket, points, targetPrice]);

  return (
    <div className="space-y-3">
      {/* Live Price-to-Beat + Countdown Header */}
      <div className="rounded-xl border border-border bg-panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          {isPriceMarket ? (
            <div className="flex flex-wrap items-center gap-5">
              <div>
                <div className="text-[11px] font-medium text-muted">
                  Price To Beat ({isGte ? ">=" : "<"})
                </div>
                <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-ink">
                  {formatPrice(targetPrice)}
                </div>
              </div>

              <div className="hidden sm:block h-9 w-px bg-border" />

              <div>
                <div className="flex items-center gap-2 text-[11px] font-medium">
                  <span className="text-amber">Current Price</span>
                  {deltaUsd != null && (
                    <span
                      className={`inline-flex items-center gap-0.5 font-mono font-semibold ${
                        isWinningCondition ? "text-mint" : "text-red"
                      }`}
                    >
                      {deltaUsd >= 0 ? "▲" : "▼"} {deltaUsd >= 0 ? "+" : "-"}
                      {formatPrice(Math.abs(deltaUsd))}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="font-mono text-xl font-bold tabular-nums text-amber">
                    {currentPrice != null ? formatPrice(currentPrice) : "Loading..."}
                  </span>
                  {streamConnected && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-mint/10 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-mint"
                      title="Streaming real-time Pyth ticks"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-mint animate-pulse" />
                      LIVE
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div>
              <div className="text-[11px] font-medium text-muted">Market Status</div>
              <div className="mt-0.5 flex items-center gap-2 text-sm font-semibold text-ink">
                <span>{title}</span>
              </div>
            </div>
          )}

          {/* Right: Countdown + Mode Toggle */}
          <div className="flex items-center gap-4 ml-auto">
            {resolved ? (
              <div className="rounded-lg border border-mint/40 bg-mint/10 px-3 py-1.5 text-right">
                <div className="text-[9.5px] font-semibold uppercase tracking-wider text-muted">Resolved</div>
                <div className="font-mono text-sm font-bold text-mint">
                  {winner ? `${winner.toUpperCase()} WON` : "SETTLED"}
                </div>
              </div>
            ) : isExpired ? (
              <div className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-1.5 text-right">
                <div className="text-[9.5px] font-semibold uppercase tracking-wider text-amber">Status</div>
                <div className="font-mono text-sm font-bold text-amber">
                  {rule?.ruleKind === 2 ? "IN REVIEW" : "EXPIRED · READY"}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2.5">
                {countdownSegments.map((seg) => (
                  <div key={seg.unit} className="text-center">
                    <div
                      className={`font-mono text-xl font-bold leading-none tabular-nums ${
                        isUrgent ? "text-red" : "text-ink"
                      }`}
                    >
                      {seg.value}
                    </div>
                    <div className="mt-1 text-[9px] font-semibold tracking-wider text-muted">
                      {seg.unit}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {isPriceMarket && (
              <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px] font-medium">
                <button
                  type="button"
                  onClick={() => setChartTab("live")}
                  className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                    chartTab === "live" ? "bg-card text-amber font-semibold" : "text-muted hover:text-ink"
                  }`}
                >
                  Live Price
                </button>
                <button
                  type="button"
                  onClick={() => setChartTab("odds")}
                  className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                    chartTab === "odds" ? "bg-card text-ink font-semibold" : "text-muted hover:text-ink"
                  }`}
                >
                  YES/NO Odds
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Chart Area */}
        {isPriceMarket && chartTab === "live" ? (
          <div className="mt-4 space-y-2">
            {chartGeom ? (
              <div className="relative w-full">
                <svg viewBox="0 0 665 198" className="w-full h-56 overflow-visible">
                  <defs>
                    <linearGradient id={`price-grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>

                  {/* Horizontal Y grid lines */}
                  {chartGeom.yTicks.map((tick, idx) => (
                    <g key={idx}>
                      <line
                        x1={0}
                        y1={tick.y}
                        x2={chartGeom.w}
                        y2={tick.y}
                        stroke="var(--border-subtle)"
                        strokeDasharray="2 4"
                      />
                      <text
                        x={chartGeom.w + 6}
                        y={tick.y + 3}
                        fill="var(--text-muted)"
                        fontSize="9.5"
                        fontFamily="monospace"
                      >
                        {formatPrice(tick.price)}
                      </text>
                    </g>
                  ))}

                  {/* Target / Price To Beat dashed horizontal reference line */}
                  <line
                    x1={0}
                    y1={chartGeom.targetY}
                    x2={chartGeom.w}
                    y2={chartGeom.targetY}
                    stroke="#f59e0b"
                    strokeOpacity="0.7"
                    strokeWidth="1.25"
                    strokeDasharray="5 5"
                  />
                  <g transform={`translate(${chartGeom.w + 4}, ${chartGeom.targetY - 9})`}>
                    <rect width="58" height="18" rx="4" fill="#1e293b" stroke="#f59e0b" strokeOpacity="0.65" />
                    <text
                      x="29"
                      y="12"
                      textAnchor="middle"
                      fill="#fbbf24"
                      fontSize="9"
                      fontWeight="600"
                      fontFamily="monospace"
                    >
                      Target
                    </text>
                  </g>

                  {/* Streaming area + line */}
                  <path d={chartGeom.areaPath} fill={`url(#price-grad-${gradId})`} />
                  <path d={chartGeom.linePath} fill="none" stroke="#f59e0b" strokeWidth="2.2" strokeLinejoin="round" />

                  {/* Active pulsing endpoint */}
                  <circle
                    cx={chartGeom.lastPoint.x}
                    cy={chartGeom.lastPoint.y}
                    r={6}
                    fill="#f59e0b"
                    fillOpacity="0.25"
                    className="animate-ping"
                  />
                  <circle
                    cx={chartGeom.lastPoint.x}
                    cy={chartGeom.lastPoint.y}
                    r={3.5}
                    fill="#f59e0b"
                    stroke="#0b0f14"
                    strokeWidth="1.5"
                  />

                  {/* X-axis timestamps */}
                  {chartGeom.xTicks.map((xt, idx) => (
                    <text
                      key={idx}
                      x={Math.min(chartGeom.w - 30, Math.max(0, xt.x))}
                      y={192}
                      fill="var(--text-muted)"
                      fontSize="9"
                      fontFamily="monospace"
                    >
                      {xt.label}
                    </text>
                  ))}
                </svg>
              </div>
            ) : (
              <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted">
                Connecting to real-time Pyth price stream...
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-muted">
              <span className="font-mono">
                ${volumeUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })} vol · $
                {openInterestUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })} OI
              </span>
              <span>
                <span className={isWinningCondition ? "text-mint font-medium" : "text-red font-medium"}>
                  Currently {isWinningCondition ? "YES" : "NO"} side
                </span>
              </span>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <OutcomeProbabilityChart
              title={title}
              yesPct={yesPct}
              noPct={noPct}
              volumeUsd={volumeUsd}
              openInterestUsd={openInterestUsd}
              selectedSide={selectedSide}
              onSelectSide={onSelectSide}
            />
          </div>
        )}
      </div>
    </div>
  );
}

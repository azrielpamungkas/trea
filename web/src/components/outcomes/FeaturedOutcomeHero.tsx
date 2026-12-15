import React, { useEffect, useMemo, useRef, useState } from "react";
import { Card, TokenBadgeCard } from "../ui";
import { TokenBadge } from "../ui/Icons";
import { OutcomePickButton } from "./OutcomePickButton";
import { decodeMarketName, marketState, type MarketListItem } from "../../lib/predictive";
import { inferBadgeSymbol } from "../../lib/outcomeCategories";
import { fetchRecentPriceHistoryBySymbol, fetchSpotPriceBySymbol } from "../../lib/coingecko";
import type { MarketRuleInfo } from "../../lib/trea-hedge";

const WINDOW_MS = 35_000; // 35s rolling window with 5s wall-clock ticks
const POLL_INTERVAL_MS = 5_000;

interface PriceSample {
  ts: number;
  price: number;
}

function formatCountdownClock(secondsLeft: number): string {
  const safe = Math.max(0, Math.floor(secondsLeft));
  if (safe <= 0) return "00:00:00";
  const d = Math.floor(safe / 86400);
  const h = Math.floor((safe % 86400) / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (d > 0) return `${d}d ${String(h).padStart(2, "0")}h`;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatUsdPrice(val: number): string {
  if (val >= 1000) return `$${val.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (val >= 10) return `$${val.toFixed(2)}`;
  return `$${val.toFixed(4)}`;
}

function parseTargetFromTitle(title: string): number | null {
  const m = title.match(/\$([0-9][0-9,]*(?:\.[0-9]+)?)/);
  if (!m) return null;
  const parsed = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function OutcomeHeroChart({
  samples,
  targetPrice,
  livePrice,
  tickSeq,
  priceDeltaSign,
}: {
  samples: PriceSample[];
  targetPrice: number | null;
  livePrice: number | null;
  tickSeq: number;
  priceDeltaSign: number;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [yPulse, setYPulse] = useState(0);
  const pulseStartRef = useRef<number | null>(null);

  useEffect(() => {
    if (tickSeq > 0) {
      pulseStartRef.current = performance.now();
    }
  }, [tickSeq]);

  // Continuous 60fps clock so the chart glides leftward steadily, not only once every 5s
  useEffect(() => {
    let rafId = 0;
    const tick = (frameNow: number) => {
      setNowMs(Date.now());

      if (pulseStartRef.current !== null) {
        const elapsed = frameNow - pulseStartRef.current;
        const duration = 1100;
        if (elapsed < duration) {
          const t = elapsed / duration;
          setYPulse(Math.sin(Math.PI * t) * (priceDeltaSign >= 0 ? 1 : 0.75));
        } else {
          pulseStartRef.current = null;
          setYPulse(0);
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [priceDeltaSign]);

  const W = 560;
  const H = 180;
  const PL = 8;
  const PR = 78;
  const PT = 16;
  const PB = 24;
  const plotW = W - PL - PR;
  const plotH = H - PT - PB;

  const leftMs = nowMs - WINDOW_MS;
  const timeToX = (ts: number) => PL + ((ts - leftMs) / WINDOW_MS) * plotW;

  const series = useMemo(() => {
    const anchor = livePrice ?? targetPrice ?? 100;
    if (samples.length === 0) {
      const bucket = Math.floor(nowMs / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
      const seeded: PriceSample[] = [];
      for (let t = bucket - WINDOW_MS; t <= bucket; t += POLL_INTERVAL_MS) {
        seeded.push({ ts: t, price: anchor });
      }
      return [...seeded, { ts: nowMs, price: anchor }];
    }
    const visible = samples.filter((s) => s.ts >= leftMs - POLL_INTERVAL_MS * 2);
    const baseList = visible.length > 0 ? visible : [samples[samples.length - 1]];
    const latestPrice = livePrice ?? baseList[baseList.length - 1].price;
    return [...baseList, { ts: nowMs, price: latestPrice }];
  }, [samples, livePrice, targetPrice, nowMs, leftMs]);

  const allValues = series.map((s) => s.price);
  if (targetPrice != null && targetPrice > 0) allValues.push(targetPrice);
  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const span = Math.max(rawMax - rawMin, rawMax * 0.004, 1e-4);
  const minVal = rawMin - span * 0.25;
  const maxVal = rawMax + span * 0.25;
  const totalRange = maxVal - minVal || 1;

  const valueToY = (v: number) => PT + ((maxVal - v) / totalRange) * plotH;

  // Temporary upward Y transition pulse (up to 10px) that returns to 0
  const yLiftPx = yPulse * 10;

  const points = series.map((s, i) => {
    const x = timeToX(s.ts);
    const baseY = valueToY(s.price);
    const isLatest = i === series.length - 1;
    const y = Math.max(PT + 2, Math.min(PT + plotH - 2, baseY - (isLatest ? yLiftPx : yLiftPx * 0.25)));
    return { x, y, ts: s.ts, price: s.price };
  });

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const lastPt = points[points.length - 1];
  const firstPt = points[0];
  const areaPath =
    points.length > 1
      ? `${linePath} L${lastPt.x.toFixed(1)},${(PT + plotH).toFixed(1)} L${firstPt.x.toFixed(1)},${(PT + plotH).toFixed(1)} Z`
      : "";

  const targetY =
    targetPrice != null
      ? Math.max(PT + 2, Math.min(PT + plotH - 2, valueToY(targetPrice)))
      : null;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const val = maxVal - frac * totalRange;
    const y = PT + frac * plotH;
    return { val, y };
  });

  // Exact 5-second wall-clock ticks (e.g. 08:00:05, 08:00:10, 08:00:15...) gliding left
  const xTicks: Array<{ x: number; label: string }> = [];
  const first5s = Math.ceil(leftMs / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
  for (let ts = first5s; ts <= nowMs; ts += POLL_INTERVAL_MS) {
    const x = timeToX(ts);
    if (x >= PL + 16 && x <= PL + plotW - 14) {
      xTicks.push({
        x,
        label: new Date(ts).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }),
      });
    }
  }

  return (
    <div data-component="OutcomeHeroChart" className="relative h-48 w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full overflow-visible">
        <defs>
          <linearGradient id="outcome-live-orange-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="outcome-target-white-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.0" />
          </linearGradient>
          <clipPath id="outcome-plot-clip">
            <rect x={PL} y={PT - 4} width={plotW} height={plotH + 8} />
          </clipPath>
        </defs>

        {/* Horizontal Y-Axis Gridlines + Right Price Labels */}
        {yTicks.map((tk, i) => (
          <g key={i}>
            <line
              x1={PL}
              y1={tk.y}
              x2={PL + plotW}
              y2={tk.y}
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
            />
            <text
              x={PL + plotW + 8}
              y={tk.y + 3}
              fill="rgba(161,161,170,0.85)"
              fontSize="10"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {formatUsdPrice(tk.val)}
            </text>
          </g>
        ))}

        {/* Clipped Plot Area */}
        <g clipPath="url(#outcome-plot-clip)">
          {/* Vertical 5s gridlines gliding left */}
          {xTicks.map((xt) => (
            <line
              key={xt.label}
              x1={xt.x}
              y1={PT}
              x2={xt.x}
              y2={PT + plotH}
              stroke="rgba(255,255,255,0.04)"
              strokeWidth="1"
            />
          ))}

          {/* Target White-to-Fade Area + Horizontal Target Line */}
          {targetY != null && (
            <>
              <rect
                x={PL}
                y={targetY}
                width={plotW}
                height={Math.max(0, PT + plotH - targetY)}
                fill="url(#outcome-target-white-grad)"
              />
              <line
                x1={PL}
                y1={targetY}
                x2={PL + plotW}
                y2={targetY}
                stroke="rgba(255,255,255,0.6)"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
            </>
          )}

          {/* Live Orange-to-Fade Area + Smooth Line */}
          {areaPath && <path d={areaPath} fill="url(#outcome-live-orange-grad)" />}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="#F59E0B"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Live Tip Dot */}
          {lastPt && (
            <>
              <circle cx={lastPt.x} cy={lastPt.y} r={5} fill="#F59E0B" fillOpacity="0.22" />
              <circle cx={lastPt.x} cy={lastPt.y} r={2.8} fill="#F59E0B" />
            </>
          )}
        </g>

        {/* Right Y-Axis Live Price Pill */}
        {lastPt && livePrice != null && (
          <g transform={`translate(${PL + plotW + 4}, ${Math.max(PT, Math.min(PT + plotH - 14, lastPt.y - 8))})`}>
            <rect x="0" y="0" width={PR - 6} height="16" rx="4" fill="#F59E0B" />
            <text
              x={(PR - 6) / 2}
              y="11"
              textAnchor="middle"
              fill="#09090B"
              fontSize="9.5"
              fontWeight="700"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {formatUsdPrice(livePrice)}
            </text>
          </g>
        )}

        {/* Gliding 5-second X-Axis Time Ticks */}
        {xTicks.map((xt) => (
          <text
            key={xt.label}
            x={xt.x}
            y={H - 6}
            textAnchor="middle"
            fill="rgba(113,113,122,0.9)"
            fontSize="9.5"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            {xt.label}
          </text>
        ))}
      </svg>

      {targetPrice != null && targetY != null && (
        <div
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded border border-white/20 bg-card/90 px-2 py-0.5 font-mono text-[10px] text-white/90"
          style={{ top: `${Math.max(4, Math.min(82, (targetY / H) * 100 - 8))}%` }}
        >
          {formatUsdPrice(targetPrice)} Target
        </div>
      )}
    </div>
  );
}

export interface FeaturedOutcomeHeroProps {
  market: MarketListItem;
  effectiveNow: number;
  rule: MarketRuleInfo | null;
  liveSpot: number | null;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onOpenMarket: (addr: string, side?: "yes" | "no") => void;
}

export const FeaturedOutcomeHero: React.FC<FeaturedOutcomeHeroProps> = ({
  market,
  effectiveNow,
  rule,
  liveSpot: initialLiveSpot,
  index,
  total,
  onPrev,
  onNext,
  onOpenMarket,
}) => {
  const addr = market.publicKey.toBase58();
  const title = decodeMarketName(market.account.name as any, addr.slice(0, 8));
  const st = marketState(market.account, effectiveNow);
  const badge = inferBadgeSymbol(title);
  const yesPct = Math.max(1, Math.min(99, Math.round(st.price * 100)));
  const noPct = 100 - yesPct;
  const yesMult = st.price > 0.01 ? 1 / st.price : 99;
  const noMult = 1 - st.price > 0.01 ? 1 / (1 - st.price) : 99;
  const lpDepth = ((st.x + st.y) / 1_000_000) * 0.5;
  const targetPrice =
    rule?.targetPriceUsd && rule.targetPriceUsd > 0 ? rule.targetPriceUsd : parseTargetFromTitle(title);

  const [polledLive, setPolledLive] = useState<number | null>(initialLiveSpot);
  const lastPriceRef = useRef<number | null>(initialLiveSpot);
  const [samples, setSamples] = useState<PriceSample[]>([]);
  const [tickSeq, setTickSeq] = useState(0);
  const [priceDeltaSign, setPriceDeltaSign] = useState(1);

  useEffect(() => {
    setPolledLive(initialLiveSpot);
    lastPriceRef.current = initialLiveSpot;
    setSamples([]);
    setTickSeq(0);
  }, [addr]);

  useEffect(() => {
    let active = true;
    let alignTimer: ReturnType<typeof setTimeout> | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let historyPromise = fetchRecentPriceHistoryBySymbol(badge).catch(() => [] as number[]);

    const poll = async (alignedTs?: number) => {
      const [px, hist] = await Promise.all([
        fetchSpotPriceBySymbol(badge).catch(() => null),
        historyPromise,
      ]);
      if (!active || px == null) return;
      historyPromise = Promise.resolve([]);

      const prevPx = lastPriceRef.current;
      const priceChanged = prevPx != null && px !== prevPx;
      if (priceChanged) {
        setPriceDeltaSign(px > prevPx ? 1 : -1);
      }
      lastPriceRef.current = px;
      setPolledLive(px);
      setSamples((prev) => {
        const now = alignedTs ?? Date.now();
        if (prev.length === 0) {
          const bucket = Math.floor(now / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
          const baseSeries = hist.length >= 4 ? hist.slice(-8) : [px];
          const seeded: PriceSample[] = [];
          const steps = Math.floor(WINDOW_MS / POLL_INTERVAL_MS);
          for (let i = 0; i <= steps; i++) {
            const t = bucket - (steps - i) * POLL_INTERVAL_MS;
            const histIdx = Math.min(
              baseSeries.length - 1,
              Math.floor((i / Math.max(1, steps)) * baseSeries.length)
            );
            seeded.push({
              ts: t,
              price: i === steps ? px : baseSeries[histIdx],
            });
          }
          return seeded;
        }
        const cutoff = now - (WINDOW_MS + POLL_INTERVAL_MS * 3);
        return [...prev.filter((s) => s.ts >= cutoff), { ts: now, price: px }];
      });
      if (priceChanged) {
        setTickSeq((s) => s + 1);
      }
    };

    poll();
    const delayToNext5s = POLL_INTERVAL_MS - (Date.now() % POLL_INTERVAL_MS);
    alignTimer = setTimeout(() => {
      if (!active) return;
      const boundary = Math.round(Date.now() / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
      poll(boundary);
      intervalId = setInterval(() => {
        const ts = Math.round(Date.now() / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
        poll(ts);
      }, POLL_INTERVAL_MS);
    }, delayToNext5s);

    return () => {
      active = false;
      if (alignTimer) clearTimeout(alignTimer);
      if (intervalId) clearInterval(intervalId);
    };
  }, [badge, addr]);

  const effectiveLive = polledLive ?? initialLiveSpot;
  const isGreaterOrEqual = rule?.isGreaterOrEqual ?? true;
  const isAboveTarget =
    effectiveLive != null && targetPrice != null
      ? isGreaterOrEqual
        ? effectiveLive >= targetPrice
        : effectiveLive < targetPrice
      : true;

  return (
    <div data-component="FeaturedOutcomeHero" data-entity-id={addr} className="space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-ink">
          Prediction markets <span className="font-normal text-muted">ending soonest</span>
        </h1>
        {total > 1 && (
          <div className="flex items-center gap-1.5 font-mono text-xs text-muted">
            <button
              type="button"
              onClick={onPrev}
              disabled={index === 0}
              className="rounded border border-border px-2 py-1 text-ink disabled:opacity-40 hover:bg-surface"
            >
              &lt;
            </button>
            <span className="px-1.5">
              {index + 1} of {total}
            </span>
            <button
              type="button"
              onClick={onNext}
              disabled={index >= total - 1}
              className="rounded border border-border px-2 py-1 text-ink disabled:opacity-40 hover:bg-surface"
            >
              &gt;
            </button>
          </div>
        )}
      </div>

      <Card data-component="CardOutcomeHero" data-entity-id={addr} className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div
            className="flex cursor-pointer items-center gap-3"
            onClick={() => onOpenMarket(addr)}
          >
            <TokenBadgeCard>
              <TokenBadge symbol={badge} />
            </TokenBadgeCard>
            <h2 className="text-lg font-semibold text-ink transition-colors hover:text-mint">
              {title}
            </h2>
          </div>

          <div className="text-right">
            <div className="text-[10px] font-medium uppercase tracking-wider text-muted">
              Time Remaining
            </div>
            <div className="font-mono text-base font-semibold tabular-nums text-amber">
              {formatCountdownClock(st.secondsLeft)}
            </div>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="flex flex-col justify-between gap-4 lg:col-span-5">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="text-[11px] text-muted">Target</div>
                <div className="font-mono text-base font-semibold tabular-nums text-ink">
                  {targetPrice != null ? formatUsdPrice(targetPrice) : `${yesPct}%`}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted">Live</div>
                <div
                  className={`font-mono text-base font-semibold tabular-nums ${
                    effectiveLive != null
                      ? isAboveTarget
                        ? "text-mint"
                        : "text-red"
                      : "text-muted"
                  }`}
                >
                  {effectiveLive != null ? formatUsdPrice(effectiveLive) : "Loading..."}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <OutcomePickButton
                side="yes"
                pct={yesPct}
                mult={yesMult}
                variant="hero"
                onClick={() => onOpenMarket(addr, "yes")}
              />
              <OutcomePickButton
                side="no"
                pct={noPct}
                mult={noMult}
                variant="hero"
                onClick={() => onOpenMarket(addr, "no")}
              />
            </div>

            <div className="space-y-1 text-xs">
              <div className="text-[11px] font-medium text-muted">Description</div>
              <p className="text-muted">
                Settles on-chain via TreaOracle &amp; pm-AMM CPMM.{" "}
                <button
                  type="button"
                  onClick={() => onOpenMarket(addr)}
                  className="text-mint underline-offset-2 hover:underline"
                >
                  Trade market
                </button>
              </p>
            </div>

            <div className="flex items-center justify-between border-t border-border pt-2.5 font-mono text-[11px] text-muted">
              <span>${lpDepth.toFixed(2)} LP depth</span>
              <span className="text-amber">Ends in {formatCountdownClock(st.secondsLeft)}</span>
            </div>
          </div>

          <div className="flex items-center lg:col-span-7">
            <OutcomeHeroChart
              samples={samples}
              targetPrice={targetPrice}
              livePrice={effectiveLive}
              tickSeq={tickSeq}
              priceDeltaSign={priceDeltaSign}
            />
          </div>
        </div>
      </Card>
    </div>
  );
};

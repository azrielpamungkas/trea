import { useEffect, useRef, useState } from "react";
import { Select, Tabs } from "../ui";
import type { TokenChartCandle } from "./TokenTradingChart";

export interface LiveTradeTick {
  px: number;
  sz: number;
  side: "B" | "A";
  time: number;
}

export interface OrderBookRow {
  price: number;
  size: number;
  total: number;
}

interface OrderBookPanelProps {
  symbol: string;
  bookTab: "book" | "trades";
  onChangeBookTab: (tab: "book" | "trades") => void;
  asks: OrderBookRow[];
  bids: OrderBookRow[];
  spread: number;
  spreadPct?: number;
  markPrice?: number | null;
  oraclePrice?: number | null;
  candles: TokenChartCandle[];
  trades?: LiveTradeTick[];
  fundingRate?: number;
  callId?: string;
  nSigFigs?: number;
  onChangeSigFigs?: (val: number) => void;
  wsConnected?: boolean;
  onSelectPrice?: (price: number) => void;
}

export function OrderBookPanel({
  symbol,
  bookTab,
  onChangeBookTab,
  asks,
  bids,
  spread,
  spreadPct = 0,
  markPrice = null,
  oraclePrice = null,
  candles,
  trades = [],
  fundingRate,
  callId,
  nSigFigs = 4,
  onChangeSigFigs,
  wsConnected = false,
  onSelectPrice,
}: OrderBookPanelProps) {
  const rowsAreaRef = useRef<HTMLDivElement>(null);
  const [rowsPerSide, setRowsPerSide] = useState(8);
  const prevMarkRef = useRef<number | null>(null);
  const [tickDir, setTickDir] = useState<"up" | "down">("up");

  const displayMark =
    markPrice && markPrice > 0
      ? markPrice
      : asks[0]?.price && bids[0]?.price
        ? (asks[0].price + bids[0].price) / 2
        : 0;
  const displayOracle = oraclePrice && oraclePrice > 0 ? oraclePrice : displayMark + spread;

  useEffect(() => {
    if (displayMark > 0 && prevMarkRef.current !== null && displayMark !== prevMarkRef.current) {
      setTickDir(displayMark > prevMarkRef.current ? "up" : "down");
    }
    if (displayMark > 0) {
      prevMarkRef.current = displayMark;
    }
  }, [displayMark]);

  useEffect(() => {
    const el = rowsAreaRef.current;
    if (!el) return;

    const ROW_HEIGHT = 25;
    const SPREAD_HEIGHT = 38;
    const updateCount = () => {
      const available = Math.max(0, el.clientHeight - SPREAD_HEIGHT);
      const perSide = Math.max(3, Math.floor(available / (ROW_HEIGHT * 2)));
      setRowsPerSide(perSide);
    };

    updateCount();
    const observer = new ResizeObserver(updateCount);
    observer.observe(el);
    return () => observer.disconnect();
  }, [bookTab]);

  const equalCount =
    asks.length > 0 && bids.length > 0
      ? Math.min(rowsPerSide, asks.length, bids.length)
      : rowsPerSide;
  const visibleAsks = asks.slice(-equalCount);
  const visibleBids = bids.slice(0, equalCount);

  const maxAskTotal = Math.max(...visibleAsks.map((r) => r.total), 1);
  const maxBidTotal = Math.max(...visibleBids.map((r) => r.total), 1);
  const priceDecimals = nSigFigs >= 5 ? 3 : 2;
  const [hovered, setHovered] = useState<{
    side: "sell" | "buy";
    index: number;
    top: number;
    left: number;
  } | null>(null);

  const tooltipStats = (() => {
    if (!hovered) return null;
    const slice =
      hovered.side === "sell"
        ? visibleAsks.slice(hovered.index)
        : visibleBids.slice(0, hovered.index + 1);
    if (slice.length === 0) return null;
    const totalSize = slice.reduce((acc, r) => acc + r.size, 0);
    const totalUsd = slice.reduce((acc, r) => acc + r.price * r.size, 0);
    const avgPrice = totalSize > 0 ? totalUsd / totalSize : slice[0].price;
    return { avgPrice, totalSize, totalUsd };
  })();

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-2 border border-border bg-card rounded-xl p-3 select-none">
      <Tabs
        variant="underline"
        fullWidth
        value={bookTab}
        onChange={onChangeBookTab}
        items={[
          { value: "book", label: "Order Book" },
          { value: "trades", label: "Trades" },
        ]}
      />

      {bookTab === "book" ? (
        <div
          className="flex flex-1 min-h-0 flex-col justify-between gap-0.5 overflow-hidden font-mono text-xs text-ink"
          onMouseLeave={() => setHovered(null)}
        >
          <div className="flex items-center justify-between pb-1 text-[10.5px] text-muted">
            {onChangeSigFigs ? (
              <Select
                value={nSigFigs}
                onChange={onChangeSigFigs}
                size="sm"
                options={[
                  { value: 5, label: "0.001" },
                  { value: 4, label: "0.01" },
                  { value: 3, label: "0.1" },
                ]}
                className="bg-card px-1.5 py-0.5 font-mono text-[10.5px]"
              />
            ) : (
              <span />
            )}
            <span>{symbol}</span>
          </div>

          <div className="grid grid-cols-3 px-2 pb-1 text-[10.5px] text-muted">
            <span>Price</span>
            <span className="text-right">Size ({symbol})</span>
            <span className="text-right">Total ({symbol})</span>
          </div>

          <div ref={rowsAreaRef} className="flex flex-1 min-h-0 flex-col justify-between">
            <div className="flex flex-col">
              {visibleAsks.map((row, idx) => {
              const depthPct = Math.min(100, (row.total / maxAskTotal) * 100);
              const isHighlighted =
                hovered?.side === "sell" && idx >= hovered.index;
              const isEdge = hovered?.side === "sell" && hovered.index === idx;
              return (
                <div
                  key={`ask-${idx}`}
                  onClick={() => onSelectPrice?.(Number(row.price.toFixed(priceDecimals)))}
                  onMouseEnter={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHovered({
                      side: "sell",
                      index: idx,
                      top: rect.top - 20,
                      left: Math.max(8, rect.left - 202),
                    });
                  }}
                  className={`relative grid cursor-pointer grid-cols-3 overflow-hidden border-t px-2 py-1 transition-colors ${
                    isHighlighted ? "bg-white/[0.08]" : ""
                  } ${
                    isEdge
                      ? "border-dashed !border-white/60"
                      : "border-transparent"
                  }`}
                >
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 bg-red-500/15"
                    style={{ width: `${depthPct}%` }}
                  />
                  <span className="relative z-10 text-short">
                    {row.price.toFixed(priceDecimals)}
                  </span>
                  <span className="relative z-10 text-right text-ink">
                    {row.size.toFixed(2)}
                  </span>
                  <span className="relative z-10 text-right text-muted">
                    {row.total.toFixed(2)}
                  </span>
                </div>
              );
              })}
            </div>

          <div
            className="my-1.5 flex items-center gap-3 border-y border-white/5 px-2 py-1.5 font-mono tabular-nums"
            title={`Spread: ${spread.toFixed(priceDecimals)} (${spreadPct.toFixed(3)}%)`}
          >
            <span
              className={`inline-flex items-center gap-1 text-sm font-bold tracking-tight ${
                tickDir === "up" ? "text-long" : "text-short"
              }`}
            >
              <span>
                {displayMark.toLocaleString(undefined, {
                  minimumFractionDigits: priceDecimals,
                  maximumFractionDigits: priceDecimals,
                })}
              </span>
              <span aria-hidden="true">{tickDir === "up" ? "↑" : "↓"}</span>
            </span>
            {displayOracle > 0 && (
              <span
                className="border-b border-dashed border-muted/60 text-xs font-medium text-muted"
                title="Oracle Price"
              >
                {displayOracle.toLocaleString(undefined, {
                  minimumFractionDigits: priceDecimals,
                  maximumFractionDigits: priceDecimals,
                })}
              </span>
            )}
          </div>

            <div className="flex flex-col">
              {visibleBids.map((row, idx) => {
              const depthPct = Math.min(100, (row.total / maxBidTotal) * 100);
              const isHighlighted =
                hovered?.side === "buy" && idx <= hovered.index;
              const isEdge = hovered?.side === "buy" && hovered.index === idx;
              return (
                <div
                  key={`bid-${idx}`}
                  onClick={() => onSelectPrice?.(Number(row.price.toFixed(priceDecimals)))}
                  onMouseEnter={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHovered({
                      side: "buy",
                      index: idx,
                      top: rect.top - 20,
                      left: Math.max(8, rect.left - 202),
                    });
                  }}
                  className={`relative grid cursor-pointer grid-cols-3 overflow-hidden border-b px-2 py-1 transition-colors ${
                    isHighlighted ? "bg-white/[0.08]" : ""
                  } ${
                    isEdge
                      ? "border-dashed !border-white/60"
                      : "border-transparent"
                  }`}
                >
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 bg-long/15"
                    style={{ width: `${depthPct}%` }}
                  />
                  <span className="relative z-10 text-long">
                    {row.price.toFixed(priceDecimals)}
                  </span>
                  <span className="relative z-10 text-right text-ink">
                    {row.size.toFixed(2)}
                  </span>
                  <span className="relative z-10 text-right text-muted">
                    {row.total.toFixed(2)}
                  </span>
                </div>
              );
              })}
            </div>
          </div>

          {hovered && tooltipStats && (
            <div
              className="pointer-events-none fixed z-50 w-48 rounded-xl border border-border bg-card/95 p-3 text-xs shadow-xl backdrop-blur"
              style={{ top: hovered.top, left: hovered.left }}
            >
              <div className="flex justify-between py-0.5">
                <span className="text-neutral-400">Avg. price</span>
                <span className="font-medium text-white">
                  ≈ {tooltipStats.avgPrice.toFixed(priceDecimals)}
                </span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-neutral-400">Size ({symbol})</span>
                <span className="font-medium text-white">
                  {tooltipStats.totalSize.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between py-0.5">
                <span className="text-neutral-400">Total (USDC)</span>
                <span className="font-medium text-white">
                  ${tooltipStats.totalUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1 font-mono text-[11px]">
          <div className="grid grid-cols-3 pb-1 text-[10.5px] text-muted">
            <span>Price</span>
            <span className="text-right">Size</span>
            <span className="text-right">Time</span>
          </div>
          {trades.length > 0
            ? trades.slice(0, 18).map((t, idx) => (
              <div key={idx} className="grid grid-cols-3 px-1 py-0.5">
                <span className={t.side === "B" ? "text-mint" : "text-red"}>
                  {t.px.toFixed(priceDecimals)}
                </span>
                <span className="text-right text-ink">{t.sz.toFixed(3)}</span>
                <span className="text-right text-muted">
                  {new Date(t.time).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </span>
              </div>
            ))
            : candles.slice(-10).reverse().map((c, idx) => {
              const up = c.close >= c.open;
              return (
                <div key={idx} className="flex justify-between">
                  <span className={up ? "text-mint" : "text-red"}>
                    ${c.close.toFixed(2)}
                  </span>
                  <span className="text-muted">
                    {new Date(c.time * 1000).toLocaleTimeString()}
                  </span>
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}

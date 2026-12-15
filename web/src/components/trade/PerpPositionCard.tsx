import type { ActivePerpItem } from "../../lib/trea-perps";
import { Button } from "../ui";

interface PerpPositionCardProps {
  item: ActivePerpItem & { entryPriceUsd?: number };
  markPrice: number;
  leverage?: number;
  closing?: boolean;
  onClose: () => void;
  onAdjustLeverage?: () => void;
  onSetTpSl?: () => void;
}

export function PerpPositionCard({
  item,
  markPrice,
  leverage = 5,
  closing = false,
  onClose,
  onAdjustLeverage,
  onSetTpSl,
}: PerpPositionCardProps) {
  const isLong = item.side === "long";
  const notional = item.entryNotionalUsd ?? item.sizeUnits * markPrice;
  const entryPrice =
    item.entryPriceUsd && item.entryPriceUsd > 0
      ? item.entryPriceUsd
      : item.sizeUnits > 0
      ? notional / item.sizeUnits
      : markPrice;
  const marginUsd = leverage > 0 ? notional / leverage : notional;
  const hasMark = markPrice > 0;
  const pnlUsd = hasMark
    ? isLong
      ? (markPrice - entryPrice) * item.sizeUnits
      : (entryPrice - markPrice) * item.sizeUnits
    : 0;
  const roePct = marginUsd > 0 && hasMark ? (pnlUsd / marginUsd) * 100 : 0;
  const liqPrice = isLong
    ? Math.max(0, entryPrice * (1 - 0.85 / Math.max(leverage, 1)))
    : entryPrice * (1 + 0.85 / Math.max(leverage, 1));
  const pnlPositive = pnlUsd >= 0;

  return (
    <div className="rounded-xl border border-border bg-card p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex h-5 w-5 items-center justify-center rounded text-[11px] font-bold ${
              isLong ? "bg-mint text-surface" : "bg-red text-surface"
            }`}
          >
            {isLong ? "B" : "S"}
          </span>
          <span className="text-xs font-semibold text-ink">
            {item.asset}USD Perpetual
          </span>
          <span className="text-[11px] text-muted">
            {item.marginMode ?? "Cross"} {leverage}x
          </span>
        </div>
        <span className="font-mono text-[10.5px] text-muted">
          {item.orderId ? `#${item.orderId}` : "Active"}
        </span>
      </div>

      <div className="flex items-end justify-between font-mono">
        <div>
          <div className="text-[10.5px] text-muted">PNL (USD)</div>
          <div className={`text-sm font-bold ${pnlPositive ? "text-mint" : "text-red"}`}>
            {pnlPositive ? "+" : ""}
            {pnlUsd.toFixed(2)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10.5px] text-muted">ROE</div>
          <div className={`text-sm font-bold ${pnlPositive ? "text-mint" : "text-red"}`}>
            {pnlPositive ? "+" : ""}
            {roePct.toFixed(2)}%
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
        <div>
          <div className="text-[10px] text-muted">Size ({item.asset})</div>
          <div className="text-ink">{item.sizeUnits.toFixed(4)}</div>
        </div>
        <div>
          <div className="text-[10px] text-muted">Margin (USD)</div>
          <div className="text-ink">{marginUsd.toFixed(2)}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-muted">Risk</div>
          <div className="text-mint">{Math.min(99, (100 / Math.max(leverage, 1)) * 0.1).toFixed(2)}%</div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
        <div>
          <div className="text-[10px] text-muted">Entry Price</div>
          <div className="text-ink">${entryPrice.toFixed(2)}</div>
        </div>
        <div>
          <div className="text-[10px] text-muted">Mark Price</div>
          <div className="text-ink">${markPrice.toFixed(2)}</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-muted">Liq. Price</div>
          <div className="text-ink">${liqPrice.toFixed(2)}</div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 pt-0.5">
        <button
          type="button"
          onClick={onAdjustLeverage}
          className="rounded-lg border border-border bg-panel py-1.5 text-[11px] font-medium text-ink hover:bg-hover cursor-pointer"
        >
          Adjust Leverage
        </button>
        <Button
          variant="secondary"
          size="sm"
          onClick={onSetTpSl}
          className="bg-panel py-1.5 text-[11px] font-medium"
        >
          Stop Profit &amp; Loss
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={closing}
          onClick={onClose}
          className="bg-panel py-1.5 text-[11px]"
        >
          {closing ? "Closing..." : "Close Position"}
        </Button>
      </div>
    </div>
  );
}

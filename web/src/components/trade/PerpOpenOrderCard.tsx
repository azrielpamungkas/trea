import type { ActivePerpItem } from "../../lib/trea-perps";

interface PerpOpenOrderCardProps {
  item: ActivePerpItem & { entryPriceUsd?: number };
  closing?: boolean;
  filling?: boolean;
  onCancel: () => void;
  onFill?: () => void;
}

export function PerpOpenOrderCard({
  item,
  closing = false,
  filling = false,
  onCancel,
  onFill,
}: PerpOpenOrderCardProps) {
  const isLong = item.side === "long";
  const priceDisplay = item.entryPriceUsd ? item.entryPriceUsd.toFixed(2) : "Market";

  return (
    <div className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <strong className="text-ink">{item.asset}USD</strong>
          <span className="text-muted">Perpetual</span>
          <span className={`font-medium ${isLong ? "text-mint" : "text-red"}`}>
            Limit / {isLong ? "Long" : "Short"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onFill && (
            <button
              type="button"
              disabled={closing || filling}
              onClick={onFill}
              className="rounded-md bg-mint px-2.5 py-1 text-[11px] font-semibold text-surface hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {filling ? "Filling..." : "Fill"}
            </button>
          )}
          <button
            type="button"
            disabled={closing || filling}
            onClick={onCancel}
            className="rounded-md bg-hover px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-border disabled:opacity-50 cursor-pointer"
          >
            {closing ? "Canceling..." : "Cancel"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
        <div>
          <div className="text-[10px] text-muted">Price</div>
          <div className="text-ink">{priceDisplay}</div>
        </div>
        <div>
          <div className="text-[10px] text-muted">Amount</div>
          <div className="text-ink">
            {item.sizeUnits.toFixed(4)} {item.asset}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-muted">Filled</div>
          <div className="text-ink">0.0000 {item.asset}</div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
        <div>
          <div className="text-[10px] text-muted">Reduce Only</div>
          <div className="text-ink">No</div>
        </div>
        <div>
          <div className="text-[10px] text-muted">Post Only</div>
          <div className="text-ink">No</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] text-muted">Trigger Conditions</div>
          <div className="text-ink">
            {item.entryPriceUsd ? `Mark ${isLong ? "<=" : ">="} ${item.entryPriceUsd.toFixed(2)}` : "-"}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
        <div>
          <div className="text-[10px] text-muted">TP/SL</div>
          <div className="text-mint">-</div>
        </div>
        <div>
          <div className="text-[10px] text-muted">Order ID</div>
          <div className="text-ink">#{item.orderId ?? "-"}</div>
        </div>
      </div>
    </div>
  );
}

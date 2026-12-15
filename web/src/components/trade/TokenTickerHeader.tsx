import React, { useRef, useState } from "react";
import { ChevronDownIcon, TokenBadge } from "../ui/Icons";
import { TickerSelectorPopover, type TickerOption } from "./TickerSelectorPopover";
import { useNowMs } from "../../hooks/useCountdown";

interface TokenTickerHeaderProps {
  displaySymbol: string;
  badgeSymbol: string;
  equityAsset: string | null;
  leverage: number;
  markPrice?: number | null;
  oraclePrice?: number | null;
  h24ChangePct?: number | null;
  volume24hUsd?: number | null;
  openInterestUsd?: number | null;
  fundingRate?: number | null;
  onBack?: () => void;
  onSelectToken: (symbol: string) => void;
  outcomeOptions?: TickerOption[];
}

function formatPrice(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return "--";
  if (val >= 1000) {
    return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (val >= 1) return `$${val.toFixed(2)}`;
  return `$${val.toFixed(4)}`;
}

function formatUsdTotal(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return "--";
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatFundingCountdown(nowMs: number): string {
  const msInHour = 3600_000;
  const remainingSec = Math.max(0, Math.floor((msInHour - (nowMs % msInHour)) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function FundingCountdown() {
  const nowMs = useNowMs(true);
  return <span className="text-white">{formatFundingCountdown(nowMs)}</span>;
}

export function TokenTickerHeader({
  displaySymbol,
  badgeSymbol,
  equityAsset,
  leverage,
  markPrice,
  oraclePrice,
  h24ChangePct,
  volume24hUsd,
  openInterestUsd,
  fundingRate,
  onSelectToken,
  outcomeOptions = [],
}: TokenTickerHeaderProps) {
  const [selectorOpen, setSelectorOpen] = useState(false);
  const triggerWrapRef = useRef<HTMLDivElement>(null);

  const changePoint =
    markPrice != null &&
    markPrice > 0 &&
    h24ChangePct != null &&
    Number.isFinite(h24ChangePct) &&
    1 + h24ChangePct / 100 > 0
      ? markPrice - markPrice / (1 + h24ChangePct / 100)
      : null;

  const isPositiveChange = (h24ChangePct ?? 0) >= 0;
  const changeColor =
    h24ChangePct == null ? "text-ink" : isPositiveChange ? "text-mint" : "text-red";

  const changeSign = isPositiveChange ? "+" : "-";
  const changeDisplay =
    h24ChangePct != null && Number.isFinite(h24ChangePct)
      ? `${
          changePoint != null
            ? `${changePoint >= 0 ? "+" : "-"}$${Math.abs(changePoint).toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })} / `
            : ""
        }${changeSign}${Math.abs(h24ChangePct).toFixed(2)}%`
      : "--";

  const fundingPct = fundingRate != null && Number.isFinite(fundingRate) ? fundingRate * 100 : null;
  const fundingColor =
    fundingPct == null
      ? "text-ink"
      : fundingPct >= 0
      ? "text-mint"
      : "text-red";
  const fundingDisplay =
    fundingPct != null ? `${fundingPct >= 0 ? "+" : ""}${fundingPct.toFixed(4)}%` : "--";

  return (
    <div className="relative z-40 flex flex-nowrap items-center gap-5 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-white select-none">
      <div className="flex shrink-0 items-center gap-2">
        <div ref={triggerWrapRef} className="relative">
          <button
            type="button"
            onClick={() => setSelectorOpen((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-white/[0.04]"
          >
            <TokenBadge symbol={badgeSymbol} size={22} />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold text-white">
                  {displaySymbol}
                </span>
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-muted">
                  {equityAsset ? "24/7 Hedge" : `${leverage}x`}
                </span>
              </div>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                <span className="font-medium text-white">{formatPrice(markPrice)}</span>
                <span className={changeColor}>{changeDisplay}</span>
              </div>
            </div>
            <ChevronDownIcon size={14} />
          </button>

          <TickerSelectorPopover
            open={selectorOpen}
            anchorRef={triggerWrapRef}
            currentSymbol={displaySymbol}
            outcomeOptions={outcomeOptions}
            onClose={() => setSelectorOpen(false)}
            onSelect={onSelectToken}
          />
        </div>
      </div>

      <div
        onWheel={(e) => {
          if (e.deltaY !== 0) {
            e.currentTarget.scrollLeft += e.deltaY;
          }
        }}
        className="flex min-w-0 flex-1 flex-nowrap items-center gap-6 overflow-x-auto whitespace-nowrap text-[11px] [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
      >
        <div>
          <span className="border-b border-dashed border-border-hover text-muted">Mark</span>
          <p className="mt-0.5 font-mono text-[12px] font-medium text-white">
            {formatPrice(markPrice)}
          </p>
        </div>
        <div>
          <span className="border-b border-dashed border-border-hover text-muted">Index</span>
          <p className="mt-0.5 font-mono text-[12px] font-medium text-white">
            {formatPrice(oraclePrice)}
          </p>
        </div>
        <div>
          <span className="border-b border-dashed border-border-hover text-muted">24h Change</span>
          <p className={`mt-0.5 font-mono text-[12px] font-medium ${changeColor}`}>
            {changeDisplay}
          </p>
        </div>
        <div>
          <span className="border-b border-dashed border-border-hover text-muted">24h Volume (USDC)</span>
          <p className="mt-0.5 font-mono text-[12px] font-medium text-white">
            {formatUsdTotal(volume24hUsd)}
          </p>
        </div>
        <div>
          <span className="border-b border-dashed border-border-hover text-muted">Open Interest (USDC)</span>
          <p className="mt-0.5 font-mono text-[12px] font-medium text-white">
            {formatUsdTotal(openInterestUsd)}
          </p>
        </div>
        <div>
          <span className="border-b border-dashed border-border-hover text-muted">Funding(1h)/Countdown</span>
          <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[12px] font-medium">
            <span className={fundingColor}>{fundingDisplay}</span>
            <span className="text-muted">/</span>
            <FundingCountdown />
          </div>
        </div>
      </div>
    </div>
  );
}

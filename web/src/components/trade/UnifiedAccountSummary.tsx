import React from "react";

interface UnifiedAccountSummaryProps {
  ratioPct?: number;
  portfolioValueUsd?: number;
  unrealizedPnlUsd?: number;
  maintenanceMarginUsd?: number;
  leverage?: number;
  usdcBalance?: number;
}

export function UnifiedAccountSummary({
  ratioPct = 0,
  portfolioValueUsd = 0,
  unrealizedPnlUsd = 0,
  maintenanceMarginUsd = 0,
  leverage = 0,
  usdcBalance = 0,
}: UnifiedAccountSummaryProps) {
  const clamped = Math.max(0, Math.min(100, ratioPct));
  const needleAngle = -90 + (clamped / 100) * 180;

  return (
    <div className="border-t border-border pt-3">
      <div className="mb-2 text-xs font-semibold text-ink">
        Unified Account Summary
      </div>
      <div className="flex flex-col gap-1.5 font-mono text-[11px]">
        <div className="flex items-center justify-between">
          <span className="text-muted">Unified Account Ratio</span>
          <span className="inline-flex items-center gap-1.5 text-mint">
            <svg width="20" height="12" viewBox="0 0 20 12" aria-hidden="true">
              <path d="M 2 10 A 8 8 0 0 1 10 2" fill="none" stroke="var(--color-long)" strokeWidth="2.5" strokeLinecap="round" />
              <path d="M 10 2 A 8 8 0 0 1 18 10" fill="none" stroke="var(--color-short)" strokeWidth="2.5" strokeLinecap="round" />
              <g transform={`translate(10 10) rotate(${needleAngle})`}>
                <line x1="0" y1="0" x2="0" y2="-7" stroke="var(--text-primary)" strokeWidth="1.5" strokeLinecap="round" />
                <circle cx="0" cy="0" r="1.5" fill="var(--text-primary)" />
              </g>
            </svg>
            <span>{ratioPct.toFixed(2)}%</span>
          </span>
        </div>
        <div
          className="flex justify-between"
          title={`USDC ${usdcBalance.toFixed(2)}`}
        >
          <span className="text-muted">Available USD Balance</span>
          <span className="text-ink">${usdcBalance.toFixed(2)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Portfolio Value</span>
          <span className="text-ink">${portfolioValueUsd.toFixed(2)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Unrealized PNL</span>
          <span className={unrealizedPnlUsd >= 0 ? "text-mint" : "text-red"}>
            {unrealizedPnlUsd >= 0 ? "+" : "-"}${Math.abs(unrealizedPnlUsd).toFixed(2)}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Perps Maintenance Margin</span>
          <span className="text-ink">${maintenanceMarginUsd.toFixed(2)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Unified Account Leverage</span>
          <span className="text-ink">{leverage.toFixed(2)}x</span>
        </div>
      </div>
    </div>
  );
}

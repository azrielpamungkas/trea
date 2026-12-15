import { useNavigate } from "react-router-dom";
import { DecisionArtifact, TicketPrefill } from "../../../types";
import { useAppStore } from "../../../store/useAppStore";
import { useToastStore } from "../../../store/useToastStore";
import { Button } from "../../ui";
import { TokenBadge } from "../../ui/Icons";
import { ROUTES } from "../../../router";
import { validateAgentPrefill } from "../../../lib/agentPolicy";

interface DecisionArtifactCardProps {
  artifact: DecisionArtifact;
}

function formatSignedUsd(v: number): string {
  const abs = Math.abs(v).toFixed(2);
  return v >= 0 ? `+$${abs}` : `-$${abs}`;
}

function formatCompactUsd(v: number): string {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${Math.round(v)}`;
}

function BacktestSimulationChart({
  curve,
  isPositive,
}: {
  curve: number[];
  isPositive: boolean;
}) {
  const width = 240;
  const height = 64;
  const padX = 4;
  const padY = 6;
  const startEq = curve[0] ?? 100;
  const endEq = curve[curve.length - 1] ?? startEq;
  const minVal = Math.min(...curve, startEq);
  const maxVal = Math.max(...curve, startEq);
  const span = Math.max(1, maxVal - minVal);

  const toX = (idx: number) =>
    padX + (idx / Math.max(1, curve.length - 1)) * (width - padX * 2);
  const toY = (val: number) =>
    height - padY - ((val - minVal) / span) * (height - padY * 2);

  const points = curve.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(" ");
  const baselineY = toY(startEq);
  const lastX = toX(curve.length - 1);
  const lastY = toY(endEq);
  const areaPoints = `${toX(0).toFixed(1)},${baselineY.toFixed(1)} ${points} ${lastX.toFixed(1)},${baselineY.toFixed(1)}`;

  return (
    <div data-slot="backtest-chart" className="space-y-1">
      <div className="flex items-center justify-between text-[10px] font-mono text-muted">
        <span>Start ${startEq.toFixed(0)}</span>
        <span className={isPositive ? "text-mint" : "text-red"}>
          End ${endEq.toFixed(2)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className={`w-full h-16 overflow-visible ${isPositive ? "text-mint" : "text-red"}`}
        role="img"
        aria-label="Simulated equity curve"
      >
        <line
          x1={padX}
          y1={baselineY}
          x2={width - padX}
          y2={baselineY}
          stroke="currentColor"
          strokeOpacity="0.25"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <polygon points={areaPoints} fill="currentColor" fillOpacity="0.1" />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={points}
        />
        <circle cx={lastX} cy={lastY} r="2.5" fill="currentColor" />
      </svg>
    </div>
  );
}

export function DecisionArtifactCard({ artifact }: DecisionArtifactCardProps) {
  const navigate = useNavigate();
  const setTicketPrefill = useAppStore((s) => s.setTicketPrefill);
  const showToast = useToastStore((s) => s.showToast);

  const handlePrefill = (prefill: TicketPrefill) => {
    const checked = validateAgentPrefill(prefill);
    if (!checked.ok) {
      showToast({
        variant: "error",
        title: "Agent Prefill Rejected",
        message: checked.reason,
      });
      return;
    }
    setTicketPrefill(checked.prefill);
    navigate(`${ROUTES.trade}/${checked.prefill.asset}`);
    showToast({
      variant: "success",
      title: "Order Ticket Prefilled",
      message: `${checked.prefill.side.toUpperCase()} ${checked.prefill.asset} ${checked.prefill.leverage ?? 5}x loaded into ticket (not executed).`,
    });
  };

  return (
    <article
      data-component="DecisionArtifactCard"
      data-state="populated"
      className="w-full max-w-[95%] rounded-xl border border-border-hover bg-card p-3 text-xs text-ink space-y-2.5"
    >
      <header data-slot="header" className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {"asset" in artifact && artifact.asset && (
            <span className="shrink-0 inline-flex items-center">
              <TokenBadge symbol={artifact.asset} size={16} />
            </span>
          )}
          <span className="font-semibold text-ink truncate" title={artifact.type === "backtest_report" ? artifact.poolAddress : artifact.title}>
            {artifact.type === "backtest_report"
              ? `${artifact.poolName} (${artifact.timeframe})`
              : artifact.title}
          </span>
        </div>
        {artifact.type === "backtest_report" && artifact.poolStatus !== "active" && (
          <span
            className={`px-1.5 py-0.5 rounded font-mono text-[10px] uppercase shrink-0 border ${
              artifact.poolStatus === "dead"
                ? "border-red/40 bg-red/10 text-red"
                : "border-amber/40 bg-amber/10 text-amber"
            }`}
          >
            {artifact.poolStatus}
          </span>
        )}
      </header>

      {artifact.type === "instrument_verdict" && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div
              className={`rounded-lg border p-2 ${
                artifact.recommended === "perps" || artifact.recommended === "hybrid"
                  ? "border-mint/40 bg-mint/5"
                  : "border-border bg-panel/60"
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>Velocity Perps</span>
                <span className="font-mono text-mint">+{artifact.perps.roiPct}%</span>
              </div>
              <div className="mt-1 text-[10px] text-muted space-y-0.5">
                <div>Fee: {artifact.perps.feePct}%</div>
                <div>Liq: {artifact.perps.liquidationRisk}</div>
              </div>
            </div>

            <div
              className={`rounded-lg border p-2 ${
                artifact.recommended === "pm_amm" || artifact.recommended === "hybrid"
                  ? "border-mint/40 bg-mint/5"
                  : "border-border bg-panel/60"
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>PM-AMM</span>
                <span className="font-mono text-mint">+{artifact.pmAmm.roiPct}%</span>
              </div>
              <div className="mt-1 text-[10px] text-muted space-y-0.5">
                <div>Fee: {artifact.pmAmm.feePct}%</div>
                <div>Liq: {artifact.pmAmm.liquidationRisk}</div>
              </div>
            </div>
          </div>
          <div className="text-[11px] text-muted">
            Spot: <span className="font-mono text-ink">${artifact.spotPriceUsd.toFixed(2)}</span> ·{" "}
            Verdict:{" "}
            <span className="font-semibold text-mint uppercase">{artifact.recommended}</span>
          </div>
        </div>
      )}

      {artifact.type === "hedge_payoff" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
            <span className="inline-flex items-center gap-1">
              <span>Margin:</span>
              <TokenBadge symbol="usdc" size={14} />
              <span className="font-mono text-ink">{artifact.collateralUsdc} USDC</span>
              <span>· {artifact.leverage}x</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span>Shield:</span>
              <TokenBadge symbol="usdc" size={14} />
              <span className="font-mono text-mint">{artifact.hedgeStakeMusdc} USDC</span>
            </span>
          </div>
          <div className="space-y-1.5">
            {artifact.scenarios.map((sc) => {
              const maxAbs = Math.max(
                1,
                ...artifact.scenarios.flatMap((s) => [
                  Math.abs(s.unhedgedPnlUsd),
                  Math.abs(s.hedgedPnlUsd),
                ])
              );
              const unhedgedPct = Math.min(100, Math.round((Math.abs(sc.unhedgedPnlUsd) / maxAbs) * 100));
              const hedgedPct = Math.min(100, Math.round((Math.abs(sc.hedgedPnlUsd) / maxAbs) * 100));

              return (
                <div key={sc.label} className="rounded-lg border border-border bg-surface/80 p-2 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-ink">{sc.label}</span>
                    <span className="font-mono text-muted">
                      ${sc.targetPriceUsd.toFixed(2)} ({sc.priceMovePct >= 0 ? "+" : ""}
                      {sc.priceMovePct}%)
                    </span>
                  </div>
                  <div className="space-y-1 text-[10px] font-mono">
                    <div className="flex items-center gap-2">
                      <span className="w-16 text-muted shrink-0">Unhedged</span>
                      <div className="flex-1 h-1.5 rounded-full bg-border overflow-hidden">
                        <div
                          className={`h-full rounded-full ${sc.unhedgedPnlUsd >= 0 ? "bg-mint/70" : "bg-red/80"}`}
                          style={{ width: `${unhedgedPct}%` }}
                        />
                      </div>
                      <span className={`w-16 text-right ${sc.unhedgedPnlUsd >= 0 ? "text-mint" : "text-red"}`}>
                        {formatSignedUsd(sc.unhedgedPnlUsd)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-16 text-ink shrink-0">Protected</span>
                      <div className="flex-1 h-1.5 rounded-full bg-border overflow-hidden">
                        <div
                          className={`h-full rounded-full ${sc.hedgedPnlUsd >= 0 ? "bg-mint" : "bg-amber"}`}
                          style={{ width: `${hedgedPct}%` }}
                        />
                      </div>
                      <span className={`w-16 text-right ${sc.hedgedPnlUsd >= 0 ? "text-mint" : "text-red"}`}>
                        {formatSignedUsd(sc.hedgedPnlUsd)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {artifact.type === "edge_finder" && (
        <div className="space-y-1.5">
          {artifact.markets.length === 0 ? (
            <div className="text-[11px] text-muted py-1">No active PM-AMM pools found.</div>
          ) : (
            artifact.markets.map((m) => (
              <div
                key={m.pubkey}
                className="rounded-lg border border-border bg-surface/80 p-2 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[11px] text-ink truncate">{m.name}</span>
                  <span className="font-mono text-[10px] text-mint shrink-0">
                    {m.payoutMultiplier.toFixed(2)}x
                  </span>
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono text-muted">
                  <span>
                    YES {m.yesOddsPct.toFixed(1)}% / NO {m.noOddsPct.toFixed(1)}%
                  </span>
                  <span>
                    {m.distancePct !== null
                      ? `Dist ${m.distancePct >= 0 ? "+" : ""}${m.distancePct}%`
                      : "Event Market"}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {artifact.type === "catalyst_matrix" && (
        <div className="space-y-1.5">
          {artifact.events.length === 0 ? (
            <div className="text-[11px] text-muted py-1">No active catalyst events found.</div>
          ) : (
            artifact.events.map((ev) => (
              <div
                key={ev.pubkey}
                className="rounded-lg border border-border bg-surface/80 p-2 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[11px] text-ink truncate">{ev.name}</span>
                  <span className="font-mono text-[10px] text-amber shrink-0">{ev.expiryLabel}</span>
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span className="font-mono">
                    YES {ev.yesOddsPct.toFixed(1)}% · NO {ev.noOddsPct.toFixed(1)}%
                  </span>
                  <span className="text-ink truncate max-w-[55%]">{ev.strategyOption}</span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {artifact.type === "backtest_report" && (() => {
        const fallbackStart = artifact.prefill?.collateralUsdc ?? 100;
        const fallbackEnd = Math.max(0, fallbackStart + artifact.netPnlUsd);
        const curve =
          Array.isArray(artifact.equityCurve) && artifact.equityCurve.length >= 2
            ? artifact.equityCurve
            : [fallbackStart, fallbackEnd];
        const isPositive = artifact.netPnlUsd >= 0;

        return (
          <div className="space-y-2.5">
            <BacktestSimulationChart curve={curve} isPositive={isPositive} />

            <div
              data-slot="backtest-metrics"
              className="grid grid-cols-4 gap-2 border-t border-border pt-2 font-mono"
            >
              <div>
                <div className="text-[10px] text-muted">PnL</div>
                <div className={`text-xs font-semibold ${isPositive ? "text-mint" : "text-red"}`}>
                  {formatSignedUsd(artifact.netPnlUsd)}
                </div>
                <div className={`text-[10px] ${isPositive ? "text-mint/80" : "text-red/80"}`}>
                  {artifact.netReturnPct >= 0 ? "+" : ""}
                  {artifact.netReturnPct}%
                </div>
              </div>

              <div>
                <div className="text-[10px] text-muted">Max DD</div>
                <div className="text-xs font-semibold text-red">-{artifact.maxDrawdownPct}%</div>
                <div className="text-[10px] text-muted">{artifact.candlesAnalyzed} bars</div>
              </div>

              <div>
                <div className="text-[10px] text-muted">Win</div>
                <div className="text-xs font-semibold text-ink">{artifact.winRatePct}%</div>
                <div className="text-[10px] text-muted">{artifact.totalTrades} trades</div>
              </div>

              <div>
                <div className="text-[10px] text-muted">Fee/Slip</div>
                <div className="text-xs font-semibold text-ink">
                  {(artifact.feePct + artifact.slippagePct).toFixed(2)}%
                </div>
                <div className="text-[10px] text-muted">
                  {artifact.feePct}+{artifact.slippagePct}%
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-border pt-1.5 text-[10px] text-muted font-mono">
              <span>Liq {formatCompactUsd(artifact.reserveUsd)}</span>
              <a
                href="https://www.coingecko.com/en/api"
                target="_blank"
                rel="noreferrer"
                data-testid="backtest-coingecko-link"
                className="hover:text-ink underline decoration-border"
              >
                CoinGecko
              </a>
            </div>
          </div>
        );
      })()}

      {artifact.prefill && (
        <Button
          variant="primary"
          size="sm"
          data-testid="decision-artifact-prefill-btn"
          onClick={() => handlePrefill(artifact.prefill!)}
          className="w-full"
        >
          <span>Prefill Order Ticket</span>
        </Button>
      )}
    </article>
  );
}

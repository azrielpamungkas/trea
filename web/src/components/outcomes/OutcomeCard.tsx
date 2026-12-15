import React from "react";
import { TokenBadge } from "../ui/Icons";
import { Badge, Card, TokenBadgeCard } from "../ui";
import { OutcomePickButton } from "./OutcomePickButton";
import { decodeMarketName, marketState, type MarketListItem } from "../../lib/predictive";
import { inferBadgeSymbol } from "../../lib/outcomeCategories";

interface OutcomeCardProps {
  market: MarketListItem;
  chainNow?: number;
  isSelected?: boolean;
  onSelect: () => void;
  onPickOutcome?: (outcome: "yes" | "no") => void;
}

export const OutcomeCard: React.FC<OutcomeCardProps> = ({
  market,
  chainNow,
  isSelected = false,
  onSelect,
  onPickOutcome,
}) => {
  const st = marketState(market.account, chainNow);
  const addr = market.publicKey.toBase58();
  const title = decodeMarketName(market.account.name as any, addr);
  const yesPct = Math.max(1, Math.min(99, Math.round(st.price * 100)));
  const noPct = 100 - yesPct;
  const yesMult = st.price > 0.01 ? 1 / st.price : 99;
  const noMult = 1 - st.price > 0.01 ? 1 / (1 - st.price) : 99;
  const tvlApprox = ((st.x + st.y) / 1_000_000) * 0.5;
  const badge = inferBadgeSymbol(title);

  return (
    <Card
      data-component="CardOutcome"
      data-entity-id={addr}
      data-testid={`outcome-card-${addr}`}
      onClick={onSelect}
      variant="card"
      className={`flex cursor-pointer flex-col justify-between gap-3.5 p-4 transition-colors duration-150 ${
        isSelected
          ? "border-mint bg-mint/5"
          : "hover:border-border-hover"
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5">
          <TokenBadgeCard className="mt-0.5">
            <TokenBadge symbol={badge} />
          </TokenBadgeCard>
          <div>
            <div className="text-sm font-semibold leading-snug text-ink">
              {title}
            </div>
            <div className="mt-0.5 text-[11.5px] text-muted">
              {st.resolved ? (
                "Resolved"
              ) : st.expired ? (
                <span className="font-medium text-amber">In Review</span>
              ) : (
                `${Math.ceil(st.secondsLeft / 60)}m left`
              )}
            </div>
          </div>
        </div>
        {isSelected && (
          <Badge variant="mint" className="shrink-0 px-2 text-[10px]">
            Active
          </Badge>
        )}
      </div>

      {/* YES / NO Outcome Rows */}
      <div className="flex flex-col gap-2.5">
        {/* YES */}
        <div className="flex items-center justify-between gap-3.5">
          <div className="flex-1">
            <div className="mb-1 text-xs font-medium text-ink">Yes</div>
            <div className="h-[3px] w-full overflow-hidden rounded-full bg-hover">
              <div className="h-full rounded-full bg-mint" style={{ width: `${yesPct}%` }} />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="font-mono text-xs text-muted">
              {yesMult.toFixed(2)}x
            </span>
            <OutcomePickButton
              side="yes"
              pct={yesPct}
              mult={yesMult}
              onClick={(e) => {
                e.stopPropagation();
                onSelect();
                onPickOutcome?.("yes");
              }}
            />
          </div>
        </div>

        {/* NO */}
        <div className="flex items-center justify-between gap-3.5">
          <div className="flex-1">
            <div className="mb-1 text-xs font-medium text-ink">No</div>
            <div className="h-[3px] w-full overflow-hidden rounded-full bg-hover">
              <div className="h-full rounded-full bg-red" style={{ width: `${noPct}%` }} />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="font-mono text-xs text-muted">
              {noMult.toFixed(2)}x
            </span>
            <OutcomePickButton
              side="no"
              pct={noPct}
              mult={noMult}
              onClick={(e) => {
                e.stopPropagation();
                onSelect();
                onPickOutcome?.("no");
              }}
            />
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between pt-0.5 text-[11.5px] text-muted">
        <span className="font-mono">~${tvlApprox.toFixed(1)} pool depth</span>
        <span className={`font-medium ${isSelected ? "text-mint" : "text-muted"}`}>
          {isSelected ? "Selected for Hedge" : "Select Market"}
        </span>
      </div>
    </Card>
  );
};

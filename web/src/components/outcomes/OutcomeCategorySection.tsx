import React from "react";
import type { MarketListItem } from "../../lib/predictive";
import type { AssetFilter } from "../../lib/outcomeCategories";
import { OutcomeCard } from "./OutcomeCard";

export interface OutcomeCategorySectionProps {
  title: string;
  categoryTarget: AssetFilter;
  items: MarketListItem[];
  chainNow?: number;
  onSelectCategory: (target: AssetFilter) => void;
  onOpenMarket: (addr: string, side?: "yes" | "no") => void;
}

export const OutcomeCategorySection: React.FC<OutcomeCategorySectionProps> = ({
  title,
  categoryTarget,
  items,
  chainNow,
  onSelectCategory,
  onOpenMarket,
}) => {
  if (items.length === 0) return null;

  return (
    <section
      data-component="OutcomeCategorySection"
      data-category={categoryTarget}
      className="space-y-3"
    >
      <button
        type="button"
        onClick={() => onSelectCategory(categoryTarget)}
        className="inline-flex items-center gap-1.5 text-base font-semibold text-ink transition-colors hover:text-mint"
      >
        <span>{title}</span>
        <span className="text-muted">&gt;</span>
      </button>
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((m) => {
          const addr = m.publicKey.toBase58();
          return (
            <OutcomeCard
              key={addr}
              market={m}
              chainNow={chainNow}
              onSelect={() => onOpenMarket(addr)}
              onPickOutcome={(side) => onOpenMarket(addr, side)}
            />
          );
        })}
      </div>
    </section>
  );
};

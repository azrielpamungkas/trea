import React from "react";

export interface OutcomePickButtonProps {
  side: "yes" | "no";
  pct: number;
  mult: number;
  variant?: "compact" | "hero";
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

export const OutcomePickButton: React.FC<OutcomePickButtonProps> = ({
  side,
  pct,
  mult,
  variant = "compact",
  onClick,
}) => {
  const isYes = side === "yes";

  if (variant === "hero") {
    return (
      <button
        type="button"
        data-component="OutcomePickButton"
        data-side={side}
        onClick={onClick}
        className={
          isYes
            ? "rounded-lg border border-mint/30 bg-mint/10 px-3 py-2.5 text-center transition-colors hover:bg-mint/20"
            : "rounded-lg bg-red/20 px-3 py-2.5 text-center transition-colors hover:bg-red/30"
        }
      >
        <div className={`font-mono text-xs font-semibold ${isYes ? "text-mint" : "text-red"}`}>
          {isYes ? `Yes ${pct}¢` : `No ${pct}¢`}
        </div>
        <div className="mt-0.5 font-mono text-[10.5px] text-ink/90">
          $1 &rarr; ${mult.toFixed(2)}
        </div>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-component="OutcomePickButton"
      data-side={side}
      onClick={onClick}
      className={
        isYes
          ? "w-[72px] cursor-pointer rounded-lg border border-mint/30 bg-mint/10 py-1.5 font-mono text-xs font-semibold text-mint transition-colors hover:bg-mint/20"
          : "w-[72px] cursor-pointer rounded-lg bg-red/20 py-1.5 font-mono text-xs font-semibold text-red transition-colors hover:bg-red/30"
      }
    >
      {pct}%
    </button>
  );
};

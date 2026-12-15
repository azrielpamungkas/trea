import React from "react";

export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      data-component="Skeleton"
      className={`animate-pulse rounded bg-hover ${className}`.trim()}
    />
  );
}

export function TableRowSkeleton({
  cols,
  rows = 5,
}: {
  cols: number;
  rows?: number;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r} data-component="TableRowSkeleton" className="animate-pulse">
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c} className="px-4 py-3">
              <div
                className={`h-4 rounded bg-hover ${
                  c === 0 ? "w-28" : c === cols - 1 ? "ml-auto w-16" : "w-20"
                }`}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function StatCardSkeleton({ className = "" }: { className?: string }) {
  return (
    <div
      data-component="StatCardSkeleton"
      className={`animate-pulse rounded-xl border border-border bg-panel px-4 py-3.5 space-y-2 ${className}`.trim()}
    >
      <div className="h-3 w-24 rounded bg-hover" />
      <div className="h-7 w-32 rounded bg-card" />
    </div>
  );
}

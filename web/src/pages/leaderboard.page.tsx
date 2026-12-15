import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getExplorerAddressUrl } from "../config";
import { Card, Input, TableRowSkeleton } from "../components/ui";
import { PageContainer } from "../components/layout/PageContainer";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  SearchIcon,
  SortIcon,
} from "../components/ui/Icons";
import { fetchLeaderboardFromIndexer, type LeaderboardRpcRow } from "../lib/indexerSupabase";

type TimeWindow = "24h" | "7d" | "30d" | "all";
type SortField = "total_pnl" | "volume" | "trades" | "fees";

function windowToHours(w: TimeWindow): number {
  if (w === "24h") return 24;
  if (w === "7d") return 24 * 7;
  if (w === "30d") return 24 * 30;
  return 0;
}

function shortenAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

function formatUsd(val: number): string {
  if (!Number.isFinite(val)) return "$0.00";
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(2)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

function formatSignedUsd(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 0.005) return "$0.00";
  return `${val > 0 ? "+" : ""}${formatUsd(val)}`;
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) {
    return (
      <span className="inline-flex items-center rounded-md border border-amber-400/40 bg-amber-400/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
        NO.1
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span className="inline-flex items-center rounded-md border border-slate-300/35 bg-slate-300/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-200">
        NO.2
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span className="inline-flex items-center rounded-md border border-purple-400/35 bg-purple-400/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-purple-300">
        NO.3
      </span>
    );
  }
  return <span className="font-mono text-xs text-muted">#{rank}</span>;
}

export const LeaderboardView: React.FC = () => {
  const [windowFilter, setWindowFilter] = useState<TimeWindow>("30d");
  const [sortBy, setSortBy] = useState<SortField>("total_pnl");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [copiedWallet, setCopiedWallet] = useState<string | null>(null);
  const pageSize = 10;

  const windowHours = windowToHours(windowFilter);

  const {
    data: entries = [],
    isLoading,
    isFetching,
  } = useQuery<LeaderboardRpcRow[]>({
    queryKey: ["indexer", "leaderboard", windowHours, sortBy, search.trim()],
    queryFn: () =>
      fetchLeaderboardFromIndexer({
        windowHours,
        sortBy,
        search: search.trim(),
        limit: 100,
      }),
    staleTime: 30_000,
    retry: 1,
  });

  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = useMemo(
    () => entries.slice((safePage - 1) * pageSize, safePage * pageSize),
    [entries, safePage]
  );

  const handleCopy = (wallet: string) => {
    navigator.clipboard.writeText(wallet);
    setCopiedWallet(wallet);
    setTimeout(() => setCopiedWallet(null), 1500);
  };

  return (
    <PageContainer className="py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-xl font-semibold text-ink tracking-tight">Leaderboard</h1>

        <div className="flex items-center gap-1 rounded-lg border border-border bg-surface p-1">
          {(["24h", "7d", "30d", "all"] as TimeWindow[]).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => {
                setWindowFilter(w);
                setPage(1);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-mono uppercase transition-colors ${
                windowFilter === w
                  ? "bg-card text-ink shadow-sm border border-border"
                  : "text-muted hover:text-ink"
              }`}
            >
              {w === "all" ? "All-time" : w}
            </button>
          ))}
        </div>
      </div>

      <Card variant="card" className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-end gap-3 border-b border-border px-4 py-3">
          <div className="relative w-full sm:w-64">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted">
              <SearchIcon size={14} />
            </span>
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by wallet address..."
              className="pl-8"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                <th className="px-4 py-3 font-medium">Rank</th>
                <th className="px-4 py-3 font-medium">Trader</th>
                <th className="px-4 py-3 font-medium text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("total_pnl")}
                    className={`inline-flex items-center gap-1 hover:text-ink ${
                      sortBy === "total_pnl" ? "text-mint" : ""
                    }`}
                  >
                    <span>Realized PnL</span>
                    <SortIcon size={12} />
                  </button>
                </th>
                <th className="px-4 py-3 font-medium text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("fees")}
                    className={`inline-flex items-center gap-1 hover:text-ink ${
                      sortBy === "fees" ? "text-mint" : ""
                    }`}
                  >
                    <span>Fees Paid</span>
                    <SortIcon size={12} />
                  </button>
                </th>
                <th className="px-4 py-3 font-medium text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("trades")}
                    className={`inline-flex items-center gap-1 hover:text-ink ${
                      sortBy === "trades" ? "text-mint" : ""
                    }`}
                  >
                    <span>Trades (Win %)</span>
                    <SortIcon size={12} />
                  </button>
                </th>
                <th className="px-4 py-3 font-medium text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("volume")}
                    className={`inline-flex items-center gap-1 hover:text-ink ${
                      sortBy === "volume" ? "text-mint" : ""
                    }`}
                  >
                    <span>Volume</span>
                    <SortIcon size={12} />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {isLoading ? (
                <TableRowSkeleton cols={6} rows={8} />
              ) : paged.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-muted">
                    No trader PnL records match your filter yet.
                  </td>
                </tr>
              ) : (
                paged.map((row, idx) => {
                  const rank = (safePage - 1) * pageSize + idx + 1;
                  const winPct =
                    row.trades_count > 0
                      ? ((row.wins_count / row.trades_count) * 100).toFixed(0)
                      : "0";
                  return (
                    <tr key={row.trader_address} className="hover:bg-hover/40 transition-colors">
                      <td className="px-4 py-3">
                        <RankBadge rank={rank} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 font-mono text-ink">
                          <span>{shortenAddr(row.trader_address)}</span>
                          <button
                            type="button"
                            onClick={() => handleCopy(row.trader_address)}
                            className="text-muted hover:text-ink"
                            title="Copy address"
                          >
                            {copiedWallet === row.trader_address ? (
                              <span className="text-mint">
                                <CheckIcon size={12} />
                              </span>
                            ) : (
                              <CopyIcon size={12} />
                            )}
                          </button>
                          <a
                            href={getExplorerAddressUrl(row.trader_address)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-muted hover:text-ink"
                            title="View on Explorer"
                          >
                            <ExternalLinkIcon size={12} />
                          </a>
                        </div>
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-medium ${
                          row.realized_pnl > 0
                            ? "text-mint"
                            : row.realized_pnl < 0
                            ? "text-red"
                            : "text-ink"
                        }`}
                      >
                        {formatSignedUsd(row.realized_pnl)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                        {formatUsd(row.fees_usd)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                        {row.trades_count} ({winPct}%)
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                        {formatUsd(row.volume_usd)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-[11px] text-muted">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              Showing {paged.length} of {entries.length} wallets
            </span>
            {isFetching && !isLoading && (
              <>
                <span className="text-border">·</span>
                <span className="text-mint">Syncing live data...</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5 font-mono">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-border px-2 py-1 text-ink disabled:opacity-40 hover:bg-hover/40"
            >
              Prev
            </button>
            <span className="px-2">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded border border-border px-2 py-1 text-ink disabled:opacity-40 hover:bg-hover/40"
            >
              Next
            </button>
          </div>
        </div>
      </Card>
    </PageContainer>
  );
};

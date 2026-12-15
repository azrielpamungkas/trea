import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TREA_ORACLE_PROGRAM_ID } from "../config";
import { PageContainer } from "../components/layout/PageContainer";
import { Badge, Button, Card, TableRowSkeleton } from "../components/ui";
import { ExternalLinkIcon, TokenBadge } from "../components/ui/Icons";
import {
  fetchTreaOracleEventRows,
  fetchTreaOracleTrackerRows,
  type OracleTrackerRow,
  type OutcomeOracleTrackerRow,
} from "../lib/trea-oracle";

const PAGE_SIZE = 20;

function formatUsd(val: number | null): string {
  if (val == null || !Number.isFinite(val)) return "-";
  if (val >= 1000) {
    return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (val >= 1) return `$${val.toFixed(2)}`;
  return `$${val.toFixed(4)}`;
}

function formatAge(unixSec: number | null): string {
  if (!unixSec) return "On-demand (Pull)";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function devnetAddressUrl(addr: string): string {
  return `https://explorer.solana.com/address/${addr}?cluster=devnet`;
}

function renderStatusBadge(row: OracleTrackerRow) {
  if (row.collarStatus === "verified") {
    return <Badge variant="mint">Verified</Badge>;
  }
  if (row.collarStatus === "single_source") {
    return <Badge variant="amber">Single Source</Badge>;
  }
  return <Badge variant="rose">Deviation</Badge>;
}

function AssetLogo({ row }: { row: OracleTrackerRow }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (row.image && !imgFailed) {
    return (
      <img
        src={row.image}
        alt={row.symbol}
        width={22}
        height={22}
        loading="lazy"
        onError={() => setImgFailed(true)}
        className="h-[22px] w-[22px] shrink-0 rounded-full border border-border object-cover bg-surface"
      />
    );
  }
  return <TokenBadge symbol={row.symbol.toLowerCase()} size={22} />;
}

interface OracleFeedTableCardProps {
  title: string;
  badgeVariant: "neutral" | "amber";
  rows: OracleTrackerRow[];
  isLoading: boolean;
  emptyText: string;
  page: number;
  onPageChange: (nextPage: number) => void;
}

function OracleFeedTableCard({
  title,
  badgeVariant,
  rows,
  isLoading,
  emptyText,
  page,
  onPageChange,
}: OracleFeedTableCardProps) {
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [rows, safePage]
  );

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-border bg-surface/40 px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          <Badge variant={badgeVariant}>{rows.length}</Badge>
        </div>
        {totalPages > 1 && (
          <span className="font-mono text-[11px] text-muted">
            Page {safePage}/{totalPages}
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border bg-surface/60 text-[10.5px] font-medium uppercase tracking-wider text-muted">
              <th className="px-3.5 py-2.5">Asset</th>
              <th className="px-3 py-2.5 text-right">CG Spot</th>
              <th className="px-3 py-2.5 text-right">TreaOracle</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3.5 py-2.5 text-right">PDA</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-xs">
            {isLoading && rows.length === 0 ? (
              <TableRowSkeleton cols={5} rows={8} />
            ) : pageRows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted">
                  {emptyText}
                </td>
              </tr>
            ) : (
              pageRows.map((row) => (
                <tr key={row.cgId} className="hover:bg-surface/40 transition-colors">
                  <td className="px-3.5 py-2.5">
                    <div className="flex items-center gap-2">
                      <AssetLogo row={row} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-semibold text-ink">
                          <span>{row.symbol}</span>
                          {row.marketCapRank != null && (
                            <span className="rounded bg-surface px-1 py-0.5 font-mono text-[10px] font-normal text-muted">
                              #{row.marketCapRank}
                            </span>
                          )}
                        </div>
                        <div className="truncate max-w-[140px] text-[10.5px] text-muted">
                          {row.name}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-ink">
                    {formatUsd(row.cgPriceUsd)}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="font-mono tabular-nums text-ink">
                      {formatUsd(row.onChainPriceUsd)}
                    </div>
                    <div className="text-[10px] text-muted">
                      {row.onChainSource ? formatAge(row.onChainPublishTime) : "Pull"}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderStatusBadge(row)}
                      {row.spreadPct != null && (
                        <span className="font-mono text-[10px] text-muted">
                          {row.spreadPct.toFixed(2)}%
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <a
                      href={devnetAddressUrl(row.feedPda)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                    >
                      <span>{row.feedPda.slice(0, 4)}...{row.feedPda.slice(-4)}</span>
                      <ExternalLinkIcon size={11} />
                    </a>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted">
          <span>
            {(safePage - 1) * PAGE_SIZE + 1}-{Math.min(safePage * PAGE_SIZE, rows.length)} of {rows.length}
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={safePage <= 1}
              onClick={() => onPageChange(Math.max(1, safePage - 1))}
            >
              Prev
            </Button>
            <span className="font-mono text-ink">
              {safePage} / {totalPages}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function EventOracleFeedTableCard({
  rows,
  isLoading,
}: {
  rows: OutcomeOracleTrackerRow[];
  isLoading: boolean;
}) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-border bg-surface/40 px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-ink">Event Feeds (CoinGecko)</h2>
          <Badge variant="mint">{rows.length}</Badge>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border bg-surface/60 text-[10.5px] font-medium uppercase tracking-wider text-muted">
              <th className="px-3.5 py-2.5">Event</th>
              <th className="px-3 py-2.5 text-right">CG Live</th>
              <th className="px-3 py-2.5 text-right">TreaOracle</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3.5 py-2.5 text-right">PDA</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-xs">
            {isLoading && rows.length === 0 ? (
              <TableRowSkeleton cols={5} rows={6} />
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted">
                  No CoinGecko event feeds found.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.cgId} className="hover:bg-surface/40 transition-colors">
                  <td className="px-3.5 py-2.5">
                    <div className="flex items-center gap-2">
                      <TokenBadge symbol={row.symbol.toLowerCase()} size={22} />
                      <div className="min-w-0">
                        <div className="font-semibold text-ink truncate max-w-[280px]">
                          {row.title}
                        </div>
                        <div className="font-mono text-[10.5px] text-muted truncate max-w-[280px]">
                          {row.cgId}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="font-mono tabular-nums text-ink">{row.liveMetricLabel}</div>
                    {row.livePasses != null && (
                      <div className={`text-[10px] font-mono ${row.livePasses ? "text-mint" : "text-rose"}`}>
                        {row.livePasses ? "Est. YES" : "Est. NO"}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    {row.onChainOutcome ? (
                      <Badge variant={row.onChainOutcome === "YES" ? "mint" : "rose"}>
                        {row.onChainOutcome}
                      </Badge>
                    ) : (
                      <span className="font-mono text-muted">-</span>
                    )}
                    <div className="text-[10px] text-muted mt-0.5">
                      {row.onChainOutcome ? formatAge(row.onChainPublishTime) : "Pull"}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    {row.onChainOutcome ? (
                      <Badge variant="mint">Pulled</Badge>
                    ) : (
                      <Badge variant="amber">Pending Pull</Badge>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <a
                      href={devnetAddressUrl(row.feedPda)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                    >
                      <span>{row.feedPda.slice(0, 4)}...{row.feedPda.slice(-4)}</span>
                      <ExternalLinkIcon size={11} />
                    </a>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function OracleTrackerView() {
  const [cryptoPage, setCryptoPage] = useState(1);
  const [stockPage, setStockPage] = useState(1);

  const { data: rows = [], isLoading, isFetching, refetch } = useQuery({
    queryKey: ["trea-oracle-tracker", "devnet"],
    queryFn: () => fetchTreaOracleTrackerRows(),
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  const {
    data: eventRows = [],
    isLoading: isEventLoading,
    isFetching: isEventFetching,
    refetch: refetchEvents,
  } = useQuery({
    queryKey: ["trea-oracle-event-tracker", "devnet"],
    queryFn: () => fetchTreaOracleEventRows(),
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  const postedCount = useMemo(
    () =>
      rows.filter((r) => r.onChainPriceUsd != null).length +
      eventRows.filter((r) => r.onChainOutcome != null).length,
    [rows, eventRows]
  );
  const totalCatalogFeeds = rows.length + eventRows.length;

  const { cryptoRows, stockRows } = useMemo(() => {
    const crypto: OracleTrackerRow[] = [];
    const stock: OracleTrackerRow[] = [];
    for (const r of rows) {
      if (r.category === "STOCK") stock.push(r);
      else crypto.push(r);
    }
    return { cryptoRows: crypto, stockRows: stock };
  }, [rows]);

  return (
    <PageContainer className="py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink tracking-tight">TreaOracle Feed Catalog</h1>
        </div>

        <div className="flex items-center gap-2.5">
          <a
            href={devnetAddressUrl(TREA_ORACLE_PROGRAM_ID)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-[11px] text-muted hover:text-ink"
          >
            <span>trea_oracle: {TREA_ORACLE_PROGRAM_ID.slice(0, 6)}...{TREA_ORACLE_PROGRAM_ID.slice(-4)}</span>
            <ExternalLinkIcon size={12} />
          </a>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void refetch();
              void refetchEvents();
            }}
            disabled={isFetching || isEventFetching}
          >
            {isFetching || isEventFetching ? "Refreshing..." : "Refresh"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card className="p-4">
          <div className="text-[11px] text-muted uppercase tracking-wider">Catalog Feeds</div>
          <div className="mt-1 font-mono text-xl font-semibold text-ink tabular-nums">
            {totalCatalogFeeds}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] text-muted uppercase tracking-wider">Pulled On-Chain PDAs</div>
          <div className="mt-1 font-mono text-xl font-semibold text-mint tabular-nums">
            {postedCount} / {totalCatalogFeeds}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] text-muted uppercase tracking-wider">Oracle Model</div>
          <div className="mt-1 font-mono text-xl font-semibold text-ink">Pull (Devnet)</div>
        </Card>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <OracleFeedTableCard
          title="Crypto Feeds"
          badgeVariant="neutral"
          rows={cryptoRows}
          isLoading={isLoading}
          emptyText="No crypto oracle feeds match the current filter."
          page={cryptoPage}
          onPageChange={setCryptoPage}
        />
        <OracleFeedTableCard
          title="Stock Feeds (xStocks)"
          badgeVariant="amber"
          rows={stockRows}
          isLoading={isLoading}
          emptyText="No stock oracle feeds match the current filter."
          page={stockPage}
          onPageChange={setStockPage}
        />
      </div>

      <EventOracleFeedTableCard rows={eventRows} isLoading={isEventLoading} />
    </PageContainer>
  );
}

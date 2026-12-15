import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Connection } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { SOLANA_RPC_URL } from "../config";
import {
  computeTreaPoolSharePrice,
  fetchAllTreaPools,
  fetchPoolDepositor,
  type PoolDepositorState,
  type TreaPoolState,
} from "../lib/trea-perps";
import { getTradingKeypair } from "../lib/tradingAccount";
import { useAppStore } from "../store/useAppStore";
import { PageContainer } from "../components/layout/PageContainer";
import { Card, Input, Select, Skeleton, TableRowSkeleton } from "../components/ui";
import { SearchIcon } from "../components/ui/Icons";

function poolDisplayName(pool: TreaPoolState): string {
  if (pool.poolId === 0 || pool.poolKind === 0) return `Trea Perp Backstop (Pool #${pool.poolId})`;
  if (pool.poolKind === 1) return `Trea Outcome LP (Pool #${pool.poolId})`;
  return `Strategy Vault #${pool.poolId}`;
}

function estimateAprPct(pool: TreaPoolState): number {
  if (pool.totalUsdc <= 0) return 0;
  return (pool.realizedPnl / Math.max(1, pool.totalUsdc)) * 100;
}

function formatAgeDays(createdAt?: number): string {
  if (!createdAt || createdAt <= 0) return "1";
  const days = Math.max(1, Math.floor((Date.now() / 1000 - createdAt) / 86_400));
  return String(days);
}

function Sparkline({ positive, seed }: { positive: boolean; seed: number }) {
  const pts = useMemo(() => {
    const base = 18;
    const out: string[] = [];
    for (let i = 0; i < 8; i++) {
      const x = i * 9;
      const wave = Math.sin(seed * 1.7 + i * 0.9) * 4;
      const trend = positive ? -i * 1.3 : i * 1.1;
      const y = Math.max(3, Math.min(22, base + wave + trend));
      out.push(`${x},${y.toFixed(1)}`);
    }
    return out.join(" ");
  }, [positive, seed]);

  return (
    <svg width="64" height="24" viewBox="0 0 64 24" className="ml-auto overflow-visible">
      <polyline
        fill="none"
        stroke={positive ? "#10B981" : "#F43F5E"}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

export function VaultsView() {
  const navigate = useNavigate();
  const wallet = useWallet();
  const sessionVersion = useAppStore((s) => s.sessionVersion);
  const agentWallet = useAppStore((s) => s.agentWallet);
  const ownerAddress = wallet.publicKey?.toBase58() || agentWallet?.ownerAddress || "";
  const connection = useMemo(() => new Connection(SOLANA_RPC_URL, "confirmed"), []);
  const tradingKeypair = useMemo(
    () => (void sessionVersion, getTradingKeypair(ownerAddress)),
    [ownerAddress, sessionVersion]
  );
  const [pools, setPools] = useState<TreaPoolState[]>([]);
  const [depositors, setDepositors] = useState<Record<number, PoolDepositorState | null>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterKind, setFilterKind] = useState<"all" | "protocol" | "user" | "deposited">("all");

  const loadPools = async () => {
    setLoading(true);
    try {
      const list = await fetchAllTreaPools(connection);
      setPools(list);
      if (tradingKeypair) {
        const deps = await Promise.all(
          list.map((p) => fetchPoolDepositor(connection, p.publicKey, tradingKeypair.publicKey).catch(() => null))
        );
        const map: Record<number, PoolDepositorState | null> = {};
        list.forEach((p, idx) => {
          map[p.poolId] = deps[idx];
        });
        setDepositors(map);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPools();
  }, [connection, tradingKeypair?.publicKey.toBase58()]);

  const totalTvl = useMemo(() => pools.reduce((acc, p) => acc + p.totalUsdc, 0), [pools]);
  const nextPoolId = useMemo(
    () => pools.reduce((acc, p) => Math.max(acc, p.poolId + 1), 2),
    [pools]
  );

  const filteredPools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pools.filter((p) => {
      if (filterKind === "protocol" && p.poolKind !== 0 && p.poolKind !== 1) return false;
      if (filterKind === "user" && p.poolKind !== 2) return false;
      if (filterKind === "deposited") {
        const dep = depositors[p.poolId];
        if (!dep || dep.shares <= 0n) return false;
      }
      if (!q) return true;
      return (
        poolDisplayName(p).toLowerCase().includes(q) ||
        p.publicKey.toBase58().toLowerCase().includes(q) ||
        p.operator.toBase58().toLowerCase().includes(q)
      );
    });
  }, [pools, depositors, filterKind, search]);

  const protocolVaults = useMemo(
    () => filteredPools.filter((p) => p.poolKind === 0 || p.poolKind === 1),
    [filteredPools]
  );
  const userVaults = useMemo(
    () => filteredPools.filter((p) => p.poolKind === 2),
    [filteredPools]
  );

  const renderSection = (title: string, rows: TreaPoolState[], isUserSection: boolean) => (
    <div className="space-y-2">
      <div className="px-4 pt-3 text-xs font-medium text-ink">{title}</div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">Vault</th>
              <th className="px-4 py-2.5">Leader</th>
              <th className="px-4 py-2.5 text-right">APR</th>
              <th className="px-4 py-2.5 text-right">TVL</th>
              <th className="px-4 py-2.5 text-right">Your Deposit</th>
              <th className="px-4 py-2.5 text-right">Age (days)</th>
              <th className="px-4 py-2.5 text-right">Snapshot</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60 text-xs">
            {loading && rows.length === 0 ? (
              <TableRowSkeleton cols={7} rows={3} />
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-muted">
                  {isUserSection
                    ? "No user strategy vaults found yet."
                    : "No protocol vaults match the current filter."}
                </td>
              </tr>
            ) : (
              rows.map((pool) => {
                const dep = depositors[pool.poolId];
                const sharePx = computeTreaPoolSharePrice(pool);
                const yourDepositUsd = dep ? (Number(dep.shares) / 1e6) * sharePx : 0;
                const apr = estimateAprPct(pool);
                const op = pool.operator.toBase58();
                return (
                  <tr
                    key={pool.publicKey.toBase58()}
                    onClick={() => navigate(`/vaults/${pool.poolId}`)}
                    className="cursor-pointer transition-colors hover:bg-surface/50"
                  >
                    <td className="px-4 py-3 font-medium text-ink">
                      {poolDisplayName(pool)}
                    </td>
                    <td className="px-4 py-3 font-mono text-muted">
                      {pool.poolKind === 2 ? `${op.slice(0, 6)}...${op.slice(-4)}` : "--"}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono tabular-nums ${
                        apr >= 0 ? "text-mint" : "text-rose"
                      }`}
                    >
                      {apr >= 0 ? "+" : ""}
                      {apr.toFixed(2)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                      ${pool.totalUsdc.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                      ${yourDepositUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                      {formatAgeDays(pool.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Sparkline positive={apr >= 0} seed={pool.poolId + 1} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <PageContainer className="space-y-5 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Vaults</h1>
      </div>

      <Card className="w-full max-w-xs px-4 py-3.5">
        <div className="text-[11px] font-medium text-muted">Total Value Locked</div>
        {loading ? (
          <Skeleton className="mt-2 h-7 w-36" />
        ) : (
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-ink">
            ${totalTvl.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="relative w-full max-w-xs">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
              <SearchIcon size={14} />
            </span>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by vault address, name or leader..."
              className="pl-8 text-xs"
            />
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={filterKind}
              onChange={(v) => setFilterKind(v as typeof filterKind)}
              options={[
                { value: "all", label: "All Vaults" },
                { value: "protocol", label: "Protocol Vaults" },
                { value: "user", label: "User Vaults" },
                { value: "deposited", label: "Deposited" },
              ]}
            />
            <span className="rounded border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-muted">
              30D
            </span>
          </div>
        </div>

        <div className="divide-y divide-border">
          {(filterKind === "all" || filterKind === "protocol" || filterKind === "deposited") &&
            renderSection("Protocol Vaults", protocolVaults, false)}
          {(filterKind === "all" || filterKind === "user" || filterKind === "deposited") &&
            renderSection("User Vaults", userVaults, true)}
        </div>

        <div className="flex items-center justify-end gap-4 border-t border-border px-4 py-2.5 text-[11px] text-muted">
          <span>Rows per page: 10</span>
          <span>
            1-{filteredPools.length} of {filteredPools.length}
          </span>
        </div>
      </Card>
    </PageContainer>
  );
}

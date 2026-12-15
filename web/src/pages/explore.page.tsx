import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import {
  PERP_PM_RESOLVER_PROGRAM_ID,
  PM_AMM_PROGRAM_ID,
  SOLANA_RPC_URL,
  TREA_ORACLE_PROGRAM_ID,
  TREA_PERPS_PROGRAM_ID,
  TREA_POOLS_PROGRAM_ID,
} from "../config";
import { PageContainer } from "../components/layout/PageContainer";
import { Badge, Button, Card, StatCardSkeleton, TableRowSkeleton } from "../components/ui";
import { ExternalLinkIcon } from "../components/ui/Icons";
import { usePmAmmClient } from "../hooks/queries/usePmAmmQueries";
import { fetchCoinGeckoCatalog, type CoinGeckoMarketAsset } from "../lib/coingecko";
import { fetchAllLpVaults, type LpVaultState } from "../lib/lpVault";
import { decodeMarketName, fetchOnChainClockSeconds, isMarketTradeable } from "../lib/predictive";
import {
  fetchAllHedgePolicies,
  fetchMarketRulesMap,
  fetchTreaPmAmmMarkets,
  type HedgePolicyInfo,
  type MarketRuleInfo,
} from "../lib/trea-hedge";
import { decodePriceFeedAccount } from "../lib/trea-oracle";
import { fetchAllTreaPools, type TreaPoolState } from "../lib/trea-perps";

type ExploreTab = "all" | "programs" | "oracles" | "markets" | "vaults";

interface ProgramStatusRow {
  label: string;
  role: string;
  programId: string;
  executable: boolean;
  solBalance: number;
}

interface OnChainOracleFeedRow {
  pda: string;
  feedIdHex: string;
  priceUsd: number;
  publishTime: number;
  source: "Pyth" | "CoinGecko";
  asset: CoinGeckoMarketAsset | null;
}

interface ExploreMarketRow {
  marketPda: string;
  title: string;
  rule: MarketRuleInfo;
  status: "Live" | "In Review" | "Resolved";
  winningYes: boolean | null;
}

function explorerAddress(addr: string): string {
  return `https://explorer.solana.com/address/${addr}?cluster=devnet`;
}

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function formatAge(unixSec: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function formatRuleKind(kind: MarketRuleInfo["ruleKind"]): string {
  if (kind === 3) return "TreaOracle (CoinGecko)";
  if (kind === 2) return "Event (zkTLS)";
  if (kind === 1) return "Velocity Oracle";
  return "Pyth Oracle";
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function ExploreView() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<ExploreTab>("all");
  const [search, setSearch] = useState("");
  const connection = useMemo(() => new Connection(SOLANA_RPC_URL, "confirmed"), []);
  const pmClient = usePmAmmClient(connection, null);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["trea-onchain-explore", SOLANA_RPC_URL],
    refetchInterval: 30_000,
    queryFn: async () => {
      const programSpecs = [
        { label: "trea_oracle", role: "CoinGecko Pull Oracle & OutcomeFeed", programId: TREA_ORACLE_PROGRAM_ID },
        { label: "trea_pools", role: "tUSDC Faucet, PerpBackstop & Strategy Vaults", programId: TREA_POOLS_PROGRAM_ID },
        { label: "trea_perps", role: "Hybrid CLOB + Pool-Backstopped Perps", programId: TREA_PERPS_PROGRAM_ID },
        { label: "trea_hedge", role: "MarketRule, Resolver & HedgePolicy", programId: PERP_PM_RESOLVER_PROGRAM_ID },
        { label: "pm_amm", role: "Binary Prediction Market AMM", programId: PM_AMM_PROGRAM_ID },
      ];

      const [
        programInfos,
        oracleAccounts,
        rulesMap,
        pmMarkets,
        vaults,
        treaPools,
        policies,
        catalog,
        chainNow,
      ] = await Promise.all([
        connection
          .getMultipleAccountsInfo(
            programSpecs.map((p) => new PublicKey(p.programId)),
            "confirmed"
          )
          .catch(() => programSpecs.map(() => null)),
        connection
          .getProgramAccounts(new PublicKey(TREA_ORACLE_PROGRAM_ID), { commitment: "confirmed" })
          .catch(() => []),
        fetchMarketRulesMap(connection).catch(() => new Map<string, MarketRuleInfo>()),
        fetchTreaPmAmmMarkets(connection, pmClient).catch(() => []),
        fetchAllLpVaults(connection).catch(() => [] as LpVaultState[]),
        fetchAllTreaPools(connection).catch(() => [] as TreaPoolState[]),
        fetchAllHedgePolicies(connection).catch(() => [] as HedgePolicyInfo[]),
        fetchCoinGeckoCatalog().catch(() => [] as CoinGeckoMarketAsset[]),
        fetchOnChainClockSeconds(connection),
      ]);

      const programs: ProgramStatusRow[] = programSpecs.map((spec, idx) => {
        const info = programInfos[idx];
        return {
          ...spec,
          executable: Boolean(info?.executable),
          solBalance: info ? info.lamports / LAMPORTS_PER_SOL : 0,
        };
      });

      const feedHexToAsset = new Map<string, CoinGeckoMarketAsset>();
      await Promise.all(
        catalog.map(async (item) => {
          const hex = await sha256Hex(item.id);
          feedHexToAsset.set(hex, item);
        })
      );

      const oracleFeeds: OnChainOracleFeedRow[] = [];
      for (const acc of oracleAccounts) {
        const decoded = decodePriceFeedAccount(acc.account.data);
        if (!decoded) continue;
        oracleFeeds.push({
          pda: acc.pubkey.toBase58(),
          feedIdHex: decoded.feedIdHex,
          priceUsd: decoded.priceUsd,
          publishTime: decoded.publishTime,
          source: decoded.source,
          asset: feedHexToAsset.get(decoded.feedIdHex) ?? null,
        });
      }
      oracleFeeds.sort((a, b) => b.publishTime - a.publishTime);

      const pmMap = new Map(pmMarkets.map((m) => [m.publicKey.toBase58(), m.account]));
      const markets: ExploreMarketRow[] = [];
      for (const [marketPda, rule] of rulesMap.entries()) {
        const mAcc = pmMap.get(marketPda);
        const title = mAcc
          ? decodeMarketName(mAcc.name as any, shortAddr(marketPda))
          : `Market ${shortAddr(marketPda)}`;
        let status: ExploreMarketRow["status"] = "Live";
        if (rule.resolved || mAcc?.resolved) {
          status = "Resolved";
        } else if (chainNow >= rule.expiry || (mAcc && !isMarketTradeable(mAcc, chainNow))) {
          status = "In Review";
        }
        markets.push({
          marketPda,
          title,
          rule,
          status,
          winningYes: rule.resolved ? Boolean(rule.winningYes) : null,
        });
      }
      markets.sort((a, b) => b.rule.expiry - a.rule.expiry);

      return { programs, oracleFeeds, markets, vaults, treaPools, policies };
    },
  });

  const q = search.trim().toLowerCase();
  const programs = data?.programs ?? [];
  const oracleFeeds = useMemo(
    () =>
      (data?.oracleFeeds ?? []).filter(
        (f) =>
          !q ||
          f.pda.toLowerCase().includes(q) ||
          f.feedIdHex.toLowerCase().includes(q) ||
          f.asset?.symbol.toLowerCase().includes(q) ||
          f.asset?.name.toLowerCase().includes(q) ||
          f.asset?.id.toLowerCase().includes(q)
      ),
    [data?.oracleFeeds, q]
  );
  const markets = useMemo(
    () =>
      (data?.markets ?? []).filter(
        (m) =>
          !q ||
          m.title.toLowerCase().includes(q) ||
          m.marketPda.toLowerCase().includes(q) ||
          m.rule.rulePda.toLowerCase().includes(q)
      ),
    [data?.markets, q]
  );
  const vaults = useMemo(
    () =>
      (data?.vaults ?? []).filter(
        (v) =>
          !q ||
          v.name.toLowerCase().includes(q) ||
          v.publicKey.toBase58().toLowerCase().includes(q)
      ),
    [data?.vaults, q]
  );
  const policies = useMemo(
    () =>
      (data?.policies ?? []).filter(
        (p) =>
          !q ||
          p.pubkey.toLowerCase().includes(q) ||
          p.pmMarket.toLowerCase().includes(q) ||
          p.user.toLowerCase().includes(q)
      ),
    [data?.policies, q]
  );

  return (
    <PageContainer className="py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink tracking-tight">Trea On-Chain Explorer</h1>
          <p className="text-xs text-muted mt-0.5">
            Live Devnet audit view for all Trea programs, TreaOracle PDAs, MarketRules, LP Vaults, and HedgePolicies.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void refetch()} disabled={isFetching}>
          {isFetching ? "Refreshing..." : "Refresh"}
        </Button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {isLoading && !data ? (
          <>
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
            <StatCardSkeleton />
          </>
        ) : (
          <>
            <Card className="p-4">
              <div className="text-[11px] text-muted uppercase tracking-wider">Programs</div>
              <div className="mt-1 font-mono text-xl font-semibold text-mint tabular-nums">
                {programs.filter((p) => p.executable).length} / {programs.length || 4}
              </div>
              <div className="text-[11px] text-muted mt-0.5">Executable on Devnet</div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] text-muted uppercase tracking-wider">Oracle PDAs</div>
              <div className="mt-1 font-mono text-xl font-semibold text-ink tabular-nums">
                {data?.oracleFeeds.length ?? 0}
              </div>
              <div className="text-[11px] text-muted mt-0.5">Pulled PriceFeed accounts</div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] text-muted uppercase tracking-wider">MarketRules</div>
              <div className="mt-1 font-mono text-xl font-semibold text-ink tabular-nums">
                {data?.markets.length ?? 0}
              </div>
              <div className="text-[11px] text-muted mt-0.5">
                {data?.markets.filter((m) => m.status === "Resolved").length ?? 0} resolved
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] text-muted uppercase tracking-wider">Vaults &amp; Policies</div>
              <div className="mt-1 font-mono text-xl font-semibold text-ink tabular-nums">
                {(data?.vaults.length ?? 0) + (data?.policies.length ?? 0)}
              </div>
              <div className="text-[11px] text-muted mt-0.5">
                {data?.vaults.length ?? 0} vaults · {data?.policies.length ?? 0} policies
              </div>
            </Card>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: "all", label: "All" },
              { key: "programs", label: `Programs (${programs.length})` },
              { key: "oracles", label: `Oracle PDAs (${oracleFeeds.length})` },
              { key: "markets", label: `Markets & Rules (${markets.length})` },
              { key: "vaults", label: `Vaults & Policies (${vaults.length + policies.length})` },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                tab === item.key
                  ? "border-mint/50 bg-mint/10 text-mint"
                  : "border-border bg-surface text-muted hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search PDA, ticker, market..."
          className="h-8 w-full rounded-lg border border-border bg-card px-3 text-xs text-ink placeholder:text-muted focus:border-mint/60 focus:outline-none sm:w-64"
        />
      </div>

      {(tab === "all" || tab === "programs") && (
        <Card className="overflow-hidden">
          <div className="border-b border-border bg-surface/50 px-4 py-2.5 text-xs font-semibold text-ink">
            Deployed Trea Programs
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-4 py-2.5">Program</th>
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Program ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {programs.map((p) => (
                  <tr key={p.programId} className="hover:bg-surface/40">
                    <td className="px-4 py-2.5 font-mono font-semibold text-ink">{p.label}</td>
                    <td className="px-4 py-2.5 text-muted">{p.role}</td>
                    <td className="px-4 py-2.5">
                      <Badge variant={p.executable ? "mint" : "rose"}>
                        {p.executable ? "Executable" : "Missing"}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <a
                        href={explorerAddress(p.programId)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                      >
                        <span>{shortAddr(p.programId)}</span>
                        <ExternalLinkIcon size={11} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {(tab === "all" || tab === "oracles") && (
        <Card className="overflow-hidden">
          <div className="border-b border-border bg-surface/50 px-4 py-2.5 text-xs font-semibold text-ink">
            TreaOracle Pulled PriceFeed PDAs ({oracleFeeds.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-4 py-2.5">Asset / Feed</th>
                  <th className="px-4 py-2.5">Source</th>
                  <th className="px-4 py-2.5 text-right">On-Chain Price</th>
                  <th className="px-4 py-2.5 text-right">Updated</th>
                  <th className="px-4 py-2.5 text-right">PDA</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {isLoading && oracleFeeds.length === 0 ? (
                  <TableRowSkeleton cols={5} rows={6} />
                ) : oracleFeeds.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-muted">
                      No PriceFeed PDAs found.
                    </td>
                  </tr>
                ) : (
                  oracleFeeds.map((f) => (
                    <tr key={f.pda} className="hover:bg-surface/40">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          {f.asset?.image && (
                            <img
                              src={f.asset.image}
                              alt={f.asset.symbol}
                              className="h-5 w-5 rounded-full border border-border object-cover"
                            />
                          )}
                          <div>
                            <div className="font-semibold text-ink">
                              {f.asset ? `${f.asset.symbol} · ${f.asset.name}` : `Feed ${f.feedIdHex.slice(0, 10)}...`}
                            </div>
                            <div className="font-mono text-[10.5px] text-muted">
                              {f.asset?.id ?? f.feedIdHex.slice(0, 24)}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant={f.source === "CoinGecko" ? "mint" : "amber"}>{f.source}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink">
                        ${f.priceUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                      </td>
                      <td className="px-4 py-2.5 text-right text-muted">{formatAge(f.publishTime)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <a
                          href={explorerAddress(f.pda)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                        >
                          <span>{shortAddr(f.pda)}</span>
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
      )}

      {(tab === "all" || tab === "markets") && (
        <Card className="overflow-hidden">
          <div className="border-b border-border bg-surface/50 px-4 py-2.5 text-xs font-semibold text-ink">
            MarketRules &amp; pm-AMM Outcomes ({markets.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-4 py-2.5">Market</th>
                  <th className="px-4 py-2.5">Oracle Rule</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Market PDA</th>
                  <th className="px-4 py-2.5 text-right">Rule PDA</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {markets.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-muted">
                      No Trea MarketRules found.
                    </td>
                  </tr>
                ) : (
                  markets.map((m) => (
                    <tr key={m.marketPda} className="hover:bg-surface/40">
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => navigate(`/outcomes/${m.marketPda}`)}
                          className="text-left font-semibold text-ink hover:text-mint"
                        >
                          {m.title}
                        </button>
                        <div className="text-[10.5px] text-muted">
                          Expiry: {new Date(m.rule.expiry * 1000).toLocaleString()}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-muted">{formatRuleKind(m.rule.ruleKind)}</td>
                      <td className="px-4 py-2.5">
                        {m.status === "Resolved" ? (
                          <Badge variant="mint">
                            Resolved ({m.winningYes ? "YES" : "NO"})
                          </Badge>
                        ) : m.status === "In Review" ? (
                          <Badge variant="amber">In Review</Badge>
                        ) : (
                          <Badge variant="neutral">Live</Badge>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <a
                          href={explorerAddress(m.marketPda)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                        >
                          <span>{shortAddr(m.marketPda)}</span>
                          <ExternalLinkIcon size={11} />
                        </a>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <a
                          href={explorerAddress(m.rule.rulePda)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-muted hover:text-ink"
                        >
                          <span>{shortAddr(m.rule.rulePda)}</span>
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
      )}

      {(tab === "all" || tab === "vaults") && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="overflow-hidden">
            <div className="border-b border-border bg-surface/50 px-4 py-2.5 text-xs font-semibold text-ink">
              TreaPools &amp; LP Vaults ({(data?.treaPools?.length ?? 0) + vaults.length})
            </div>
            <div className="divide-y divide-border text-xs">
              {(data?.treaPools ?? []).map((tp) => (
                <div key={tp.publicKey.toBase58()} className="flex items-center justify-between px-4 py-3">
                  <div>
                    <div className="font-semibold text-ink">
                      TreaPool #{tp.poolId} ({tp.poolKind === 0 ? "PerpBackstop" : tp.poolKind === 1 ? "OutcomeLP" : "StrategyVault"})
                    </div>
                    <div className="text-[11px] text-muted">
                      TVL ${tp.totalUsdc.toLocaleString("en-US", { minimumFractionDigits: 2 })} · Available ${tp.availableUsdc.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                    </div>
                  </div>
                  <a
                    href={explorerAddress(tp.publicKey.toBase58())}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                  >
                    <span>{shortAddr(tp.publicKey.toBase58())}</span>
                    <ExternalLinkIcon size={11} />
                  </a>
                </div>
              ))}
              {vaults.length === 0 && (data?.treaPools?.length ?? 0) === 0 ? (
                <div className="px-4 py-6 text-center text-muted">No LP Vaults on-chain.</div>
              ) : (
                vaults.map((v) => (
                  <div key={v.publicKey.toBase58()} className="flex items-center justify-between px-4 py-3">
                    <div>
                      <button
                        type="button"
                        onClick={() => navigate(`/vaults/${v.vaultId}`)}
                        className="font-semibold text-ink hover:text-mint"
                      >
                        {v.name} (#{v.vaultId})
                      </button>
                      <div className="text-[11px] text-muted">
                        TVL ${(Number(v.totalAssetsRaw) / 1e6).toFixed(2)} · Share ${v.sharePrice.toFixed(4)}
                      </div>
                    </div>
                    <a
                      href={explorerAddress(v.publicKey.toBase58())}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                    >
                      <span>{shortAddr(v.publicKey.toBase58())}</span>
                      <ExternalLinkIcon size={11} />
                    </a>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="border-b border-border bg-surface/50 px-4 py-2.5 text-xs font-semibold text-ink">
              Hedge Policies ({policies.length})
            </div>
            <div className="divide-y divide-border text-xs">
              {policies.length === 0 ? (
                <div className="px-4 py-6 text-center text-muted">No HedgePolicy PDAs on-chain.</div>
              ) : (
                policies.map((p) => (
                  <div key={p.pubkey} className="flex items-center justify-between px-4 py-3">
                    <div>
                      <div className="font-semibold text-ink">
                        {p.isLong ? "LONG" : "SHORT"} Market #{p.perpMarketIndex} · Hedge {p.hedgeIsYes ? "YES" : "NO"}
                      </div>
                      <div className="text-[11px] text-muted">
                        Entry ${p.entryPriceUsd.toFixed(2)} · Liq ${p.liquidationPriceUsd.toFixed(2)} · Stake ${p.hedgeStakeUsdc.toFixed(2)}
                      </div>
                    </div>
                    <a
                      href={explorerAddress(p.pubkey)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-mint hover:underline"
                    >
                      <span>{shortAddr(p.pubkey)}</span>
                      <ExternalLinkIcon size={11} />
                    </a>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}
    </PageContainer>
  );
}

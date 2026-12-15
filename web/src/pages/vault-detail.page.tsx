import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Connection, PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { PM_AMM_COLLATERAL_MINT, SOLANA_RPC_URL } from "../config";
import { useTradingSessionGate } from "../hooks/useTradingSessionGate";
import { usePmAmmClient, usePmAmmMarketsQuery } from "../hooks/queries/usePmAmmQueries";
import { decodeMarketName } from "../lib/predictive";
import { confirmSignature } from "../lib/confirmTx";
import { parseSolanaTxError } from "../lib/solanaErrors";
import { getTradingKeypair, touchTradingSession } from "../lib/tradingAccount";
import {
  buildAllocateToPmAmmTx,
  buildDepositPoolTx,
  buildWithdrawPoolTx,
  computeTreaPoolSharePrice,
  fetchAllTreaPools,
  fetchPerpMarketsByPool,
  fetchPoolAllocations,
  fetchPoolDepositor,
  type PerpMarketState,
  type PoolDepositorState,
  type PoolMarketAllocationState,
  type TreaPoolState,
} from "../lib/trea-perps";
import { inferBadgeSymbol } from "../lib/outcomeCategories";
import {
  fetchPoolFundingHistory,
  fetchPoolTradeHistory,
  type PerpFundingHistoryRow,
  type PerpTradeHistoryRow,
} from "../lib/indexerSupabase";
import { TokenBadge } from "../components/ui/Icons";
import { useAppStore } from "../store/useAppStore";
import { useToastStore } from "../store/useToastStore";
import { PageContainer } from "../components/layout/PageContainer";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Select,
  Tabs,
} from "../components/ui";
import { CheckIcon, CopyIcon } from "../components/ui/Icons";

interface VaultDetailViewProps {
  vaultId: number;
  onBack: () => void;
}

function poolDisplayName(pool: TreaPoolState): string {
  if (pool.poolId === 0 || pool.poolKind === 0) return `Trea Perp Backstop (Pool #${pool.poolId})`;
  if (pool.poolKind === 1) return `Trea Outcome LP (Pool #${pool.poolId})`;
  return `Strategy Vault #${pool.poolId}`;
}

function poolDescription(pool: TreaPoolState): string {
  if (pool.poolKind === 0) {
    return "Protocol-owned backstop pool providing counterparty liquidity for trea_perps markets, absorbing trader PnL, and accruing trading & liquidation fees.";
  }
  if (pool.poolKind === 1) {
    return "Outcome LP pool providing tUSDC liquidity to pm-AMM prediction markets via CPI allocation and earning swap fees on market volume.";
  }
  return "User-operated strategy vault allocating tUSDC liquidity across trea_perps and pm-AMM markets.";
}

function VaultChart({ mode, pool }: { mode: "value" | "pnl"; pool: TreaPoolState }) {
  const baseVal = mode === "value" ? Math.max(1, pool.totalUsdc) : pool.realizedPnl;
  const pts = useMemo(() => {
    const coords: string[] = [];
    const w = 520;
    const h = 150;
    for (let i = 0; i <= 16; i++) {
      const x = (i / 16) * w;
      const ratio = i / 16;
      const step = Math.floor(ratio * 6) / 6;
      const y =
        mode === "value"
          ? h - 20 - step * (h - 50)
          : baseVal >= 0
          ? h - 24 - step * (h - 60)
          : 24 + step * (h - 60);
      coords.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return coords;
  }, [mode, baseVal]);

  const poly = pts.join(" ");
  const area = `0,150 ${poly} 520,150`;
  const stroke = mode === "pnl" && baseVal < 0 ? "#F43F5E" : "#10B981";

  return (
    <div className="relative h-44 w-full pt-2">
      <svg viewBox="0 0 520 150" preserveAspectRatio="none" className="h-full w-full">
        <defs>
          <linearGradient id={`vault-grad-${mode}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <polygon points={area} fill={`url(#vault-grad-${mode})`} />
        <polyline fill="none" stroke={stroke} strokeWidth="2" points={poly} />
      </svg>
    </div>
  );
}

export function VaultDetailView({ vaultId, onBack }: VaultDetailViewProps) {
  const navigate = useNavigate();
  const wallet = useWallet();
  const showToast = useToastStore((s) => s.showToast);
  const sessionVersion = useAppStore((s) => s.sessionVersion);
  const agentWallet = useAppStore((s) => s.agentWallet);
  const ownerAddress = wallet.publicKey?.toBase58() || agentWallet?.ownerAddress || "";
  const connection = useMemo(() => new Connection(SOLANA_RPC_URL, "confirmed"), []);
  const tradingKeypair = useMemo(
    () => (void sessionVersion, getTradingKeypair(ownerAddress)),
    [ownerAddress, sessionVersion]
  );
  const pmClient = usePmAmmClient(connection, tradingKeypair);
  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();
  const { data: allMarkets = [] } = usePmAmmMarketsQuery(pmClient, { refetchInterval: 30_000 });

  const [pool, setPool] = useState<TreaPoolState | null>(null);
  const [depositor, setDepositor] = useState<PoolDepositorState | null>(null);
  const [allocations, setAllocations] = useState<PoolMarketAllocationState[]>([]);
  const [perpMarkets, setPerpMarkets] = useState<PerpMarketState[]>([]);
  const [tradeHistory, setTradeHistory] = useState<PerpTradeHistoryRow[]>([]);
  const [fundingHistory, setFundingHistory] = useState<PerpFundingHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const [leftTab, setLeftTab] = useState<"about" | "perf" | "yours">("about");
  const [chartTab, setChartTab] = useState<"value" | "pnl">("value");
  const [bottomTab, setBottomTab] = useState<
    "balances" | "allocations" | "tradeHistory" | "fundingHistory" | "activity"
  >("balances");

  const [modalKind, setModalKind] = useState<"deposit" | "withdraw" | "allocate" | null>(null);
  const [amountInput, setAmountInput] = useState("100");
  const [allocMarket, setAllocMarket] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const marketNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of allMarkets) {
      const addr = m.publicKey.toBase58();
      map.set(addr, decodeMarketName(m.account.name as any, addr.slice(0, 8)));
    }
    return map;
  }, [allMarkets]);

  const loadPool = async () => {
    setLoading(true);
    try {
      const all = await fetchAllTreaPools(connection);
      const found = all.find((p) => p.poolId === vaultId) ?? null;
      setPool(found);
      if (found) {
        const poolAddr = found.publicKey.toBase58();
        const [dep, allocs, perps, trades, fundings] = await Promise.all([
          tradingKeypair
            ? fetchPoolDepositor(connection, found.publicKey, tradingKeypair.publicKey).catch(() => null)
            : Promise.resolve(null),
          fetchPoolAllocations(connection, found.publicKey).catch(() => []),
          found.poolKind === 0
            ? fetchPerpMarketsByPool(connection, found.publicKey).catch(() => [])
            : Promise.resolve([]),
          fetchPoolTradeHistory(poolAddr).catch(() => []),
          fetchPoolFundingHistory(poolAddr).catch(() => []),
        ]);
        setDepositor(dep);
        setAllocations(allocs);
        setPerpMarkets(perps);
        setTradeHistory(trades);
        setFundingHistory(fundings);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPool();
  }, [connection, vaultId, tradingKeypair?.publicKey.toBase58()]);

  const ensureSigner = () => {
    if (!tradingKeypair) {
      if (gateState === "disconnected") openConnectWallet();
      else openEstablishModal();
      throw new Error("Establish Trading Account first.");
    }
    touchTradingSession(ownerAddress);
    return tradingKeypair;
  };

  const handleCopyAddress = () => {
    if (!pool) return;
    navigator.clipboard?.writeText(pool.publicKey.toBase58());
    setCopiedAddr(true);
    setTimeout(() => setCopiedAddr(false), 1500);
  };

  const handleDeposit = async () => {
    if (!pool) return;
    setSubmitting(true);
    try {
      const kp = ensureSigner();
      const amt = Number(amountInput);
      if (!Number.isFinite(amt) || amt <= 0) throw new Error("Enter a valid tUSDC amount.");
      const tx = await buildDepositPoolTx({
        connection,
        owner: kp.publicKey,
        poolId: pool.poolId,
        collateralMint: pool.collateralMint,
        amountUsdc: amt,
      });
      tx.sign(kp);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      showToast({ variant: "success", title: "Deposit Confirmed", message: `Deposited ${amt} tUSDC` });
      setModalKind(null);
      await loadPool();
    } catch (err) {
      showToast({ variant: "error", title: "Deposit Failed", message: parseSolanaTxError(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleWithdraw = async () => {
    if (!pool || !depositor) return;
    setSubmitting(true);
    try {
      const kp = ensureSigner();
      const sharePx = computeTreaPoolSharePrice(pool);
      const maxUsd = (Number(depositor.shares) / 1e6) * sharePx;
      const reqUsd = Number(amountInput);
      if (!Number.isFinite(reqUsd) || reqUsd <= 0) throw new Error("Enter a valid withdrawal amount.");
      const ratio = Math.min(1, reqUsd / Math.max(0.000001, maxUsd));
      const sharesToBurn = ratio >= 0.999 ? depositor.shares : BigInt(Math.floor(Number(depositor.shares) * ratio));
      const tx = await buildWithdrawPoolTx({
        connection,
        owner: kp.publicKey,
        poolId: pool.poolId,
        collateralMint: pool.collateralMint,
        shares: sharesToBurn,
      });
      tx.sign(kp);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      showToast({ variant: "success", title: "Withdrawal Confirmed", message: "tUSDC returned to Trading Account" });
      setModalKind(null);
      await loadPool();
    } catch (err) {
      showToast({ variant: "error", title: "Withdraw Failed", message: parseSolanaTxError(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleAllocate = async () => {
    if (!pool) return;
    setSubmitting(true);
    try {
      const kp = ensureSigner();
      const mkt = allocMarket || allMarkets[0]?.publicKey.toBase58() || "";
      if (!mkt) throw new Error("Select a pm-AMM market.");
      const amt = Number(amountInput);
      if (!Number.isFinite(amt) || amt <= 0) throw new Error("Enter a valid tUSDC amount.");
      const tx = await buildAllocateToPmAmmTx({
        connection,
        operator: kp.publicKey,
        poolId: pool.poolId,
        collateralMint: new PublicKey(PM_AMM_COLLATERAL_MINT),
        pmMarket: new PublicKey(mkt),
        amountUsdc: amt,
      });
      tx.sign(kp);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      showToast({ variant: "success", title: "Allocated to pm-AMM", message: `${amt} tUSDC injected into market` });
      setModalKind(null);
      await loadPool();
    } catch (err) {
      showToast({ variant: "error", title: "Allocation Failed", message: parseSolanaTxError(err) });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !pool) {
    return (
      <PageContainer className="py-10">
        <div className="text-center text-xs text-muted">Loading Vault #{vaultId}...</div>
      </PageContainer>
    );
  }

  if (!pool) {
    return (
      <PageContainer className="py-10">
        <EmptyState
          title={`Vault #${vaultId} Not Found`}
          description="This TreaPool has not been initialized on Devnet."
          action={
            <Button variant="primary" size="sm" onClick={onBack}>
              Back to Vaults
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const sharePrice = computeTreaPoolSharePrice(pool);
  const yourShares = depositor?.shares ?? 0n;
  const yourDepositUsd = (Number(yourShares) / 1e6) * sharePrice;
  const aprPct = pool.totalUsdc > 0 ? (pool.realizedPnl / Math.max(1, pool.totalUsdc)) * 100 : 0;
  const isOperator = Boolean(tradingKeypair) && pool.operator.equals(tradingKeypair!.publicKey);
  const pdaStr = pool.publicKey.toBase58();

  return (
    <PageContainer className="space-y-4 py-6">
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <button type="button" onClick={onBack} className="hover:text-ink transition-colors">
          Vaults
        </button>
        <span>&gt;</span>
        <span className="text-ink">{poolDisplayName(pool)}</span>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">{poolDisplayName(pool)}</h1>
          <button
            type="button"
            onClick={handleCopyAddress}
            className="mt-1 inline-flex items-center gap-1.5 font-mono text-xs text-muted hover:text-ink"
          >
            <span>
              {pdaStr.slice(0, 6)}...{pdaStr.slice(-4)}
            </span>
            {copiedAddr ? <span className="text-mint"><CheckIcon size={13} /></span> : <CopyIcon size={13} />}
          </button>
        </div>

        <div className="flex items-center gap-2">
          {isOperator && pool.poolKind !== 0 && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setAmountInput("50");
                setModalKind("allocate");
              }}
            >
              Allocate
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={yourShares <= 0n}
            onClick={() => {
              setAmountInput(yourDepositUsd > 0 ? yourDepositUsd.toFixed(2) : "0");
              setModalKind("withdraw");
            }}
          >
            Withdraw
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setAmountInput("100");
              setModalKind("deposit");
            }}
          >
            Deposit
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-muted">TVL</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
            ${pool.totalUsdc.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </Card>
        <Card className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-muted">Share Price</div>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-mono text-xl font-semibold tabular-nums text-ink">
              ${sharePrice.toFixed(4)}
            </span>
            <Badge variant={aprPct >= 0 ? "mint" : "rose"}>
              {aprPct >= 0 ? "+" : ""}
              {aprPct.toFixed(1)}% APR
            </Badge>
          </div>
        </Card>
        <Card className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-muted">Your Deposits</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
            {yourDepositUsd > 0 ? `$${yourDepositUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "-"}
          </div>
        </Card>
        <Card className="px-4 py-3.5">
          <div className="text-[11px] font-medium text-muted">All-time Earned</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              pool.realizedPnl >= 0 ? "text-mint" : "text-rose"
            }`}
          >
            {pool.realizedPnl !== 0
              ? `${pool.realizedPnl >= 0 ? "+" : ""}$${pool.realizedPnl.toFixed(2)}`
              : "-"}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="p-4 lg:col-span-5">
          <Tabs
            variant="underline"
            value={leftTab}
            onChange={(v) => setLeftTab(v as typeof leftTab)}
            items={[
              { value: "about", label: "About" },
              { value: "perf", label: "Vault Performance" },
              { value: "yours", label: "Your Performance" },
            ]}
          />
          {leftTab === "about" && (
            <div className="mt-4 space-y-3 text-xs">
              <p className="leading-relaxed text-muted">{poolDescription(pool)}</p>
              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="flex justify-between">
                  <span className="text-muted">Operator</span>
                  <span className="font-mono text-ink">
                    {pool.operator.toBase58().slice(0, 6)}...{pool.operator.toBase58().slice(-4)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Operator Fee</span>
                  <span className="font-mono text-ink">{(pool.operatorFeeBps / 100).toFixed(2)}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Available Liquidity</span>
                  <span className="font-mono text-mint">${pool.availableUsdc.toLocaleString("en-US", { maximumFractionDigits: 2 })} tUSDC</span>
                </div>
              </div>
            </div>
          )}
          {leftTab === "perf" && (
            <div className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted">Total TVL</span>
                <span className="font-mono text-ink">${pool.totalUsdc.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Reserved Margin / LP</span>
                <span className="font-mono text-ink">${pool.reservedUsdc.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Realized PnL</span>
                <span className={`font-mono ${pool.realizedPnl >= 0 ? "text-mint" : "text-rose"}`}>
                  ${pool.realizedPnl.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Accrued Operator Fees</span>
                <span className="font-mono text-ink">${pool.accruedOperatorFees.toFixed(4)}</span>
              </div>
            </div>
          )}
          {leftTab === "yours" && (
            <div className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted">Current Equity</span>
                <span className="font-mono text-ink">${yourDepositUsd.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Principal Deposited</span>
                <span className="font-mono text-ink">${(depositor?.depositedUsdc ?? 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Your Shares</span>
                <span className="font-mono text-ink">{(Number(yourShares) / 1e6).toFixed(4)}</span>
              </div>
            </div>
          )}
        </Card>

        <Card className="p-4 lg:col-span-7">
          <div className="flex items-center justify-between">
            <Tabs
              variant="underline"
              value={chartTab}
              onChange={(v) => setChartTab(v as typeof chartTab)}
              items={[
                { value: "value", label: "Account Value" },
                { value: "pnl", label: "PNL" },
              ]}
            />
            <span className="text-[11px] font-medium text-muted">30D</span>
          </div>
          <VaultChart mode={chartTab} pool={pool} />
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="border-b border-border px-4 pt-2">
          <Tabs
            variant="underline"
            value={bottomTab}
            onChange={(v) => setBottomTab(v as typeof bottomTab)}
            items={[
              { value: "balances", label: "Balances (1)" },
              {
                value: "allocations",
                label:
                  pool.poolKind === 0
                    ? `Backed Tickers (${perpMarkets.length})`
                    : `Allocations (${allocations.length})`,
              },
              { value: "tradeHistory", label: `Trade History (${tradeHistory.length})` },
              { value: "fundingHistory", label: `Funding History (${fundingHistory.length})` },
              { value: "activity", label: "Deposits & Withdrawals" },
            ]}
          />
        </div>

        {bottomTab === "balances" && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] font-medium text-muted">
                  <th className="px-4 py-2.5">Asset</th>
                  <th className="px-4 py-2.5 text-right">Total</th>
                  <th className="px-4 py-2.5 text-right">Available</th>
                  <th className="px-4 py-2.5 text-right">Reserved</th>
                </tr>
              </thead>
              <tbody>
                <tr className="font-mono tabular-nums">
                  <td className="px-4 py-3 font-sans font-medium text-ink">tUSDC</td>
                  <td className="px-4 py-3 text-right text-ink">${pool.totalUsdc.toFixed(2)}</td>
                  <td className="px-4 py-3 text-right text-mint">${pool.availableUsdc.toFixed(2)}</td>
                  <td className="px-4 py-3 text-right text-muted">${pool.reservedUsdc.toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {bottomTab === "allocations" && (
          <div className="overflow-x-auto">
            {pool.poolKind === 0 ? (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] font-medium text-muted">
                    <th className="px-4 py-2.5">Perp Ticker</th>
                    <th className="px-4 py-2.5 text-right">OI Long</th>
                    <th className="px-4 py-2.5 text-right">OI Short</th>
                    <th className="px-4 py-2.5 text-right">Total OI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {perpMarkets.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-muted">
                        No PerpMarkets backed by this vault yet.
                      </td>
                    </tr>
                  ) : (
                    perpMarkets.map((m) => {
                      const sym = m.symbol || m.cgFeedIdHex.slice(0, 6).toUpperCase();
                      return (
                        <tr
                          key={m.publicKey.toBase58()}
                          onClick={() => navigate(`/trade?asset=${encodeURIComponent(sym)}`)}
                          className="cursor-pointer hover:bg-surface/40"
                        >
                          <td className="px-4 py-3 font-medium text-ink">
                            <div className="flex items-center gap-2">
                              <span className="inline-flex h-5 w-5 overflow-hidden rounded-full">
                                <TokenBadge symbol={sym.toLowerCase()} />
                              </span>
                              <span>{sym}-PERP</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-mint">
                            ${m.oiLongUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-red">
                            ${m.oiShortUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                            ${(m.oiLongUsd + m.oiShortUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] font-medium text-muted">
                    <th className="px-4 py-2.5">pm-AMM Market</th>
                    <th className="px-4 py-2.5">Allocation PDA</th>
                    <th className="px-4 py-2.5 text-right">Allocated tUSDC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {allocations.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="px-4 py-6 text-center text-muted">
                        No active pm-AMM allocations for this vault.
                      </td>
                    </tr>
                  ) : (
                    allocations.map((a) => {
                      const mktStr = a.market.toBase58();
                      const title = marketNameMap.get(mktStr) || `${mktStr.slice(0, 6)}...${mktStr.slice(-4)}`;
                      return (
                        <tr
                          key={a.publicKey.toBase58()}
                          onClick={() => navigate(`/outcomes/${mktStr}`)}
                          className="cursor-pointer hover:bg-surface/40"
                        >
                          <td className="px-4 py-3 font-medium text-ink">
                            <div className="flex items-center gap-2">
                              <span className="inline-flex h-5 w-5 overflow-hidden rounded-full">
                                <TokenBadge symbol={inferBadgeSymbol(title)} />
                              </span>
                              <span>{title}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-muted">
                            {a.publicKey.toBase58().slice(0, 8)}...
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                            ${a.allocatedUsdc.toFixed(2)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}

        {bottomTab === "tradeHistory" && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] font-medium text-muted">
                  <th className="px-4 py-2.5">Time</th>
                  <th className="px-4 py-2.5">Market</th>
                  <th className="px-4 py-2.5">Direction</th>
                  <th className="px-4 py-2.5 text-right">Price</th>
                  <th className="px-4 py-2.5 text-right">Size</th>
                  <th className="px-4 py-2.5 text-right">Fee</th>
                  <th className="px-4 py-2.5 text-right">Closed PNL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {tradeHistory.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-muted">
                      No indexed trades recorded for this vault yet.
                    </td>
                  </tr>
                ) : (
                  tradeHistory.map((t) => {
                    const isLongDir = t.direction.includes("Long");
                    const pnlNum = Number(t.closed_pnl_usd || 0);
                    return (
                      <tr key={t.id} className="hover:bg-surface/40">
                        <td className="px-4 py-3 font-mono text-muted">
                          {new Date(t.block_time).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 font-medium text-ink">{t.symbol}</td>
                        <td className={`px-4 py-3 font-medium ${isLongDir ? "text-mint" : "text-red"}`}>
                          {t.direction}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          ${Number(t.price_usd).toLocaleString("en-US", { maximumFractionDigits: 4 })}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          ${Number(t.size_usd).toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                          ${Number(t.fee_usd).toFixed(2)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono tabular-nums ${
                            pnlNum >= 0 ? "text-mint" : "text-red"
                          }`}
                        >
                          {pnlNum >= 0 ? "+" : ""}${pnlNum.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {bottomTab === "fundingHistory" && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] font-medium text-muted">
                  <th className="px-4 py-2.5">Time</th>
                  <th className="px-4 py-2.5">Market</th>
                  <th className="px-4 py-2.5">Side</th>
                  <th className="px-4 py-2.5 text-right">Size</th>
                  <th className="px-4 py-2.5 text-right">Payment</th>
                  <th className="px-4 py-2.5 text-right">Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {fundingHistory.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-muted">
                      No indexed funding payments recorded for this vault yet.
                    </td>
                  </tr>
                ) : (
                  fundingHistory.map((f) => {
                    const payNum = Number(f.payment_usd || 0);
                    return (
                      <tr key={f.id} className="hover:bg-surface/40">
                        <td className="px-4 py-3 font-mono text-muted">
                          {new Date(f.block_time).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 font-medium text-ink">{f.symbol}</td>
                        <td className={`px-4 py-3 font-medium ${f.side === "Long" ? "text-mint" : "text-red"}`}>
                          {f.side}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          ${Number(f.size_usd).toFixed(2)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono tabular-nums ${
                            payNum >= 0 ? "text-mint" : "text-red"
                          }`}
                        >
                          {payNum >= 0 ? "+" : ""}${payNum.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                          {(Number(f.rate_bps || 0) / 100).toFixed(4)}%
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {bottomTab === "activity" && (
          <div className="px-4 py-6 text-center text-xs text-muted">
            {depositor && depositor.shares > 0n
              ? `Active position: ${(Number(depositor.shares) / 1e6).toFixed(4)} shares ($${depositor.depositedUsdc.toFixed(2)} deposited).`
              : "No deposits recorded for the connected Trading Account."}
          </div>
        )}
      </Card>

      <Modal open={modalKind !== null} onClose={() => setModalKind(null)} size="sm">
        <ModalHeader
          title={
            modalKind === "deposit"
              ? `Deposit to ${poolDisplayName(pool)}`
              : modalKind === "withdraw"
              ? `Withdraw from ${poolDisplayName(pool)}`
              : "Allocate to pm-AMM Market"
          }
          onClose={() => setModalKind(null)}
        />
        <ModalBody className="space-y-3">
          {modalKind === "allocate" && (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted">Target pm-AMM Market</label>
              <Select
                value={allocMarket || allMarkets[0]?.publicKey.toBase58() || ""}
                onChange={setAllocMarket}
                options={allMarkets.map((m) => ({
                  value: m.publicKey.toBase58(),
                  label: decodeMarketName(m.account.name as any, m.publicKey.toBase58().slice(0, 8)),
                }))}
              />
            </div>
          )}
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted">Amount (tUSDC)</label>
            <Input
              type="number"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
            />
          </div>
          {modalKind === "withdraw" && yourDepositUsd > 0 && (
            <div className="flex gap-2">
              {[0.25, 0.5, 1].map((pct) => (
                <Button
                  key={pct}
                  variant="secondary"
                  size="sm"
                  onClick={() => setAmountInput((yourDepositUsd * pct).toFixed(2))}
                >
                  {pct * 100}%
                </Button>
              ))}
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" size="sm" onClick={() => setModalKind(null)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={submitting}
            onClick={
              modalKind === "deposit"
                ? handleDeposit
                : modalKind === "withdraw"
                ? handleWithdraw
                : handleAllocate
            }
          >
            {submitting ? "Submitting..." : "Confirm"}
          </Button>
        </ModalFooter>
      </Modal>
    </PageContainer>
  );
}

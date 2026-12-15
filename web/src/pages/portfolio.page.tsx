import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { Connection, PublicKey } from "@solana/web3.js";
import { useQuery } from "@tanstack/react-query";
import {
  getExplorerTxUrl,
  PM_AMM_COLLATERAL_MINT,
  SOLANA_RPC_URL,
} from "../config";
import { PageContainer } from "../components/layout/PageContainer";
import { AlertBanner, Badge, Button, Card, IconButton, Input, Modal, Skeleton, TableRowSkeleton } from "../components/ui";
import { CloseIcon, ExternalLinkIcon } from "../components/ui/Icons";
import { confirmSignature } from "../lib/confirmTx";
import { parseSolanaTxError } from "../lib/solanaErrors";
import {
  airdropSol,
  buildOnChainTradingAccount,
  fetchOnChainWalletBalances,
  getTradingKeypair,
} from "../lib/tradingAccount";
import {
  buildMintTestUsdcTx,
  computeTreaPoolSharePrice,
  fetchAllTreaPools,
  fetchPoolDepositor,
  fetchUserPerpPositions,
} from "../lib/trea-perps";
import { ROUTES } from "../router";
import { useAppStore } from "../store/useAppStore";
import { useToastStore } from "../store/useToastStore";

type ChartMetric = "account_value" | "pnl" | "perps_pnl";
type PortfolioTab =
  | "balances"
  | "positions"
  | "outcomes"
  | "open_orders"
  | "trade_history"
  | "vault_deposits"
  | "deposits_withdrawals";

const PRESET_AMOUNTS = [100, 1_000, 10_000, 50_000] as const;

function formatUsd(value: number, showSign = false): string {
  const abs = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (showSign) {
    if (value > 0) return `+$${abs}`;
    if (value < 0) return `-$${abs}`;
  }
  return value < 0 ? `-$${abs}` : `$${abs}`;
}

function PortfolioChart({
  metric,
  accountValue,
  pnl,
  perpsPnl,
}: {
  metric: ChartMetric;
  accountValue: number;
  pnl: number;
  perpsPnl: number;
}) {
  const activeVal =
    metric === "account_value" ? accountValue : metric === "pnl" ? pnl : perpsPnl;
  const maxTick = Math.max(3, Math.ceil(Math.abs(activeVal) * 1.25));
  const ticks = [maxTick, Math.round((maxTick * 2) / 3), Math.round(maxTick / 3), 0];

  const width = 560;
  const height = 165;
  const padLeft = 44;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 18;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const yFor = (val: number) => {
    const ratio = maxTick > 0 ? Math.max(0, Math.min(1, val / maxTick)) : 0;
    return padTop + plotH - ratio * plotH;
  };

  const yVal = yFor(Math.max(0, activeVal));
  const linePath = `M ${padLeft} ${yVal} L ${padLeft + plotW} ${yVal}`;
  const areaPath = `${linePath} L ${padLeft + plotW} ${padTop + plotH} L ${padLeft} ${padTop + plotH} Z`;
  const strokeColor = activeVal < 0 ? "#ef4444" : "#22c55e";

  return (
    <div className="w-full pt-2">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-[170px] w-full overflow-visible">
        {ticks.map((tick) => {
          const y = yFor(tick);
          return (
            <g key={tick}>
              <text
                x={padLeft - 10}
                y={y + 3}
                textAnchor="end"
                className="fill-muted text-[10px] font-mono"
              >
                {tick >= 1000 ? `${(tick / 1000).toFixed(1)}k` : tick}
              </text>
              <line
                x1={padLeft}
                y1={y}
                x2={padLeft + plotW}
                y2={y}
                stroke="currentColor"
                className="text-border/40"
                strokeDasharray={tick === 0 ? undefined : "2 4"}
              />
            </g>
          );
        })}
        <line
          x1={padLeft}
          y1={padTop}
          x2={padLeft}
          y2={padTop + plotH}
          stroke="currentColor"
          className="text-border/60"
        />
        {activeVal > 0 && (
          <path d={areaPath} fill={strokeColor} fillOpacity={0.08} />
        )}
        <path d={linePath} fill="none" stroke={strokeColor} strokeWidth={1.75} />
      </svg>
    </div>
  );
}

export function PortfolioView() {
  const navigate = useNavigate();
  const { publicKey, sendTransaction } = useWallet();
  const agentWallet = useAppStore((s) => s.agentWallet);
  const setAgentWallet = useAppStore((s) => s.setAgentWallet);
  const setWalletBalance = useAppStore((s) => s.setWalletBalance);
  const paperTrades = useAppStore((s) => s.paperTrades);
  const sessionVersion = useAppStore((s) => s.sessionVersion);
  const showToast = useToastStore((s) => s.showToast);

  const connection = useMemo(() => new Connection(SOLANA_RPC_URL, "confirmed"), []);
  const ownerAddress = publicKey?.toBase58() || agentWallet?.ownerAddress || "";
  const tradingKp = useMemo(() => getTradingKeypair(ownerAddress), [ownerAddress, sessionVersion]);
  const tradingAddress = tradingKp?.publicKey.toBase58() ?? agentWallet?.agentAddress ?? "";

  const [chartMetric, setChartMetric] = useState<ChartMetric>("pnl");
  const [activeTab, setActiveTab] = useState<PortfolioTab>("positions");
  const [sideFilter, setSideFilter] = useState<"all" | "long" | "short">("all");
  const [faucetOpen, setFaucetOpen] = useState(false);

  // Faucet modal state
  const [target, setTarget] = useState<"trading" | "main">("trading");
  const [amountStr, setAmountStr] = useState<string>("1000");
  const [minting, setMinting] = useState(false);
  const [airdropping, setAirdropping] = useState(false);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [faucetError, setFaucetError] = useState<string | null>(null);

  const { data: portfolioData, refetch, isFetching, isLoading } = useQuery({
    queryKey: ["portfolio-overview", ownerAddress, tradingAddress, SOLANA_RPC_URL],
    refetchInterval: 20_000,
    queryFn: async () => {
      const ownerPk = ownerAddress ? new PublicKey(ownerAddress) : null;
      const tradingPk = tradingAddress ? new PublicKey(tradingAddress) : null;

      const [mainBal, tradingBal, pools, tradingPositions, mainPositions] = await Promise.all([
        ownerPk ? fetchOnChainWalletBalances(connection, ownerPk.toBase58()) : Promise.resolve(null),
        tradingPk ? fetchOnChainWalletBalances(connection, tradingPk.toBase58()) : Promise.resolve(null),
        fetchAllTreaPools(connection).catch(() => []),
        tradingPk ? fetchUserPerpPositions(connection, tradingPk).catch(() => []) : Promise.resolve([]),
        ownerPk && (!tradingPk || !ownerPk.equals(tradingPk))
          ? fetchUserPerpPositions(connection, ownerPk).catch(() => [])
          : Promise.resolve([]),
      ]);

      if (mainBal) setWalletBalance(mainBal);

      const vaultPositions: Array<{
        poolId: number;
        name: string;
        poolKind: number;
        shares: bigint;
        usdcValue: number;
        sharePrice: number;
      }> = [];

      const depositorOwner = ownerPk ?? tradingPk;
      if (depositorOwner && pools.length > 0) {
        const depositors = await Promise.all(
          pools.map((p) => fetchPoolDepositor(connection, p.publicKey, depositorOwner).catch(() => null))
        );
        pools.forEach((pool, idx) => {
          const dep = depositors[idx];
          if (dep && dep.shares > 0n) {
            const sharePrice = computeTreaPoolSharePrice(pool);
            const usdcValue = (Number(dep.shares) / 1e6) * sharePrice;
            vaultPositions.push({
              poolId: pool.poolId,
              name: pool.poolKind === 0 ? "Perp Backstop Vault" : "Outcome LP Vault",
              poolKind: pool.poolKind,
              shares: dep.shares,
              usdcValue,
              sharePrice,
            });
          }
        });
      }

      const positions = [...tradingPositions, ...mainPositions];
      return { mainBal, tradingBal, positions, vaultPositions };
    },
  });

  const mainUsdc = portfolioData?.mainBal?.usdc ?? 0;
  const mainSol = portfolioData?.mainBal?.sol ?? 0;
  const tradingUsdc = portfolioData?.tradingBal?.usdc ?? 0;
  const tradingSol = portfolioData?.tradingBal?.sol ?? 0;
  const positions = portfolioData?.positions ?? [];
  const vaultPositions = portfolioData?.vaultPositions ?? [];

  const vaultsBalance = useMemo(
    () => vaultPositions.reduce((acc, v) => acc + v.usdcValue, 0),
    [vaultPositions]
  );
  const perpMargin = useMemo(
    () => positions.reduce((acc, p) => acc + p.collateralUsdc, 0),
    [positions]
  );
  const tradingEquity = tradingUsdc + perpMargin;
  const totalEquity = mainUsdc + tradingEquity + vaultsBalance;
  const volume14d = useMemo(
    () => paperTrades.reduce((acc, t) => acc + (Number(t.amount) * Number(t.price) || 0), 0),
    [paperTrades]
  );

  const filteredPositions = useMemo(() => {
    if (sideFilter === "all") return positions;
    return positions.filter((p) => (p.isLong ? "long" : "short") === sideFilter);
  }, [positions, sideFilter]);

  const handleMintTusdc = async (e: React.FormEvent) => {
    e.preventDefault();
    setFaucetError(null);
    setLastSig(null);
    const amount = Number(amountStr);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) {
      setFaucetError("Enter an amount between 1 and 100,000 tUSDC.");
      return;
    }

    const destAddr = target === "trading" ? tradingAddress : publicKey?.toBase58();
    if (!destAddr) {
      setFaucetError(
        target === "trading"
          ? "Establish a Trading Account first, or switch target to Main Wallet."
          : "Connect your Solana wallet first."
      );
      return;
    }

    setMinting(true);
    try {
      const destPubkey = new PublicKey(destAddr);
      const tusdcMint = new PublicKey(PM_AMM_COLLATERAL_MINT);
      let sig: string;

      if (target === "trading" && tradingKp && tradingSol >= 0.005) {
        const tx = await buildMintTestUsdcTx({
          connection,
          payer: tradingKp.publicKey,
          destinationOwner: destPubkey,
          tusdcMint,
          amountUsdc: amount,
        });
        tx.sign(tradingKp);
        sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
      } else {
        if (!publicKey || !sendTransaction) {
          throw new Error("Connect your Main Wallet to pay tx fee (or top up Trading Account SOL).");
        }
        const tx = await buildMintTestUsdcTx({
          connection,
          payer: publicKey,
          destinationOwner: destPubkey,
          tusdcMint,
          amountUsdc: amount,
        });
        sig = await sendTransaction(tx, connection);
      }

      await confirmSignature(connection, sig, "confirmed");
      setLastSig(sig);

      const [refreshedAgent] = await Promise.all([
        ownerAddress ? buildOnChainTradingAccount(connection, ownerAddress) : Promise.resolve(null),
        refetch(),
      ]);
      if (refreshedAgent) setAgentWallet(refreshedAgent);

      showToast({
        title: `Minted ${amount.toLocaleString()} tUSDC to ${target === "trading" ? "Trading Account" : "Main Wallet"}`,
        variant: "success",
      });
    } catch (err: any) {
      const parsed = parseSolanaTxError(err);
      setFaucetError(parsed || err?.message || "Mint failed.");
    } finally {
      setMinting(false);
    }
  };

  const handleAirdropSol = async () => {
    const destAddr = target === "trading" ? tradingAddress : publicKey?.toBase58();
    if (!destAddr) {
      setFaucetError("No target wallet address found.");
      return;
    }
    setFaucetError(null);
    setAirdropping(true);
    try {
      const sig = await airdropSol(connection, destAddr, 1);
      setLastSig(sig);
      await refetch();
      showToast({ title: "Airdropped 1 SOL on Devnet", variant: "success" });
    } catch (err: any) {
      setFaucetError(err?.message || "Devnet SOL airdrop rate-limited. Try again shortly.");
    } finally {
      setAirdropping(false);
    }
  };

  const tabs: Array<{ key: PortfolioTab; label: string }> = [
    { key: "balances", label: "Balances" },
    { key: "positions", label: `Positions${positions.length > 0 ? ` (${positions.length})` : ""}` },
    { key: "outcomes", label: "Outcomes" },
    { key: "open_orders", label: "Open Orders" },
    { key: "trade_history", label: "Trade History" },
    { key: "vault_deposits", label: `Vaults${vaultPositions.length > 0 ? ` (${vaultPositions.length})` : ""}` },
    { key: "deposits_withdrawals", label: "Deposits and Withdrawals" },
  ];

  return (
    <PageContainer className="py-6 space-y-4">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Portfolio</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.outcomes)}>
            Outcomes
          </Button>
          <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.vaults)}>
            Vaults
          </Button>
          <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.trade)}>
            Trade Perps
          </Button>
          <Button
            size="sm"
            onClick={() => setFaucetOpen(true)}
            className="border border-mint/40 bg-mint/15 text-mint hover:bg-mint/25"
          >
            Faucet tUSDC
          </Button>
        </div>
      </div>

      {/* Upper 3-Column Bento */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
        {/* Left Stacked Metrics */}
        <div className="flex flex-col gap-3.5 lg:col-span-3">
          <Card className="flex flex-1 flex-col justify-between p-4">
            <div>
              <div className="text-xs text-muted">14 Day Volume</div>
              {isLoading && !portfolioData ? (
                <Skeleton className="mt-2 h-7 w-28" />
              ) : (
                <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-ink">
                  ${Math.round(volume14d).toLocaleString("en-US")}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("trade_history")}
              className="mt-3 w-fit text-xs font-medium text-mint hover:underline"
            >
              View Volume
            </button>
          </Card>

          <Card className="flex flex-1 flex-col justify-between p-4">
            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted">Fees (Taker / Maker)</span>
                <span className="font-medium text-ink">Perps</span>
              </div>
              <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-ink">
                0.0450% / 0.0150%
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate(ROUTES.explore)}
              className="mt-3 w-fit text-xs font-medium text-mint hover:underline"
            >
              View Program Specs
            </button>
          </Card>
        </div>

        {/* Middle Summary Card */}
        <Card className="flex flex-col justify-between p-4 lg:col-span-3">
          <div className="flex items-center justify-between border-b border-border/60 pb-2.5 text-xs">
            <span className="font-medium text-ink">Perps + Outcomes + Vaults</span>
            <span className="font-mono text-muted">30D</span>
          </div>
          <div className="mt-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted">PNL</span>
              <span className="font-mono tabular-nums text-ink">{formatUsd(0)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Volume</span>
              <span className="font-mono tabular-nums text-ink">{formatUsd(volume14d)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Max Drawdown</span>
              <span className="font-mono tabular-nums text-ink">0.00%</span>
            </div>
            <div className="flex items-center justify-between border-t border-border/50 pt-2">
              <span className="text-muted">Total Equity</span>
              {isLoading && !portfolioData ? (
                <Skeleton className="h-4 w-20" />
              ) : (
                <span className="font-mono font-medium tabular-nums text-ink">{formatUsd(totalEquity)}</span>
              )}
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Trading Equity</span>
              {isLoading && !portfolioData ? (
                <Skeleton className="h-4 w-20" />
              ) : (
                <span className="font-mono tabular-nums text-ink">{formatUsd(tradingEquity)}</span>
              )}
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Vaults Balance</span>
              {isLoading && !portfolioData ? (
                <Skeleton className="h-4 w-20" />
              ) : (
                <span className="font-mono tabular-nums text-ink">{formatUsd(vaultsBalance)}</span>
              )}
            </div>
          </div>
        </Card>

        {/* Right Chart Card */}
        <Card className="flex flex-col justify-between p-4 lg:col-span-6">
          <div className="flex items-center justify-between border-b border-border/60 pb-2">
            <div className="flex items-center gap-5 text-xs">
              {(
                [
                  { key: "account_value", label: "Account Value" },
                  { key: "pnl", label: "PNL" },
                  { key: "perps_pnl", label: "Perps PNL" },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setChartMetric(item.key)}
                  className={`border-b-2 pb-2 -mb-[9px] font-medium transition-colors ${
                    chartMetric === item.key
                      ? "border-mint text-ink"
                      : "border-transparent text-muted hover:text-ink"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="font-mono text-xs text-muted">30D</span>
          </div>

          <PortfolioChart
            metric={chartMetric}
            accountValue={totalEquity}
            pnl={0}
            perpsPnl={0}
          />
        </Card>
      </div>

      {/* Bottom Tabbed Table */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`border-b-2 py-1 font-medium transition-colors ${
                  activeTab === tab.key
                    ? "border-mint text-ink"
                    : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {activeTab === "positions" && (
              <select
                value={sideFilter}
                onChange={(e) => setSideFilter(e.target.value as "all" | "long" | "short")}
                className="h-7 rounded border border-border bg-surface px-2 text-[11px] text-ink focus:outline-none"
              >
                <option value="all">Side: All</option>
                <option value="long">Long</option>
                <option value="short">Short</option>
              </select>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              {isFetching ? "Syncing..." : "Refresh"}
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {activeTab === "positions" && (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border/60 bg-surface/40 text-[11px] font-medium text-muted">
                  <th className="px-4 py-2.5">Market</th>
                  <th className="px-4 py-2.5">Side</th>
                  <th className="px-4 py-2.5 text-right">Size</th>
                  <th className="px-4 py-2.5 text-right">Position Value</th>
                  <th className="px-4 py-2.5 text-right">Entry Price</th>
                  <th className="px-4 py-2.5 text-right">Leverage</th>
                  <th className="px-4 py-2.5 text-right">Margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 text-xs">
                {isLoading && !portfolioData ? (
                  <TableRowSkeleton cols={7} rows={4} />
                ) : filteredPositions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-muted">
                      No open positions yet
                    </td>
                  </tr>
                ) : (
                  filteredPositions.map((pos) => {
                    const side = pos.isLong ? "long" : "short";
                    const sizeUnits = pos.entryPriceUsd > 0 ? pos.sizeUsd / pos.entryPriceUsd : 0;
                    const leverage = pos.collateralUsdc > 0 ? pos.sizeUsd / pos.collateralUsdc : 0;
                    const mktAddr = pos.market.toBase58();
                    return (
                      <tr key={pos.publicKey.toBase58()} className="hover:bg-surface/30">
                        <td className="px-4 py-3 font-medium text-ink">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs">{mktAddr.slice(0, 4)}...{mktAddr.slice(-4)}</span>
                            <span className="text-[11px] text-muted">#{pos.posId}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant={pos.isLong ? "mint" : "rose"}>
                            {side.toUpperCase()}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          {sizeUnits.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          {formatUsd(pos.sizeUsd)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          {formatUsd(pos.entryPriceUsd)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                          {leverage.toFixed(1)}x
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                          {formatUsd(pos.collateralUsdc)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {activeTab === "balances" && (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border/60 bg-surface/40 text-[11px] font-medium text-muted">
                  <th className="px-4 py-2.5">Account</th>
                  <th className="px-4 py-2.5">Address</th>
                  <th className="px-4 py-2.5 text-right">SOL</th>
                  <th className="px-4 py-2.5 text-right">tUSDC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 text-xs">
                {isLoading && !portfolioData ? (
                  <TableRowSkeleton cols={4} rows={2} />
                ) : (
                  <>
                <tr>
                  <td className="px-4 py-3 font-medium text-ink">Trading Account</td>
                  <td className="px-4 py-3 font-mono text-muted">
                    {tradingAddress ? `${tradingAddress.slice(0, 6)}...${tradingAddress.slice(-6)}` : "Not established"}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                    {tradingSol.toFixed(4)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-mint">
                    {formatUsd(tradingUsdc)}
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-3 font-medium text-ink">Main Wallet</td>
                  <td className="px-4 py-3 font-mono text-muted">
                    {ownerAddress ? `${ownerAddress.slice(0, 6)}...${ownerAddress.slice(-6)}` : "Not connected"}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                    {mainSol.toFixed(4)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                    {formatUsd(mainUsdc)}
                  </td>
                </tr>
                  </>
                )}
              </tbody>
            </table>
          )}

          {activeTab === "vault_deposits" && (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border/60 bg-surface/40 text-[11px] font-medium text-muted">
                  <th className="px-4 py-2.5">Vault</th>
                  <th className="px-4 py-2.5 text-right">Shares</th>
                  <th className="px-4 py-2.5 text-right">Share Price</th>
                  <th className="px-4 py-2.5 text-right">Current Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60 text-xs">
                {vaultPositions.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-muted">
                      No vault deposits yet
                    </td>
                  </tr>
                ) : (
                  vaultPositions.map((v) => (
                    <tr
                      key={v.poolId}
                      onClick={() => navigate(`${ROUTES.vaults}/${v.poolId}`)}
                      className="cursor-pointer hover:bg-surface/30"
                    >
                      <td className="px-4 py-3 font-medium text-ink">
                        TreaPool #{v.poolId} ({v.name})
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-ink">
                        {(Number(v.shares) / 1e6).toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                        ${v.sharePrice.toFixed(4)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-mint">
                        {formatUsd(v.usdcValue)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {(activeTab === "outcomes" ||
            activeTab === "open_orders" ||
            activeTab === "trade_history" ||
            activeTab === "deposits_withdrawals") && (
            <div className="px-4 py-6 text-xs text-muted">
              {activeTab === "outcomes" && "No active outcome positions yet. Browse /outcomes to trade."}
              {activeTab === "open_orders" && "No open orders yet."}
              {activeTab === "trade_history" &&
                (paperTrades.length === 0
                  ? "No trade history yet."
                  : `${paperTrades.length} recorded trade(s).`)}
              {activeTab === "deposits_withdrawals" && "No deposits or withdrawals recorded."}
            </div>
          )}
        </div>
      </Card>

      {/* Devnet tUSDC Faucet Modal */}
      <Modal
        open={faucetOpen}
        onClose={() => setFaucetOpen(false)}
        aria-label="Trea Devnet tUSDC Faucet"
        className="max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink">Devnet tUSDC Faucet</h2>
            <p className="text-xs text-muted">Mint test collateral for Perps, Outcomes, and Vaults.</p>
          </div>
          <IconButton aria-label="Close" onClick={() => setFaucetOpen(false)}>
            <CloseIcon size={16} />
          </IconButton>
        </div>

        <form onSubmit={handleMintTusdc} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { id: "trading", label: "Trading Account", bal: tradingUsdc },
                { id: "main", label: "Main Wallet", bal: mainUsdc },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTarget(opt.id)}
                className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  target === opt.id
                    ? "border-mint/50 bg-mint/10 text-ink"
                    : "border-border bg-surface text-muted hover:text-ink"
                }`}
              >
                <div className="font-semibold">{opt.label}</div>
                <div className="mt-0.5 font-mono text-[11px] text-mint">
                  {formatUsd(opt.bal)} tUSDC
                </div>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {PRESET_AMOUNTS.map((amt) => (
              <button
                key={amt}
                type="button"
                onClick={() => setAmountStr(String(amt))}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                  Number(amountStr) === amt
                    ? "border-mint/50 bg-mint/10 text-mint"
                    : "border-border bg-surface text-muted hover:text-ink"
                }`}
              >
                +{amt.toLocaleString()}
              </button>
            ))}
          </div>

          <Input
            type="number"
            min={1}
            max={100_000}
            step="1"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            placeholder="1000"
            className="font-mono"
          />

          {faucetError && <AlertBanner variant="error">{faucetError}</AlertBanner>}
          {lastSig && (
            <AlertBanner variant="success">
              <div className="flex items-center justify-between gap-2">
                <span>Confirmed on Devnet</span>
                <a
                  href={getExplorerTxUrl(lastSig)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] underline"
                >
                  <span>{lastSig.slice(0, 6)}...{lastSig.slice(-4)}</span>
                  <ExternalLinkIcon size={11} />
                </a>
              </div>
            </AlertBanner>
          )}

          <div className="flex items-center gap-2">
            <Button type="submit" disabled={minting} className="flex-1">
              {minting ? "Minting..." : `Mint ${Number(amountStr || 0).toLocaleString()} tUSDC`}
            </Button>
            <Button type="button" variant="secondary" disabled={airdropping} onClick={handleAirdropSol}>
              {airdropping ? "Airdropping..." : "+1 SOL"}
            </Button>
          </div>
        </form>
      </Modal>
    </PageContainer>
  );
}

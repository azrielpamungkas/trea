import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { getTradingKeypair, isSurfpoolRpc, touchTradingSession } from "../lib/tradingAccount";
import {
  assertTradingAccountSolBalance,
  InsufficientTradingSolError,
  MIN_PM_AMM_SOL_LAMPORTS,
  signAndSendTxWithKeypair,
} from "../lib/pmAmmExec";
import { useAppStore } from "../store/useAppStore";
import { SOLANA_RPC_URL, getExplorerAddressUrl, getExplorerTxUrl } from "../config";
import {
  decodeMarketName,
  marketState,
  quoteSwap,
} from "../lib/predictive";
import { inferBadgeSymbol } from "../lib/outcomeCategories";
import { pmAmmKeys } from "../lib/queryKeys";
import {
  useChainNowQuery,
  usePmAmmClient,
  usePmAmmMarketDetailQuery,
  usePmAmmMarketRuleQuery,
  usePmAmmMarketsQuery,
  useTradingAccountBalancesQuery,
} from "../hooks/queries/usePmAmmQueries";
import {
  usePmAmmClaimWinningsMutation,
  usePmAmmSwapMutation,
  useTopUpTradingSolMutation,
} from "../hooks/mutations/usePmAmmMutations";
import { useToastStore } from "../store/useToastStore";
import { OutcomeLiveChartPanel } from "../components/outcomes/OutcomeLiveChartPanel";
import { OutcomeProbabilityChartSkeleton } from "../components/outcomes/OutcomeProbabilityChart.skeleton";
import { OutcomeTradeCard } from "../components/outcomes/OutcomeTradeCard";
import { OutcomeTradeCardSkeleton } from "../components/outcomes/OutcomeTradeCard.skeleton";
import { ReclaimVerifyPanel } from "../components/outcomes/ReclaimVerifyPanel";
import { deriveResolverAuthorityPda } from "../lib/trea-hedge";
import { Button, EmptyState, StatusBadge } from "../components/ui";
import { PageContainer } from "../components/layout/PageContainer";
import { ChevronLeftIcon, TokenBadge } from "../components/ui/Icons";

interface OutcomeDetailViewProps {
  marketId: string;
  initialSide?: "yes" | "no";
  onBack: () => void;
}

export function OutcomeDetailView({
  marketId,
  initialSide = "yes",
  onBack,
}: OutcomeDetailViewProps) {
  const wallet = useWallet();
  const sessionVersion = useAppStore((s) => s.sessionVersion);
  const bumpSessionVersion = useAppStore((s) => s.bumpSessionVersion);
  const agentWallet = useAppStore((s) => s.agentWallet);
  const ownerAddress = wallet.publicKey?.toBase58() || agentWallet?.ownerAddress || "";
  const connection = useMemo(() => new Connection(SOLANA_RPC_URL, "confirmed"), []);
  const tradingKeypair = useMemo(
    () => getTradingKeypair(ownerAddress),
    [ownerAddress, sessionVersion]
  );
  const client = usePmAmmClient(connection, tradingKeypair);
  const queryClient = useQueryClient();

  const { data: market = null, isLoading: loading } = usePmAmmMarketDetailQuery(client, marketId);
  const { data: marketRule = null } = usePmAmmMarketRuleQuery(connection, marketId);
  const { data: rawMarkets = [] } = usePmAmmMarketsQuery(client);
  const { data: chainNow } = useChainNowQuery(connection, { refetchInterval: 30_000 });
  const allMarkets = useMemo(
    () => rawMarkets.filter((m) => m.publicKey.toBase58() !== marketId).slice(0, 4),
    [rawMarkets, marketId]
  );
  const { data: balances } = useTradingAccountBalancesQuery(connection, tradingKeypair, market);

  const [side, setSide] = useState<"yes" | "no">(initialSide);
  const [tradeTab, setTradeTab] = useState<"buy" | "sell">("buy");
  const [amountMusdc, setAmountMusdc] = useState<number>(10);
  const [slippageBps, setSlippageBps] = useState<number>(500);
  const [solBalOverride, setSolBalOverride] = useState<number | null>(null);
  const [limitSubmitting, setLimitSubmitting] = useState(false);
  const [detailTab, setDetailTab] = useState<"position" | "rules" | "zktls" | "related">("rules");
  const showToast = useToastStore((s) => s.showToast);

  const swapMutation = usePmAmmSwapMutation();
  const claimMutation = usePmAmmClaimWinningsMutation();
  const topUpMutation = useTopUpTradingSolMutation();

  const yesBal = balances?.yesBal ?? 0;
  const noBal = balances?.noBal ?? 0;
  const tradingUsdcBal = balances?.tradingUsdcBal ?? null;
  const tradingSolBal = solBalOverride ?? balances?.tradingSolBal ?? null;
  const toppingUpSol = topUpMutation.isPending;
  const submitting = swapMutation.isPending || claimMutation.isPending || limitSubmitting;

  const invalidatePmAmm = () => queryClient.invalidateQueries({ queryKey: pmAmmKeys.all });

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <OutcomeProbabilityChartSkeleton />
          </div>
          <div className="lg:col-span-4">
            <OutcomeTradeCardSkeleton />
          </div>
        </div>
      </div>
    );
  }

  if (!market) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-8">
        <EmptyState
          title="Outcome market not found"
          description={`No pm-AMM market found for ${marketId}`}
          action={
            <button
              type="button"
              onClick={onBack}
              className="cursor-pointer rounded-lg bg-mint px-4 py-2 text-xs font-bold text-surface"
            >
              Back to Outcomes
            </button>
          }
        />
      </div>
    );
  }

  const st = marketState(market.account, chainNow);
  const title = decodeMarketName(market.account.name as any, marketId.slice(0, 8));
  const badge = inferBadgeSymbol(title);
  const yesPct = Math.round(st.price * 100);
  const noPct = 100 - yesPct;
  const liqUsd = (st.x + st.y) / 2_000_000;
  const isClosed = st.resolved || st.expired;

  const quote = (() => {
    if (isClosed || amountMusdc <= 0) return null;
    try {
      const dir =
        tradeTab === "sell"
          ? side === "yes"
            ? "yesToUsdc"
            : "noToUsdc"
          : side === "yes"
            ? "usdcToYes"
            : "usdcToNo";
      return quoteSwap(market.account, dir, Math.round(amountMusdc * 1_000_000), chainNow);
    } catch {
      return null;
    }
  })();

  const priceImpactPct = (() => {
    if (!quote || quote.out <= 0) return null;
    const spot = side === "yes" ? st.price : 1 - st.price;
    if (spot <= 0) return null;
    const rawIn = Math.round(amountMusdc * 1_000_000);
    const netIn = rawIn * 0.98;
    const execPrice = tradeTab === "sell" ? quote.out / netIn : netIn / quote.out;
    if (execPrice <= 0) return null;
    const impact =
      tradeTab === "sell"
        ? ((spot - execPrice) / spot) * 100
        : ((execPrice - spot) / spot) * 100;
    return Math.max(0, impact);
  })();

  const resolveActiveTradingKeypair = async () => {
    if (!tradingKeypair) {
      throw new Error("Trading session locked. Click 'Establish Connection' first.");
    }
    touchTradingSession(ownerAddress);
    return tradingKeypair;
  };

  const handleTopUpSol = async () => {
    try {
      const activeKp = await resolveActiveTradingKeypair();
      const sig = await topUpMutation.mutateAsync({
        connection,
        tradingPubkey: activeKp.publicKey,
        mainWalletPubkey: wallet.publicKey ?? null,
        sendTransaction: wallet.sendTransaction,
        amountSol: 0.05,
      });
      setSolBalOverride(null);
      showToast({
        variant: "success",
        title: "Trading Account Funded",
        message: "Added SOL for gas & ATA rent to your Trading Account.",
        explorerUrl: getExplorerTxUrl(sig),
      });
    } catch (err: any) {
      showToast({
        variant: "error",
        title: "Top Up Failed",
        message: err?.message || "Failed to top up SOL",
      });
    }
  };

  const handleBuy = async () => {
    if (!quote || isClosed || submitting) return;
    try {
      const activeKp = await resolveActiveTradingKeypair();
      const rawIn = Math.round(amountMusdc * 1_000_000);
      const minOut = Math.floor((quote.out * (10_000 - slippageBps)) / 10_000);
      const sig = await swapMutation.mutateAsync({
        connection,
        signer: activeKp,
        market: market.publicKey,
        marketAccount: market.account,
        direction: side === "yes" ? "usdcToYes" : "usdcToNo",
        amountInRaw: rawIn,
        minOutputRaw: minOut,
      });
      showToast({
        variant: "success",
        title: `Bought ${side.toUpperCase()}`,
        message: `Swapped ${amountMusdc} USDC into ${side.toUpperCase()} shares.`,
        explorerUrl: getExplorerTxUrl(sig),
      });
    } catch (err: any) {
      if (err instanceof InsufficientTradingSolError) {
        setSolBalOverride(err.currentLamports / LAMPORTS_PER_SOL);
      }
      showToast({
        variant: "error",
        title: "Swap Failed",
        message: err?.message || "Swap failed",
      });
    }
  };

  const handleSellOrClaim = async (outcome: "yes" | "no", customShares?: number) => {
    if (submitting) return;
    try {
      const activeKp = await resolveActiveTradingKeypair();
      if (st.resolved) {
        const sig = await claimMutation.mutateAsync({
          connection,
          signer: activeKp,
          market: market.publicKey,
          collateralMint: market.account.collateralMint,
        });
        showToast({
          variant: "success",
          title: "Winnings Claimed",
          message: "Claimed resolved market winnings.",
          explorerUrl: getExplorerTxUrl(sig),
        });
      } else {
        const bal = outcome === "yes" ? yesBal : noBal;
        const sellAmt = customShares !== undefined ? Math.min(customShares, bal) : bal;
        const rawIn = Math.floor(sellAmt * 1_000_000);
        if (rawIn <= 0) {
          throw new Error(`No ${outcome.toUpperCase()} shares available to sell.`);
        }
        const dir = outcome === "yes" ? "yesToUsdc" : "noToUsdc";
        const q = quoteSwap(market.account, dir, rawIn, chainNow);
        const minOut = Math.max(1, Math.floor((q.out * (10_000 - slippageBps)) / 10_000));
        const sig = await swapMutation.mutateAsync({
          connection,
          signer: activeKp,
          market: market.publicKey,
          marketAccount: market.account,
          direction: dir,
          amountInRaw: rawIn,
          minOutputRaw: minOut,
        });
        showToast({
          variant: "success",
          title: `Sold ${outcome.toUpperCase()}`,
          message: `Exited ${sellAmt.toFixed(2)} ${outcome.toUpperCase()} shares.`,
          explorerUrl: getExplorerTxUrl(sig),
        });
      }
    } catch (err: any) {
      if (err instanceof InsufficientTradingSolError) {
        setSolBalOverride(err.currentLamports / LAMPORTS_PER_SOL);
      }
      showToast({
        variant: "error",
        title: "Exit / Claim Failed",
        message: err?.message || "Exit / Claim failed",
      });
    }
  };

  const hasPosition = yesBal > 0.001 || noBal > 0.001;
  const resolverPda = deriveResolverAuthorityPda(market.publicKey).toBase58();
  const openInterestUsd = Number(((st.x + st.y) / 2_000_000).toFixed(2));
  const countdownText = st.resolved
    ? "Resolved"
    : st.expired
      ? "Expired"
      : st.secondsLeft < 3600
        ? `${Math.ceil(st.secondsLeft / 60)}m left`
        : `${Math.floor(st.secondsLeft / 3600)}h ${Math.floor((st.secondsLeft % 3600) / 60)}m left`;

  return (
    <PageContainer>
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3 sm:items-center">
          <Button
            variant="secondary"
            size="sm"
            onClick={onBack}
            className="shrink-0 gap-1 bg-panel font-medium"
          >
            <ChevronLeftIcon size={14} />
          </Button>
          <TokenBadge symbol={badge} size={22} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-base font-semibold tracking-tight text-ink sm:text-lg">
                {title}
              </h1>
              <StatusBadge variant={st.resolved ? "neutral" : st.expired ? "amber" : "emerald"}>
                {st.resolved
                  ? "RESOLVED"
                  : st.expired
                    ? marketRule?.ruleKind === 2
                      ? "IN REVIEW"
                      : "EXPIRED"
                    : "LIVE"}
              </StatusBadge>
              <StatusBadge variant={marketRule?.ruleKind === 2 ? "amber" : "mint"}>
                {marketRule?.ruleKind === 2
                  ? "zkTLS Proof"
                  : marketRule?.ruleKind === 3
                  ? "TreaOracle (CoinGecko)"
                  : marketRule?.ruleKind === 1
                  ? "Velocity Oracle"
                  : "Pyth Oracle"}
              </StatusBadge>
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-muted">
              {marketId.slice(0, 8)}...{marketId.slice(-6)} · {countdownText}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-4 border-t border-border/60 pt-2.5 sm:border-t-0 sm:pt-0">
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wider text-muted">YES / NO</div>
            <div className="font-mono text-sm font-semibold tabular-nums">
              <span className="text-mint">{yesPct}¢</span>
              <span className="mx-1 text-muted">/</span>
              <span className="text-short">{noPct}¢</span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wider text-muted">Liquidity</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-ink">
              ${liqUsd.toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="flex flex-col gap-4 lg:col-span-8">
          <OutcomeLiveChartPanel
            connection={connection}
            marketAddress={marketId}
            title={title}
            endTs={market.account.endTs.toNumber()}
            resolved={st.resolved}
            winner={st.winner}
            yesPct={yesPct}
            noPct={noPct}
            volumeUsd={liqUsd}
            openInterestUsd={openInterestUsd}
            selectedSide={side}
            onSelectSide={setSide}
            rule={marketRule}
          />

          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-panel/40 px-3 py-2">
              <Button
                variant={detailTab === "rules" ? "warmGold" : "ghost"}
                size="sm"
                onClick={() => setDetailTab("rules")}
              >
                Rules & Oracle
              </Button>
              <Button
                variant={detailTab === "position" ? "warmGold" : "ghost"}
                size="sm"
                onClick={() => setDetailTab("position")}
              >
                <span>Your Position</span>
                {hasPosition && <span className="h-1.5 w-1.5 rounded-full bg-mint" />}
              </Button>
              {marketRule?.ruleKind === 2 && (
                <Button
                  variant={detailTab === "zktls" ? "warmGold" : "ghost"}
                  size="sm"
                  onClick={() => setDetailTab("zktls")}
                >
                  zkTLS Verification
                </Button>
              )}
              {allMarkets.length > 0 && (
                <Button
                  variant={detailTab === "related" ? "warmGold" : "ghost"}
                  size="sm"
                  onClick={() => setDetailTab("related")}
                >
                  Related ({allMarkets.length})
                </Button>
              )}
            </div>

            <div className="p-4">
              {detailTab === "rules" && (
                <div className="space-y-4">
                  <p className="text-xs leading-relaxed text-muted">
                    {marketRule?.ruleKind === 2
                      ? `This Event Catalyst market settles trustlessly via Reclaim Protocol zkTLS proof against ${marketRule.sourceUrl || "the attested source URL"}.`
                      : "This pm-AMM outcome market settles on-chain via $PREDICT pm-AMM at the resolution deadline."}
                  </p>
                  <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-panel/30 text-xs">
                    <div className="flex items-center justify-between px-3 py-2">
                      <span className="text-muted">Resolution Deadline</span>
                      <span className="font-mono text-ink">
                        {new Date(Number(market.account.endTs) * 1000).toUTCString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-3 py-2">
                      <span className="text-muted">Market PDA</span>
                      <span className="font-mono text-ink">
                        {marketId.slice(0, 6)}...{marketId.slice(-4)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-3 py-2">
                      <span className="text-muted">Resolver Authority PDA</span>
                      <a
                        href={getExplorerAddressUrl(resolverPda)}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-mint hover:underline"
                      >
                        {resolverPda.slice(0, 6)}...{resolverPda.slice(-4)}
                      </a>
                    </div>
                    <div className="flex items-center justify-between px-3 py-2">
                      <span className="text-muted">Pool Liquidity</span>
                      <span className="font-mono tabular-nums text-ink">${liqUsd.toFixed(2)}</span>
                    </div>
                    <div className="flex items-center justify-between px-3 py-2">
                      <span className="text-muted">Open Interest</span>
                      <span className="font-mono tabular-nums text-ink">
                        ${openInterestUsd.toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {detailTab === "position" && (
                <div>
                  {hasPosition ? (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
                        {yesBal > 0.001 && (
                          <div className="rounded-lg border border-mint/30 bg-mint/10 px-3 py-2">
                            <span className="text-muted">YES Shares: </span>
                            <span className="font-semibold text-mint">{yesBal.toFixed(4)}</span>
                          </div>
                        )}
                        {noBal > 0.001 && (
                          <div className="rounded-lg border border-short/30 bg-short/10 px-3 py-2">
                            <span className="text-muted">NO Shares: </span>
                            <span className="font-semibold text-short">{noBal.toFixed(4)}</span>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {yesBal > 0.001 && (
                          <Button
                            variant="warmGold"
                            size="sm"
                            disabled={submitting}
                            onClick={() => handleSellOrClaim("yes")}
                          >
                            {st.resolved ? `Claim YES (${yesBal.toFixed(2)})` : `Sell All YES`}
                          </Button>
                        )}
                        {noBal > 0.001 && (
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={submitting}
                            onClick={() => handleSellOrClaim("no")}
                          >
                            {st.resolved ? `Claim NO (${noBal.toFixed(2)})` : `Sell All NO`}
                          </Button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="py-4 text-center text-xs text-muted">
                      No active YES or NO shares in this market. Use the order ticket to enter a position.
                    </div>
                  )}
                </div>
              )}

              {detailTab === "zktls" && marketRule?.ruleKind === 2 && (
                <ReclaimVerifyPanel
                  marketId={marketId}
                  rule={marketRule}
                  resolved={st.resolved}
                  expired={st.expired}
                  connection={connection}
                  onResolved={invalidatePmAmm}
                />
              )}

              {detailTab === "related" && allMarkets.length > 0 && (
                <div className="divide-y divide-border/60">
                  {allMarkets.map((m) => {
                    const addr = m.publicKey.toBase58();
                    const mTitle = decodeMarketName(m.account.name as any, addr.slice(0, 8));
                    const mSt = marketState(m.account);
                    const mPct = Math.round((mSt.x / Math.max(mSt.x + mSt.y, 1)) * 100);
                    return (
                      <button
                        key={addr}
                        type="button"
                        onClick={() => window.location.assign(`/outcomes/${addr}`)}
                        className="flex w-full cursor-pointer items-center justify-between rounded px-2 py-2.5 text-left text-xs transition-colors hover:bg-hover/40"
                      >
                        <span className="truncate pr-4 font-medium text-ink">{mTitle}</span>
                        <span className="shrink-0 font-mono tabular-nums text-mint">{mPct}% YES</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="lg:col-span-4">
          <div className="lg:sticky lg:top-20">
          <OutcomeTradeCard
            title={title}
            badge={badge}
            side={side}
            onChangeSide={setSide}
            yesPct={yesPct}
            noPct={noPct}
            tradeTab={tradeTab}
            onChangeTradeTab={setTradeTab}
            amountMusdc={amountMusdc}
            onChangeAmountMusdc={setAmountMusdc}
            availableMusdc={tradingUsdcBal ?? liqUsd}
            availableYesShares={yesBal}
            availableNoShares={noBal}
            payoutUsd={quote ? quote.out / 1_000_000 : 0}
            priceImpactPct={priceImpactPct}
            slippageBps={slippageBps}
            onChangeSlippageBps={setSlippageBps}
            isClosed={isClosed}
            resolved={st.resolved}
            submitting={submitting}
            solWarning={
              tradingSolBal !== null && tradingSolBal < MIN_PM_AMM_SOL_LAMPORTS / LAMPORTS_PER_SOL
                ? {
                    message: `Low Trading Account SOL (${tradingSolBal.toFixed(4)} SOL). Top up at least 0.01 SOL for gas & ATA rent.`,
                    onTopUpSol: handleTopUpSol,
                    toppingUp: toppingUpSol,
                    ctaLabel: isSurfpoolRpc()
                      ? "Airdrop 1 SOL to Trading Account"
                      : "Top Up 0.05 SOL from Main Wallet",
                  }
                : null
            }
            onSubmit={async (opts) => {
              if (opts?.tradeTab === "sell") {
                await handleSellOrClaim(side, amountMusdc);
                return;
              }
              if (opts?.orderType === "Limit") {
                showToast({
                  variant: "info",
                  title: "Limit Order",
                  message: "Use Market Swap on pm-AMM or set a resting limit order on /trade.",
                });
                return;
              }
              await handleBuy();
            }}
          />
          </div>
        </div>
      </div>
    </PageContainer>
  );
}

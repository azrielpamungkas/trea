import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { useWallet } from "@solana/wallet-adapter-react";
import { usePollarAuth } from "../components/layout/PollarAuthBridge";
import { getTradingKeypair, isSurfpoolRpc, touchTradingSession } from "../lib/tradingAccount";
import {
  assertTradingAccountSolBalance,
  executePmAmmClaimWinningsWithKeypair,
  executePmAmmSwapWithKeypair,
  MIN_PM_AMM_SOL_LAMPORTS,
  topUpTradingAccountSolFromMainWallet,
} from "../lib/pmAmmExec";
import { parseSolanaTxError } from "../lib/solanaErrors";
import { useToastStore } from "../store/useToastStore";
import { useAppStore } from "../store/useAppStore";
import {
  buildAtomicPerpHedgeTx,
  buildRegisterHedgePolicyTx,
  fetchMarketRulesMap,
  fetchTreaPmAmmMarkets,
  type MarketRuleInfo,
} from "../lib/trea-hedge";
import { fetchIndexedOrderHistory, recordOrderHistory } from "../lib/supabase";
import {
  fetchCoinGeckoCatalog,
  fetchCoinGeckoOhlc,
  fetchCoinGeckoPerpOrderBook,
  fetchCoinGeckoSpotPrices,
  type CoinGeckoMarketAsset,
  type CoinGeckoPerpBook,
} from "../lib/coingecko";
import { PriceCollarGuard } from "../lib/priceCollar";
import { type LiveTradeTick } from "../components/trade/OrderBookPanel";
import { ROUTES } from "../router";
import { Group, Panel, useDefaultLayout } from "react-resizable-panels";
import { ResizeHandle } from "../components/ui/ResizeHandle";
import {
  TokenTradingChart,
  type ChartOpenOrder,
  type TokenChartCandle,
} from "../components/trade/TokenTradingChart";
import { OutcomeTradeCard } from "../components/outcomes/OutcomeTradeCard";
import { OutcomeLiveChartPanel } from "../components/outcomes/OutcomeLiveChartPanel";
import {
  AccountMarginSidebar,
  OrderBookPanel,
  PerpOrderTicket,
  PositionsOrdersTable,
  TokenTickerHeader,
  type UserOutcomeItem,
} from "../components/trade";
import {
  PM_AMM_COLLATERAL_MINT,
  PM_AMM_PROGRAM_ID,
  SOLANA_RPC_URL,
  SOLANA_WS_URL,
  getExplorerTxUrl,
} from "../config";
import { confirmSignature } from "../lib/confirmTx";
import {
  buildClosePerpPositionTx,
  buildOpenPerpPositionTx,
  buildPoolOrderBookLadder,
  computePerpHedgeQuote,
  derivePerpMarketPda,
  fetchAllTreaPools,
  fetchPerpMarket,
  fetchUserPerpPositions,
  type ActivePerpItem,
  type PerpMarketState,
  type PerpPositionState,
  type SupportedPerpAsset,
  type TreaPoolState,
} from "../lib/trea-perps";
import { fetchMarket24hVolumeUsd, fetchMarketRecentTrades } from "../lib/indexerSupabase";
import type { OrderHistoryItem } from "../components/trade/PerpOrderHistoryCard";
import {
  decodeMarketName,
  fetchAllPmAmmMarkets,
  fetchOnChainClockSeconds,
  isMarketTradeable,
  marketState,
  minOutput,
  quoteSwap,
  type MarketListItem,
} from "../lib/predictive";
import { OutcomeCard } from "../components/outcomes/OutcomeCard";
import type { PaperTrade } from "../types";

interface TokenDetailViewProps {
  symbol: string;
  mainWalletAddress: string;
  paperTrades: PaperTrade[];
  onBack: () => void;
  onSelectToken: (symbol: string) => void;
  onSendPrompt: (prompt: string) => void;
}

const READONLY_WALLET = {
  publicKey: PublicKey.default,
  signTransaction: async <T,>(tx: T) => tx,
  signAllTransactions: async <T,>(txs: T[]) => txs,
} as unknown as Wallet;

function normalizeTokenSelection(rawSymbol: string): {
  displaySymbol: string;
  perpAsset: SupportedPerpAsset;
  cgId: string;
  isStock: boolean;
  oracleLabel: string;
} {
  const clean = rawSymbol.trim().toLowerCase();
  const upper = rawSymbol.toUpperCase().replace(/-PERP$/i, "").replace(/X$/i, "");
  if (upper === "NVDA" || clean === "nvidia-xstock") {
    return {
      displaySymbol: "NVDAX-PERP",
      perpAsset: "NVDAX",
      cgId: "nvidia-xstock",
      isStock: true,
      oracleLabel: "nvidia-xstock",
    };
  }
  if (upper === "TSLA" || clean === "tesla-xstock") {
    return {
      displaySymbol: "TSLAX-PERP",
      perpAsset: "TSLAX",
      cgId: "tesla-xstock",
      isStock: true,
      oracleLabel: "tesla-xstock",
    };
  }
  if (upper === "AAPL" || clean === "apple-xstock") {
    return {
      displaySymbol: "AAPLX-PERP",
      perpAsset: "AAPLX",
      cgId: "apple-xstock",
      isStock: true,
      oracleLabel: "apple-xstock",
    };
  }
  if (upper === "SOL" || clean === "solana") {
    return { displaySymbol: "SOL-PERP", perpAsset: "SOL", cgId: "solana", isStock: false, oracleLabel: "solana" };
  }
  if (upper === "BTC" || clean === "bitcoin") {
    return { displaySymbol: "BTC-PERP", perpAsset: "BTC", cgId: "bitcoin", isStock: false, oracleLabel: "bitcoin" };
  }
  if (upper === "ETH" || clean === "ethereum") {
    return { displaySymbol: "ETH-PERP", perpAsset: "ETH", cgId: "ethereum", isStock: false, oracleLabel: "ethereum" };
  }
  const cgId = clean || "solana";
  return {
    displaySymbol: `${upper || "SOL"}-PERP`,
    perpAsset: upper || "SOL",
    cgId,
    isStock: cgId.endsWith("-xstock"),
    oracleLabel: cgId,
  };
}

function buildAnchorCandles(anchorPrice: number, interval: string, count = 90): TokenChartCandle[] {
  const safe = anchorPrice > 0 ? anchorPrice : 100;
  const stepSec =
    interval === "30m"
      ? 1800
      : interval === "1d"
      ? 86400
      : interval === "4h"
      ? 14400
      : interval === "1m"
      ? 60
      : interval === "5m"
      ? 300
      : interval === "15m"
      ? 900
      : 3600;
  const nowSec = Math.floor(Date.now() / 1000);
  const candles: TokenChartCandle[] = [];
  let prev = safe * 0.985;
  for (let i = 0; i < count; i++) {
    const t = nowSec - (count - 1 - i) * stepSec;
    const progress = i / (count - 1);
    const target = safe * (0.985 + 0.015 * progress);
    const wave = Math.sin(i * 0.45) * safe * 0.004 + Math.cos(i * 0.21) * safe * 0.0025;
    const open = prev;
    const close = i === count - 1 ? safe : Number((target + wave).toFixed(4));
    const spread = Math.max(Math.abs(close - open) * 0.6, safe * 0.0018);
    const high = Number((Math.max(open, close) + spread).toFixed(4));
    const low = Number((Math.min(open, close) - spread).toFixed(4));
    candles.push({
      time: t,
      open,
      high,
      low,
      close,
      volume: Number((12 + Math.abs(Math.sin(i * 0.8)) * 45).toFixed(2)),
    });
    prev = close;
  }
  return candles;
}

export function TokenDetailView({
  symbol,
  mainWalletAddress,
  onBack,
  onSelectToken,
}: TokenDetailViewProps) {
  const rrNavigate = useNavigate();
  const wallet = useWallet();
  const pollarAuth = usePollarAuth();
  const effectiveAddress =
    wallet.publicKey?.toBase58() || pollarAuth.solanaAddress || mainWalletAddress || "";

  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const { defaultLayout: verticalLayout, onLayoutChanged: onVerticalLayoutChanged } = useDefaultLayout({
    id: "trea-trade-vertical",
    storage: localStorage,
  });
  const { defaultLayout: topLayout, onLayoutChanged: onTopLayoutChanged } = useDefaultLayout({
    id: "trea-trade-top",
    storage: localStorage,
  });
  const { defaultLayout: bottomLayout, onLayoutChanged: onBottomLayoutChanged } = useDefaultLayout({
    id: "trea-trade-bottom",
    storage: localStorage,
  });

  const connection = useMemo(
    () => new Connection(SOLANA_RPC_URL, { commitment: "confirmed", wsEndpoint: SOLANA_WS_URL }),
    []
  );

  const sel = useMemo(() => normalizeTokenSelection(symbol), [symbol]);
  const [interval, setIntervalStr] = useState<string>("4h");
  const [livePrice, setLivePrice] = useState<number>(sel.perpAsset === "BTC" ? 90000 : sel.perpAsset === "ETH" ? 3000 : 140);
  const [markPrices, setMarkPrices] = useState<Record<string, number>>({});
  const [candles, setCandles] = useState<TokenChartCandle[]>([]);
  const [copied, setCopied] = useState(false);

  const [side, setSide] = useState<"long" | "short">("long");
  const [leverage, setLeverage] = useState<number>(5);
  const [collateralUsdc, setCollateralUsdc] = useState<number>(25);
  const [sizePct, setSizePct] = useState<number>(25);
  const [hedgeEnabled, setHedgeEnabled] = useState<boolean>(false);
  const [hedgeAmountMusdc, setHedgeAmountMusdc] = useState<number>(10);

  const [markets, setMarkets] = useState<MarketListItem[]>([]);
  const [onChainNowSec, setOnChainNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [marketRulesMap, setMarketRulesMap] = useState<Map<string, MarketRuleInfo>>(new Map());
  const [selectedMarketKey, setSelectedMarketKey] = useState<string>("");
  const [hedgeSideOverride, setHedgeSideOverride] = useState<"yes" | "no" | null>(null);
  const [hedgeManualPick, setHedgeManualPick] = useState<boolean>(false);
  const [activePerps, setActivePerps] = useState<ActivePerpItem[]>([]);
  const [treaPool, setTreaPool] = useState<TreaPoolState | null>(null);
  const [perpMarketState, setPerpMarketState] = useState<PerpMarketState | null>(null);
  const [onChainVolume24hUsd, setOnChainVolume24hUsd] = useState<number | null>(null);
  const [treaPositions, setTreaPositions] = useState<PerpPositionState[]>([]);
  const [activeCgAsset, setActiveCgAsset] = useState<CoinGeckoMarketAsset | null>(null);
  const [orderHistory, setOrderHistory] = useState<OrderHistoryItem[]>([]);
  const closedPermitIdsRef = useRef<Set<number>>(new Set());
  const [userOutcomes, setUserOutcomes] = useState<UserOutcomeItem[]>([]);
  const [bookTab, setBookTab] = useState<"book" | "trades">("book");
  const [cgBook, setCgBook] = useState<CoinGeckoPerpBook | null>(null);
  const [cgSpotPrice, setCgSpotPrice] = useState<number | null>(null);
  const [oraclePrice, setOraclePrice] = useState<number | null>(null);
  const [nSigFigs, setNSigFigs] = useState<number>(4);
  const [selectedBookPrice, setSelectedBookPrice] = useState<{
    price: number;
    decimals: number;
    nonce: number;
  } | null>(null);
  const [liveTrades, setLiveTrades] = useState<LiveTradeTick[]>([]);
  const livePriceRef = useRef<number>(livePrice);
  const nSigFigsRef = useRef<number>(nSigFigs);
  const latestCgRef = useRef<number | null>(null);

  useEffect(() => {
    livePriceRef.current = livePrice;
  }, [livePrice]);

  useEffect(() => {
    nSigFigsRef.current = nSigFigs;
  }, [nSigFigs]);
  const [selectedOutcomeSymbol, setSelectedOutcomeSymbol] = useState<string | null>(
    symbol.startsWith("OUT:") ? symbol : null
  );
  const [outcomeSide, setOutcomeSide] = useState<"yes" | "no">("yes");
  const [outcomeTradeTab, setOutcomeTradeTab] = useState<"buy" | "sell">("buy");
  const [outcomeAmount, setOutcomeAmount] = useState<number>(10);
  const [outcomeSlippageBps, setOutcomeSlippageBps] = useState<number>(500);

  const showToast = useToastStore((s) => s.showToast);
  const {
    walletBalance,
    agentWallet,
    setWalletBalance,
    setAgentWallet,
    tradeBottomTab: bottomTab,
    setTradeBottomTab: setBottomTab,
    sessionVersion,
    bumpSessionVersion,
    ticketPrefill,
    setTicketPrefill,
  } = useAppStore();
  useEffect(() => {
    if (!ticketPrefill) return;
    setSide(ticketPrefill.side);
    if (typeof ticketPrefill.leverage === "number" && ticketPrefill.leverage >= 1) {
      setLeverage(ticketPrefill.leverage);
    }
    if (typeof ticketPrefill.collateralUsdc === "number" && ticketPrefill.collateralUsdc > 0) {
      setCollateralUsdc(ticketPrefill.collateralUsdc);
    }
    if (typeof ticketPrefill.hedgeAmountMusdc === "number" && ticketPrefill.hedgeAmountMusdc > 0) {
      setHedgeEnabled(true);
      setHedgeAmountMusdc(ticketPrefill.hedgeAmountMusdc);
    }
    if (ticketPrefill.pmMarketPubkey) {
      setSelectedMarketKey(ticketPrefill.pmMarketPubkey);
      setHedgeManualPick(true);
    }
    setTicketPrefill(null);
  }, [ticketPrefill, setTicketPrefill]);

  const [submitting, setSubmitting] = useState(false);
  const [toppingUpSol, setToppingUpSol] = useState(false);
  const [closingKey, setClosingKey] = useState<string | null>(null);
  const [fillingKey, setFillingKey] = useState<string | null>(null);

  const tradingKeypair = useMemo(() => {
    if (!effectiveAddress) return null;
    try {
      return getTradingKeypair(effectiveAddress);
    } catch {
      return null;
    }
  }, [effectiveAddress, sessionVersion]);

  const resolveActiveTradingKeypair = async () => {
    if (!effectiveAddress) {
      throw new Error("Connect a Solana wallet first.");
    }
    const kp = getTradingKeypair(effectiveAddress);
    if (!kp) {
      throw new Error("Trading session locked. Click 'Establish Connection' first.");
    }
    touchTradingSession(effectiveAddress);
    return kp;
  };

  const pmAmmClient = useMemo(() => {
    const signerWallet = tradingKeypair
      ? ({
          publicKey: tradingKeypair.publicKey,
          signTransaction: async <T extends { partialSign?: (...args: any[]) => void; sign?: (...args: any[]) => void }>(tx: T) => {
            if ("version" in tx && typeof tx.sign === "function") {
              tx.sign([tradingKeypair]);
            } else if (typeof tx.partialSign === "function") {
              tx.partialSign(tradingKeypair);
            }
            return tx;
          },
          signAllTransactions: async <T extends { partialSign?: (...args: any[]) => void; sign?: (...args: any[]) => void }>(txs: T[]) => {
            for (const tx of txs) {
              if ("version" in tx && typeof tx.sign === "function") {
                tx.sign([tradingKeypair]);
              } else if (typeof tx.partialSign === "function") {
                tx.partialSign(tradingKeypair);
              }
            }
            return txs;
          },
        } as unknown as Wallet)
      : READONLY_WALLET;
    const provider = new AnchorProvider(connection, signerWallet, { commitment: "confirmed" });
    return PmAmmClient.fromProvider(provider, new PublicKey(PM_AMM_PROGRAM_ID), new PublicKey(PM_AMM_COLLATERAL_MINT));
  }, [connection, tradingKeypair]);

  const loadData = useCallback(async () => {
    const userPubkey =
      tradingKeypair?.publicKey ??
      (agentWallet?.agentAddress ? new PublicKey(agentWallet.agentAddress) : null);

    Promise.all([
      sel.isStock
        ? Promise.resolve(null)
        : fetchCoinGeckoPerpOrderBook(sel.perpAsset).catch(() => null),
      fetchCoinGeckoOhlc(sel.cgId, interval).catch(() => null),
      fetchCoinGeckoSpotPrices().catch(() => ({} as Record<string, number>)),
      fetchAllTreaPools(connection).catch(() => [] as TreaPoolState[]),
      fetchCoinGeckoCatalog().catch(() => [] as CoinGeckoMarketAsset[]),
      fetchPerpMarket(connection, sel.cgId).catch(() => null),
      fetchMarket24hVolumeUsd(sel.perpAsset).catch(() => null),
      fetchMarketRecentTrades(sel.perpAsset, 30).catch(() => []),
    ]).then(([cgBookRes, cgOhlc, spotPrices, poolsList, catalogList, perpMktRes, vol24hRes, recentTradesRes]) => {
      const pool0 = poolsList.find((p) => p.poolId === 0) ?? poolsList[0] ?? null;
      if (pool0) setTreaPool(pool0);
      setPerpMarketState(perpMktRes);
      setOnChainVolume24hUsd(vol24hRes);
      setLiveTrades(
        recentTradesRes.map((row) => ({
          px: row.price_usd,
          sz: row.price_usd > 0 ? Number((row.size_usd / row.price_usd).toFixed(4)) : 0,
          side: row.direction === "Open Long" || row.direction === "Close Short" ? "B" : "A",
          time: Date.parse(row.block_time) || Date.now(),
        }))
      );
      const matchedCatalog =
        catalogList.find(
          (c) =>
            c.id.toLowerCase() === sel.cgId.toLowerCase() ||
            c.symbol.toLowerCase() === symbol.toLowerCase().replace(/-perp$/i, "")
        ) ?? null;
      setActiveCgAsset(matchedCatalog);

      const nextMarks: Record<string, number> = { ...spotPrices };
      const cgSpot = matchedCatalog?.currentPrice ?? spotPrices[sel.perpAsset] ?? spotPrices[sel.cgId] ?? null;
      if (cgSpot != null && cgSpot > 0) {
        setCgSpotPrice(cgSpot);
        setOraclePrice(cgSpot);
      } else if (cgBookRes?.indexPrice && cgBookRes.indexPrice > 0) {
        setOraclePrice(cgBookRes.indexPrice);
      } else {
        setOraclePrice(null);
      }

      if (matchedCatalog?.currentPrice && matchedCatalog.currentPrice > 0) {
        setLivePrice(matchedCatalog.currentPrice);
        nextMarks[matchedCatalog.symbol] = matchedCatalog.currentPrice;
      } else if (cgBookRes) {
        setCgBook(cgBookRes);
        if (cgBookRes.lastPrice > 0) {
          setLivePrice(cgBookRes.lastPrice);
          nextMarks[sel.perpAsset] = cgBookRes.lastPrice;
        }
      }
      if (Object.keys(nextMarks).length > 0) {
        setMarkPrices((prev) => ({ ...prev, ...nextMarks }));
      }
      setCandles(cgOhlc ?? []);
    });

    if (userPubkey) {
      connection
        .getBalance(userPubkey, "confirmed")
        .then((lamports) => {
          const sol = lamports / 1_000_000_000;
          if (agentWallet) {
            setAgentWallet({
              ...agentWallet,
              balance: {
                sol,
                usdc: agentWallet.balance?.usdc ?? 0,
                isLiveRpc: true,
              },
            });
          }
        })
        .catch(() => {});
    }

    const [mListRes, rulesMapRes, treaPerpList, indexedHist, chainNow] = await Promise.all([
      fetchTreaPmAmmMarkets(connection, pmAmmClient)
        .then((v) => ({ ok: true as const, value: v }))
        .catch(() => ({ ok: false as const })),
      fetchMarketRulesMap(connection)
        .then((v) => ({ ok: true as const, value: v }))
        .catch(() => ({ ok: false as const })),
      userPubkey ? fetchUserPerpPositions(connection, userPubkey).catch(() => [] as PerpPositionState[]) : Promise.resolve([] as PerpPositionState[]),
      userPubkey ? fetchIndexedOrderHistory(userPubkey.toBase58()).catch(() => []) : Promise.resolve([]),
      fetchOnChainClockSeconds(connection),
    ]);
    setOnChainNowSec(chainNow);
    if (rulesMapRes.ok) {
      setMarketRulesMap(rulesMapRes.value);
    }
    setTreaPositions(treaPerpList);
    setOrderHistory(indexedHist);

    const mList = mListRes.ok ? mListRes.value : [];
    const nonExpiredMkts = mListRes.ok
      ? (() => {
          const activeMkts = mList.filter((m) => isMarketTradeable(m.account, chainNow));
          return activeMkts.length > 0
            ? activeMkts
            : mList.filter((m) => {
                const st = marketState(m.account, chainNow);
                return !st.resolved && !st.expired;
              });
        })()
      : null;
    if (nonExpiredMkts) {
      setMarkets(nonExpiredMkts);
    }
    const assetEntries: Array<[string, string]> = [
      ["SOL", "solana"],
      ["BTC", "bitcoin"],
      ["ETH", "ethereum"],
      ["NVDA", "nvidia-xstock"],
      ["TSLA", "tesla-xstock"],
      ["AAPL", "apple-xstock"],
      ["GOOG", "alphabet-xstock"],
    ];
    const marketToAsset = new Map<string, { sym: string; idx: number }>();
    if (treaPerpList.length > 0) {
      const marketPdas = await Promise.all(assetEntries.map(([, cgId]) => derivePerpMarketPda(cgId)));
      marketPdas.forEach((pda, idx) => {
        marketToAsset.set(pda.toBase58(), { sym: assetEntries[idx][0], idx });
      });
    }
    const mappedTreaPerps: ActivePerpItem[] = treaPerpList.map((p, idx) => {
      const hit = marketToAsset.get(p.market.toBase58());
      const matchedAsset: any = hit?.sym ?? "SOL";
      const matchedIdx = hit?.idx ?? idx;
      const sizeUnits = p.entryPriceUsd > 0 ? p.sizeUsd / p.entryPriceUsd : 0;
      return {
        kind: "position" as const,
        marketIndex: matchedIdx,
        orderId: p.posId,
        asset: matchedAsset,
        side: p.isLong ? ("long" as const) : ("short" as const),
        sizeUnits,
        baseAssetAmount: BigInt(Math.round(sizeUnits * 1e9)),
        entryPriceUsd: p.entryPriceUsd,
        entryNotionalUsd: p.sizeUsd,
        liquidationPriceUsd: p.liqPriceUsd,
        marginMode: "Isolated" as const,
      };
    });
    setActivePerps(mappedTreaPerps);

    if (mList.length > 0) {
      const ownersToScan = [tradingKeypair?.publicKey, wallet.publicKey].filter(
        (pk, idx, arr): pk is PublicKey =>
          Boolean(pk) && arr.findIndex((x) => x?.toBase58() === pk?.toBase58()) === idx
      );
      const mintBalances = new Map<string, number>();
      const tokenResults = await Promise.all(
        ownersToScan.map((ownerPk) =>
          connection
            .getParsedTokenAccountsByOwner(ownerPk, { programId: TOKEN_PROGRAM_ID })
            .catch(() => ({ value: [] as any[] }))
        )
      );
      for (const res of tokenResults) {
        for (const acc of res.value) {
          const parsed = acc.account.data?.parsed?.info;
          if (parsed?.mint && parsed?.tokenAmount?.uiAmount) {
            const prev = mintBalances.get(parsed.mint) ?? 0;
            mintBalances.set(parsed.mint, prev + Number(parsed.tokenAmount.uiAmount));
          }
        }
      }

      const outcomesList: UserOutcomeItem[] = [];
      for (const m of mList) {
        const yesBal = mintBalances.get(m.account.yesMint.toBase58()) || 0;
        const noBal = mintBalances.get(m.account.noMint.toBase58()) || 0;
        if (yesBal > 0.001 || noBal > 0.001) {
          outcomesList.push({
            market: m,
            yesBalance: yesBal,
            noBalance: noBal,
            resolved: marketState(m.account).resolved,
          });
        }
      }
      setUserOutcomes(outcomesList);
    }
    if (nonExpiredMkts) {
      const selectedIsActive = nonExpiredMkts.some((m) => m.publicKey.toBase58() === selectedMarketKey);
      if ((!selectedMarketKey || !selectedIsActive) && nonExpiredMkts[0]) {
        setSelectedMarketKey(nonExpiredMkts[0].publicKey.toBase58());
      }
    }
  }, [sel.cgId, interval, pmAmmClient, connection, effectiveAddress, selectedMarketKey]);

  useEffect(() => {
    loadData();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") loadData();
    }, 30000);
    return () => clearInterval(timer);
  }, [loadData]);

  // CoinGecko spot anchor polling for TreaPerps live mark price & candle updates
  useEffect(() => {
    let active = true;
    latestCgRef.current = null;
    setLiveTrades([]);

    const pollAnchors = async () => {
      const [spotPrices, recentTradesRes] = await Promise.all([
        fetchCoinGeckoSpotPrices().catch(() => ({} as Record<string, number>)),
        fetchMarketRecentTrades(sel.perpAsset, 30).catch(() => null),
      ]);
      if (!active) return;

      if (Array.isArray(recentTradesRes)) {
        setLiveTrades(
          recentTradesRes.map((row) => ({
            px: row.price_usd,
            sz: row.price_usd > 0 ? Number((row.size_usd / row.price_usd).toFixed(4)) : 0,
            side: row.direction === "Open Long" || row.direction === "Close Short" ? "B" : "A",
            time: Date.parse(row.block_time) || Date.now(),
          }))
        );
      }

      const cgSpot = spotPrices[sel.perpAsset] ?? spotPrices[sel.cgId] ?? null;
      if (cgSpot != null && cgSpot > 0) {
        const nextPrice = Number(cgSpot.toFixed(4));
        latestCgRef.current = nextPrice;
        setCgSpotPrice(nextPrice);
        setOraclePrice(nextPrice);
        livePriceRef.current = nextPrice;
        setLivePrice(nextPrice);
        setMarkPrices((prev) => ({ ...prev, [sel.perpAsset]: nextPrice }));

        setCandles((prev) => {
          if (prev.length === 0) return prev;
          const last = prev[prev.length - 1];
          return [
            ...prev.slice(0, -1),
            {
              ...last,
              high: Math.max(last.high, nextPrice),
              low: Math.min(last.low, nextPrice),
              close: nextPrice,
            },
          ];
        });
      }
    };

    void pollAnchors();
    const anchorTimer = setInterval(() => {
      if (document.visibilityState === "visible") void pollAnchors();
    }, 10000);
    return () => {
      active = false;
      clearInterval(anchorTimer);
    };
  }, [sel.cgId, sel.perpAsset, connection]);

  const quote = useMemo(
    () =>
      computePerpHedgeQuote({
        asset: sel.perpAsset,
        side,
        entryPriceUsd: livePrice,
        leverage,
        collateralUsdc,
      }),
    [sel.perpAsset, side, livePrice, leverage, collateralUsdc]
  );

  const isPriceThresholdRule = (rule?: MarketRuleInfo | null): boolean =>
    Boolean(
      rule &&
        rule.targetPriceUsd > 0 &&
        (rule.ruleKind === 0 ||
          rule.ruleKind === 1 ||
          (rule.ruleKind === 3 && !rule.cgId?.startsWith("event:")))
    );

  const { liquidationGuardMarkets, eventCatalystMarkets } = useMemo(() => {
    const liq: Array<{ key: string; title: string; subtitle?: string; market: MarketListItem; rule: MarketRuleInfo }> = [];
    const evt: Array<{ key: string; title: string; subtitle?: string; market: MarketListItem; rule?: MarketRuleInfo }> = [];
    for (const m of markets) {
      if (!isMarketTradeable(m.account, onChainNowSec)) continue;
      const key = m.publicKey.toBase58();
      const title = decodeMarketName(m.account.name as any, key.slice(0, 8));
      const rule = marketRulesMap.get(key);
      const st = marketState(m.account, onChainNowSec);
      const depthUsd = (st.x + st.y) / 2_000_000;
      if (rule && isPriceThresholdRule(rule)) {
        const matchesAsset =
          (rule.cgId && rule.cgId.toLowerCase() === sel.cgId.toLowerCase()) ||
          rule.asset?.toUpperCase() === sel.perpAsset.toUpperCase();
        if (!matchesAsset) continue;
        liq.push({
          key,
          title,
          subtitle: `$${rule.targetPriceUsd.toLocaleString("en-US")} · $${depthUsd.toFixed(0)} LP`,
          market: m,
          rule,
        });
      } else {
        evt.push({
          key,
          title,
          subtitle: `${rule?.ruleKind === 2 ? "zkTLS" : "pm-AMM"} · $${depthUsd.toFixed(0)} LP`,
          market: m,
          rule,
        });
      }
    }
    return { liquidationGuardMarkets: liq, eventCatalystMarkets: evt };
  }, [markets, marketRulesMap, onChainNowSec, sel.perpAsset, sel.cgId]);

  // Auto-select closest Price-Threshold market to liquidation price when Protection is checked
  useEffect(() => {
    if (!hedgeEnabled || hedgeManualPick) return;
    if (liquidationGuardMarkets.length === 0) {
      if (selectedMarketKey) {
        setSelectedMarketKey("");
        setHedgeSideOverride(null);
      }
      return;
    }
    const targetLiq = quote.estimatedLiquidationPriceUsd || livePrice;
    let best = liquidationGuardMarkets[0];
    let bestDiff = Math.abs(best.rule.targetPriceUsd - targetLiq);
    for (const item of liquidationGuardMarkets.slice(1)) {
      const diff = Math.abs(item.rule.targetPriceUsd - targetLiq);
      if (diff < bestDiff) {
        best = item;
        bestDiff = diff;
      }
    }
    if (best && best.key !== selectedMarketKey) {
      setSelectedMarketKey(best.key);
      setHedgeSideOverride(null);
    }
  }, [hedgeEnabled, hedgeManualPick, liquidationGuardMarkets, quote.estimatedLiquidationPriceUsd, livePrice, selectedMarketKey]);

  const selectedMarket = useMemo(
    () => markets.find((m) => m.publicKey.toBase58() === selectedMarketKey && isMarketTradeable(m.account, onChainNowSec)) ?? null,
    [markets, selectedMarketKey, onChainNowSec]
  );

  const selectedMarketRule = useMemo(
    () => (selectedMarket ? marketRulesMap.get(selectedMarket.publicKey.toBase58()) : undefined),
    [selectedMarket, marketRulesMap]
  );

  const isSelectedLiquidationGuard = isPriceThresholdRule(selectedMarketRule);

  const effectiveHedgeSide: "yes" | "no" = useMemo(() => {
    if (hedgeSideOverride) return hedgeSideOverride;
    if (selectedMarketRule && isPriceThresholdRule(selectedMarketRule)) {
      if (side === "long") return selectedMarketRule.isGreaterOrEqual ? "no" : "yes";
      return selectedMarketRule.isGreaterOrEqual ? "yes" : "no";
    }
    return quote.recommendedOutcome;
  }, [hedgeSideOverride, selectedMarketRule, side, quote.recommendedOutcome]);

  const hedgeQuote = useMemo(() => {
    if (!selectedMarket || hedgeAmountMusdc <= 0) return null;
    const rawIn = Math.round(hedgeAmountMusdc * 1_000_000);
    try {
      return quoteSwap(
        selectedMarket.account,
        effectiveHedgeSide === "yes" ? "usdcToYes" : "usdcToNo",
        rawIn,
        onChainNowSec
      );
    } catch {
      return null;
    }
  }, [selectedMarket, hedgeAmountMusdc, effectiveHedgeSide, onChainNowSec]);

  const orderBookRows = useMemo(() => {
    if (treaPool && treaPool.availableUsdc > 0 && livePrice > 0) {
      const ladder = buildPoolOrderBookLadder({
        spotPriceUsd: livePrice,
        availableLiquidityUsd: treaPool.availableUsdc,
      });
      return { asks: ladder.asks, bids: ladder.bids, spread: ladder.spreadUsd, spreadPct: 0 };
    }
    return { asks: [], bids: [], spread: 0, spreadPct: 0 };
  }, [treaPool, livePrice]);

  const handlePlaceOrder = async (opts?: {
    orderType: "market" | "limit";
    orderTypeCode?: number;
    limitPriceUsd?: number;
    tpPriceUsd?: number;
    slPriceUsd?: number;
    reduceOnly?: boolean;
    marginMode?: "Cross" | "Isolated";
    postOnly?: 0 | 1 | 2 | 3;
  }) => {
    const availUsdc = agentWallet?.splBalances?.usdc ?? walletBalance?.usdc ?? 0;
    const maxMarginUsd = availUsdc;
    if (collateralUsdc > maxMarginUsd) {
      showToast({
        variant: "error",
        title: "Insufficient Collateral",
        message: `Order margin ($${collateralUsdc.toFixed(2)}) exceeds available collateral ($${maxMarginUsd.toFixed(2)}).`,
      });
      return;
    }
    setSubmitting(true);
    const toastId = `trade-milestone-${Date.now()}`;
    try {
      const activeKp = await resolveActiveTradingKeypair();
      const collarGuard = new PriceCollarGuard({
        assetClass: sel.isStock ? "stock" : "crypto",
      });
      const collarVenues = [
        { venue: "TreaOracle", priceUsd: oraclePrice ?? livePrice },
        { venue: "CoinGecko", priceUsd: cgSpotPrice },
      ];
      const priceSanity = collarGuard.evaluatePreTrade({
        venues: collarVenues,
        orderPriceUsd: opts?.orderType === "limit" ? opts.limitPriceUsd : livePrice,
      });
      if (!priceSanity.ok) {
        throw new Error(priceSanity.reason || "Pre-trade price collar check failed.");
      }

      await assertTradingAccountSolBalance(connection, activeKp.publicKey, 10_000_000);

      const activeCgId = activeCgAsset?.id ?? sel.cgId;
      const isLimit = opts?.orderType === "limit" && Boolean(opts.limitPriceUsd && opts.limitPriceUsd > 0);
      if (isLimit && opts?.limitPriceUsd) {
        const limitPx = opts.limitPriceUsd;
        const limitMet = side === "long" ? livePrice <= limitPx : livePrice >= limitPx;
        if (!limitMet) {
          const orderId = Math.floor(Date.now() / 1000);
          const units = quote.notionalUsd / Math.max(limitPx, 0.0001);
          setActivePerps((prev) => [
            {
              kind: "order",
              marketIndex: 0,
              orderId,
              asset: (activeCgAsset?.symbol ?? sel.perpAsset) as any,
              side,
              sizeUnits: units,
              baseAssetAmount: BigInt(Math.round(units * 1e9)),
              limitPriceUsd: limitPx,
              entryNotionalUsd: quote.notionalUsd,
              marginMode: "Isolated",
            },
            ...prev,
          ]);
          setBottomTab("orders");
          showToast({
            variant: "info",
            title: "Limit Order Placed (Resting)",
            message: `${side.toUpperCase()} ${activeCgAsset?.symbol ?? sel.displaySymbol} @ $${limitPx.toFixed(2)} is waiting for TreaOracle (spot $${livePrice.toFixed(2)}).`,
          });
          return;
        }
      }

      const posId = Math.floor(Date.now() / 1000);
      const { tx: openPerpTx } = await buildOpenPerpPositionTx({
        connection,
        owner: activeKp.publicKey,
        poolId: treaPool?.poolId ?? 0,
        collateralMint: new PublicKey(PM_AMM_COLLATERAL_MINT),
        cgId: activeCgId,
        posId,
        isLong: side === "long",
        collateralUsdc: quote.collateralUsdc,
        leverage: Math.max(1, Math.min(20, Math.round(leverage))),
        includeOraclePull: true,
      });
      openPerpTx.sign(activeKp);
      const perpSig = await connection.sendRawTransaction(openPerpTx.serialize(), { skipPreflight: false });
      await confirmSignature(connection, perpSig, "confirmed");

      let finalSig = perpSig;
      const shieldActive = hedgeEnabled && Boolean(selectedMarket) && Boolean(hedgeQuote);
      if (shieldActive && selectedMarket && hedgeQuote) {
        const hedgeRawIn = Math.round(hedgeAmountMusdc * 1_000_000);
        const minOut = Math.floor(hedgeQuote.out * 0.95);
        finalSig = await executePmAmmSwapWithKeypair({
          connection,
          signer: activeKp,
          market: selectedMarket.publicKey,
          marketAccount: selectedMarket.account,
          direction: effectiveHedgeSide === "yes" ? "usdcToYes" : "usdcToNo",
          amountInRaw: hedgeRawIn,
          minOutputRaw: Math.max(1, minOut),
          minSolLamports: 10_000_000,
        });
      }

      const units = quote.notionalUsd / Math.max(livePrice, 0.0001);
      await recordOrderHistory(activeKp.publicKey.toBase58(), {
        id: `tx-${perpSig.slice(0, 20)}`,
        asset: (activeCgAsset?.symbol ?? sel.perpAsset) as any,
        side,
        orderType: opts?.orderType === "limit" ? "Limit" : "Market",
        filledAmount: units,
        totalAmount: units,
        avgPrice: livePrice > 0 ? livePrice : null,
        limitPrice: opts?.limitPriceUsd ?? null,
        reduceOnly: Boolean(opts?.reduceOnly),
        status: "Filled",
        txSignature: perpSig,
        timestamp: new Date().toLocaleTimeString(),
      });

      showToast({
        variant: "success",
        title: `${side.toUpperCase()} ${activeCgAsset?.symbol ?? sel.displaySymbol} Opened`,
        message: `${leverage}x · $${quote.collateralUsdc.toFixed(2)} tUSDC on trea_perps`,
        explorerUrl: getExplorerTxUrl(finalSig),
      });
      await loadData();
    } catch (err: any) {
      showToast({
        variant: "error",
        title: "Order Failed",
        message: parseSolanaTxError(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseItem = async (item: ActivePerpItem, key: string) => {
    setClosingKey(key);
    try {
      const activeKp = await resolveActiveTradingKeypair();
      let sig: string;
      const matchedTreaPos = treaPositions.find((p) => p.posId === item.orderId);
      if (matchedTreaPos) {
        const assetToCg: Record<string, string> = {
          SOL: "solana",
          BTC: "bitcoin",
          ETH: "ethereum",
          NVDA: "nvidia-xstock",
          NVDAX: "nvidia-xstock",
          TSLA: "tesla-xstock",
          TSLAX: "tesla-xstock",
          AAPL: "apple-xstock",
          AAPLX: "apple-xstock",
          GOOG: "alphabet-xstock",
          GOOGX: "alphabet-xstock",
        };
        const cgId = assetToCg[item.asset] ?? "solana";
        const sendClose = async () => {
          const closeTx = await buildClosePerpPositionTx({
            connection,
            owner: activeKp.publicKey,
            poolId: treaPool?.poolId ?? 0,
            collateralMint: new PublicKey(PM_AMM_COLLATERAL_MINT),
            cgId,
            positionPda: matchedTreaPos.publicKey,
            includeOraclePull: true,
          });
          closeTx.sign(activeKp);
          return connection.sendRawTransaction(closeTx.serialize(), { skipPreflight: false });
        };
        try {
          sig = await sendClose();
        } catch (firstErr: any) {
          const msg = String(firstErr?.message || firstErr || "");
          if (msg.includes("0x1772") || msg.includes("StaleOrInvalidOracle")) {
            sig = await sendClose();
          } else {
            throw firstErr;
          }
        }
      } else if (item.kind === "order" && item.orderId !== undefined) {
        setActivePerps((prev) => prev.filter((p) => p.orderId !== item.orderId));
        sig = "closed-local";
      } else if (item.kind === "position" && item.orderId !== undefined) {
        sig = "closed-local";
        closedPermitIdsRef.current.add(item.orderId!);
      } else {
        sig = "closed-local";
      }
      if (sig !== "closed-local") {
        await confirmSignature(connection, sig, "confirmed");
        await recordOrderHistory(activeKp.publicKey.toBase58(), {
          id: `tx-${sig.slice(0, 20)}`,
          asset: item.asset,
          side: item.side,
          orderType: item.kind === "order" ? "Cancel" : "Close",
          filledAmount: item.kind === "order" ? 0 : item.sizeUnits,
          totalAmount: item.sizeUnits,
          avgPrice: item.kind === "order" ? null : (markPrices[item.asset] ?? livePrice) || null,
          limitPrice: null,
          reduceOnly: item.kind !== "order",
          status: item.kind === "order" ? "Cancelled" : "Filled",
          txSignature: sig,
          timestamp: new Date().toLocaleTimeString(),
        });
      }
      await loadData();
      setClosingKey(null);
      showToast({
        variant: "success",
        title: item.kind === "order" ? "Order Canceled" : "Position Closed",
        message:
          item.kind === "order"
            ? `Canceled open ${item.asset}-PERP order #${item.orderId}.`
            : `Closed ${item.asset}-PERP position and released margin.`,
        explorerUrl:
          sig !== "closed-local"
            ? getExplorerTxUrl(sig)
            : undefined,
      });
    } catch (err: any) {
      showToast({
        variant: "error",
        title: "Close Failed",
        message: err?.message || "Failed to close position",
      });
    } finally {
      setClosingKey(null);
    }
  };

  const handleFillItem = async (item: ActivePerpItem, key: string) => {
    setFillingKey(key);
    try {
      const activeKp = await resolveActiveTradingKeypair();
      const posId = Math.floor(Date.now() / 1000);
      const { tx } = await buildOpenPerpPositionTx({
        connection,
        owner: activeKp.publicKey,
        poolId: treaPool?.poolId ?? 0,
        collateralMint: new PublicKey(PM_AMM_COLLATERAL_MINT),
        cgId: activeCgAsset?.id ?? sel.cgId,
        posId,
        isLong: item.side === "long",
        collateralUsdc: Math.max(1, (item.entryNotionalUsd ?? 10) / 5),
        leverage: 5,
        includeOraclePull: true,
      });
      tx.sign(activeKp);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmSignature(connection, sig, "confirmed");
      setActivePerps((prev) => prev.filter((p) => p.orderId !== item.orderId));
      showToast({
        variant: "success",
        title: "Order Filled",
        message: `Filled ${item.asset}-PERP order #${item.orderId} via TreaPerps.`,
        explorerUrl: getExplorerTxUrl(sig),
      });
      await loadData();
    } catch (err: any) {
      showToast({
        variant: "error",
        title: "Fill Failed",
        message: parseSolanaTxError(err),
      });
    } finally {
      setFillingKey(null);
    }
  };

  const filledPositions = activePerps.filter((i) => i.kind === "position");
  const freeVelocityUsdt = 0;
  const openOrders = activePerps.filter((i) => i.kind === "order");

  const activeOutcomeMarket = useMemo(() => {
    if (!selectedOutcomeSymbol?.startsWith("OUT:")) return null;
    const id = selectedOutcomeSymbol.slice(4);
    return markets.find((m) => m.publicKey.toBase58() === id) ?? null;
  }, [selectedOutcomeSymbol, markets]);

  const activeOutcomeState = useMemo(
    () => (activeOutcomeMarket ? marketState(activeOutcomeMarket.account, onChainNowSec) : null),
    [activeOutcomeMarket, onChainNowSec]
  );
  const activeOutcomePosition = useMemo(
    () =>
      activeOutcomeMarket
        ? userOutcomes.find((u) => u.market.publicKey.toBase58() === activeOutcomeMarket.publicKey.toBase58()) ?? null
        : null,
    [activeOutcomeMarket, userOutcomes]
  );
  const activeOutcomeQuote = useMemo(() => {
    if (!activeOutcomeMarket || !activeOutcomeState) return null;
    if (activeOutcomeState.resolved || activeOutcomeState.expired || outcomeAmount <= 0) return null;
    try {
      const dir =
        outcomeTradeTab === "sell"
          ? outcomeSide === "yes"
            ? "yesToUsdc"
            : "noToUsdc"
          : outcomeSide === "yes"
            ? "usdcToYes"
            : "usdcToNo";
      return quoteSwap(
        activeOutcomeMarket.account,
        dir,
        Math.round(outcomeAmount * 1_000_000),
        onChainNowSec
      );
    } catch {
      return null;
    }
  }, [activeOutcomeMarket, activeOutcomeState, outcomeTradeTab, outcomeSide, outcomeAmount, onChainNowSec]);
  const activeOutcomePriceImpactPct = useMemo(() => {
    if (!activeOutcomeState || !activeOutcomeQuote || activeOutcomeQuote.out <= 0) return null;
    const spot = outcomeSide === "yes" ? activeOutcomeState.price : 1 - activeOutcomeState.price;
    if (spot <= 0) return null;
    const netIn = Math.round(outcomeAmount * 1_000_000) * 0.98;
    const execPrice = outcomeTradeTab === "sell" ? activeOutcomeQuote.out / netIn : netIn / activeOutcomeQuote.out;
    if (execPrice <= 0) return null;
    const impact =
      outcomeTradeTab === "sell"
        ? ((spot - execPrice) / spot) * 100
        : ((execPrice - spot) / spot) * 100;
    return Math.max(0, impact);
  }, [activeOutcomeState, activeOutcomeQuote, outcomeSide, outcomeAmount, outcomeTradeTab]);
  const activeOutcomeTitle = activeOutcomeMarket
    ? decodeMarketName(
        activeOutcomeMarket.account.name as any,
        activeOutcomeMarket.publicKey.toBase58().slice(0, 8)
      )
    : sel.displaySymbol;

  const chartPane = (
    <div className="flex h-full min-w-0 flex-col gap-1.5">
      <TokenTickerHeader
        displaySymbol={activeOutcomeMarket ? activeOutcomeTitle : sel.displaySymbol}
        badgeSymbol={activeOutcomeMarket ? "sol" : sel.perpAsset.toLowerCase()}
        equityAsset={null}
        leverage={leverage}
        markPrice={markPrices[sel.perpAsset] ?? cgBook?.lastPrice ?? livePrice}
        oraclePrice={oraclePrice ?? cgBook?.indexPrice ?? null}
        h24ChangePct={activeCgAsset?.priceChange24hPct ?? cgBook?.h24ChangePct ?? null}
        volume24hUsd={onChainVolume24hUsd}
        openInterestUsd={
          perpMarketState ? perpMarketState.oiLongUsd + perpMarketState.oiShortUsd : null
        }
        fundingRate={
          perpMarketState
            ? (perpMarketState.borrowRatePerSecE9 / 1e9) * 3600
            : (cgBook?.fundingRate ?? null)
        }
        outcomeOptions={markets.slice(0, 8).map((m) => {
          const addr = m.publicKey.toBase58();
          const mTitle = decodeMarketName(m.account.name as any, addr.slice(0, 8));
          const st = marketState(m.account);
          return {
            symbol: `OUT:${addr}`,
            pair: mTitle,
            badge: "sol",
            category: "Outcomes" as const,
            leverageLabel: `${Math.round((st.x / Math.max(st.x + st.y, 1)) * 100)}%`,
            venue: "pm-AMM",
          };
        })}
        onBack={onBack}
        onSelectToken={(sym) => {
          if (sym.startsWith("OUT:")) {
            setSelectedOutcomeSymbol(sym);
            return;
          }
          setSelectedOutcomeSymbol(null);
          onSelectToken(sym);
        }}
      />

       <div className="flex-1 min-h-[360px] overflow-hidden rounded-xl border border-border bg-card">
        {activeOutcomeMarket && activeOutcomeState ? (
          <div className="p-3">
            <OutcomeLiveChartPanel
              connection={connection}
              marketAddress={activeOutcomeMarket.publicKey.toBase58()}
              title={activeOutcomeTitle}
              endTs={activeOutcomeMarket.account.endTs.toNumber()}
              resolved={activeOutcomeState.resolved}
              winner={activeOutcomeState.winner}
              yesPct={Math.round((activeOutcomeState.x / Math.max(activeOutcomeState.x + activeOutcomeState.y, 1)) * 100)}
              noPct={Math.round((activeOutcomeState.y / Math.max(activeOutcomeState.x + activeOutcomeState.y, 1)) * 100)}
              volumeUsd={Number(((activeOutcomeState.x + activeOutcomeState.y) / 1_000_000).toFixed(2))}
              openInterestUsd={Number(((activeOutcomeState.x + activeOutcomeState.y) / 2_000_000).toFixed(2))}
              selectedSide={outcomeSide}
              onSelectSide={setOutcomeSide}
              rule={marketRulesMap.get(activeOutcomeMarket.publicKey.toBase58()) ?? null}
            />
          </div>
        ) : (
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1">
              <TokenTradingChart
                symbol={sel.displaySymbol}
                candles={candles}
                interval={interval}
                onChangeInterval={setIntervalStr}
                bubbles={[]}
                openPositions={filledPositions
                  .filter((p) => p.asset === sel.perpAsset)
                  .map((p, idx) => ({
                    id: `${p.asset}-${p.orderId ?? idx}`,
                    asset: p.asset,
                    side: p.side,
                    sizeUsd: p.entryNotionalUsd ?? 0,
                    sizeAsset: p.sizeUnits,
                    entryPrice:
                      (p as { entryPriceUsd?: number }).entryPriceUsd ??
                      (p.sizeUnits > 0 && p.entryNotionalUsd ? p.entryNotionalUsd / p.sizeUnits : livePrice),
                    leverage,
                    venue: "Trea Core",
                    openedAt: "On-chain",
                  }))}
                openOrders={openOrders
                  .filter((o) => o.asset === sel.perpAsset)
                  .map((o, idx): ChartOpenOrder | null => {
                    const price = o.triggerPriceUsd ?? o.limitPriceUsd ?? 0;
                    if (!(price > 0)) return null;
                    const isTrigger = o.orderType === "trigger_market" || o.orderType === "trigger_limit";
                    let orderKind: ChartOpenOrder["orderKind"] = isTrigger ? "trigger" : "limit";
                    if (isTrigger && o.reduceOnly) {
                      const pos = filledPositions.find((p) => p.asset === o.asset);
                      const entry =
                        pos && pos.sizeUnits > 0 && pos.entryNotionalUsd
                          ? pos.entryNotionalUsd / pos.sizeUnits
                          : livePrice;
                      if (pos && entry > 0) {
                        const isProfitable =
                          (pos.side === "long" && price > entry) ||
                          (pos.side === "short" && price < entry);
                        orderKind = isProfitable ? "tp" : "sl";
                      }
                    }
                    return {
                      id: `ord-${o.asset}-${o.orderId ?? idx}`,
                      side: o.side,
                      price,
                      sizeUnits: o.sizeUnits,
                      orderKind,
                    };
                  })
                  .filter((x): x is ChartOpenOrder => Boolean(x))}
                liveMarkPrice={livePrice}
                asks={orderBookRows.asks}
                bids={orderBookRows.bids}
              />
            </div>

          </div>
        )}
      </div>
    </div>
  );

  const orderBookPane = (
    <OrderBookPanel
      symbol={sel.perpAsset}
      bookTab={bookTab}
      onChangeBookTab={setBookTab}
      asks={orderBookRows.asks}
      bids={orderBookRows.bids}
      spread={orderBookRows.spread}
      spreadPct={orderBookRows.spreadPct}
      markPrice={markPrices[sel.perpAsset] ?? cgBook?.lastPrice ?? livePrice}
      oraclePrice={oraclePrice ?? cgBook?.indexPrice ?? null}
      candles={candles}
      trades={liveTrades}
      fundingRate={
        perpMarketState
          ? (perpMarketState.borrowRatePerSecE9 / 1e9) * 3600
          : cgBook?.fundingRate
      }
      callId={cgBook?.callId}
      nSigFigs={nSigFigs}
      onChangeSigFigs={setNSigFigs}
      wsConnected={Boolean(cgBook)}
      onSelectPrice={(price) =>
        setSelectedBookPrice({
          price,
          decimals: nSigFigs >= 5 ? 3 : 2,
          nonce: Date.now(),
        })
      }
    />
  );

  const ticketPane =
    activeOutcomeMarket && activeOutcomeState ? (
      <OutcomeTradeCard
        title={activeOutcomeTitle}
        badge="sol"
        side={outcomeSide}
        onChangeSide={setOutcomeSide}
        yesPct={Math.round(activeOutcomeState.price * 100)}
        noPct={100 - Math.round(activeOutcomeState.price * 100)}
        tradeTab={outcomeTradeTab}
        onChangeTradeTab={setOutcomeTradeTab}
        amountMusdc={outcomeAmount}
        onChangeAmountMusdc={setOutcomeAmount}
        availableMusdc={agentWallet?.splBalances?.usdc ?? 0}
        availableYesShares={activeOutcomePosition?.yesBalance ?? 0}
        availableNoShares={activeOutcomePosition?.noBalance ?? 0}
        payoutUsd={activeOutcomeQuote ? activeOutcomeQuote.out / 1_000_000 : 0}
        priceImpactPct={activeOutcomePriceImpactPct}
        slippageBps={outcomeSlippageBps}
        onChangeSlippageBps={setOutcomeSlippageBps}
        isClosed={activeOutcomeState.resolved || activeOutcomeState.expired}
        resolved={activeOutcomeState.resolved}
        submitting={submitting}
        solWarning={
          agentWallet?.balance?.sol !== undefined &&
          agentWallet.balance.sol < MIN_PM_AMM_SOL_LAMPORTS / LAMPORTS_PER_SOL
            ? {
                message: `Low Trading Account SOL (${agentWallet.balance.sol.toFixed(4)} SOL). Top up at least 0.01 SOL for gas & ATA rent.`,
                onTopUpSol: async () => {
                  setToppingUpSol(true);
                  try {
                    const activeKp = await resolveActiveTradingKeypair();
                    await topUpTradingAccountSolFromMainWallet({
                      connection,
                      tradingPubkey: activeKp.publicKey,
                      mainWalletPubkey: wallet.publicKey ?? null,
                      sendTransaction: wallet.sendTransaction,
                      amountSol: 0.05,
                    });
                    await loadData();
                  } catch (err: any) {
                    showToast({
                      variant: "error",
                      title: "Top Up Failed",
                      message: parseSolanaTxError(err),
                    });
                  } finally {
                    setToppingUpSol(false);
                  }
                },
                toppingUp: toppingUpSol,
                ctaLabel: isSurfpoolRpc()
                  ? "Airdrop 1 SOL to Trading Account"
                  : "Top Up 0.05 SOL from Main Wallet",
              }
            : null
        }
        onSubmit={async (opts) => {
          setSubmitting(true);
          try {
            const activeKp = await resolveActiveTradingKeypair();
            if (opts?.tradeTab === "sell") {
              if (activeOutcomeState.resolved) {
                const sig = await executePmAmmClaimWinningsWithKeypair({
                  connection,
                  signer: activeKp,
                  market: activeOutcomeMarket.publicKey,
                  collateralMint: activeOutcomeMarket.account.collateralMint,
                });
                showToast({
                  variant: "success",
                  title: "Winnings Claimed",
                  message: `Claimed resolved winnings on ${activeOutcomeTitle}.`,
                  explorerUrl: getExplorerTxUrl(sig),
                });
              } else {
                const dir = outcomeSide === "yes" ? "yesToUsdc" : "noToUsdc";
                const avail =
                  outcomeSide === "yes"
                    ? activeOutcomePosition?.yesBalance ?? 0
                    : activeOutcomePosition?.noBalance ?? 0;
                const sellAmt = Math.min(outcomeAmount, avail);
                const rawIn = Math.floor(sellAmt * 1_000_000);
                if (rawIn <= 0) {
                  throw new Error(`No ${outcomeSide.toUpperCase()} shares available to sell.`);
                }
                const q = quoteSwap(activeOutcomeMarket.account, dir, rawIn, onChainNowSec);
                const sig = await executePmAmmSwapWithKeypair({
                  connection,
                  signer: activeKp,
                  market: activeOutcomeMarket.publicKey,
                  marketAccount: activeOutcomeMarket.account,
                  direction: dir,
                  amountInRaw: rawIn,
                  minOutputRaw: Math.max(1, Math.floor((q.out * (10_000 - outcomeSlippageBps)) / 10_000)),
                });
                showToast({
                  variant: "success",
                  title: `Sold ${outcomeSide.toUpperCase()}`,
                  message: `Sold ${sellAmt.toFixed(2)} ${outcomeSide.toUpperCase()} shares on ${activeOutcomeTitle}.`,
                  explorerUrl: getExplorerTxUrl(sig),
                });
              }
            } else {
              const rawIn = Math.round(outcomeAmount * 1_000_000);
              const dir = outcomeSide === "yes" ? "usdcToYes" : "usdcToNo";
              const q = quoteSwap(activeOutcomeMarket.account, dir, rawIn, onChainNowSec);
              const sig = await executePmAmmSwapWithKeypair({
                connection,
                signer: activeKp,
                market: activeOutcomeMarket.publicKey,
                marketAccount: activeOutcomeMarket.account,
                direction: dir,
                amountInRaw: rawIn,
                minOutputRaw: Math.max(1, Math.floor((q.out * (10_000 - outcomeSlippageBps)) / 10_000)),
              });
              showToast({
                variant: "success",
                title: `Bought ${outcomeSide.toUpperCase()}`,
                message: `Swapped ${outcomeAmount} USDC on ${activeOutcomeTitle}.`,
                explorerUrl: getExplorerTxUrl(sig),
              });
            }
            await loadData();
          } catch (err: any) {
            showToast({
              variant: "error",
              title: "Outcome Swap Failed",
              message: parseSolanaTxError(err),
            });
          } finally {
            setSubmitting(false);
          }
        }}
      />
    ) : (
      <PerpOrderTicket
        displaySymbol={sel.displaySymbol}
        equityAsset={null}
        effectiveAddress={effectiveAddress}
        freeVelocityUsdt={freeVelocityUsdt}
        currentPositionUnits={filledPositions
          .filter((p) => p.asset === sel.perpAsset)
          .reduce((acc, p) => acc + (p.side === "short" ? -p.sizeUnits : p.sizeUnits), 0)}
        side={side}
        onChangeSide={setSide}
        leverage={leverage}
        onChangeLeverage={setLeverage}
        collateralUsdc={collateralUsdc}
        onChangeCollateralUsdc={setCollateralUsdc}
        sizePct={sizePct}
        onChangeSizePct={setSizePct}
        hedgeEnabled={hedgeEnabled}
        onChangeHedgeEnabled={(enabled) => {
          setHedgeEnabled(enabled);
          if (!enabled) {
            setHedgeManualPick(false);
            setHedgeSideOverride(null);
          }
        }}
        hedgeAmountMusdc={hedgeAmountMusdc}
        onChangeHedgeAmountMusdc={setHedgeAmountMusdc}
        recommendedOutcome={effectiveHedgeSide}
        recommendedStrikeUsd={selectedMarketRule?.targetPriceUsd || quote.recommendedStrikeUsd}
        notionalUsd={quote.notionalUsd}
        estimatedLiquidationPriceUsd={quote.estimatedLiquidationPriceUsd}
        hedgeMaxPayoutOut={hedgeQuote?.out ?? null}
        hedgeMarketTitle={
          selectedMarket
            ? decodeMarketName(selectedMarket.account.name as any, selectedMarket.publicKey.toBase58().slice(0, 8))
            : undefined
        }
        hedgeMarketKey={selectedMarket?.publicKey.toBase58()}
        hedgeSelectedSide={effectiveHedgeSide}
        hedgeIsLiquidationGuard={isSelectedLiquidationGuard}
        liquidationGuardMarkets={liquidationGuardMarkets}
        eventCatalystMarkets={eventCatalystMarkets}
        chainNow={onChainNowSec}
        selectedBookPrice={selectedBookPrice}
        onSelectHedgeMarket={(key, pickedSide) => {
          setHedgeManualPick(true);
          setSelectedMarketKey(key);
          setHedgeSideOverride(pickedSide ?? null);
        }}
        submitting={submitting}
        onSubmit={handlePlaceOrder}
      />
    );

  const positionsPane = (
    <PositionsOrdersTable
      bottomTab={bottomTab}
      onChangeBottomTab={setBottomTab}
      filledPositions={filledPositions}
      openOrders={openOrders}
      orderHistory={[
        ...orderHistory,
      ]}
      userOutcomes={userOutcomes}
      closingKey={closingKey}
      fillingKey={fillingKey}
      markPrice={livePrice}
      markPrices={markPrices}
      leverage={leverage}
      freeVelocityUsdt={freeVelocityUsdt}
      walletConnected={Boolean(effectiveAddress)}
      onCloseItem={handleCloseItem}
      onFillItem={handleFillItem}
      onOpenOutcome={(addr) => rrNavigate(`${ROUTES.outcomes}/${addr}`)}
    />
  );

  const marginPane = (
    <AccountMarginSidebar
      effectiveAddress={effectiveAddress}
      filledPositions={filledPositions}
      markPrices={markPrices}
    />
  );

  if (!isDesktop) {
    return (
      <div className="flex flex-col gap-2 p-2">
        <div className="grid grid-cols-1 items-stretch gap-2">
          {chartPane}
          <div className="grid grid-cols-1 items-stretch gap-2 sm:grid-cols-2">
            {orderBookPane}
            {ticketPane}
          </div>
        </div>
        <div className="grid grid-cols-1 items-stretch gap-2">
          {positionsPane}
          {marginPane}
        </div>
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-52px)] min-h-[680px] w-full overflow-hidden p-1.5">
      <Group
        orientation="horizontal"
        defaultLayout={bottomLayout}
        onLayoutChanged={onBottomLayoutChanged}
        className="h-full w-full gap-1"
      >
        <Panel id="trade-left" defaultSize="76%" minSize="55%"  className="min-w-0 min-h-0 ">
          <Group
            orientation="vertical"
            defaultLayout={verticalLayout}
            onLayoutChanged={onVerticalLayoutChanged}
            className="h-full w-full gap-1"
          >
            <Panel id="trade-top" defaultSize="66%" minSize="40%" className="min-h-0 ">
              <Group
                orientation="horizontal"
                defaultLayout={topLayout}
                onLayoutChanged={onTopLayoutChanged}
                className="h-full w-full gap-1"
              >
                <Panel id="trade-chart" defaultSize="72%" minSize="50%" className="min-w-0 min-h-0 overflow-hidden">
                  {chartPane}
                </Panel>
                <ResizeHandle orientation="horizontal" />
                <Panel id="trade-orderbook" defaultSize="28%" minSize="28%" maxSize="34%" className="min-w-0 min-h-0 flex flex-col overflow-hidden">
                  <div className="h-full min-h-0">{orderBookPane}</div>
                </Panel>
              </Group>
            </Panel>
            <ResizeHandle orientation="vertical" />
            <Panel id="trade-positions" defaultSize="34%" minSize="30%" className="min-w-0 min-h-0 overflow-auto">
              {positionsPane}
            </Panel>
          </Group>
        </Panel>
        <ResizeHandle orientation="horizontal" />
        <Panel id="trade-right" defaultSize="24%" minSize="24%" maxSize="40%" className="min-w-0 min-h-0 overflow-y-auto">
          <div className="flex min-h-full flex-col gap-1.5">
            {ticketPane}
            {marginPane}
          </div>
        </Panel>
      </Group>
    </div>
  );
}

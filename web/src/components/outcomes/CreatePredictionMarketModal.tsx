import React, { useEffect, useMemo, useState } from "react";
import { AlertBanner, Button, ChipGroup, Input, Modal, ModalHeader, Select, Tabs } from "../ui";
import { TokenBadge } from "../ui/Icons";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { randomU48 } from "@pm-amm/sdk";
import { PERP_PM_RESOLVER_PROGRAM_ID, PM_AMM_COLLATERAL_MINT, PM_AMM_PROGRAM_ID, RECLAIM_ORG_ID } from "../../config";
import { fetchCoinGeckoCatalog, fetchCoinGeckoSpotPrices, type CoinGeckoMarketAsset } from "../../lib/coingecko";
import { assertProgramsExecutable } from "../../lib/programGuards";
import { InsufficientTradingSolError, MIN_INITIAL_LIQUIDITY_USDC } from "../../lib/pmAmmExec";
import {
  useCreatePredictionMarketMutation,
  useTopUpTradingSolMutation,
} from "../../hooks/mutations/usePmAmmMutations";
import { useToastStore } from "../../store/useToastStore";
import { isSurfpoolRpc } from "../../lib/tradingAccount";
import { useTradingSessionGate } from "../../hooks/useTradingSessionGate";
import {
  buildCreateEventMarketTx,
  buildCreateTreaOracleMarketTx,
} from "../../lib/trea-hedge";

interface CreatePredictionMarketModalProps {
  open: boolean;
  onClose: () => void;
  connection: Connection;
  getSigner: () => Promise<Keypair>;
  onCreated: (marketPda: string) => void;
}

type MarketTypeTab = "crypto" | "stock" | "event";

type CryptoAsset = "SOL" | "BTC" | "ETH";
type StockTicker = "NVDA" | "TSLA" | "AAPL";

const STOCK_MARKET_PRESETS: Record<
  StockTicker,
  { symbol: StockTicker; name: string; cgId: string }
> = {
  NVDA: { symbol: "NVDA", name: "NVIDIA xStock", cgId: "nvidia-xstock" },
  TSLA: { symbol: "TSLA", name: "Tesla xStock", cgId: "tesla-xstock" },
  AAPL: { symbol: "AAPL", name: "Apple xStock", cgId: "apple-xstock" },
};

const MIN_USER_EXPIRY_SECS = 305; // On-chain pm-AMM minimum duration is 300s (5m)

const EXPIRY_PRESETS = [
  { label: "5m", secs: 305 },
  { label: "1H", secs: 3600 },
  { label: "24H", secs: 86400 },
  { label: "7D", secs: 7 * 86400 },
  { label: "30D", secs: 30 * 86400 },
] as const;

function toLocalDateTimeInput(unixMs: number): string {
  const d = new Date(unixMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDurationCompact(secs: number): string {
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}m`;
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

const ASSET_TO_CG_ID: Record<CryptoAsset, string> = {
  SOL: "solana",
  BTC: "bitcoin",
  ETH: "ethereum",
};

const ASSET_OPTIONS: Array<{ value: CryptoAsset; label: string; icon: React.ReactNode }> = [
  { value: "SOL", label: "SOL", icon: <TokenBadge symbol="sol" size={16} /> },
  { value: "BTC", label: "BTC", icon: <TokenBadge symbol="btc" size={16} /> },
  { value: "ETH", label: "ETH", icon: <TokenBadge symbol="eth" size={16} /> },
];

const EVENT_CATALYST_PRESETS = [
  {
    id: "fed",
    label: "Fed FOMC Statement",
    question: "Fed cuts target range >= 25bps?",
    sourceUrl: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm",
    matchMode: "keyword" as const,
    responseMatch: "lower the target range",
  },
  {
    id: "sec",
    label: "SEC Press (RSS)",
    sourceUrl: "https://www.sec.gov/news/pressreleases.rss",
    question: "SEC approves SOL ETF filing?",
    matchMode: "keyword" as const,
    responseMatch: "Solana",
  },
  {
    id: "github",
    label: "GitHub Release (JSON)",
    question: "Agave v2.2 mainnet release live?",
    sourceUrl: "https://api.github.com/repos/anza-xyz/agave/releases/latest",
    matchMode: "regex" as const,
    responseMatch: '"tag_name":"(?<tag>v[^"]+)"',
  },
  {
    id: "custom",
    label: "Custom API / RSS",
    question: "",
    sourceUrl: "https://",
    matchMode: "keyword" as const,
    responseMatch: "",
  },
] as const;

function formatPriceInput(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "0";
  if (val >= 1000) return String(Math.round(val * 100) / 100);
  return val.toFixed(2);
}

/** Gate: keeps the form's 12 state hooks and its subtree off the parent's render path while closed. */
export function CreatePredictionMarketModal(props: CreatePredictionMarketModalProps) {
  if (!props.open) return null;
  return <CreatePredictionMarketDialog {...props} />;
}

function CreatePredictionMarketDialog({
  onClose,
  connection,
  getSigner,
  onCreated,
}: Omit<CreatePredictionMarketModalProps, "open">) {
  const wallet = useWallet();
  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();
  const [catalog, setCatalog] = useState<CoinGeckoMarketAsset[]>([]);
  const [selectedCryptoCgId, setSelectedCryptoCgId] = useState<string>("solana");
  const [selectedStockCgId, setSelectedStockCgId] = useState<string>("nvidia-xstock");

  const [tab, setTab] = useState<MarketTypeTab>("crypto");
  const [asset, setAsset] = useState<string>("SOL");
  const [spotPrice, setSpotPrice] = useState<number | null>(null);
  const [isGreaterOrEqual, setIsGreaterOrEqual] = useState<boolean>(true);
  const [targetPrice, setTargetPrice] = useState<string>("");
  const [offsetPctInput, setOffsetPctInput] = useState<string>("0");
  const [priceEditedManually, setPriceEditedManually] = useState<boolean>(false);
  const [expiryMode, setExpiryMode] = useState<"preset" | "custom">("preset");
  const [expirySecs, setExpirySecs] = useState<number>(86400);
  const [customDateTime, setCustomDateTime] = useState<string>(() =>
    toLocalDateTimeInput(Date.now() + 86400 * 1000)
  );
  const [initialLiquidity, setInitialLiquidity] = useState<string>("100");

  const [eventPresetId, setEventPresetId] = useState<string>("fed");
  const [eventQuestion, setEventQuestion] = useState<string>(EVENT_CATALYST_PRESETS[0].question);
  const [sourceUrl, setSourceUrl] = useState<string>(EVENT_CATALYST_PRESETS[0].sourceUrl);
  const [matchMode, setMatchMode] = useState<"keyword" | "regex">(EVENT_CATALYST_PRESETS[0].matchMode);
  const [responseMatch, setResponseMatch] = useState<string>(EVENT_CATALYST_PRESETS[0].responseMatch);
  const [eventYesOnMatch, setEventYesOnMatch] = useState<boolean>(true);

  const [stockTicker, setStockTicker] = useState<string>("NVDAX");
  const [stockTargetPrice, setStockTargetPrice] = useState<string>("125");
  const [stockGreaterOrEqual, setStockGreaterOrEqual] = useState<boolean>(true);
  const [stockSpotUsd, setStockSpotUsd] = useState<number | null>(null);

  const [needsSolTopUp, setNeedsSolTopUp] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchCoinGeckoCatalog()
      .then((items) => {
        if (!cancelled && items.length > 0) setCatalog(items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const cryptoCatalog = useMemo(() => {
    const fromCg = catalog.filter((c) => c.category === "CRYPTO");
    if (fromCg.length > 0) return fromCg;
    return (Object.keys(ASSET_TO_CG_ID) as CryptoAsset[]).map((sym) => ({
      id: ASSET_TO_CG_ID[sym],
      symbol: sym,
      name: sym,
      image: "",
      currentPrice: null,
      marketCapRank: null,
      priceChange24hPct: null,
      category: "CRYPTO" as const,
    }));
  }, [catalog]);

  const stockCatalog = useMemo(() => {
    const fromCg = catalog.filter((c) => c.category === "STOCK");
    if (fromCg.length > 0) return fromCg;
    return (Object.keys(STOCK_MARKET_PRESETS) as StockTicker[]).map((sym) => ({
      id: STOCK_MARKET_PRESETS[sym].cgId,
      symbol: sym,
      name: STOCK_MARKET_PRESETS[sym].name,
      image: "",
      currentPrice: null,
      marketCapRank: null,
      priceChange24hPct: null,
      category: "STOCK" as const,
    }));
  }, [catalog]);

  const selectedCryptoItem = useMemo(
    () => cryptoCatalog.find((c) => c.id === selectedCryptoCgId) ?? cryptoCatalog[0],
    [cryptoCatalog, selectedCryptoCgId]
  );

  const selectedStockItem = useMemo(
    () => stockCatalog.find((c) => c.id === selectedStockCgId) ?? stockCatalog[0],
    [stockCatalog, selectedStockCgId]
  );

  useEffect(() => {
    if (selectedCryptoItem) {
      setAsset(selectedCryptoItem.symbol);
      if (selectedCryptoItem.currentPrice && selectedCryptoItem.currentPrice > 0) {
        setSpotPrice(selectedCryptoItem.currentPrice);
        if (!priceEditedManually) {
          const pct = Number(offsetPctInput) || 0;
          setTargetPrice(formatPriceInput(selectedCryptoItem.currentPrice * (1 + pct / 100)));
        }
      }
    }
  }, [selectedCryptoItem, priceEditedManually, offsetPctInput]);

  useEffect(() => {
    if (tab !== "stock") return;
    if (selectedStockItem?.currentPrice && selectedStockItem.currentPrice > 0) {
      setStockSpotUsd(selectedStockItem.currentPrice);
      return;
    }
    let cancelled = false;
    fetchCoinGeckoSpotPrices()
      .then((cgMap) => {
        if (cancelled) return;
        const px = cgMap[stockTicker];
        if (px && Number.isFinite(px) && px > 0) {
          setStockSpotUsd(px);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tab, stockTicker, selectedStockItem]);

  const activeSpot = spotPrice ?? selectedCryptoItem?.currentPrice ?? 0;

  const handleSelectAsset = (nextCgId: string) => {
    const nextItem = cryptoCatalog.find((c) => c.id === nextCgId);
    setSelectedCryptoCgId(nextCgId);
    setAsset(nextItem?.symbol ?? nextCgId.toUpperCase());
    setSpotPrice(nextItem?.currentPrice ?? null);
    setPriceEditedManually(false);
    setOffsetPctInput("0");
    if (nextItem?.currentPrice) {
      setTargetPrice(formatPriceInput(nextItem.currentPrice));
    }
  };

  const handleTargetPriceChange = (raw: string) => {
    setPriceEditedManually(true);
    setTargetPrice(raw);
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0 && activeSpot > 0) {
      const pct = ((num - activeSpot) / activeSpot) * 100;
      setOffsetPctInput(pct.toFixed(2).replace(/\.00$/, ""));
    }
  };

  const handleOffsetPctChange = (raw: string) => {
    setPriceEditedManually(false);
    setOffsetPctInput(raw);
    const pct = Number(raw);
    if (Number.isFinite(pct) && activeSpot > 0) {
      setIsGreaterOrEqual(pct >= 0);
      setTargetPrice(formatPriceInput(activeSpot * (1 + pct / 100)));
    }
  };

  const createMarketMutation = useCreatePredictionMarketMutation();
  const topUpSolMutation = useTopUpTradingSolMutation();
  const submitting = createMarketMutation.isPending;
  const toppingUpSol = topUpSolMutation.isPending;

  const resolvedExpirySecs = useMemo(() => {
    if (expiryMode === "preset") return expirySecs;
    const parsedMs = new Date(customDateTime).getTime();
    if (!Number.isFinite(parsedMs)) return 0;
    return Math.floor((parsedMs - Date.now()) / 1000);
  }, [expiryMode, expirySecs, customDateTime]);

  const generatedVelocityTitle = useMemo(() => {
    const priceNum = Number(targetPrice) || 0;
    const rawHorizon =
      expiryMode === "preset"
        ? EXPIRY_PRESETS.find((p) => p.secs === expirySecs)?.label ?? formatDurationCompact(expirySecs)
        : formatDurationCompact(Math.max(MIN_USER_EXPIRY_SECS, resolvedExpirySecs));
    const horizon = rawHorizon
      .replace(/(\d+)\s*m$/i, "$1-min")
      .replace(/(\d+)\s*h$/i, "$1-hr")
      .replace(/(\d+)\s*d$/i, "$1-day");
    const modeLabel = isGreaterOrEqual ? "up/down" : "below";
    return `${asset} ${horizon} ${modeLabel} · $${priceNum.toLocaleString("en-US")} target`.slice(0, 62);
  }, [asset, isGreaterOrEqual, targetPrice, expiryMode, expirySecs, resolvedExpirySecs]);

  const handleTopUpSol = async () => {
    setError(null);
    try {
      const signer = await getSigner();
      await topUpSolMutation.mutateAsync({
        connection,
        tradingPubkey: signer.publicKey,
        mainWalletPubkey: wallet.publicKey ?? null,
        sendTransaction: wallet.sendTransaction,
        amountSol: 0.05,
      });
      setNeedsSolTopUp(false);
    } catch (err: any) {
      setError(err?.message || "Failed to top up SOL to Trading Account.");
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNeedsSolTopUp(false);
    const l0 = Number(initialLiquidity);
    if (!Number.isFinite(l0) || l0 < MIN_INITIAL_LIQUIDITY_USDC) {
      setError(`Initial liquidity L0 must be at least $${MIN_INITIAL_LIQUIDITY_USDC} USDC.`);
      return;
    }

    if (resolvedExpirySecs < MIN_USER_EXPIRY_SECS) {
      setError("Markets require an expiry of at least 5 minutes from now.");
      return;
    }

    const toastId = `create-market-milestone-${Date.now()}`;
    try {
      const signer = await getSigner();
      await assertProgramsExecutable(
        connection,
        [PERP_PM_RESOLVER_PROGRAM_ID, PM_AMM_PROGRAM_ID],
        "creating a prediction market"
      );
      const marketId = randomU48();
      const nowSec = Math.floor(Date.now() / 1000);
      const expiry = nowSec + resolvedExpirySecs;
      const collateralMint = new PublicKey(PM_AMM_COLLATERAL_MINT);

      let built: { tx: { instructions: any[] }; marketPda: PublicKey };
      if (tab === "crypto") {
        const target = Number(targetPrice);
        if (!Number.isFinite(target) || target <= 0) {
          throw new Error("Target price must be greater than 0.");
        }
        built = await buildCreateTreaOracleMarketTx({
          connection,
          payer: signer.publicKey,
          collateralMint,
          marketId,
          expiry,
          name: generatedVelocityTitle,
          initialPriceBps: 5000,
          cgId: selectedCryptoItem?.id || "solana",
          targetPriceUsd: target,
          isGreaterOrEqual,
        });
      } else if (tab === "stock") {
        const target = Number(stockTargetPrice);
        if (!Number.isFinite(target) || target <= 0) {
          throw new Error("Stock target price must be greater than 0.");
        }
        const horizon =
          expiryMode === "preset"
            ? EXPIRY_PRESETS.find((p) => p.secs === expirySecs)?.label ?? formatDurationCompact(expirySecs)
            : formatDurationCompact(Math.max(MIN_USER_EXPIRY_SECS, resolvedExpirySecs));
        const op = stockGreaterOrEqual ? ">=" : "<";
        const stockSym = selectedStockItem?.symbol || stockTicker;
        const stockTitle = `${stockSym} ${op} $${target.toLocaleString("en-US")} (${horizon})`.slice(0, 64);
        built = await buildCreateTreaOracleMarketTx({
          connection,
          payer: signer.publicKey,
          collateralMint,
          marketId,
          expiry,
          name: stockTitle,
          initialPriceBps: 5000,
          cgId: selectedStockItem?.id || "nvidia-xstock",
          targetPriceUsd: target,
          isGreaterOrEqual: stockGreaterOrEqual,
        });
      } else {
        if (!eventQuestion.trim()) {
          throw new Error("Event question is required.");
        }
        if (!sourceUrl.startsWith("https://") && !sourceUrl.startsWith("http://")) {
          throw new Error("Official source URL must start with https:// or http://");
        }
        const trimmedMatch = responseMatch.trim();
        let compiledPattern = "";
        if (trimmedMatch) {
          if (matchMode === "keyword") {
            const escaped = trimmedMatch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            compiledPattern = `(?<match>${escaped})`;
          } else {
            try {
              new RegExp(trimmedMatch);
            } catch {
              throw new Error("Response Match (Regex) is not a valid regular expression.");
            }
            compiledPattern = trimmedMatch;
          }
        }
        const conditionText = compiledPattern
          ? `${eventQuestion.trim()}|regex:${compiledPattern}`
          : eventQuestion.trim();
        built = await buildCreateEventMarketTx({
          connection,
          payer: signer.publicKey,
          collateralMint,
          marketId,
          expiry,
          name: eventQuestion.trim().slice(0, 64),
          initialPriceBps: 5000,
          sourceUrl: sourceUrl.trim(),
          conditionText,
          eventYesOnMatch,
          initialLiquidityUsdc: l0,
        });
      }

      await createMarketMutation.mutateAsync({
        connection,
        signer,
        marketPda: built.marketPda,
        createIxs: built.tx.instructions,
        amountUsdc: l0,
        collateralMint,
        onStepUpdate: (steps) =>
          useToastStore
            .getState()
            .upsertMilestoneToast(toastId, steps, undefined, "Create Prediction Market"),
      });
      onCreated(built.marketPda.toBase58());
      onClose();
    } catch (err: any) {
      if (err instanceof InsufficientTradingSolError) {
        setNeedsSolTopUp(true);
      }
      setError(err?.message || "Failed to create permissionless prediction market.");
    }
  };

  return (
    <Modal open onClose={onClose} size="lg" backdropBlur={false} className="max-w-xl">
      <ModalHeader
        title="Create Prediction Market"
        subtitle="Permissionless & trustless: PDA resolver_authority locked on-chain."
        onClose={onClose}
        closeLabel="Close modal"
        className="border-b border-border pb-3"
      />

      <Tabs
        variant="segmented"
        fullWidth
        className="mt-4"
        value={tab}
        onChange={setTab}
        items={[
          {
            value: "crypto",
            label: (
              <>
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
                Crypto (CoinGecko)
              </>
            ),
          },
          {
            value: "stock",
            label: (
              <>
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M3 3v18h18" />
                  <path d="m19 9-5 5-4-4-3 3" />
                </svg>
                Stock (CoinGecko)
              </>
            ),
          },
          {
            value: "event",
            label: (
              <>
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
                Event (zkTLS)
              </>
            ),
          },
        ]}
      />

      <form onSubmit={handleCreate} className="mt-4 flex flex-col gap-3.5 text-xs">
        {tab === "crypto" ? (
          <>
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                Asset (Top {cryptoCatalog.length} CoinGecko)
              </label>
              <Select
                value={selectedCryptoItem?.id || selectedCryptoCgId}
                onChange={handleSelectAsset}
                options={cryptoCatalog.map((c) => ({
                  value: c.id,
                  label: `${c.symbol} · ${c.name}`,
                  icon: c.image ? (
                    <img src={c.image} alt={c.symbol} className="h-4 w-4 rounded-full object-cover" />
                  ) : (
                    <TokenBadge symbol={c.symbol.toLowerCase()} size={16} />
                  ),
                }))}
                className="w-full py-2"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">Condition</label>
              <Select
                value={isGreaterOrEqual ? "gte" : "lt"}
                onChange={(val) => setIsGreaterOrEqual(val === "gte")}
                options={[
                  { value: "gte", label: ">= At or Above Target" },
                  { value: "lt", label: "< Below Target" },
                ]}
                className="w-full py-2"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-muted">Target Price ($)</label>
                  <span className="font-mono text-[10.5px] text-mint">
                    Spot ${activeSpot.toLocaleString("en-US", { maximumFractionDigits: 2 })}
                  </span>
                </div>
                <Input
                  type="number"
                  step="any"
                  min="0.01"
                  value={targetPrice}
                  onChange={(e) => handleTargetPriceChange(e.target.value)}
                  className="py-2 font-mono"
                  required
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-muted">
                  Distance from Current Price (%)
                </label>
                <div className="relative">
                  <Input
                    type="number"
                    step="any"
                    value={offsetPctInput}
                    onChange={(e) => handleOffsetPctChange(e.target.value)}
                    className="py-2 pr-8 font-mono"
                    placeholder="0"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs text-muted">
                    %
                  </span>
                </div>
              </div>
            </div>
          </>
        ) : tab === "stock" ? (
          <>
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                Tokenized Stock ({stockCatalog.length} xStocks · CoinGecko)
              </label>
              <Select
                value={selectedStockItem?.id || selectedStockCgId}
                onChange={(nextCgId) => {
                  const next = stockCatalog.find((s) => s.id === nextCgId);
                  setSelectedStockCgId(nextCgId);
                  setStockTicker(next?.symbol ?? nextCgId.toUpperCase());
                  setStockSpotUsd(next?.currentPrice ?? null);
                  if (next?.currentPrice) {
                    setStockTargetPrice(formatPriceInput(next.currentPrice));
                  }
                }}
                options={stockCatalog.map((s) => ({
                  value: s.id,
                  label: `${s.symbol} · ${s.name}`,
                  icon: s.image ? (
                    <img src={s.image} alt={s.symbol} className="h-4 w-4 rounded-full object-cover" />
                  ) : (
                    <TokenBadge symbol={s.symbol.toLowerCase()} size={16} />
                  ),
                }))}
                className="w-full py-2"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-muted">Condition</label>
                <Select
                  value={stockGreaterOrEqual ? "gte" : "lt"}
                  onChange={(val) => setStockGreaterOrEqual(val === "gte")}
                  options={[
                    { value: "gte", label: ">= At or Above Target" },
                    { value: "lt", label: "< Below Target" },
                  ]}
                  className="w-full py-2"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-muted">Target Price ($)</label>
                  <span className="font-mono text-[10.5px] text-mint">
                    Spot ${(stockSpotUsd ?? selectedStockItem?.currentPrice ?? 125).toFixed(2)}
                  </span>
                </div>
                <Input
                  type="number"
                  step="any"
                  min="0.01"
                  value={stockTargetPrice}
                  onChange={(e) => setStockTargetPrice(e.target.value)}
                  className="py-2 font-mono"
                  required
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-[10.5px] text-muted">
              <span>Oracle: TreaOracleFeed (CoinGecko Pull · On-chain)</span>
              <a
                href="https://www.coingecko.com/en/api"
                target="_blank"
                rel="noreferrer"
                className="text-mint hover:underline"
              >
                Data by CoinGecko
              </a>
            </div>
          </>
        ) : (
          <>
            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                Verified Off-Chain Source Preset
              </label>
              <ChipGroup
                options={EVENT_CATALYST_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
                value={eventPresetId}
                onChange={(id) => {
                  setEventPresetId(id);
                  const preset = EVENT_CATALYST_PRESETS.find((p) => p.id === id);
                  if (preset) {
                    setEventQuestion(preset.question);
                    setSourceUrl(preset.sourceUrl);
                    setMatchMode(preset.matchMode);
                    setResponseMatch(preset.responseMatch);
                  }
                }}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                Event Question (max 64 chars)
              </label>
              <Input
                type="text"
                maxLength={64}
                placeholder="e.g. Fed cuts rates >= 25bps in Dec?"
                value={eventQuestion}
                onChange={(e) => setEventQuestion(e.target.value)}
                className="py-2"
                required
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                Official Source URL (zkTLS)
              </label>
              <Input
                type="url"
                maxLength={128}
                placeholder="https://www.federalreserve.gov/newsevents/pressreleases/monetaryYYYYMMDDa.htm"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                className="py-2"
                required
              />
              {eventPresetId === "fed" && (
                <p className="mt-1 text-[10px] text-muted">
                  Direct FOMC statement URL pattern: <code className="text-ink">monetaryYYYYMMDDa.htm</code> (e.g.{" "}
                  <code className="text-ink">monetary20261209a.htm</code> for Dec 9).
                </p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-muted">
                  {matchMode === "keyword" ? "Exact Keyword / Text on Page" : "Response Match (Regex)"}
                </label>
                <div className="inline-flex rounded-md border border-border bg-surface p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setMatchMode("keyword")}
                    className={`rounded px-2 py-0.5 transition-colors cursor-pointer ${
                      matchMode === "keyword" ? "bg-card text-mint font-semibold" : "text-muted hover:text-ink"
                    }`}
                  >
                    Simple Text
                  </button>
                  <button
                    type="button"
                    onClick={() => setMatchMode("regex")}
                    className={`rounded px-2 py-0.5 transition-colors cursor-pointer ${
                      matchMode === "regex" ? "bg-card text-mint font-semibold" : "text-muted hover:text-ink"
                    }`}
                  >
                    Regex
                  </button>
                </div>
              </div>
              <Input
                type="text"
                maxLength={128}
                placeholder={
                  matchMode === "keyword"
                    ? "e.g. 25 basis points or Approved"
                    : 'e.g. "usd":(?<solUsd>[0-9.]+)'
                }
                value={responseMatch}
                onChange={(e) => setResponseMatch(e.target.value)}
                className={`py-2 ${matchMode === "regex" ? "font-mono" : ""}`}
                required
              />
              <p className="mt-1 text-[10px] text-muted">
                {matchMode === "keyword"
                  ? "Type the exact phrase expected on the source page; zkTLS converts it automatically."
                  : "Advanced: Reclaim zkFetch regex pattern verified against the HTTPS response."}
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                Winning Condition
              </label>
              <Select
                value={eventYesOnMatch ? "yes" : "no"}
                onChange={(val) => setEventYesOnMatch(val === "yes")}
                options={[
                  { value: "yes", label: "YES if source matches" },
                  { value: "no", label: "NO if source matches" },
                ]}
                className="w-full py-2"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-[10.5px] text-muted">
              <span>
                Reclaim Org: <code className="text-mint">{RECLAIM_ORG_ID}</code>
              </span>
              <span>
                Program: <code className="text-ink">{PERP_PM_RESOLVER_PROGRAM_ID.slice(0, 8)}...</code>
              </span>
            </div>
          </>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-medium text-muted">Expiry Horizon (min 5m)</label>
            <span className={`font-mono text-[10.5px] ${resolvedExpirySecs < MIN_USER_EXPIRY_SECS ? "text-red" : "text-muted"}`}>
              {resolvedExpirySecs < MIN_USER_EXPIRY_SECS
                ? "Min 5m required"
                : `Expires in ${formatDurationCompact(resolvedExpirySecs)}`}
            </span>
          </div>
          <ChipGroup<string | number>
            options={[
              ...EXPIRY_PRESETS.map((p) => ({ value: p.secs, label: p.label })),
              { value: "custom", label: "Custom" },
            ]}
            value={expiryMode === "custom" ? "custom" : expirySecs}
            onChange={(val) => {
              if (val === "custom") {
                setExpiryMode("custom");
              } else {
                const secs = Number(val);
                setExpiryMode("preset");
                setExpirySecs(secs);
                setCustomDateTime(toLocalDateTimeInput(Date.now() + secs * 1000));
              }
            }}
          />
          <input
            type="datetime-local"
            value={customDateTime}
            min={toLocalDateTimeInput(Date.now() + MIN_USER_EXPIRY_SECS * 1000)}
            onChange={(e) => {
              setExpiryMode("custom");
              setCustomDateTime(e.target.value);
            }}
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-ink outline-none focus:border-mint [color-scheme:dark]"
            required
          />
        </div>

        <div>
          <label className="mb-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
            <TokenBadge symbol="usdc" size={14} />
            <span>Initial Liquidity L0 (min {MIN_INITIAL_LIQUIDITY_USDC} USDC)</span>
          </label>
          <Input
            type="number"
            min={MIN_INITIAL_LIQUIDITY_USDC}
            step="any"
            value={initialLiquidity}
            onChange={(e) => setInitialLiquidity(e.target.value)}
            className="py-2 font-mono"
            required
          />
        </div>

        {error && (
          <div className="space-y-2">
            <AlertBanner variant="error">{error}</AlertBanner>
            {needsSolTopUp && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={toppingUpSol}
                onClick={handleTopUpSol}
                className="w-full"
              >
                {toppingUpSol
                  ? "Topping up SOL..."
                  : isSurfpoolRpc()
                    ? "Airdrop 1 SOL to Trading Account"
                    : "Top Up 0.05 SOL from Main Wallet"}
              </Button>
            )}
          </div>
        )}

        <div className="mt-2 flex items-center justify-end gap-2">
          <Button variant="secondary" size="md" onClick={onClose}>
            Cancel
          </Button>
          {gateState === "disconnected" ? (
            <Button type="button" variant="primary" size="md" onClick={openConnectWallet}>
              Connect Wallet
            </Button>
          ) : gateState === "locked" ? (
            <Button type="button" variant="primary" size="md" onClick={openEstablishModal}>
              Establish Connection
            </Button>
          ) : (
            <Button type="submit" variant="primary" size="md" disabled={submitting}>
              {submitting ? "Deploying..." : "Create & Seed Market"}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}

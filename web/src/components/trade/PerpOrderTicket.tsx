import React, { useEffect, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useTradingSessionGate } from "../../hooks/useTradingSessionGate";
import {
  AccountTypeDialog,
  LeverageDialog,
  MarginModeDialog,
  type AccountType,
  type MarginMode,
} from "./MarginModeModal";
import { AlertBanner, Modal, ModalBody, ModalHeader, Select, Tabs, TradeInput } from "../ui";
import { ShieldIcon, TokenBadge } from "../ui/Icons";
import { OutcomeCard } from "../outcomes/OutcomeCard";
import type { MarketListItem } from "../../lib/predictive";
import { OrderSideToggle } from "./OrderSideToggle";

export const PRO_ORDER_TYPES = [
  "Chase",
  "Scale",
  "Stop Limit",
  "Stop Market",
  "Take Limit",
  "Take Market",
  "Trailing Stop",
  "TWAP",
] as const;

type OrderKind = "Market" | "Limit" | (typeof PRO_ORDER_TYPES)[number];

interface PerpOrderTicketProps {
  displaySymbol: string;
  equityAsset: string | null;
  effectiveAddress: string;
  freeVelocityUsdt?: number;
  currentPositionUnits?: number;
  solPriceUsd?: number;
  side: "long" | "short";
  onChangeSide: (side: "long" | "short") => void;
  leverage: number;
  onChangeLeverage: (leverage: number) => void;
  collateralUsdc: number;
  onChangeCollateralUsdc: (val: number) => void;
  sizePct: number;
  onChangeSizePct: (pct: number) => void;
  hedgeEnabled: boolean;
  onChangeHedgeEnabled: (enabled: boolean) => void;
  hedgeAmountMusdc: number;
  onChangeHedgeAmountMusdc: (val: number) => void;
  recommendedOutcome: string;
  recommendedStrikeUsd: number;
  notionalUsd: number;
  estimatedLiquidationPriceUsd: number;
  hedgeMaxPayoutOut?: number | null;
  hedgeMarketTitle?: string;
  hedgeMarketKey?: string;
  hedgeSelectedSide?: "yes" | "no";
  hedgeIsLiquidationGuard?: boolean;
  liquidationGuardMarkets?: Array<{ key: string; title: string; subtitle?: string; market?: MarketListItem }>;
  eventCatalystMarkets?: Array<{ key: string; title: string; subtitle?: string; market?: MarketListItem }>;
  chainNow?: number;
  onSelectHedgeMarket?: (key: string, side?: "yes" | "no") => void;
  selectedBookPrice?: { price: number; decimals?: number; nonce: number } | null;
  submitting: boolean;
  onSubmit: (opts?: {
    orderType: "market" | "limit";
    orderTypeCode?: number;
    limitPriceUsd?: number;
    tpPriceUsd?: number;
    slPriceUsd?: number;
    reduceOnly?: boolean;
    marginMode?: MarginMode;
    postOnly?: 0 | 1 | 2 | 3;
  }) => void;
}

function WarmCheckbox({
  checked,
  disabled = false,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label
      className={`flex items-center gap-2 text-[11px] text-muted ${
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span className="flex h-4 w-4 items-center justify-center rounded-[5px] border-2 border-border-hover bg-transparent transition-all duration-150 peer-checked:border-gold-ink [&>span]:scale-0 [&>span]:opacity-0 peer-checked:[&>span]:scale-100 peer-checked:[&>span]:opacity-100">
        <span className="h-2 w-2 rounded-[2.5px] bg-gold-ink transition-all duration-150" />
      </span>
      <span>{label}</span>
    </label>
  );
}

export function PerpOrderTicket({
  displaySymbol,
  equityAsset,
  effectiveAddress,
  freeVelocityUsdt = 0,
  currentPositionUnits = 0,
  solPriceUsd = 140,
  side,
  onChangeSide,
  leverage,
  onChangeLeverage,
  collateralUsdc,
  onChangeCollateralUsdc,
  sizePct,
  onChangeSizePct,
  hedgeEnabled,
  onChangeHedgeEnabled,
  hedgeAmountMusdc,
  onChangeHedgeAmountMusdc,
  recommendedOutcome,
  recommendedStrikeUsd,
  notionalUsd,
  estimatedLiquidationPriceUsd,
  hedgeMaxPayoutOut,
  hedgeMarketTitle,
  hedgeMarketKey,
  hedgeSelectedSide,
  hedgeIsLiquidationGuard,
  liquidationGuardMarkets = [],
  eventCatalystMarkets = [],
  chainNow,
  onSelectHedgeMarket,
  selectedBookPrice = null,
  submitting,
  onSubmit,
}: PerpOrderTicketProps) {
  const { walletBalance, agentWallet } = useAppStore();
  const { gateState, openConnectWallet, openEstablishModal } = useTradingSessionGate();
  const baseAsset = displaySymbol.split("-")[0] || "SOL";

  const [marginMode, setMarginMode] = useState<MarginMode>("Cross");
  const [accountType, setAccountType] = useState<AccountType>("Default");
  const [hedgeDialogOpen, setHedgeDialogOpen] = useState(false);
  const [hedgeFilterTab, setHedgeFilterTab] = useState<"all" | "event" | "guard">("all");
  const [hedgeSearchQuery, setHedgeSearchQuery] = useState("");
  const [marginModalOpen, setMarginModalOpen] = useState(false);
  const [leverageModalOpen, setLeverageModalOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  const [orderKind, setOrderKind] = useState<OrderKind>("Market");
  const [proMenuOpen, setProMenuOpen] = useState(false);
  const [limitPrice, setLimitPrice] = useState<string>("");
  const [sizeUnit, setSizeUnit] = useState<"ASSET" | "USDC">("USDC");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [collateralAsset] = useState<"USDC">("USDC");
  const [tif, setTif] = useState<"GTC" | "IOC" | "ALO">("GTC");
  const [tpslEnabled, setTpslEnabled] = useState(false);
  const [tpMode, setTpMode] = useState<"price" | "gain">("price");
  const [slMode, setSlMode] = useState<"price" | "loss">("price");
  const [tpPrice, setTpPrice] = useState("");
  const [tpGain, setTpGain] = useState("");
  const [slPrice, setSlPrice] = useState("");
  const [slLoss, setSlLoss] = useState("");
  const [sizeInput, setSizeInput] = useState(String(collateralUsdc));
  const [hedgeStakeInput, setHedgeStakeInput] = useState(String(hedgeAmountMusdc));

  useEffect(() => {
    if (!selectedBookPrice || !Number.isFinite(selectedBookPrice.price) || selectedBookPrice.price <= 0) {
      return;
    }
    const decimals = selectedBookPrice.decimals ?? 2;
    setLimitPrice(selectedBookPrice.price.toFixed(decimals));
    setOrderKind((prev) => (prev === "Market" ? "Limit" : prev));
  }, [selectedBookPrice]);

  const formatSizeForUnit = (usdc: number, unit: "ASSET" | "USDC") => {
    if (unit === "ASSET") {
      return solPriceUsd > 0
        ? String(Number(((usdc * leverage) / solPriceUsd).toFixed(4)))
        : "0";
    }
    return String(Number(usdc.toFixed(2)));
  };

  useEffect(() => {
    const expectedFromInput = (raw: string) => {
      const n = Number(raw);
      if (Number.isNaN(n)) return NaN;
      return sizeUnit === "ASSET" && solPriceUsd > 0 ? (n * solPriceUsd) / leverage : n;
    };
    setSizeInput((prev) => {
      const cur = expectedFromInput(prev);
      return Math.abs(cur - collateralUsdc) < 0.01
        ? prev
        : formatSizeForUnit(collateralUsdc, sizeUnit);
    });
  }, [collateralUsdc, sizeUnit, solPriceUsd, leverage]);

  useEffect(() => {
    setHedgeStakeInput((prev) =>
      Number(prev) === hedgeAmountMusdc ? prev : String(hedgeAmountMusdc)
    );
  }, [hedgeAmountMusdc]);

  const handleSizeInputChange = (raw: string) => {
    setSizeInput(raw);
    const parsed = Number(raw);
    if (raw.trim() === "") {
      onChangeCollateralUsdc(0);
      onChangeSizePct(0);
      return;
    }
    if (!Number.isNaN(parsed) && parsed >= 0) {
      const nextCollateral =
        sizeUnit === "ASSET" && solPriceUsd > 0
          ? Number(((parsed * solPriceUsd) / leverage).toFixed(2))
          : parsed;
      onChangeCollateralUsdc(nextCollateral);
      const nextPct =
        maxMarginUsd > 0
          ? Math.min(100, Math.max(0, Math.round((nextCollateral / maxMarginUsd) * 100)))
          : 0;
      onChangeSizePct(nextPct);
    }
  };

  const handleSizeUnitChange = (nextUnit: "ASSET" | "USDC") => {
    setSizeUnit(nextUnit);
    setSizeInput(formatSizeForUnit(collateralUsdc, nextUnit));
  };

  const handleTpValueChange = (raw: string) => {
    if (tpMode === "price") {
      setTpPrice(raw);
      return;
    }
    setTpGain(raw);
    const pct = Number(raw);
    if (!Number.isNaN(pct) && pct > 0 && solPriceUsd > 0) {
      const factor = side === "long" ? 1 + pct / (100 * leverage) : 1 - pct / (100 * leverage);
      setTpPrice(Math.max(0.01, solPriceUsd * factor).toFixed(2));
    } else if (raw.trim() === "") {
      setTpPrice("");
    }
  };

  const handleSlValueChange = (raw: string) => {
    if (slMode === "price") {
      setSlPrice(raw);
      return;
    }
    setSlLoss(raw);
    const pct = Number(raw);
    if (!Number.isNaN(pct) && pct > 0 && solPriceUsd > 0) {
      const factor = side === "long" ? 1 - pct / (100 * leverage) : 1 + pct / (100 * leverage);
      setSlPrice(Math.max(0.01, solPriceUsd * factor).toFixed(2));
    } else if (raw.trim() === "") {
      setSlPrice("");
    }
  };

  const usdcBal = agentWallet?.splBalances?.usdc ?? walletBalance?.usdc ?? 0;
  const availableUsdc = usdcBal + freeVelocityUsdt;
  const maxMarginUsd = availableUsdc;
  const exceedsBalance = !equityAsset && collateralUsdc > maxMarginUsd;
  const isProSelected = PRO_ORDER_TYPES.includes(orderKind as (typeof PRO_ORDER_TYPES)[number]);

  return (
    <div className="flex flex-1 flex-col gap-3 rounded-xl border border-border bg-card p-3.5">
      <div className="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          onClick={() => setMarginModalOpen(true)}
          className="cursor-pointer rounded-md border border-border/70 bg-surface/65 px-2 py-1.5 text-[11px] font-semibold text-ink/90 transition-all duration-150 hover:border-border-hover hover:bg-hover/60 active:scale-[0.98]"
        >
          {marginMode}
        </button>
        <button
          type="button"
          onClick={() => setLeverageModalOpen(true)}
          className="cursor-pointer rounded-md border border-border/70 bg-surface/65 px-2 py-1.5 font-mono text-[11px] font-semibold text-ink/90 transition-all duration-150 hover:border-border-hover hover:bg-hover/60 active:scale-[0.98]"
        >
          {leverage}x
        </button>
        <button
          type="button"
          onClick={() => setAccountModalOpen(true)}
          className="truncate cursor-pointer rounded-md border border-border/70 bg-surface/65 px-2 py-1.5 text-[11px] font-semibold text-ink/90 transition-all duration-150 hover:border-border-hover hover:bg-hover/60 active:scale-[0.98]"
          title={`Account Type: ${accountType}`}
        >
          {accountType}
        </button>
      </div>

      {/* ORDER TYPE TABS: MARKET | LIMIT | PRO DROPDOWN */}
      <div className="relative flex w-full items-center border-b border-border text-xs font-semibold">
        {(["Market", "Limit"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => {
              setOrderKind(tab);
              setProMenuOpen(false);
            }}
            className={`flex-1 cursor-pointer border-b-2 bg-transparent pb-2 text-center transition-colors ${orderKind === tab
              ? "border-mint text-mint"
              : "border-transparent text-muted hover:text-ink"
              }`}
          >
            {tab}
          </button>
        ))}

        <div className="relative flex-1">
          <button
            type="button"
            onClick={() => setProMenuOpen((prev) => !prev)}
            className={`w-full cursor-pointer border-b-2 bg-transparent pb-2 text-center transition-colors ${isProSelected
              ? "border-mint text-mint"
              : "border-transparent text-muted hover:text-ink"
              }`}
          >
            {isProSelected ? orderKind : "Pro"} ▾
          </button>
          {proMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setProMenuOpen(false)} />
              <div className="absolute right-0 top-full z-40 mt-1 w-36 rounded-lg border border-border bg-card p-1 shadow-xl">
                {PRO_ORDER_TYPES.map((proType) => (
                  <button
                    key={proType}
                    type="button"
                    onClick={() => {
                      setOrderKind(proType);
                      setProMenuOpen(false);
                    }}
                    className={`block w-full cursor-pointer rounded px-2.5 py-1.5 text-left text-[11px] transition-colors ${orderKind === proType
                      ? "bg-mint/15 font-semibold text-mint"
                      : "text-ink hover:bg-hover"
                      }`}
                  >
                    {proType}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* LONG / SHORT TOGGLE */}
      <OrderSideToggle side={side} onChangeSide={onChangeSide} />

      {/* AVAILABLE TO TRADE (PURE STABLECOIN COLLATERAL) */}
      <div className="flex flex-col gap-1.5 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 text-muted">Available USD Balance</span>
          <div
            className="flex flex-wrap items-center justify-end gap-1.5 font-mono tabular-nums"
            title={`USDC ${usdcBal.toFixed(2)}`}
          >
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-surface/65 px-2.5 py-1 text-xs font-medium text-ink/95">
              <TokenBadge symbol="usdc" size={14} />
              <span>{usdcBal.toFixed(2)}</span>
            </span>
          </div>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Current Position</span>
          <span className="font-mono text-ink">
            {currentPositionUnits.toFixed(4)} {baseAsset}
          </span>
        </div>
      </div>

      {/* PRICE INPUT (FOR LIMIT / PRO) */}
      {orderKind !== "Market" && (
        <TradeInput
          label="Price"
          value={limitPrice}
          onChange={setLimitPrice}
          unitLabel="USDC"
        />
      )}

      <div>
        <TradeInput
          label="Size"
          value={sizeInput}
          onChange={handleSizeInputChange}
          options={[
            {
              value: "USDC",
              label: "USDC",
              description: "Order size in USDC",
            },
            {
              value: "ASSET",
              label: baseAsset,
              description: `Order size in ${baseAsset}`,
            },
          ]}
          selectedOption={sizeUnit}
          onSelectOption={handleSizeUnitChange}
        />
        <div className="mt-2 flex items-center gap-2">
             <div className="relative flex h-5 w-full items-center select-none">
              <div className="pointer-events-none relative h-1 w-full rounded-full bg-border">
                <div
                  className="h-full rounded-full bg-mint"
                  style={{ width: `${Math.min(100, Math.max(0, sizePct))}%` }}
                />
              </div>
              <div className="pointer-events-none absolute inset-x-0 flex items-center justify-between px-[1px]">
                {[0, 25, 50, 75, 100].map((mark) => {
                  const isPassed = sizePct >= mark;
                  return (
                    <div
                      key={mark}
                      className={`h-2.5 w-2.5 rotate-45 border transition-colors ${isPassed
                          ? "border-mint bg-mint"
                          : "border-border-hover bg-card"
                        }`}
                    />
                  );
                })}
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={sizePct}
                onChange={(e) => {
                  const pct = Number(e.target.value);
                  onChangeSizePct(pct);
                  const scaled = Number(((maxMarginUsd * pct) / 100).toFixed(2));
                  const nextCollateral = maxMarginUsd >= 5 && pct > 0 ? Math.max(5, scaled) : scaled;
                  onChangeCollateralUsdc(nextCollateral);
                  setSizeInput(formatSizeForUnit(nextCollateral, sizeUnit));
                }}
                className="cex-slider absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
              />
            </div>
        </div>
      </div>

      {/* REDUCE ONLY + TIF */}
      <div className="flex items-center justify-between text-[11px]">
        <WarmCheckbox
          checked={reduceOnly}
          onChange={setReduceOnly}
          label="Reduce Only"
        />
        <div className="flex items-center gap-1.5">
          <span className="text-muted">TIF</span>
          <Select
            value={tif}
            onChange={setTif}
            size="sm"
            align="right"
            menuMinWidth={88}
            options={[
              { value: "GTC", label: "GTC" },
              { value: "IOC", label: "IOC" },
              { value: "ALO", label: "ALO" },
            ]}
            className="bg-card px-1.5 py-0.5 font-mono text-[10.5px]"
          />
        </div>
      </div>

      {/* TAKE PROFIT / STOP LOSS CHECKLIST + 4-COLUMN INPUTS */}
      <div className="flex flex-col gap-2">
        <WarmCheckbox
          checked={tpslEnabled}
          onChange={setTpslEnabled}
          label="Take Profit / Stop Loss"
        />
        {tpslEnabled && (
          <div className="grid grid-cols-1 gap-2">
            <TradeInput
              label="TP"
              value={tpMode === "price" ? tpPrice : tpGain}
              onChange={handleTpValueChange}
              accent="mint"
              options={[
                {
                  value: "price",
                  label: "Price (USDC)",
                  description: "Execute your TP based on the asset price",
                },
                {
                  value: "gain",
                  label: "Gain (%)",
                  description: "Set TP price based on estimated gain %",
                },
              ]}
              selectedOption={tpMode}
              onSelectOption={setTpMode}
            />
            <TradeInput
              label="SL"
              value={slMode === "price" ? slPrice : slLoss}
              onChange={handleSlValueChange}
              accent="red"
              options={[
                {
                  value: "price",
                  label: "Price (USDC)",
                  description: "Execute your SL based on the asset price",
                },
                {
                  value: "loss",
                  label: "Loss (%)",
                  description: "Set SL price based on estimated loss %",
                },
              ]}
              selectedOption={slMode}
              onSelectOption={setSlMode}
            />
          </div>
        )}
      </div>

      {/* PROTECTION HEDGE */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <WarmCheckbox
            checked={Boolean(equityAsset) || hedgeEnabled}
            disabled={Boolean(equityAsset)}
            onChange={onChangeHedgeEnabled}
            label="Wick Liquidation Shield"
          />
        </div>
        {(hedgeEnabled || equityAsset) && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => setHedgeDialogOpen(true)}
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-[11px] transition-colors ${
                hedgeMarketTitle
                  ? "border-border bg-surface hover:border-mint/60 hover:bg-card"
                  : "border-amber-500/40 bg-amber-500/10 hover:border-amber-400/60"
              }`}
            >
              <span className={`min-w-0 truncate font-semibold ${hedgeMarketTitle ? "text-ink" : "text-amber-200"}`}>
                {hedgeMarketTitle || `No live liquid hedge market for ${baseAsset}`}
              </span>
              {hedgeMarketTitle && (
                <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px]">
                  <span
                    className={`font-semibold uppercase ${
                      (hedgeSelectedSide || recommendedOutcome) === "yes"
                        ? "text-mint"
                        : "text-red"
                    }`}
                  >
                    {(hedgeSelectedSide || recommendedOutcome).toUpperCase()}
                  </span>
                  <span className="text-muted">•</span>
                  <span className="text-muted">${hedgeAmountMusdc.toFixed(0)}</span>
                </span>
              )}
            </button>

            <TradeInput
              label="Shield Premium"
              value={hedgeStakeInput}
              onChange={(raw) => {
                setHedgeStakeInput(raw);
                const parsed = Number(raw);
                if (raw.trim() !== "" && !Number.isNaN(parsed) && parsed >= 1) {
                  onChangeHedgeAmountMusdc(parsed);
                }
              }}
              unitLabel="USDC"
            />
          </div>
        )}
      </div>

      <div className="mt-auto flex flex-col gap-3 pt-1">
        {exceedsBalance && (
          <AlertBanner variant="error">
            Insufficient {collateralAsset} collateral (max ${maxMarginUsd.toFixed(2)}).
          </AlertBanner>
        )}

        {/* SUBMIT BUTTON */}
        {gateState === "disconnected" ? (
          <button
            type="button"
            onClick={openConnectWallet}
            className="w-full cursor-pointer rounded-lg bg-mint px-4 py-2.5 text-xs font-bold text-surface transition-opacity hover:opacity-90"
          >
            Connect Wallet
          </button>
        ) : gateState === "locked" ? (
          <button
            type="button"
            onClick={openEstablishModal}
            className="w-full cursor-pointer rounded-lg bg-gold px-4 py-2.5 text-xs font-bold text-surface transition-opacity hover:opacity-90"
          >
            Establish Connection
          </button>
        ) : (
          <button
            type="button"
            disabled={submitting || exceedsBalance || ((hedgeEnabled || Boolean(equityAsset)) && !hedgeMarketTitle)}
            onClick={() => {
              const proIndex = PRO_ORDER_TYPES.indexOf(
                orderKind as (typeof PRO_ORDER_TYPES)[number]
              );
              const orderTypeCode = proIndex >= 0 ? proIndex + 1 : 0;
              onSubmit({
                orderType: orderKind === "Market" ? "market" : "limit",
                orderTypeCode,
                limitPriceUsd: orderKind === "Market" ? undefined : Number(limitPrice) || undefined,
                tpPriceUsd: tpslEnabled ? Number(tpPrice) || undefined : undefined,
                slPriceUsd: tpslEnabled ? Number(slPrice) || undefined : undefined,
                reduceOnly,
                marginMode,
                postOnly: tif === "ALO" ? 1 : 0,
              });
            }}
            className={`w-full cursor-pointer rounded-lg px-4 py-2.5 text-xs font-bold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${side === "long" ? "bg-mint text-surface" : "bg-red text-surface"
              }`}
          >
            {submitting
              ? "Confirming Transaction..."
              : exceedsBalance
                ? "Insufficient Balance"
                : (hedgeEnabled || Boolean(equityAsset)) && !hedgeMarketTitle
                  ? "No Matching Hedge Market"
                  : equityAsset
                    ? `Activate ${displaySymbol} Shield`
                    : hedgeEnabled
                      ? <span className="inline-flex items-center justify-center gap-1.5"><ShieldIcon /> <span>{side.toUpperCase()} + Shield</span></span>
                      : `${side.toUpperCase()}`}
          </button>
        )}

        {/* ORDER METRICS */}
        <div className="flex flex-col gap-1 font-mono text-[11px] text-muted">
          <div className="flex justify-between">
            <span>Liquidation Price</span>
            <span className="text-red">
              {estimatedLiquidationPriceUsd > 0 ? `$${estimatedLiquidationPriceUsd.toLocaleString()}` : "N/A"}
            </span>
          </div>
          <div className="flex justify-between">
            <span>Order Value</span>
            <span className="text-ink">{notionalUsd > 0 ? `$${notionalUsd.toFixed(2)}` : "N/A"}</span>
          </div>
          <div className="flex justify-between">
            <span>Margin Required</span>
            <span className="text-ink">{collateralUsdc > 0 ? `$${collateralUsdc.toFixed(2)}` : "N/A"}</span>
          </div>
          <div className="flex justify-between">
            <span>Fees</span>
            <span className="text-ink">0.0450% / 0.0150%</span>
          </div>
          {hedgeEnabled && hedgeMaxPayoutOut != null && hedgeMaxPayoutOut > 0 && (
            <>
              <div className="flex justify-between">
                <span>Est. Shield Payout</span>
                <span className="text-long">${hedgeMaxPayoutOut.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Margin Shield Coverage</span>
                <span className="text-long">
                  {collateralUsdc > 0
                    ? `${Math.min(100, Math.round((hedgeMaxPayoutOut / collateralUsdc) * 100))}%`
                    : "N/A"}
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* MODALS */}
      <MarginModeDialog
        open={marginModalOpen}
        mode={marginMode}
        onSelect={setMarginMode}
        onClose={() => setMarginModalOpen(false)}
      />
      <LeverageDialog
        open={leverageModalOpen}
        leverage={leverage}
        onChange={onChangeLeverage}
        onClose={() => setLeverageModalOpen(false)}
      />
      <AccountTypeDialog
        open={accountModalOpen}
        accountType={accountType}
        onSelect={setAccountType}
        onClose={() => setAccountModalOpen(false)}
      />

      <Modal
        open={hedgeDialogOpen}
        onClose={() => setHedgeDialogOpen(false)}
        size="2xl"
      >
        <ModalHeader
          title="Select Protection Hedge Market"
          onClose={() => setHedgeDialogOpen(false)}
        />
        <ModalBody className="space-y-3">
          {(() => {
            const q = hedgeSearchQuery.trim().toLowerCase();
            const matchesSearch = (m: { key: string; title: string }) =>
              !q || m.title.toLowerCase().includes(q) || m.key.toLowerCase().includes(q);
            const filteredGuard = liquidationGuardMarkets.filter(matchesSearch);
            const filteredEvent = eventCatalystMarkets.filter(matchesSearch);
            const visibleMarkets =
              hedgeFilterTab === "guard"
                ? filteredGuard
                : hedgeFilterTab === "event"
                  ? filteredEvent
                  : [...filteredGuard, ...filteredEvent];

            return (
              <>
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <Tabs
                    variant="segmented"
                    value={hedgeFilterTab}
                    onChange={setHedgeFilterTab}
                    items={[
                      {
                        value: "all",
                        label: `All (${filteredGuard.length + filteredEvent.length})`,
                      },
                      {
                        value: "event",
                        label: `Event Catalyst (${filteredEvent.length})`,
                      },
                      {
                        value: "guard",
                        label: `Liquidation Guard (${filteredGuard.length})`,
                      },
                    ]}
                  />
                  <input
                    type="search"
                    value={hedgeSearchQuery}
                    onChange={(e) => setHedgeSearchQuery(e.target.value)}
                    placeholder="Filter by title or PDA..."
                    className="h-8 w-full rounded-lg border border-border bg-card px-3 text-xs text-ink placeholder:text-muted focus:border-mint/60 focus:outline-none sm:w-64"
                  />
                </div>

                {visibleMarkets.length === 0 ? (
                  <div className="rounded-xl border border-border bg-surface px-4 py-8 text-center text-xs text-muted">
                    No matching hedge markets available.
                  </div>
                ) : (
                  <div className="grid max-h-[65vh] grid-cols-1 gap-3 overflow-y-auto pr-0.5 sm:grid-cols-2 lg:grid-cols-3">
                    {visibleMarkets.map((m) =>
                      m.market ? (
                        <OutcomeCard
                          key={m.key}
                          market={m.market}
                          chainNow={chainNow}
                          isSelected={hedgeMarketKey === m.key}
                          onSelect={() => {
                            onSelectHedgeMarket?.(m.key);
                            setHedgeDialogOpen(false);
                          }}
                          onPickOutcome={(outcome) => {
                            onSelectHedgeMarket?.(m.key, outcome);
                            setHedgeDialogOpen(false);
                          }}
                        />
                      ) : (
                        <button
                          key={m.key}
                          type="button"
                          onClick={() => {
                            onSelectHedgeMarket?.(m.key);
                            setHedgeDialogOpen(false);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left text-xs transition-colors ${
                            hedgeMarketKey === m.key
                              ? "border-mint/60 bg-mint/10 text-mint"
                              : "border-border bg-surface text-ink hover:border-border/80 hover:bg-card"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{m.title}</div>
                            {m.subtitle && (
                              <div className="mt-0.5 font-mono text-[10.5px] text-muted">
                                {m.subtitle}
                              </div>
                            )}
                          </div>
                        </button>
                      )
                    )}
                  </div>
                )}
              </>
            );
          })()}
        </ModalBody>
      </Modal>
    </div>
  );
}

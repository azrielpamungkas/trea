import { describe, expect, it } from "vitest";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  filterTickerOptions,
  PRIMARY_TABS,
  type TickerOption,
} from "../../components/trade/TickerSelectorPopover";
import { PRO_ORDER_TYPES } from "../../components/trade/PerpOrderTicket";
import { CoinGeckoAttribution } from "../../components/ui/CoinGeckoAttribution";
import { NAV_ITEMS, ROUTES } from "../../router";
import { TREA_TEST_USDC_MINT } from "../../config";
import {
  buildAllocateToPmAmmTx,
  buildClosePerpPositionTx,
  buildCreatePoolTx,
  buildDepositPoolTx,
  buildFillLimitIntentTx,
  buildMintTestUsdcTx,
  buildOpenPerpPositionTx,
  buildPoolOrderBookLadder,
  buildWithdrawPoolTx,
  computePerpHedgeQuote,
  computePerpLiquidationPrice,
  computePerpPnlAndEquity,
  computeTreaPoolSharePrice,
  TREA_PERPS_PROGRAM_ID,
  TREA_POOLS_PROGRAM_ID,
  type TreaPoolState,
} from "../trea-perps";
import { PriceCollarGuard } from "../priceCollar";
import { matchesAssetFilter } from "../outcomeCategories";
import { deriveTreaOraclePriceFeedPda, TRACKED_ORACLE_FEEDS } from "../trea-oracle";

const FAKE_CONN = {
  getLatestBlockhash: async () => ({
    blockhash: "11111111111111111111111111111111",
    lastValidBlockHeight: 100,
  }),
} as unknown as Connection;

describe("UI Features E2E Suite (all pages)", () => {
  describe("/trade — TickerSelectorPopover tabs, search, favorites, sort", () => {
    const sampleItems: TickerOption[] = [
      { symbol: "solana", pair: "SOL-PERP", badge: "sol", category: "Crypto", leverageLabel: "20x", venue: "TreaPerps" },
      { symbol: "bitcoin", pair: "BTC-PERP", badge: "btc", category: "Crypto", leverageLabel: "20x", venue: "TreaPerps" },
      { symbol: "nvidia-xstock", pair: "NVDAX-PERP", badge: "nvdax", category: "xStocks", leverageLabel: "20x", venue: "TreaPerps" },
      { symbol: "OUT:mkt1", pair: "SOL > $200", badge: "sol", category: "Outcomes", leverageLabel: "pm-AMM", venue: "pm-AMM" },
    ];

    it("supports all 5 popover tabs (Favorites, All, Futures, xStocks, Prediction)", () => {
      expect(PRIMARY_TABS).toEqual(["Favorites", "All", "Futures", "xStocks", "Prediction"]);

      expect(filterTickerOptions({ items: sampleItems, activeTab: "All", favorites: [], query: "", sortAsc: false })).toHaveLength(4);
      expect(filterTickerOptions({ items: sampleItems, activeTab: "Futures", favorites: [], query: "", sortAsc: false }).map((x) => x.symbol)).toEqual(["solana", "bitcoin"]);
      expect(filterTickerOptions({ items: sampleItems, activeTab: "xStocks", favorites: [], query: "", sortAsc: false }).map((x) => x.symbol)).toEqual(["nvidia-xstock"]);
      expect(filterTickerOptions({ items: sampleItems, activeTab: "Prediction", favorites: [], query: "", sortAsc: false }).map((x) => x.symbol)).toEqual(["OUT:mkt1"]);
      expect(filterTickerOptions({ items: sampleItems, activeTab: "Favorites", favorites: ["nvidia-xstock"], query: "", sortAsc: false }).map((x) => x.symbol)).toEqual(["nvidia-xstock"]);
    });

    it("filters by search query and sorts ascending by pair", () => {
      const searched = filterTickerOptions({ items: sampleItems, activeTab: "All", favorites: [], query: "nvda", sortAsc: false });
      expect(searched.map((x) => x.pair)).toEqual(["NVDAX-PERP"]);

      const sorted = filterTickerOptions({ items: sampleItems, activeTab: "All", favorites: [], query: "", sortAsc: true });
      expect(sorted.map((x) => x.pair)).toEqual(["BTC-PERP", "NVDAX-PERP", "SOL > $200", "SOL-PERP"]);
    });
  });

  describe("/trade — PerpOrderTicket (Leverage, Pro modes, TWAP, Limit, TP/SL, Collar)", () => {
    it("exposes all 8 Pro order types including TWAP, Scale, Chase, Stop/Take", () => {
      expect(PRO_ORDER_TYPES).toEqual([
        "Chase",
        "Scale",
        "Stop Limit",
        "Stop Market",
        "Take Limit",
        "Take Market",
        "Trailing Stop",
        "TWAP",
      ]);
    });

    it("computes leverage-clamped quote (1x-20x), liquidation price, and hedge recommendation", () => {
      const qLong = computePerpHedgeQuote({
        asset: "SOL",
        side: "long",
        entryPriceUsd: 100,
        leverage: 10,
        collateralUsdc: 50,
      });
      expect(qLong.notionalUsd).toBe(500);
      expect(qLong.recommendedOutcome).toBe("no");
      expect(qLong.estimatedLiquidationPriceUsd).toBeLessThan(100);

      const qClamped = computePerpHedgeQuote({
        asset: "BTC",
        side: "short",
        entryPriceUsd: 50_000,
        leverage: 99,
        collateralUsdc: 100,
      });
      expect(qClamped.leverage).toBe(20);
      expect(qClamped.notionalUsd).toBe(2000);
      expect(qClamped.recommendedOutcome).toBe("yes");
    });

    it("validates pre-trade price collar and builds open/close/limit txs with slippage bounds", async () => {
      const guard = new PriceCollarGuard({ assetClass: "crypto" });
      const check = guard.evaluatePreTrade({
        venues: [
          { venue: "TreaOracle", priceUsd: 100 },
          { venue: "CoinGecko", priceUsd: 100.2 },
        ],
        orderPriceUsd: 100.5,
      });
      expect(check.ok).toBe(true);

      const owner = Keypair.generate();
      const mint = new PublicKey(TREA_TEST_USDC_MINT);
      const { tx: openTx, positionPda } = await buildOpenPerpPositionTx({
        connection: FAKE_CONN,
        owner: owner.publicKey,
        poolId: 0,
        collateralMint: mint,
        cgId: "solana",
        posId: 1001,
        isLong: true,
        collateralUsdc: 25,
        leverage: 10,
        acceptablePriceUsd: 102,
      });
      expect(openTx.instructions[1].programId.toBase58()).toBe(TREA_PERPS_PROGRAM_ID);

      const closeTx = await buildClosePerpPositionTx({
        connection: FAKE_CONN,
        owner: owner.publicKey,
        poolId: 0,
        collateralMint: mint,
        cgId: "solana",
        positionPda,
        acceptablePriceUsd: 98,
      });
      expect(closeTx.instructions[0].programId.toBase58()).toBe(TREA_PERPS_PROGRAM_ID);

      const { tx: limitTx } = await buildFillLimitIntentTx({
        connection: FAKE_CONN,
        relayer: Keypair.generate().publicKey,
        traderKp: owner,
        poolId: 0,
        collateralMint: mint,
        cgId: "solana",
        posId: 1002,
        isLong: false,
        collateralUsdc: 25,
        leverage: 5,
        limitPriceUsd: 105,
        expiryTs: 1_900_000_000,
      });
      expect(limitTx.instructions).toHaveLength(2);
    });

    it("computes pool orderbook ladder, PnL, and liquidation math", () => {
      const book = buildPoolOrderBookLadder({
        spotPriceUsd: 150,
        availableLiquidityUsd: 40_000,
        spreadBps: 10,
        levels: 12,
      });
      expect(book.asks).toHaveLength(12);
      expect(book.bids).toHaveLength(12);
      expect(computePerpLiquidationPrice({ entryPriceUsd: 150, collateralUsdc: 100, sizeUsd: 1000, maintMarginBps: 100, isLong: true })).toBe(136.5);
      const pnl = computePerpPnlAndEquity({ isLong: true, collateralUsdc: 100, sizeUsd: 1000, entryPriceUsd: 100, markPriceUsd: 105 });
      expect(pnl.pnlUsd).toBeCloseTo(50, 6);
    });
  });

  describe("/outcomes — Category filters", () => {
    it("matches CRYPTO, STOCK, EVENT, SOL, BTC, ETH filters", () => {
      expect(matchesAssetFilter("SOL > $200 by Dec 31", "SOL")).toBe(true);
      expect(matchesAssetFilter("SOL > $200 by Dec 31", "CRYPTO")).toBe(true);
      expect(matchesAssetFilter("NVDAX >= $150", "STOCK")).toBe(true);
      expect(matchesAssetFilter("Will Fed cut rates?", "EVENT")).toBe(true);
      expect(matchesAssetFilter("BTC > $100k", "ETH")).toBe(false);
    });
  });

  describe("/vaults — Unified trea_pools deposit, withdraw, create, and pm_amm allocation", () => {
    it("computes virtual share price and builds pool lifecycle transactions", async () => {
      const pool: TreaPoolState = {
        publicKey: Keypair.generate().publicKey,
        poolId: 1,
        poolKind: 1,
        operator: Keypair.generate().publicKey,
        collateralMint: new PublicKey(TREA_TEST_USDC_MINT),
        usdcVault: Keypair.generate().publicKey,
        totalUsdc: 30_000,
        reservedUsdc: 5_000,
        availableUsdc: 25_000,
        totalShares: 25_000_000_000n,
        operatorFeeBps: 1000,
        accruedOperatorFees: 0,
        realizedPnl: 5_000,
        paused: false,
      };
      expect(computeTreaPoolSharePrice(pool)).toBeCloseTo(1.2, 4);

      const user = Keypair.generate().publicKey;
      const mint = new PublicKey(TREA_TEST_USDC_MINT);
      const pmMarket = Keypair.generate().publicKey;

      const { tx: createTx } = await buildCreatePoolTx({ connection: FAKE_CONN, operator: user, poolId: 2, poolKind: 1, collateralMint: mint });
      expect(createTx.instructions[1].programId.toBase58()).toBe(TREA_POOLS_PROGRAM_ID);

      const depTx = await buildDepositPoolTx({ connection: FAKE_CONN, owner: user, poolId: 1, collateralMint: mint, amountUsdc: 100 });
      expect(depTx.instructions.length).toBeGreaterThanOrEqual(1);

      const wTx = await buildWithdrawPoolTx({ connection: FAKE_CONN, owner: user, poolId: 1, collateralMint: mint, shares: 1_000_000n });
      expect(wTx.instructions.length).toBeGreaterThanOrEqual(1);

      const allocTx = await buildAllocateToPmAmmTx({ connection: FAKE_CONN, operator: user, poolId: 1, collateralMint: mint, pmMarket, amountUsdc: 500 });
      expect(allocTx.instructions[0].programId.toBase58()).toBe(TREA_POOLS_PROGRAM_ID);
    });
  });

  describe("/oracle & /faucet — Feed PDA derivation & tUSDC faucet mint", () => {
    it("derives deterministic TreaOracle feed PDAs and builds tUSDC faucet mint tx", async () => {
      expect(TRACKED_ORACLE_FEEDS.length).toBeGreaterThanOrEqual(4);
      const pda1 = await deriveTreaOraclePriceFeedPda("solana");
      const pda2 = await deriveTreaOraclePriceFeedPda("solana");
      expect(pda1.equals(pda2)).toBe(true);

      const payer = Keypair.generate().publicKey;
      const faucetTx = await buildMintTestUsdcTx({
        connection: FAKE_CONN,
        payer,
        destinationOwner: payer,
        tusdcMint: new PublicKey(TREA_TEST_USDC_MINT),
        amountUsdc: 1000,
      });
      expect(faucetTx.instructions[1].programId.toBase58()).toBe(TREA_POOLS_PROGRAM_ID);
    });
  });

  describe("Global Shell — Router & Status Bar Attribution", () => {
    it("registers all 7 primary routes and renders CoinGeckoAttribution cleanly", () => {
      expect(NAV_ITEMS.map((i) => i.route)).toEqual([
        "trade",
        "outcomes",
        "vaults",
        "oracle",
        "explore",
        "portfolio",
        "leaderboard",
      ]);
      expect(ROUTES.trade).toBe("/trade");
      const html = renderToStaticMarkup(React.createElement(CoinGeckoAttribution, { prefix: "Data provided by" }));
      expect(html).toContain("CoinGecko");
    });
  });
});

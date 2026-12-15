# Feature Inventory & E2E Test Matrix

This document inventories every user-facing feature across all pages of the Solana Trading Agent web application and maps each feature to its automated Vitest unit/E2E test and Devnet/on-chain verification path.

---

## 1. `/trade` — Perpetuals, Options Hedge & Orderbook Terminal

Source: [trade.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/trade.page.tsx)

| Component / Area | Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|---|
| **Ticker Selector Popover** | Tabs: `Favorites`, `All`, `Futures`, `xStocks`, `Prediction` | [TickerSelectorPopover.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/TickerSelectorPopover.tsx) (`filterTickerOptions`) | `ui-features-e2e.test.ts` (tabs, search, favorite toggle, sort) |
| **Ticker Selector Popover** | Search by symbol/name/cgId, star favorite persistence, alphabetical sort, select Crypto/xStock/Prediction | `fetchCoinGeckoCatalog`, `saveUserFavorites` | `ui-features-e2e.test.ts` |
| **Token Ticker Header** | Live mark price, 24h change, funding/oracle badge, market stats | [TokenTickerHeader.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/TokenTickerHeader.tsx) | Covered by `trea-perps.test.ts` + `coingecko.ts` |
| **Trading Chart** | CoinGecko OHLCV candlesticks (`15m`, `30m`, `1h`, `4h`, `1d`), live mark line, open order overlays | [TokenTradingChart.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/TokenTradingChart.tsx) | `fetchCoinGeckoOhlc` + `ui-features-e2e.test.ts` |
| **OrderBook & Trades Panel** | Tabs (`Book` / `Trades`), Pool-backed 12-level bid/ask ladder, `nSigFigs` price grouping (`2`-`5`), click-to-fill limit price | [OrderBookPanel.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/OrderBookPanel.tsx), `buildPoolOrderBookLadder` | `trea-perps.test.ts` + `ui-features-e2e.test.ts` |
| **Order Ticket — Side & Mode** | `Long` / `Short` toggle, `Market` / `Limit` / `Pro` mode selector | [PerpOrderTicket.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/PerpOrderTicket.tsx), [OrderSideToggle.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/OrderSideToggle.tsx) | `ui-features-e2e.test.ts` |
| **Order Ticket — Pro Order Types** | `Chase`, `Scale`, `Stop Limit`, `Stop Market`, `Take Limit`, `Take Market`, `Trailing Stop`, `TWAP` | `PRO_ORDER_TYPES` in [PerpOrderTicket.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/PerpOrderTicket.tsx) | `ui-features-e2e.test.ts` |
| **Order Ticket — Leverage & Margin** | Leverage slider (`1x`-`20x`), `MarginModeDialog` (`Isolated` / `Cross`), `AccountTypeDialog`, `Size %` presets (`25%`, `50%`, `75%`, `100%`) | [MarginModeModal.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/MarginModeModal.tsx), `computePerpHedgeQuote` | `ui-features-e2e.test.ts` |
| **Order Ticket — TP/SL & Flags** | Take Profit (`tpPriceUsd`), Stop Loss (`slPriceUsd`), `Reduce-Only`, `Post-Only` TIF (`0`-`3`), pre-trade `PriceCollarGuard` | [priceCollar.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/priceCollar.ts) | `priceCollar.test.ts` + `ui-features-e2e.test.ts` |
| **Order Ticket — pm-AMM Shield Hedge** | Toggle Liquidation Guard / Event Catalyst hedge, select market & `YES`/`NO`, atomic perp + `pm_amm` swap | `buildOpenPerpPositionTx` + `executePmAmmSwapWithKeypair` | `trea-perps.test.ts` + `predictive.test.ts` |
| **Positions / Orders / History Table** | Tabs (`Positions`, `Open Orders`, `Outcomes`, `History`), live ROE%/PnL/Liq price, Close Position (`close_position`), Cancel Order, Fill Limit (`fill_limit_intent`) | [PositionsOrdersTable.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/PositionsOrdersTable.tsx), `computePerpPnlAndEquity`, `computePerpLiquidationPrice` | `trea-perps.test.ts` + `ui-features-e2e.test.ts` |
| **Account & Margin Sidebar** | Establish Trading Session (passkey/session key), Deposit (`SOL`/`USDC`/`tUSDC`), Withdraw, Portfolio & Free Margin summary | [AccountMarginSidebar.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/AccountMarginSidebar.tsx), [DepositModal.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/DepositModal.tsx), [WithdrawModal.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/trade/WithdrawModal.tsx) | `tradingAccount.test.ts` + `stableBalance.test.ts` |

---

## 2. `/outcomes` & `/outcomes/:pubkey` — Prediction Markets (`pm_amm` + `trea_hedge`)

Sources: [outcomes.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/outcomes.page.tsx), [outcome-detail.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/outcome-detail.page.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Status Tabs (`Live` / `All`)** | Filters tradeable vs resolved/expired `pm_amm` markets | `predictive.test.ts` + `ui-features-e2e.test.ts` |
| **Asset Category Pills** | `ALL`, `CRYPTO`, `STOCK`, `EVENT`, `SOL`, `BTC`, `ETH` (`matchesAssetFilter`) | `outcomeCategories.test.ts` |
| **View Mode & Search** | `Grid` / `Table` toggle + search by market title/pubkey | `ui-features-e2e.test.ts` |
| **Create Prediction Market Modal** | Crypto/Stock price market (`create_trea_oracle_market`) + Event zkTLS market (`create_event_market`), initial liquidity `L0`, expiry presets | [CreatePredictionMarketModal.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/outcomes/CreatePredictionMarketModal.tsx) | `trea-hedge` + `predictive.test.ts` |
| **Outcome Detail — Live Chart & Countdown** | `Live Price` vs `Implied Odds` chart tabs, CoinGecko 5s polling, expiry countdown | [OutcomeLiveChartPanel.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/outcomes/OutcomeLiveChartPanel.tsx) | `ui-features-e2e.test.ts` |
| **Outcome Detail — Buy/Sell YES/NO** | `quoteSwap`, `minOutput` slippage guard, `executePmAmmSwapWithKeypair`, `claimWinnings` | [OutcomeTradeCard.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/outcomes/OutcomeTradeCard.tsx) | `predictive.test.ts` |
| **Outcome Detail — Resolution & zkTLS** | `resolve_with_trea_oracle` / `resolve_with_zktls` via Reclaim proof | [ReclaimVerifyPanel.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/outcomes/ReclaimVerifyPanel.tsx) | `tests/reclaim-verification.test.ts` + `cargo test -p trea-hedge` |

---

## 3. `/vaults` & `/vaults/:vaultId` — Unified `trea_pools` Liquidity Vaults

Sources: [vaults.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/vaults.page.tsx), [vault-detail.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/vault-detail.page.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Pool Kind Tabs** | `All`, `Perp Backstop (0)`, `Outcome LP (1)`, `Strategy (2)` + search by pool ID/operator | `ui-features-e2e.test.ts` |
| **Deposit & Withdraw All** | `buildDepositPoolTx`, `buildWithdrawPoolTx`, virtual-share pricing (`computeTreaPoolSharePrice`) | `trea-perps.test.ts` + `cargo test -p trea-pools` |
| **Create Pool Modal** | `buildCreatePoolTx` with `PoolsRegistry` sequential `pool_id`, `pool_kind`, `operator_fee_bps` | `trea-perps.test.ts` + `ui-features-e2e.test.ts` |
| **Operator Allocate to pm-AMM** | `buildAllocateToPmAmmTx` (CPI `trea_pools::allocate_to_pm_amm` -> `pm_amm::deposit_liquidity`) | `ui-features-e2e.test.ts` |

---

## 4. `/oracle` — TreaOracle Feed Tracker

Source: [oracle.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/oracle.page.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Category Filter Tabs** | `ALL`, `CRYPTO`, `STOCK`, `PULLED` (on-chain PDAs only) + search by symbol/name/cgId | `ui-features-e2e.test.ts` |
| **Catalog & On-Chain PDA Read** | `fetchTreaOracleTrackerRows` (batched `getMultipleAccountsInfo` for 100+ Crypto + xStocks) | `ui-features-e2e.test.ts` |
| **Price Collar Status** | `PriceCollarGuard` comparing `CoinGecko` spot vs `TreaOracle` PDA (`verified`, `single_source`, `deviation_breach`) | `priceCollar.test.ts` |

---

## 5. `/explore` — On-Chain Trea Explorer

Source: [explore.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/explore.page.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Entity Tabs** | `All`, `Markets`, `Pools`, `Oracles`, `Positions` + search filter across PDAs | `ui-features-e2e.test.ts` |
| **Program Overview Cards** | Live counts & links to Solana Explorer for `trea_perps`, `trea_pools`, `trea_oracle`, `trea_hedge`, `pm_amm` | `ui-features-e2e.test.ts` |

---

## 6. `/portfolio` (alias `/faucet`) — Portfolio & Devnet `tUSDC` Faucet

Source: [portfolio.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/portfolio.page.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Target Wallet Toggle** | `Trading Account` vs `Main Wallet`, preset amounts (`100`, `1,000`, `10,000`, `50,000 tUSDC`) | `trea-perps.test.ts` + `ui-features-e2e.test.ts` |
| **Mint `tUSDC` Transaction** | `buildMintTestUsdcTx` (`trea_pools::mint_test_usdc` up to `100,000 tUSDC` per tx) | `trea-perps.test.ts` |

---

## 7. `/leaderboard` — Trader & Market Leaderboard

Source: [leaderboard.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/leaderboard.page.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Time Window & Sort Filters** | `24h` / `7d` / `30d` / `All`, sort by `totalPnl`, `winRate`, `volume`, copy wallet address | `ui-features-e2e.test.ts` |

---

## 8. Global Shell — Navigation, AI Agent Sidebar & Status Bar

Sources: [Navbar.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/layout/Navbar.tsx), [LeftSidebar.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/layout/LeftSidebar.tsx), [RpcStatusBar.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/RpcStatusBar.tsx)

| Feature / Interaction | Backing Implementation | Test Coverage |
|---|---|---|
| **Route Navigation** | 7 primary routes (`Trade`, `Outcomes`, `Vaults`, `Oracle`, `Explore`, `Portfolio`, `Leaderboard`) | `ui-features-e2e.test.ts` |
| **AI Copilot & Agent Policy** | Strategy parsing, `evaluateAgentPolicy` risk gates, `DecisionArtifactCard` | `agentPolicy.test.ts` + `copilot.test.ts` |
| **RPC Status Bar & Attribution** | RPC preset switcher, latency health dot, single `CoinGeckoAttribution` | `ui-features-e2e.test.ts` |

---

## Running the Full Automated Verification Suite

```bash
# 1. All Vitest unit & UI feature E2E tests
pnpm test

# 2. TypeScript typecheck & Vite production bundle
pnpm build:web

# 3. All Rust Solana program unit tests
cargo test -p trea-hedge -p trea-oracle -p trea-perps -p trea-pools
```

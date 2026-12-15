# Options, pm-AMM & Pull Oracle Architecture

This document summarizes the on-chain and frontend architecture for binary options (`pm-AMM` / `Outcomes` / `Wick Shield`), CoinGecko pricing, and the **TreaOracle Pull Oracle** model.

---

## 1. Deployed Program IDs & Collateral (Devnet)

Defined in [web/src/config.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/config.ts#L8-L20):

| Component | Program ID / Address | Role |
| --- | --- | --- |
| `pm_amm` | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | Binary YES/NO AMM curve and settlement |
| Collateral Mint (`tUSDC`) | `o1Ex4JVH4pbZiBH9V54xsG9qGV3XxyHp4wGHWfKsVJU` | Devnet `tUSDC` (6 decimals, minted via `trea_pools::mint_test_usdc`) |
| `trea_hedge` | `2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa` | Market rules, TreaOracle/zkTLS resolvers, hedge policies, LP vault |
| `trea_oracle` | `Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL` | Pull Oracle (`TreaOracleConfig`, `OracleGovernance`, `PriceFeed`, `OutcomeFeed`) |
| `trea_pools` | `Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es` | Unified `tUSDC` vaults (`PerpBackstop`, `OutcomeLP`, `UserStrategy`), `pm_amm` CPI allocator |
| `trea_perps` | `8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW` | Pool-backstopped Perps engine (`PerpsConfig`, `PerpMarket`, `PerpPosition`, Ed25519 limit intents) |

---

## 2. pm-AMM Curve & Pricing Math

Implemented in [web/src/lib/predictive.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/predictive.ts#L66-L150):
- **Time-decaying liquidity**: `L_eff = L_0 * sqrt(max(T - t, 1))`. Reserves `(x, y)` rescale from `lastAccrualTs` to `now` before quoting or swapping.
- **Invariant**: `x = L_eff * (u * Phi(u) + phi(u) - u)` and `y = L_eff * (u * Phi(u) + phi(u))`, where `u = (y - x) / L_eff`.
- **Implied probability / YES price**: `Phi((y - x) / L_eff)` in `[0, 1]`.
- **Fees & bounds**: `200 bps` (`2%`) on `tUSDC` legs, `0 bps` on `YES <-> NO`, sell-side `z` clamped to `+/- 5.9`.

---

## 3. `trea_hedge` Market Types (`rule_kind`)

Defined in [programs/trea-hedge/src/constants.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/constants.rs#L17-L19) and [state.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/state.rs#L4-L36):

| `rule_kind` | Value | Create Instruction | Resolve Instruction | Oracle / Proof Source |
| --- | --- | --- | --- | --- |
| `RULE_KIND_EVENT_ZKTLS` | `2` | `create_event_market` | `resolve_with_zktls` | Reclaim Protocol zkTLS Ed25519 proof (`source_url`, `condition_hash`, `event_yes_on_match`) |
| `RULE_KIND_TREA_ORACLE` | `3` | `create_trea_oracle_market` | `resolve_with_trea_oracle` | `trea_oracle` `PriceFeed` (Crypto/xStock price threshold) or `OutcomeFeed` (`event:...` binary outcome) |

---

## 4. Market Categories, Wick Shield & Price Collar

- **Classification** ([web/src/lib/outcomeCategories.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/outcomeCategories.ts)): Markets are classified into `CRYPTO`, `STOCK` (`NVDA`, `TSLA`, `AAPL`, `GOOG`, etc.), and `EVENT`.
- **Market Seeding**: [scripts/populate-markets.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/scripts/populate-markets.ts) and [CreatePredictionMarketModal.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/components/outcomes/CreatePredictionMarketModal.tsx) create `TreaOracle` (`rule_kind = 3`) crypto/xStock/event markets and Reclaim zkTLS (`rule_kind = 2`) event markets with `tUSDC` collateral.
- **Perp + Wick Shield Hedge** ([web/src/pages/trade.page.tsx](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/pages/trade.page.tsx), [web/src/lib/trea-perps.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/trea-perps.ts), [web/src/lib/pmAmmExec.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/pmAmmExec.ts)):
  - Pairs a `trea_perps` position (`open_position`) with a `pm-AMM` binary hedge (`usdcToYes` / `usdcToNo`) matched by `cgId` / `asset` against `TreaOracle` (`ruleKind = 3`) price-threshold markets or zkTLS/event markets.
- **Live Pricing & Pre-Trade Collar** ([coingecko.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/coingecko.ts), [priceCollar.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/priceCollar.ts)):
  - UI consumes CoinGecko via Edge Function proxy (`cg-proxy`) with zero Solana RPC polling for spot prices.
  - `PriceCollarGuard` enforces `2.0%` multi-venue outlier rejection, `stale_feed` detection, and LULD order price collars (`5.0%` crypto / `3.0%` stock).

---

## 5. Implemented Pull Oracle Flow

1. **UI & Monitoring stay off-chain**: Charts, orderbook ladders, and `PriceCollarGuard` use CoinGecko (`cg-proxy`) without continuous on-chain price push spam.
2. **Atomic Pull-in-Tx for Perps**:
   - `fetchTreaOraclePullIxs` in [web/src/lib/trea-perps.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/web/src/lib/trea-perps.ts) calls the `pull-quote` Edge Function ([supabase/functions/pull-quote/index.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/supabase/functions/pull-quote/index.ts)), which fetches CoinGecko spot USD + `SysvarC1ock` (`processed`) and signs `(feed_id, price_e8, publish_time)` with Ed25519 (`feed_id = sha256(cgId)`).
   - Prepends `[Ed25519SigVerify, trea_oracle::post_coingecko_price]` before `trea_perps::open_position`, `fill_limit_intent`, or `close_position` (which enforces `now - publish_time <= 15s`).
3. **Just-In-Time Outcome Resolution**:
   - [scripts/trea-oracle-bot.ts](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/scripts/trea-oracle-bot.ts) watches `MarketRule` accounts and resolves expired `rule_kind = 3` markets via `post_coingecko_price` / `post_outcome_update` + `trea_hedge::resolve_with_trea_oracle`.

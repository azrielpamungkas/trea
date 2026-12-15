# Treasol (Trea DEX) — Cross-Market Liquidation Shield & On-Chain Perps on Solana

Treasol pairs **on-chain pool-backstopped Perpetuals (`trea_perps` + `trea_pools`)** with **Time-Decaying Gaussian-CDF Prediction Markets (`pm_amm` + `trea_hedge`)** and an **Ed25519 Pull-Quote CoinGecko Oracle (`trea_oracle`)** on Solana Devnet. Traders can hedge leveraged perp positions against sudden wick liquidations in a single atomic transaction, while passive LPs earn yield from perp backstopping and automated pm-AMM market making.

- **Cluster:** Solana Devnet (Helius RPC / public Devnet fallback)
- **On-Chain Proof Transactions (Solana Explorer Devnet):**
  - `trea_perps` + `trea_pools` + `trea_oracle` Atomic Execution: https://explorer.solana.com/tx/675HRnk36XJF1ksUHRUnvx95dFzwE3Fq9e4Lc34EYEHaoEv1HCTYgLqR32M2Q5h95pCn8vNFmmbbzhvCFeSSKFu7?cluster=devnet
  - `trea_hedge` Market Rule / Resolution: https://explorer.solana.com/tx/ZsgaDrJJkdo6Q7e6qRfLBhtjV7t3qZQ9ySFMmdMdndyjtZ4xvXHVDod2fuRNEuGmDtkpgrC1bLK85nD44RihKsU?cluster=devnet
  - `pm_amm` Liquidity / Swap: https://explorer.solana.com/tx/3xBUHXfdCjRJkFbdkdwbjAi1AzDUNsGnwqoKN65pM7ToYH6LLijJ3RA34HVo7NBfzruSRm4fK1ktd6Sfg2wQNSN?cluster=devnet

---

## Hackathon Evolution & Branch History (Built From 1 Dec)

This submission is a major continuation of our **Solana Perps & Prediction Markets Hackathon** project built earlier in the same month:
- **Previous version on `main`:** The original hackathon codebase is preserved on the `main` branch. To inspect the full set of additions and architectural changes introduced for this track, compare against `main` (`git diff main..HEAD`).
- **What was built on this branch from 1 Dec onwards:**
  - **New On-Chain Programs (Solana Devnet):** Replaced legacy Velocity/Surfpool-only Perps and `trea_core` with three newly deployed Anchor programs—`trea_perps` (pool-backstopped isolated-margin Perps + Ed25519 limit intents), `trea_pools` (unified `PerpBackstop`, `OutcomeLP`, `UserStrategy` vaults + `tUSDC` Devnet faucet), and `trea_oracle` (Ed25519 CoinGecko pull-oracle for `PriceFeed` and `OutcomeFeed`)—and upgraded `trea_hedge` (`rule_kind = 3`, on-chain `cg_id` storage).
  - **CoinGecko API Integration:** Added `supabase/functions/pull-quote` (serverless Ed25519 pull-oracle), `supabase/functions/cg-proxy`, 200+ Crypto/xStocks/Event markets, LULD `PriceCollarGuard`, and the survivorship-bias-free Solana DEX Strategy Backtester (`web/src/lib/backtester.ts`).
  - **New Pages, Indexer & Keeper Tooling:** Added `/oracle`, `/explore`, `/portfolio` (with `tUSDC` faucet), `/leaderboard`, the unified Keeper Console (`pnpm keeper`), `scripts/populate-markets.ts`, `scripts/lp-vault-keeper.ts`, `scripts/perps-indexer.ts`, and `scripts/trea-oracle-bot.ts`.

---

## Core Architecture

### 1. Cross-Market Liquidation Shield (`trea_hedge` + `pm_amm` + `trea_perps`)
When a trader opens a leveraged perp position (e.g. `SOL-PERP 5x LONG`), Treasol can pair it with an opposing binary outcome market (`NO` below strike for Longs, `YES` above strike for Shorts) and register an on-chain `HedgePolicy` PDA in `trea_hedge`.
- **Direction & Strike Invariant** (`programs/trea-hedge/src/instructions/hedge_policy.rs`): Enforces `is_long != hedge_is_yes` and validates the hedge strike against `entry_price` and `liquidation_price`.
- **Single-Tx Atomicity** (`buildAtomicPerpHedgeTx` in `web/src/lib/trea-hedge.ts`): Combines `trea_oracle` pull-quote verification, `trea_perps` open position, `pm_amm::swap`, and `register_hedge_policy` into a single `VersionedTransaction` (`compileToV0Message`).

### 2. Pool-Backstopped Perpetuals (`trea_perps` + `trea_pools`)
`trea_perps` executes isolated-margin perpetual positions backed directly by `TreaPool #0` (`pool_kind = 0`, PerpBackstop) via CPI (`reserve_for_perp` / `settle_perp_pnl`), guaranteeing payout solvency with `3x` collateral reservation and permissionless `liquidate_position` rewards.
- **Unified Vaults (`TreaPool #0` & `TreaPool #1`)**: `trea_pools` uses virtual-offset `u128` LP share math to prevent first-depositor inflation attacks, segregating **TreaPool #0 (PerpBackstop)** from **TreaPool #1 (OutcomeLP)** (`pool_kind = 1`).
- **Auto-LP Keeper (`scripts/lp-vault-keeper.ts`)**: Automatically allocates idle `TreaPool #1` tUSDC into active `pm_amm` markets within per-market caps and deallocates/redeems prior to expiry.

### 3. Gaussian-CDF Time-Decaying pm-AMM
Treasol integrates the `pm_amm` curve (`web/src/lib/predictive.ts`) where liquidity decays smoothly toward expiry so binary option pricing remains arbitrage-free:
- **Effective Liquidity**: $L_{\text{eff}} = L_0 \sqrt{T - t}$
- **Implied YES Probability**: $P(\text{YES}) = \Phi\!\left(\frac{y - x}{L_{\text{eff}}}\right)$, where $\Phi$ is the standard normal CDF
- **Invariant Curve**: $x = L_{\text{eff}}(u\Phi(u) + \phi(u) - u)$, $y = L_{\text{eff}}(u\Phi(u) + \phi(u))$ with a 2% USDC-leg swap fee and free `YES <-> NO` conversions.

### 4. Trustless Pull-Oracle & zkTLS Resolution (`trea_oracle` + `trea_hedge`)
Markets are initialized with a zero-data `resolver_authority` PDA (`[b"authority", market.key()]`) as the sole `pm_amm` resolution authority—no admin key can override outcomes:
- **TreaOracle Pull-Quote (`trea_oracle` + `resolve_with_trea_oracle`)**: Stores the exact `cg_id` (`[u8; 32]`) on-chain in `MarketRule` (`382` bytes) and verifies Ed25519-signed CoinGecko prices via `Ed25519SigVerify` sysvar introspection before settling.
- **zkTLS Ed25519 Verification (`resolve_with_zktls.rs`)**: Validates `claim_info_hash == expected_condition_hash` via `Ed25519SigVerify` over Reclaim witness signatures.

### 5. Non-Custodial 2-Gate Session & Visual Copilot
- **Non-Custodial 2-Gate Execution**: Trades sign via an isolated Trading Account keypair encrypted locally with WebCrypto `AES-GCM` + IndexedDB (24h TTL, 60m idle auto-lock, domain-bound `v2` signing message).
- **Read-Only Visual Copilot**: `supabase/functions/market-agent` analyzes oracle prices, funding rates, and pm-AMM odds to render decision cards with a **Prefill Order Ticket** action—never executing transactions autonomously.

---

## Program IDs (Solana Devnet)

| Program | Address | Explorer | Purpose |
|---|---|---|---|
| `trea_perps` | `8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW` | [Devnet](https://explorer.solana.com/address/8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW?cluster=devnet) | Isolated-margin perps, CPI pool settlement & liquidations |
| `trea_pools` | `Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es` | [Devnet](https://explorer.solana.com/address/Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es?cluster=devnet) | Unified `TreaPool #0` (PerpBackstop), `TreaPool #1` (OutcomeLP) & `tUSDC` faucet |
| `trea_oracle` | `Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL` | [Devnet](https://explorer.solana.com/address/Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL?cluster=devnet) | Ed25519 pull-mode CoinGecko oracle (`PriceFeed` / `OutcomeFeed`) |
| `trea_hedge` | `2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa` | [Devnet](https://explorer.solana.com/address/2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa?cluster=devnet) | `MarketRule` (with on-chain `cg_id`), `HedgePolicy`, `TreaOracle` & zkTLS resolver |
| `pm_amm` | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | [Devnet](https://explorer.solana.com/address/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet) | Gaussian-CDF binary prediction market AMM |
| `tUSDC` Mint | `o1Ex4JVH4pbZiBH9V54xsG9qGV3XxyHp4wGHWfKsVJU` | [Devnet](https://explorer.solana.com/address/o1Ex4JVH4pbZiBH9V54xsG9qGV3XxyHp4wGHWfKsVJU?cluster=devnet) | Devnet test USDC collateral mint (mintable via `/portfolio` Faucet modal) |

---

## How CoinGecko API Is Used

All CoinGecko requests are routed through Supabase Edge Functions (`cg-proxy` and `pull-quote`) so API keys and oracle signing secrets are never exposed to the client:
- **Live Crypto, Tokenized Stocks (xStocks) & Non-Price Event Feeds**: Feeds 200+ crypto pairs, tokenized xStocks (`NVDA`, `TSLA`, `AAPL`, `GOOG`, `SPY`, `QQQ`, `CRCL`, `MSTR`), and non-price market event feeds (Top Rank, BTC Dominance, Trending, Global Market Cap, 24h Volume) across `/trade`, `/outcomes`, and `/oracle`.
- **Serverless Atomic Pull-Quote Oracle (`supabase/functions/pull-quote` + `scripts/trea-oracle-bot.ts`)**: Fetches fresh CoinGecko `/simple/price` data and signs Ed25519 `TREA_ORACLE_V1` / `TREA_OUTCOME_V1` payloads verified on-chain via `Ed25519SigVerify` sysvar introspection for `trea_perps` fills and `trea_hedge` market resolution.
- **LULD Price Collar & Orderbook Anchor (`web/src/lib/priceCollar.ts`, `web/src/lib/coingecko.ts`)**: Enforces LULD order price collars (`5.0%` crypto / `3.0%` stock) and anchors the pool-backstopped `/trade` orderbook ladder and OHLCV candlestick charts (`/coins/{id}/ohlc`).
- **DEX Strategy Backtester Without Survivorship Bias (`web/src/lib/backtester.ts`, `supabase/functions/market-agent`)**: Evaluates real CoinGecko Onchain Solana pools (`/onchain/networks/solana/tokens/{mint}/pools`, `/new_pools`, `/ohlcv/{timeframe}`, `/trades`)—including `illiquid` and collapsed `dead` pools—rendering an equity simulation chart with Net PnL, Max Drawdown, Win Rate, and liquidity-scaled slippage + fee assumptions.
- **Attribution**: `CoinGeckoAttribution` (`Data provided by CoinGecko` linking to `https://www.coingecko.com/en/api`) is rendered in the persistent status bar (`web/src/components/RpcStatusBar.tsx`) and backtest artifacts.

---

## How Solana Is Used

- **5 Custom On-Chain Programs on Devnet**: `trea_perps`, `trea_pools`, `trea_oracle`, `trea_hedge`, and `pm_amm` execute and settle perpetuals, unified USDC LP shares, oracle feeds (`PriceFeed` & `OutcomeFeed`), and binary outcome markets directly on Solana Devnet.
- **Ed25519 Sysvar Introspection & Atomic `VersionedTransaction`**: Pull-oracle price verification and multi-leg Perp + Outcome Wick Shield execution run atomically inside single Solana transactions.
- **Wallet, 2-Gate Session & On-Chain Indexer**: Users connect any Solana wallet (Phantom/Solflare or Pollar), mint Devnet `tUSDC` from `/portfolio`, trade with an isolated WebCrypto-encrypted Trading Account, and inspect live PDAs, Open Interest, 1h borrow/funding rates, and indexed Devnet trades on `/explore`, `/oracle`, `/vaults/:id`, and `/leaderboard`.

---

## Demo Previews (GIFs)

- **Perps + Wick Shield Execution:**
  ![Perps & Wick Shield](docs/screenshots/perps-wick-shield.gif)
- **pm-AMM Prediction Markets (`/outcomes`):**
  ![Outcomes pm-AMM](docs/screenshots/outcomes-pm.gif)
- **DEX Strategy Backtester (Survivorship-Bias-Free):**
  ![DEX Backtester](docs/screenshots/dex-backtester.gif)
- **TreaOracle Pull-Oracle Tracker (`/oracle`):**
  ![TreaOracle Tracker](docs/screenshots/trea-oracle.gif)

---

## Running Locally (Solana Devnet)

1. **Install dependencies**:
   ```bash
   pnpm install
   ```
2. **Configure environment** (never commit real API keys):
   - Copy `.env.example` to `.env` (Devnet Helius RPC & keeper keypair)
   - Copy `web/.env.example` to `web/.env` (Vite Supabase & RPC config)
3. **Run the unified Keeper Console (`TreaOracle` pull-quote + `LP Keeper`)**:
   ```bash
   pnpm keeper
   ```
4. **Populate curated Top 10 Crypto + Top 10 xStocks Outcome markets** (optional, seeds `+200 tUSDC` each):
   ```bash
   pnpm populate:markets
   ```
5. **Run the web app**:
   ```bash
   pnpm dev:web
   ```
6. **Run tests & production build**:
   ```bash
   pnpm verify   # cargo test && vitest run && tsc && vite build
   ```

---

## What Was Built During the Hackathon (1 Dec Onwards)

- **Custom On-Chain Stack (`programs/trea-perps`, `programs/trea-pools`, `programs/trea-oracle`, `programs/trea-hedge`)**: Replaced external perp/oracle mocks with a self-contained Devnet stack featuring `TreaOracle` Ed25519 pull-quotes (`PriceFeed` + non-price `OutcomeFeed`), `TreaPool #0` / `#1` unified `tUSDC` LP vaults, isolated-margin `trea_perps`, and on-chain `cg_id` storage in `MarketRule`.
- **Serverless Edge Pull-Quote & Visual Copilot (`supabase/functions/pull-quote`, `supabase/functions/market-agent`)**: Added Edge Function Ed25519 quote signing for serverless Devnet fills and a Visual Copilot featuring a survivorship-bias-free Solana DEX backtester with an interactive equity simulation chart.
- **Curated Market Populator, Unified TUI Keeper & Perps Indexer (`scripts/keeper.mts`, `scripts/populate-markets.ts`, `scripts/perps-indexer.ts`)**: Multi-tab keeper console with automatic `pool_vault_signer` rent top-up, CoinGecko Crypto/xStocks/Event market seeding, and live Devnet transaction indexing into Supabase (`perp_trade_history`, `perp_funding_history`, `get_leaderboard` RPC).
- **Pro-Terminal UI (`web/src/pages/`)**: `/trade` Perps + Wick Shield with real on-chain OI, 1h borrow rates, and indexed 24h volume/recent trades; `/outcomes` with live 5s CoinGecko hero chart; `/oracle` Crypto/xStocks/Event feed tracker; `/vaults` & `/vaults/:id` with Perps Backed Tickers & pm-AMM Allocations; `/portfolio` with Devnet `tUSDC` Faucet; `/explore` PDA inspector; and `/leaderboard`.

---

## Limitations & Design Trade-Offs (Devnet / Hackathon Scope)

1. **OHLC Chart Data vs. Internal Trade Indexer**: Historical candlestick charts on `/trade` are sourced from CoinGecko OHLC (`/coins/{id}/ohlc`) rather than an internal Devnet trade indexer, while 24h Volume, Open Interest, 1h Borrow/Funding Rate, and Recent Trades are read live from on-chain `PerpMarket` PDAs and Supabase `perp_trade_history`. Generating artificial wash-trading transactions on Devnet solely to populate 90+ candles across 200+ pairs would hit Devnet RPC rate limits (`429`) and violate hackathon integrity rules against fabricated volume.
2. **Pool-Backstopped Liquidity Ladder**: Because Devnet orderbooks lack external market makers, the `/trade` orderbook renders a real-time bid/ask depth ladder derived from `TreaPool #0` available USDC liquidity (`total_usdc - reserved_usdc`) anchored around live CoinGecko spot prices.
3. **Isolated Margin & Payout Cap**: `trea_perps` uses isolated margin per `PerpPosition` PDA and reserves `3x` collateral from `TreaPool #0` on open to guarantee pool solvency.

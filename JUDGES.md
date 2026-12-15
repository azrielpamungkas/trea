# For Judges

Everything below can be verified locally without private keys, and on-chain state is live on **Solana Devnet**.

## Check It in 3 Minutes

| Do | What You Should See |
|---|---|
| Run `pnpm verify` | Runs Rust unit tests (`cargo test`), all **14 Vitest test files (102 tests)** covering `trea-perps`, `trea-oracle`, `pm-AMM` math, `backtester`, `priceCollar`, `agentPolicy`, `copilot`, and `tradingAccount`, plus the **TypeScript + Vite production build** (`web/dist`). |
| Open `/trade` (Perps + Wick Shield) | Live CoinGecko spot & OHLCV candlestick charts, `TreaPool #0`-backed orderbook depth, `PriceCollarGuard` pre-trade LULD checks, and `trea_perps` isolated-margin execution paired with `pm_amm` Wick Shield hedging (`TreaOracle` `ruleKind = 3`). |
| Open `/outcomes` & `/outcomes/:marketId` | Binary prediction markets directory (`CRYPTO`, `STOCK`, `EVENT`) with live CoinGecko price chart vs strike, Gaussian-CDF probability curve, `tUSDC` swap ticket, and `resolve_with_trea_oracle` / Reclaim zkTLS Ed25519 verification (`resolve_with_zktls`). |
| Open `/vaults`, `/oracle`, `/explore`, `/portfolio`, `/leaderboard` | Unified `trea_pools` vaults (`TreaPool #0` PerpBackstop, `TreaPool #1` OutcomeLP), 100+ Crypto/xStocks `TreaOracle` PDA tracker, live PDA inspector, Devnet `tUSDC` Faucet (`/portfolio`), and indexed Devnet trader leaderboard. |

## Claims & Empirical Proof

| # | Claim | Code Location | Automated Test |
|---|---|---|---|
| C1 | Hedge policy enforces opposing direction (`is_long != hedge_is_yes`), non-zero stake, and valid strike vs entry/liquidation price | `programs/trea-hedge/src/instructions/hedge_policy.rs` | `valid_long_and_short_hedges_pass`, `mismatched_direction_is_rejected`, `wrong_side_strike_is_rejected`, `zero_stake_is_rejected` |
| C2 | `TreaOracle` verifies Ed25519 signatures via `Ed25519SigVerify` sysvar introspection, enforces monotonic `publish_time`, immutable finalized outcomes, and 3600s timelocked signer rotation | `programs/trea-oracle/src/lib.rs`, `programs/trea-hedge/src/instructions/trea_oracle.rs` | `cargo test -p trea-oracle -p trea-hedge`, `web/src/lib/__tests__/trea-oracle.test.ts` (3 tests) |
| C3 | `trea_perps` + `trea_pools` enforce `15s` oracle freshness (`MAX_ORACLE_AGE_SECS`), `3x` pool collateral reservation solvency, virtual-share LP anti-inflation offsets, and isolated liquidations | `programs/trea-perps/src/lib.rs`, `programs/trea-pools/src/lib.rs` | `cargo test -p trea-perps -p trea-pools`, `web/src/lib/__tests__/trea-perps.test.ts` (5 tests), `contractParity.test.ts` (3 tests) |
| C4 | zkTLS resolution verifies `claim_info_hash == expected_condition_hash`, inspects `sysvar::instructions` for `Ed25519SigVerify`, and enforces a 24h timelock on `admin_resolve_after_grace` | `programs/trea-hedge/src/instructions/resolve_with_zktls.rs` | `test_zktls_proof_valid_and_rejects_invalid`, `test_admin_dispute_grace_guard`, `tests/reclaim-verification.test.ts` |
| C5 | Gaussian-CDF time-decaying pm-AMM math, survivorship-bias-free DEX backtester (including dead pools), and non-custodial 2-gate session encryption | `web/src/lib/predictive.ts`, `web/src/lib/backtester.ts`, `web/src/lib/tradingAccount.ts` | `predictive.test.ts` (37 tests), `backtester.test.ts` (5 tests), `tradingAccount.test.ts` (4 tests), `ui-features-e2e.test.ts` (10 tests) |

## Program Addresses & Devnet Proofs

- **Cluster:** Solana Devnet (`https://api.devnet.solana.com` / Helius Devnet RPC)
- **Proof Transactions (Solana Explorer Devnet):**
  - `trea_perps` + `trea_pools` + `trea_oracle` Atomic Execution: https://explorer.solana.com/tx/675HRnk36XJF1ksUHRUnvx95dFzwE3Fq9e4Lc34EYEHaoEv1HCTYgLqR32M2Q5h95pCn8vNFmmbbzhvCFeSSKFu7?cluster=devnet
  - `trea_hedge` Market Rule / Resolution: https://explorer.solana.com/tx/ZsgaDrJJkdo6Q7e6qRfLBhtjV7t3qZQ9ySFMmdMdndyjtZ4xvXHVDod2fuRNEuGmDtkpgrC1bLK85nD44RihKsU?cluster=devnet
  - `pm_amm` Liquidity / Swap: https://explorer.solana.com/tx/3xBUHXfdCjRJkFbdkdwbjAi1AzDUNsGnwqoKN65pM7ToYH6LLijJ3RA34HVo7NBfzruSRm4fK1ktd6Sfg2wQNSN?cluster=devnet

| Component | Address |
|---|---|
| `trea_perps` | [`8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW`](https://explorer.solana.com/address/8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW?cluster=devnet) |
| `trea_pools` | [`Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es`](https://explorer.solana.com/address/Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es?cluster=devnet) |
| `trea_oracle` | [`Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL`](https://explorer.solana.com/address/Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL?cluster=devnet) |
| `trea_hedge` | [`2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa`](https://explorer.solana.com/address/2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa?cluster=devnet) |
| `pm_amm` | [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://explorer.solana.com/address/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet) |
| `tUSDC` Collateral Mint | [`o1Ex4JVH4pbZiBH9V54xsG9qGV3XxyHp4wGHWfKsVJU`](https://explorer.solana.com/address/o1Ex4JVH4pbZiBH9V54xsG9qGV3XxyHp4wGHWfKsVJU?cluster=devnet) |

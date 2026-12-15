# Smart Contract Architecture & Audit Map

This document maps all on-chain programs, PDAs, instructions, CPIs, and security invariants in the codebase for audit review.

---

## 1. High-Level Program Topology

```text
OFF-CHAIN DATA, ORDERBOOK & ATTESTATIONS
+-----------------------------+  +----------------------+  +----------------------+
| CoinGecko API               |  | Hybrid CLOB Intents  |  | Reclaim zkTLS        |
| (Top 100 Coins, 131 xStocks)|  | (Ed25519 Limit Book) |  | (Web Proof Witness)  |
+-----------------------------+  +----------------------+  +----------------------+
              |                            |                        |
              +----------------------------+------------------------+
                                           |
                                           v
                                  +-----------------+
                                  | Keeper / Bot    | (Pulls on expiry / fill / liq)
                                  +-----------------+
                                    |             |
ON-CHAIN SOLANA PROGRAMS            v             v
+-----------------------------+   +-----------------------------------------+
| Ed25519SigVerify Precompile |   | CoinGecko Pull Attestation              |
| (CoinGecko / Order Intent / |   | (pinned_signer Ed25519 + monotonic ts)  |
|  zkTLS Witness)             |   +-----------------------------------------+
+-----------------------------+                   |
              |                                   |
              +-----------------+-----------------+
                                |
                                v
                  +---------------------------------------+
                  | trea_oracle (Unified Pull Oracle)     |
                  | ID: Ay3dzGuWrKMKGU5BybtjjhzcsMeX..    |
                  | Constants:                            |
                  |   TREA_ORACLE_CONFIG_SEED,            |
                  |   ORACLE_GOV_SEED, PRICE_FEED_SEED,   |
                  |   OUTCOME_FEED_SEED, SIGNER_TIMELOCK  |
                  | State:                                |
                  |   TreaOracleConfig (signer, witness)  |
                  |   OracleGovernance (2-step, timelock) |
                  |   PriceFeed (feed_id, price_e8, ts)   |
                  |   OutcomeFeed (feed_id, winning_index,|
                  |     num_outcomes, condition_hash, ts) |
                  | Functions:                            |
                  |   init_config, propose/accept_admin,  |
                  |   propose/execute_signer_rotation,    |
                  |   post_coingecko_price,               |
                  |   post_outcome_update (zkTLS/Ed25519) |
                  +---------------------------------------+
                                |
             +------------------+------------------+
             | PriceFeed PDA                       | PriceFeed / OutcomeFeed PDA
             v                                     v
+---------------------------------------+   +---------------------------------------+
| trea_perps (Deployed on Devnet)       |   | trea_pm / trea_hedge                  |
| ID: 8pwJL9UHpUfa1cyULUYqdHodkjnh..    |   | ID: 2b8BkDPHHQeZTuHtJagp39ktmmHro..    |
| Constants:                            |   | Constants:                            |
|   PERPS_CONFIG_SEED, PERP_MARKET_SEED,|   |   MARKET_RULE_SEED, AUTHORITY_SEED,   |
|   PERP_POS_SEED, MAX_ORACLE_AGE=15s   |   |   HEDGE_POLICY_SEED, LP_VAULT_SEED,   |
| State:                                |   |   VIRTUAL_SHARES/ASSETS_OFFSET=1_000  |
|   PerpsConfig (admin, approved_mint,  |   | State:                                |
|     default_max_oi_usd)               |   |   MarketRule (feed_id, target,        |
|   PerpMarket (cg_feed_id, max_lev,    |   |     is_greater_or_equal, rule_kind=3) |
|     maint_margin_bps, borrow_rate)    |   |   HedgePolicy, LpVault, VaultDepositor|
|   PerpPosition (owner, is_long,       |   | Functions:                            |
|     collateral, size_usd, entry_e8,   |   |   create_trea_oracle_market,          |
|     liq_price_e8, reserved_usdc)      |   |   resolve_with_trea_oracle,           |
| Functions:                            |   |   create_event_market,                |
|   init_perps_config,                  |   |   resolve_with_zktls,                 |
|   create_perp_market (admin-gated),   |   |   register_hedge_policy               |
|   open_position, fill_limit_intent,   |   +---------------------------------------+
|   close_position, liquidate_position  |                    |
+---------------------------------------+                    | CPI:
             ^           ^                                   | - initialize_market
             |           | CPI (perps_pool_auth /            | - resolve_market
             |           |   vault_signer PDA)               |
             |  +---------------------------------------+    |
             |  | trea_pools (Deployed on Devnet)       |    |
             |  | ID: Dusb4dQBTLYx1X2KTv4FTvTodU..      |    |
             |  | State:                                |    |
             |  |   PoolsRegistry (next_pool_id)        |    |
             |  |   TreaPool (pool_kind: PerpBackstop   |    v
             |  |     | OutcomeLP | UserStrategy,       | +------------------------+
             |  |     total_usdc, reserved_usdc,        | | pm_amm                 |
             |  |     total_shares, operator_fee_bps)   | | ID: GV1FMGHRYBjQLagh.. |
             |  |   PoolDepositor (shares, cost_basis)  | | Constants:             |
             |  |   PoolMarketAllocation (pm_amm LP)    | |   FEE_BPS=200, Z=±5.9  |
             |  | Functions:                            | | Functions:             |
             |  |   init_pools_registry, create_pool,   | |   initialize_market,   |
             |  |   deposit/withdraw_pool,              | |   swap, deposit/withdraw |
             |  |   reserve_for_perp, settle_perp_pnl,  | |   resolve_market,      |
             |  |   allocate_to_pm_amm,                 | |   claim_winnings       |
             |  |   deallocate_from_pm_amm,             | +------------------------+
             |  |   mint_test_usdc (Devnet tUSDC)       |
             |  +---------------------------------------+
             |               ^                                      ^
             | (Atomic Perp  | (LP Deposit /                        |
             |  + Shield)    |  pm-AMM Allocation)                  |
+-----------------------+----+--------------------------------------+
| User / Operator / Trading Account Keypair                         |
+-------------------------------------------------------------------+
```

---

## 2. Program Inventory

| Program | ID | Source | Role |
| --- | --- | --- | --- |
| `trea_oracle` | `Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL` | [programs/trea-oracle/src/lib.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-oracle/src/lib.rs) | Dedicated CoinGecko Pull Oracle (`TreaOracleConfig`, `OracleGovernance` timelock, `PriceFeed`, `OutcomeFeed`) |
| `trea_pools` | `Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es` | [programs/trea-pools/src/lib.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-pools/src/lib.rs) | Unified liquidity vaults (`PerpBackstop`, `OutcomeLP`, `UserStrategy`), `pm_amm` CPI allocator, `tUSDC` Devnet faucet |
| `trea_perps` | `8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW` | [programs/trea-perps/src/lib.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-perps/src/lib.rs) | Pool-backstopped Perps engine (`PerpsConfig`, `PerpMarket`, `PerpPosition`, Ed25519 limit intents) |
| `trea_hedge` | `2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa` | [programs/trea-hedge/src/lib.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/lib.rs) | Prediction market rules, TreaOracle/zkTLS resolvers, hedge policies |
| `pm_amm` | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | External (`@pm-amm/sdk`) | Binary YES/NO AMM curve, liquidity, swaps, and winnings claim |

---

## 3. `trea_hedge` Detailed Map (`2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa`)

### 3.1 PDA Seeds & State Accounts
Defined in [constants.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/constants.rs) and [state.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/state.rs):

| Account | Seeds | Size (bytes) | Purpose |
| --- | --- | --- | --- |
| `MarketRule` | `["market_rule", market_pubkey]` | `382` | Stores `rule_kind` (`2` or `3`), `feed_id`, `target_price`, `expiry`, `is_greater_or_equal`, `resolved`, `winning_yes`, `source_url`, `condition_hash`, `cg_id` |
| `resolver_authority` | `["authority", market_pubkey]` | `0` (System PDA) | Zero-data PDA acting as `pm_amm` market authority for trustless CPI resolution |
| `HedgePolicy` | `["hedge_policy", user, pm_market]` | `179` | Links a user's perp position (`perp_market_index`, `is_long`, `entry_price`, `liquidation_price`) to a `pm_amm` hedge (`hedge_is_yes`, `hedge_stake_amount`) |
| `ReclaimVerifier` | `["reclaim_verifier"]` | `73` | Legacy Reclaim witness PDA inside `trea_hedge` (moved to `trea_oracle::TreaOracleConfig`) |
| `LpVault` | `["lp_vault", collateral_mint, vault_id_le]` | `228` | Shared USDC LP vault (`idle_usdc`, `allocated_usdc`, `total_shares`, `realized_pnl`, `operator_fee_bps` <= 2000, `accrued_operator_fees`, `max_allocation_per_market_bps`, `min_idle_buffer_bps`, `min_seconds_to_expiry`, `alloc_cooldown_secs`, `created_at`, `paused`) |
| `VaultDepositor` | `["vault_depositor", vault, owner]` | `105` | Depositor `shares` (`u128`), `deposited_usdc` (`u64` cost basis), and `last_deposit_ts` (`60s` withdrawal cooldown) |
| `VaultMarketAllocation` | `["vault_alloc", vault, market]` | `90` | Tracks principal allocated per `pm_amm` market |
| `lp_signer` | `["lp_signer", vault]` | `0` (System PDA) | PDA authority holding vault USDC & LP shares on `pm_amm` |

### 3.2 Unified Resolution Flow (`trea_oracle` -> `trea_pm / trea_hedge`)

Replacing `rule_kind` (`0..=3`) branching with a single `trea_oracle` feed reference:

```text
+-------------------------------------------------------+
| trea_oracle Feeds (on-demand Pull via Ed25519/zkTLS)  |
+-------------------------------------------------------+
  |
  +-- PriceFeed PDA (["price_feed", feed_id])
  |     -> price_e8, publish_time, source (CoinGecko / Pyth)
  |     -> covers Crypto, xStocks, Long-tail tokens
  |
  +-- OutcomeFeed PDA (["outcome_feed", feed_id])
        -> winning_index: u16 (0..num_outcomes, supports binary & multi-choice)
        -> num_outcomes: u16 (2 = YES/NO, 3+ = Sports/Elections/Multi-choice)
        -> condition_hash: [u8; 32], publish_time
        -> verified via Reclaim zkTLS Witness or Backend Ed25519 Signer
  |
  v
+-------------------------------------------------------+
| trea_pm / trea_hedge::resolve_market                  |
| - Reads PriceFeed or OutcomeFeed owned by trea_oracle |
| - Binary pm_amm maps winning_index (1=YES, 0=NO)      |
| - CPI: pm_amm::resolve_market                         |
+-------------------------------------------------------+
```

### 3.3 Instruction & Security Check Matrix

| Module | Instruction | Key Security Invariants |
| --- | --- | --- |
| [create_event_market.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/instructions/create_event_market.rs) | `create_event_market` | `source_url` `1..=128` bytes, sets `rule_kind = 2`, stores `condition_hash` |
| [resolve_with_zktls.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/instructions/resolve_with_zktls.rs) | `init_reclaim_verifier`, `resolve_with_zktls`, `admin_resolve_event_dispute` | Introspects `sysvar_instructions` for `Ed25519Program::ID` against `ReclaimVerifier.witness_pubkey`; admin dispute requires `24h` post-expiry grace |
| [trea_oracle.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/instructions/trea_oracle.rs) | `create_trea_oracle_market`, `resolve_with_trea_oracle` | `rule_kind == 3`, reads `PriceFeed` or binary `OutcomeFeed` owned by `trea_oracle` (`Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL`), enforces `age <= 300s` |
| [hedge_policy.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/instructions/hedge_policy.rs) | `register_hedge_policy` | Validates perp direction vs hedge side (Long -> NO, Short -> YES) and strike vs entry price |
| [lp_vault.rs](file:///Users/mac/Code/solana-hackathon-dev3pack/solana-trading-agent/programs/trea-hedge/src/instructions/lp_vault.rs) | `initialize_lp_vault`, `deposit_vault`, `withdraw_vault`, `allocate_to_market`, `deallocate_from_market`, `claim_operator_fees` | Virtual shares/assets offset (`1_000`) against inflation attacks, `60s` deposit-withdraw cooldown, per-market cap & idle buffer checks |

### 3.4 LP Vault Share-Price, Fee & Yield Model
- **Real Yield (No Fixed On-Chain APR)**: `LpVault` does not store a fixed APR; yield accrues organically to `total_assets = idle_usdc + allocated_usdc` from `pm_amm` `200 bps` trading fees and LP settlement outcomes when `deallocate_from_market` returns funds.
- **Share Accounting (ERC-4626 Style)**: `VaultDepositor.shares` represents a proportional claim on `total_assets` (`VIRTUAL_SHARES_OFFSET = 1_000`, `VIRTUAL_ASSETS_OFFSET = 1_000`). Off-chain UI derives APR/APY from share-price growth (`total_assets / total_shares`) since `LpVault.created_at` and user PnL from `VaultDepositor.deposited_usdc`.
- **Performance Fee**: `compute_performance_fee` charges `operator_fee_bps` (capped at `2000 bps` / 20%) only on positive `realized_profit` during `deallocate_from_market`, accumulating into `accrued_operator_fees` for `claim_operator_fees`.

---

## 4. `trea_perps` & `trea_pools` Deployed Map (Devnet)

Separates **Vault Custody & Operator Strategies (`trea_pools`, `Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es`)** from the **Perps Engine (`trea_perps`, `8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW`)**, unified across both Perps and `pm_amm` (`tUSDC` collateral):

```text
1. UI Orderbook (/trade)
   - Reads Protocol PerpBackstop pool available liquidity (total_usdc - reserved_usdc) from trea_pools
   - Anchors bid/ask ladder around live CoinGecko spot price

2. Atomic Execution (Market / Triggered Limit / Close)
   [Ix 0] Ed25519SigVerify (CoinGecko price signature)
   [Ix 1] trea_oracle::post_coingecko_price (writes PriceFeed PDA with monotonic publish_time)
   [Ix 2] (Optional for Limit) Ed25519SigVerify (User / Vault Operator Limit Order Intent)
   [Ix 3] trea_perps::open_position / fill_limit_intent / close_position
            -> checks PriceFeed age <= 15s, acceptable_price_e8 slippage, PerpsConfig max OI
            -> validates TreaPool discriminator, collateral_mint, usdc_vault, and SPL accounts
   [Ix 4] (Optional Atomic Shield) pm_amm::swap
```

### 4.1 `trea_pools` PDA Seeds & State (Vaults & Backstops)
| Account | Seeds | Purpose |
| --- | --- | --- |
| `PoolsRegistry` | `["pools_registry"]` | Enforces sequential `next_pool_id` to prevent `pool_id` front-running |
| `TreaPool` | `["trea_pool", pool_id_le]` | Non-custodial `tUSDC` vault (`pool_kind`: `0=PerpBackstop`, `1=OutcomeLP`, `2=UserStrategy`; `operator`, `usdc_vault`, `total_usdc`, `reserved_usdc`, `total_shares`, `operator_fee_bps`) |
| `PoolDepositor` | `["pool_depositor", pool, owner]` | ERC-4626 style depositor shares (excluding `accrued_operator_fees`), cost basis, and withdrawal cooldown |
| `PoolMarketAllocation` | `["pool_alloc", pool, market]` | Tracks `tUSDC` allocated into `pm_amm` markets via `allocate_to_pm_amm` / proportional `deallocate_from_pm_amm` |
| `vault_signer` | `["vault_signer", pool]` | Zero-data PDA allowed to CPI-trade into `trea_perps` / `pm_amm` on behalf of the pool |

### 4.2 `trea_perps` PDA Seeds & State (Perps Engine)
| Account | Seeds | Purpose |
| --- | --- | --- |
| `PerpsConfig` | `["perps_config"]` | Stores `admin` (2-step transfer), `approved_collateral_mint` (`tUSDC`), and `default_max_oi_usd` |
| `PerpMarket` | `["perp_market", cg_feed_id]` | Admin-gated market config (`cg_feed_id`, `max_leverage`, `maint_margin_bps`, `spread_bps`, `oi_long_usd`, `oi_short_usd`) |
| `PerpPosition` | `["perp_pos", owner, market, pos_id_le]` | Position (`owner`, `is_long`, `collateral_usdc`, `size_usd`, `entry_price_e8`, `liq_price_e8`, `reserved_usdc`, `opened_at`) |

### 4.3 Key Security Invariants
- **Custody & Account Validation**: `trea_perps` validates `TreaPool` owner, Anchor discriminator, `pool_kind`, `collateral_mint`, `usdc_vault`, and SPL token account ownership/mints on every open/fill/close/liquidate.
- **Pool Solvency**: `pool.reserved_usdc + position.reserved_usdc <= pool.total_usdc` enforced on every backstopped open/fill; LP withdrawals exclude `accrued_operator_fees`.
- **Oracle Freshness & Governance**: `now - price_feed.publish_time <= 15` seconds in `trea_perps`; `trea_oracle` enforces monotonic `publish_time`, immutable finalized outcomes, and `OracleGovernance` 2-step admin + 3600s timelock for signer rotation.
- **Isolated Liquidation**: Permissionless `liquidate_position` checks `equity = collateral + pnl - borrow_fee <= maint_margin`; pays liquidator reward and returns remainder to the counterparty pool.

---

## 5. Audit Checklist Notes
1. **`HedgePolicy` settlement coupling**: `register_hedge_policy` records and validates policy constraints; actual hedge payout comes from redeeming winning `pm_amm` YES/NO tokens directly.
2. **Trusted signers**: `TreaOracleConfig.pinned_signer` and `TreaOracleConfig.reclaim_witness` are rotated only via `OracleGovernance` (`propose_signer_rotation` -> 3600s timelock -> `execute_signer_rotation`).
3. **Zero-data PDAs**: `resolver_authority` and `vault_signer` must never hold program data so `SystemProgram::transfer` and CPI signing succeed.

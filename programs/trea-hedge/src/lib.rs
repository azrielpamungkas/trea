use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod pm_amm_cpi;
pub mod state;

use instructions::*;

declare_id!("2b8BkDPHHQeZTuHtJagp39ktmmHroqip552jw3orpCwa");

#[program]
pub mod trea_hedge {
    use super::*;

    pub fn create_event_market(
        ctx: Context<CreateEventMarket>,
        market_id: u64,
        expiry: i64,
        name: String,
        initial_price_bps: u16,
        source_url: String,
        condition_hash: [u8; 32],
        event_yes_on_match: bool,
        initial_liquidity_l0: u64,
        authority_funding_lamports: u64,
    ) -> Result<()> {
        instructions::create_event_market(
            ctx,
            market_id,
            expiry,
            name,
            initial_price_bps,
            source_url,
            condition_hash,
            event_yes_on_match,
            initial_liquidity_l0,
            authority_funding_lamports,
        )
    }

    pub fn configure_reclaim_verifier(
        ctx: Context<ConfigureReclaimVerifier>,
        witness_pubkey: [u8; 32],
    ) -> Result<()> {
        instructions::configure_reclaim_verifier(ctx, witness_pubkey)
    }

    pub fn resolve_with_zktls(
        ctx: Context<ResolveWithZkTls>,
        claim_info_hash: [u8; 32],
        proof_signature: [u8; 64],
        proof_payload: Vec<u8>,
        condition_matched: bool,
    ) -> Result<()> {
        instructions::resolve_with_zktls(
            ctx,
            claim_info_hash,
            proof_signature,
            proof_payload,
            condition_matched,
        )
    }

    pub fn admin_resolve_after_grace(
        ctx: Context<AdminResolveAfterGrace>,
        yes_wins: bool,
    ) -> Result<()> {
        instructions::admin_resolve_after_grace(ctx, yes_wins)
    }

    pub fn register_hedge_policy(
        ctx: Context<RegisterHedgePolicy>,
        perp_market_index: u16,
        is_long: bool,
        hedge_is_yes: bool,
        entry_price: i64,
        liquidation_price: i64,
        hedge_stake_amount: u64,
        escrow_bond_lamports: u64,
    ) -> Result<()> {
        instructions::register_hedge_policy(
            ctx,
            perp_market_index,
            is_long,
            hedge_is_yes,
            entry_price,
            liquidation_price,
            hedge_stake_amount,
            escrow_bond_lamports,
        )
    }

    pub fn close_hedge_policy(ctx: Context<CloseHedgePolicy>) -> Result<()> {
        instructions::close_hedge_policy(ctx)
    }

    pub fn initialize_lp_vault(
        ctx: Context<InitializeLpVault>,
        vault_id: u64,
        name: [u8; 32],
        operator_fee_bps: u16,
        max_allocation_per_market_bps: u16,
        min_idle_buffer_bps: u16,
        min_seconds_to_expiry: i64,
        alloc_cooldown_secs: i64,
    ) -> Result<()> {
        instructions::initialize_lp_vault(
            ctx,
            vault_id,
            name,
            operator_fee_bps,
            max_allocation_per_market_bps,
            min_idle_buffer_bps,
            min_seconds_to_expiry,
            alloc_cooldown_secs,
        )
    }

    pub fn update_lp_vault_config(
        ctx: Context<UpdateLpVaultConfig>,
        new_keeper: Option<Pubkey>,
        max_allocation_per_market_bps: Option<u16>,
        min_idle_buffer_bps: Option<u16>,
        min_seconds_to_expiry: Option<i64>,
        alloc_cooldown_secs: Option<i64>,
        paused: Option<bool>,
    ) -> Result<()> {
        instructions::update_lp_vault_config(
            ctx,
            new_keeper,
            max_allocation_per_market_bps,
            min_idle_buffer_bps,
            min_seconds_to_expiry,
            alloc_cooldown_secs,
            paused,
        )
    }

    pub fn deposit_vault(ctx: Context<DepositVault>, amount_usdc: u64) -> Result<()> {
        instructions::deposit_vault(ctx, amount_usdc)
    }

    pub fn withdraw_vault(ctx: Context<WithdrawVault>, shares_to_burn: u128) -> Result<()> {
        instructions::withdraw_vault(ctx, shares_to_burn)
    }

    pub fn allocate_to_market(ctx: Context<AllocateToMarket>, amount_usdc: u64) -> Result<()> {
        instructions::allocate_to_market(ctx, amount_usdc)
    }

    pub fn deallocate_from_market(
        ctx: Context<DeallocateFromMarket>,
        shares_to_burn: u128,
        redeem_amount: u64,
        is_claim_winnings: bool,
    ) -> Result<()> {
        instructions::deallocate_from_market(ctx, shares_to_burn, redeem_amount, is_claim_winnings)
    }

    pub fn claim_operator_fees(ctx: Context<ClaimOperatorFees>) -> Result<()> {
        instructions::claim_operator_fees(ctx)
    }

    pub fn create_trea_oracle_market(
        ctx: Context<CreateTreaOracleMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
        cg_feed_id: [u8; 32],
        target_price_e8: i64,
        is_greater_or_equal: bool,
        authority_funding_lamports: u64,
        cg_id: [u8; 32],
    ) -> Result<()> {
        instructions::create_trea_oracle_market(
            ctx,
            market_id,
            end_ts,
            name,
            initial_price_bps,
            cg_feed_id,
            target_price_e8,
            is_greater_or_equal,
            authority_funding_lamports,
            cg_id,
        )
    }

    pub fn resolve_with_trea_oracle(ctx: Context<ResolveWithTreaOracle>) -> Result<()> {
        instructions::resolve_with_trea_oracle(ctx)
    }
}

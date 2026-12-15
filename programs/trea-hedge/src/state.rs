use anchor_lang::prelude::*;

#[account]
pub struct MarketRule {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub feed_id: [u8; 32],
    pub target_price: i64,
    pub target_exponent: i32,
    pub max_conf_bps: u16,
    pub expiry: i64,
    pub resolved: bool,
    pub winning_yes: bool,
    pub resolved_price: i64,
    pub resolved_at: i64,
    pub authority_bump: u8,
    pub bump: u8,
    pub rule_kind: u8,
    pub is_greater_or_equal: bool,
    pub velocity_oracle: Pubkey,
    pub initial_liquidity: u64,
    pub source_url_len: u8,
    pub source_url: [u8; 128],
    pub condition_hash: [u8; 32],
    pub event_yes_on_match: bool,
    pub cg_id: [u8; 32],
}

impl MarketRule {
    // 8 disc + 32 market + 32 creator + 32 feed_id + 8 target_price + 4 target_exponent
    // + 2 max_conf_bps + 8 expiry + 1 resolved + 1 winning_yes + 8 resolved_price
    // + 8 resolved_at + 1 authority_bump + 1 bump
    // + 1 rule_kind + 1 is_greater_or_equal + 32 velocity_oracle + 8 initial_liquidity
    // + 1 source_url_len + 128 source_url + 32 condition_hash + 1 event_yes_on_match + 32 cg_id
    pub const LEN: usize = 8 + 32 + 32 + 32 + 8 + 4 + 2 + 8 + 1 + 1 + 8 + 8 + 1 + 1 + 1 + 1 + 32 + 8 + 1 + 128 + 32 + 1 + 32;
}

#[account]
pub struct HedgePolicy {
    pub user: Pubkey,
    pub market_rule: Pubkey,
    pub pm_market: Pubkey,
    pub perp_user: Pubkey,
    pub perp_market_index: u16,
    pub is_long: bool,
    pub hedge_is_yes: bool,
    pub entry_price: i64,
    pub liquidation_price: i64,
    pub hedge_stake_amount: u64,
    pub created_at: i64,
    pub bump: u8,
}

impl HedgePolicy {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 32 + 2 + 1 + 1 + 8 + 8 + 8 + 8 + 1;
}

#[account]
pub struct LpVault {
    pub vault_id: u64,
    pub admin_authority: Pubkey,
    pub keeper_authority: Pubkey,
    pub collateral_mint: Pubkey,
    pub vault_usdc: Pubkey,
    pub total_shares: u128,
    pub idle_usdc: u64,
    pub allocated_usdc: u64,
    pub realized_pnl: i64,
    pub max_allocation_per_market_bps: u16,
    pub min_idle_buffer_bps: u16,
    pub min_seconds_to_expiry: i64,
    pub alloc_cooldown_secs: i64,
    pub operator_fee_bps: u16,
    pub accrued_operator_fees: u64,
    pub is_protocol: bool,
    pub created_at: i64,
    pub name: [u8; 32],
    pub paused: bool,
    pub bump: u8,
}

impl LpVault {
    pub const LEN: usize = 8 + 8 + 32 * 4 + 16 + 8 + 8 + 8 + 2 + 2 + 8 + 8 + 2 + 8 + 1 + 8 + 32 + 1 + 1;

    pub fn total_assets(&self) -> Result<u64> {
        self.idle_usdc
            .checked_add(self.allocated_usdc)
            .ok_or_else(|| error!(crate::errors::ResolverError::MathOverflow))
    }
}

#[account]
pub struct VaultDepositor {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub shares: u128,
    pub deposited_usdc: u64,
    pub last_deposit_ts: i64,
    pub bump: u8,
}

impl VaultDepositor {
    pub const LEN: usize = 8 + 32 + 32 + 16 + 8 + 8 + 1;
}

#[account]
pub struct VaultMarketAllocation {
    pub vault: Pubkey,
    pub market: Pubkey,
    pub principal_usdc: u64,
    pub last_action_ts: i64,
    pub active: bool,
    pub bump: u8,
}

impl VaultMarketAllocation {
    pub const LEN: usize = 8 + 32 + 32 + 8 + 8 + 1 + 1;
}

#[account]
pub struct ReclaimVerifier {
    pub authority: Pubkey,
    pub witness_pubkey: [u8; 32],
    pub bump: u8,
}

impl ReclaimVerifier {
    pub const LEN: usize = 8 + 32 + 32 + 1;
}

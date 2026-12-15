use anchor_lang::prelude::*;

#[account]
pub struct TreaOracleConfig {
    pub admin: Pubkey,
    pub pinned_signer: [u8; 32],
    pub reclaim_witness: [u8; 32],
    pub max_spread_bps: u16,
    pub bump: u8,
}

impl TreaOracleConfig {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 2 + 1;
}

#[account]
pub struct PriceFeed {
    pub feed_id: [u8; 32],
    pub price_e8: i64,
    pub publish_time: i64,
    pub source_kind: u8,
    pub bump: u8,
}

impl PriceFeed {
    pub const LEN: usize = 8 + 32 + 8 + 8 + 1 + 1;
}

#[account]
pub struct OutcomeFeed {
    pub feed_id: [u8; 32],
    pub winning_index: u16,
    pub num_outcomes: u16,
    pub condition_hash: [u8; 32],
    pub publish_time: i64,
    pub source_kind: u8,
    pub bump: u8,
}

impl OutcomeFeed {
    pub const LEN: usize = 8 + 32 + 2 + 2 + 32 + 8 + 1 + 1;
}

#[account]
pub struct OracleGovernance {
    pub pending_admin: Pubkey,
    pub pending_pinned_signer: [u8; 32],
    pub pending_reclaim_witness: [u8; 32],
    pub signer_eta_ts: i64,
    pub has_pending_signer: bool,
    pub bump: u8,
}

impl OracleGovernance {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 8 + 1 + 1;
}

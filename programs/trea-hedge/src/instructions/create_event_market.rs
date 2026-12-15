use anchor_lang::prelude::*;

use crate::constants::{
    AUTHORITY_SEED, MARKET_RULE_SEED, PM_AMM_PROGRAM_ID, RULE_KIND_EVENT_ZKTLS,
};
use crate::errors::ResolverError;
use crate::pm_amm_cpi::initialize_market_with_pda_authority;
use crate::state::MarketRule;

#[allow(clippy::too_many_arguments)]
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
    let now = Clock::get()?.unix_timestamp;
    require!(expiry > now, ResolverError::InvalidExpiry);
    require!(
        !source_url.is_empty() && source_url.len() <= 128,
        ResolverError::InvalidSourceUrl
    );
    require!(initial_liquidity_l0 > 0, ResolverError::InvalidInitialLiquidity);

    let market_key = ctx.accounts.market.key();
    let authority_bump = ctx.bumps.resolver_authority;

    initialize_market_with_pda_authority(
        &ctx.accounts.payer.to_account_info(),
        &ctx.accounts.resolver_authority.to_account_info(),
        &ctx.accounts.pm_amm_program.to_account_info(),
        &ctx.accounts.market.to_account_info(),
        &ctx.accounts.collateral_mint.to_account_info(),
        &ctx.accounts.yes_mint.to_account_info(),
        &ctx.accounts.no_mint.to_account_info(),
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.yes_metadata.to_account_info(),
        &ctx.accounts.no_metadata.to_account_info(),
        &ctx.accounts.token_metadata_program.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        &ctx.accounts.token_program.to_account_info(),
        &ctx.accounts.rent.to_account_info(),
        market_id,
        expiry,
        name,
        initial_price_bps,
        authority_funding_lamports,
        authority_bump,
    )?;

    let mut url_bytes = [0u8; 128];
    let raw_url = source_url.as_bytes();
    url_bytes[..raw_url.len()].copy_from_slice(raw_url);

    let rule = &mut ctx.accounts.market_rule;
    rule.market = market_key;
    rule.creator = ctx.accounts.payer.key();
    rule.feed_id = condition_hash;
    rule.target_price = 0;
    rule.target_exponent = 0;
    rule.max_conf_bps = 0;
    rule.expiry = expiry;
    rule.resolved = false;
    rule.winning_yes = false;
    rule.resolved_price = 0;
    rule.resolved_at = 0;
    rule.authority_bump = authority_bump;
    rule.bump = ctx.bumps.market_rule;
    rule.rule_kind = RULE_KIND_EVENT_ZKTLS;
    rule.is_greater_or_equal = event_yes_on_match;
    rule.velocity_oracle = Pubkey::default();
    rule.initial_liquidity = initial_liquidity_l0;
    rule.source_url_len = raw_url.len() as u8;
    rule.source_url = url_bytes;
    rule.condition_hash = condition_hash;
    rule.event_yes_on_match = event_yes_on_match;
    rule.cg_id = [0u8; 32];

    Ok(())
}

#[derive(Accounts)]
pub struct CreateEventMarket<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = MarketRule::LEN,
        seeds = [MARKET_RULE_SEED, market.key().as_ref()],
        bump
    )]
    pub market_rule: Account<'info, MarketRule>,

    /// Zero-data PDA locked as `pm_amm` market authority for trustless zkTLS resolution.
    /// CHECK: Seeds verified by Anchor.
    #[account(
        mut,
        seeds = [AUTHORITY_SEED, market.key().as_ref()],
        bump
    )]
    pub resolver_authority: UncheckedAccount<'info>,

    /// CHECK: Verified by `pm_amm` CPI (`["market", market_id]`).
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: Collateral mint passed through to `pm_amm`.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: Created by `pm_amm`.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: Created by `pm_amm`.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: Created by `pm_amm`.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Created by `pm_amm` via Metaplex.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: Created by `pm_amm` via Metaplex.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,

    /// CHECK: Exact `pm_amm` program ID constraint.
    #[account(address = PM_AMM_PROGRAM_ID)]
    pub pm_amm_program: UncheckedAccount<'info>,
    /// CHECK: Passed through to `pm_amm`.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: Passed through to `pm_amm`.
    pub token_program: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
}

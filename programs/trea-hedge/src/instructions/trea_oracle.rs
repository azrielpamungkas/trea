use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::hash;
use anchor_lang::system_program;

use crate::constants::{
    AUTHORITY_SEED, MARKET_RULE_SEED, MAX_PRICE_AGE_SECS, PM_AMM_PROGRAM_ID,
    RULE_KIND_TREA_ORACLE, TREA_ORACLE_PROGRAM_ID, VELOCITY_PRICE_EXPONENT,
};
use crate::errors::ResolverError;
use crate::pm_amm_cpi::{cpi_initialize_market, cpi_resolve_market, PmAmmSide};
use crate::state::MarketRule;

pub fn evaluate_trea_oracle_price(
    price_e8: i64,
    publish_time: i64,
    now: i64,
    expiry: i64,
    target_price_e8: i64,
    is_greater_or_equal: bool,
    max_age_secs: u64,
) -> Result<bool> {
    require!(now >= expiry, ResolverError::NotExpiredYet);
    require!(price_e8 > 0, ResolverError::StaleOrInvalidPrice);
    require!(publish_time >= expiry, ResolverError::PriceBeforeExpiry);

    let age = now
        .checked_sub(publish_time)
        .ok_or(ResolverError::StaleOrInvalidPrice)?;
    require!(
        age >= 0 && (age as u64) <= max_age_secs,
        ResolverError::StaleOrInvalidPrice
    );

    Ok(if is_greater_or_equal {
        price_e8 >= target_price_e8
    } else {
        price_e8 < target_price_e8
    })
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
    let now = Clock::get()?.unix_timestamp;
    require!(end_ts > now, ResolverError::InvalidExpiry);
    require!(target_price_e8 > 0, ResolverError::InvalidTargetPrice);

    if authority_funding_lamports > 0 {
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.resolver_authority.to_account_info(),
                },
            ),
            authority_funding_lamports,
        )?;
    }

    let market_key = ctx.accounts.market.key();
    let authority_bump = ctx.bumps.resolver_authority;
    let authority_seeds: &[&[u8]] = &[AUTHORITY_SEED, market_key.as_ref(), &[authority_bump]];

    cpi_initialize_market(
        &ctx.accounts.pm_amm_program.to_account_info(),
        &ctx.accounts.resolver_authority.to_account_info(),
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
        end_ts,
        name,
        initial_price_bps,
        &[authority_seeds],
    )?;

    let leftover = ctx.accounts.resolver_authority.lamports();
    if leftover > 0 {
        system_program::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.resolver_authority.to_account_info(),
                    to: ctx.accounts.payer.to_account_info(),
                },
                &[authority_seeds],
            ),
            leftover,
        )?;
    }

    let rule = &mut ctx.accounts.market_rule;
    rule.market = market_key;
    rule.creator = ctx.accounts.payer.key();
    rule.feed_id = cg_feed_id;
    rule.target_price = target_price_e8;
    rule.target_exponent = VELOCITY_PRICE_EXPONENT;
    rule.max_conf_bps = 0;
    rule.expiry = end_ts;
    rule.resolved = false;
    rule.winning_yes = false;
    rule.resolved_price = 0;
    rule.resolved_at = 0;
    rule.authority_bump = authority_bump;
    rule.bump = ctx.bumps.market_rule;
    rule.rule_kind = RULE_KIND_TREA_ORACLE;
    rule.is_greater_or_equal = is_greater_or_equal;
    rule.velocity_oracle = Pubkey::default();
    rule.initial_liquidity = 0;
    rule.source_url_len = 0;
    rule.source_url = [0u8; 128];
    rule.condition_hash = [0u8; 32];
    rule.event_yes_on_match = false;
    rule.cg_id = cg_id;

    Ok(())
}

/// Decodes either `trea_oracle::PriceFeed` or `trea_oracle::OutcomeFeed` owned by `TREA_ORACLE_PROGRAM_ID`.
pub fn parse_trea_oracle_feed(
    data: &[u8],
    expected_feed_id: &[u8; 32],
    now: i64,
    expiry: i64,
    target_price_e8: i64,
    is_greater_or_equal: bool,
) -> Result<(bool, i64)> {
    require!(data.len() >= 8, ResolverError::StaleOrInvalidPrice);
    let price_disc = &hash(b"account:PriceFeed").to_bytes()[..8];
    let outcome_disc = &hash(b"account:OutcomeFeed").to_bytes()[..8];

    if &data[..8] == price_disc {
        // PriceFeed: 8 disc + 32 feed_id + 8 price_e8 + 8 publish_time + 1 source_kind + 1 bump
        require!(data.len() >= 58, ResolverError::StaleOrInvalidPrice);
        require!(&data[8..40] == expected_feed_id, ResolverError::InvalidRuleKind);
        let price_e8 = i64::from_le_bytes(data[40..48].try_into().unwrap());
        let publish_time = i64::from_le_bytes(data[48..56].try_into().unwrap());
        let yes_wins = evaluate_trea_oracle_price(
            price_e8,
            publish_time,
            now,
            expiry,
            target_price_e8,
            is_greater_or_equal,
            MAX_PRICE_AGE_SECS,
        )?;
        return Ok((yes_wins, price_e8));
    }

    if &data[..8] == outcome_disc {
        // OutcomeFeed: 8 disc + 32 feed_id + 2 winning_index + 2 num_outcomes + 32 condition_hash + 8 publish_time + 1 source + 1 bump
        require!(data.len() >= 86, ResolverError::StaleOrInvalidPrice);
        require!(&data[8..40] == expected_feed_id, ResolverError::InvalidRuleKind);
        let winning_index = u16::from_le_bytes(data[40..42].try_into().unwrap());
        let num_outcomes = u16::from_le_bytes(data[42..44].try_into().unwrap());
        let publish_time = i64::from_le_bytes(data[76..84].try_into().unwrap());

        require!(now >= expiry, ResolverError::NotExpiredYet);
        require!(publish_time >= expiry, ResolverError::PriceBeforeExpiry);
        let age = now
            .checked_sub(publish_time)
            .ok_or(ResolverError::StaleOrInvalidPrice)?;
        require!(
            age >= 0 && (age as u64) <= MAX_PRICE_AGE_SECS,
            ResolverError::StaleOrInvalidPrice
        );
        require!(
            num_outcomes == 2 && winning_index < 2,
            ResolverError::InvalidRuleKind
        );
        return Ok((winning_index == 1, winning_index as i64));
    }

    Err(error!(ResolverError::StaleOrInvalidPrice))
}

pub fn resolve_with_trea_oracle(ctx: Context<ResolveWithTreaOracle>) -> Result<()> {
    let rule = &mut ctx.accounts.market_rule;
    let clock = Clock::get()?;

    require!(!rule.resolved, ResolverError::AlreadyResolved);
    require!(
        rule.rule_kind == RULE_KIND_TREA_ORACLE,
        ResolverError::InvalidRuleKind
    );
    require_keys_eq!(
        *ctx.accounts.oracle_feed.owner,
        TREA_ORACLE_PROGRAM_ID,
        ResolverError::InvalidVelocityOracle
    );

    let feed_data = ctx.accounts.oracle_feed.try_borrow_data()?;
    let (yes_wins, resolved_val) = parse_trea_oracle_feed(
        &feed_data,
        &rule.feed_id,
        clock.unix_timestamp,
        rule.expiry,
        rule.target_price,
        rule.is_greater_or_equal,
    )?;
    drop(feed_data);

    let winning_side = if yes_wins {
        PmAmmSide::Yes
    } else {
        PmAmmSide::No
    };

    let market_key = rule.market;
    let authority_seeds: &[&[u8]] = &[AUTHORITY_SEED, market_key.as_ref(), &[rule.authority_bump]];

    cpi_resolve_market(
        &ctx.accounts.pm_amm_program.to_account_info(),
        &ctx.accounts.resolver_authority.to_account_info(),
        &ctx.accounts.market.to_account_info(),
        winning_side,
        &[authority_seeds],
    )?;

    rule.resolved = true;
    rule.winning_yes = yes_wins;
    rule.resolved_price = resolved_val;
    rule.resolved_at = clock.unix_timestamp;

    Ok(())
}

#[derive(Accounts)]
pub struct CreateTreaOracleMarket<'info> {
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

    /// CHECK: Zero-data PDA authority for pm-AMM market resolution.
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

#[derive(Accounts)]
pub struct ResolveWithTreaOracle<'info> {
    #[account(
        mut,
        seeds = [MARKET_RULE_SEED, market.key().as_ref()],
        bump = market_rule.bump,
        has_one = market,
    )]
    pub market_rule: Account<'info, MarketRule>,

    /// CHECK: `PriceFeed` or `OutcomeFeed` PDA owned by `TREA_ORACLE_PROGRAM_ID`.
    pub oracle_feed: UncheckedAccount<'info>,

    /// CHECK: Zero-data PDA authority verified by seeds.
    #[account(
        seeds = [AUTHORITY_SEED, market.key().as_ref()],
        bump = market_rule.authority_bump
    )]
    pub resolver_authority: UncheckedAccount<'info>,

    /// CHECK: Verified by `pm_amm` CPI.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,

    /// CHECK: Exact `pm_amm` program ID constraint.
    #[account(address = PM_AMM_PROGRAM_ID)]
    pub pm_amm_program: UncheckedAccount<'info>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_trea_oracle_evaluates_gte_and_lt() {
        let gte_win = evaluate_trea_oracle_price(
            27_500_000_000,
            1_700_000_010,
            1_700_000_020,
            1_700_000_000,
            27_000_000_000,
            true,
            300,
        )
        .unwrap();
        assert!(gte_win);

        let lt_win = evaluate_trea_oracle_price(
            26_500_000_000,
            1_700_000_010,
            1_700_000_020,
            1_700_000_000,
            27_000_000_000,
            false,
            300,
        )
        .unwrap();
        assert!(lt_win);
    }

    #[test]
    fn test_parse_trea_oracle_price_and_outcome_feeds() {
        let feed_id = [7u8; 32];
        let mut price_buf = vec![0u8; 58];
        price_buf[..8].copy_from_slice(&hash(b"account:PriceFeed").to_bytes()[..8]);
        price_buf[8..40].copy_from_slice(&feed_id);
        price_buf[40..48].copy_from_slice(&27_500_000_000_i64.to_le_bytes());
        price_buf[48..56].copy_from_slice(&1_700_000_010_i64.to_le_bytes());

        let (yes_wins, px) = parse_trea_oracle_feed(
            &price_buf,
            &feed_id,
            1_700_000_020,
            1_700_000_000,
            27_000_000_000,
            true,
        )
        .unwrap();
        assert!(yes_wins);
        assert_eq!(px, 27_500_000_000);

        let mut outcome_buf = vec![0u8; 86];
        outcome_buf[..8].copy_from_slice(&hash(b"account:OutcomeFeed").to_bytes()[..8]);
        outcome_buf[8..40].copy_from_slice(&feed_id);
        outcome_buf[40..42].copy_from_slice(&1_u16.to_le_bytes());
        outcome_buf[42..44].copy_from_slice(&2_u16.to_le_bytes());
        outcome_buf[76..84].copy_from_slice(&1_700_000_010_i64.to_le_bytes());

        let (out_yes, idx) = parse_trea_oracle_feed(
            &outcome_buf,
            &feed_id,
            1_700_000_020,
            1_700_000_000,
            0,
            true,
        )
        .unwrap();
        assert!(out_yes);
        assert_eq!(idx, 1);
    }
}

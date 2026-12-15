use anchor_lang::prelude::*;
use anchor_lang::solana_program::ed25519_program;
use anchor_lang::solana_program::hash::hashv;
use anchor_lang::solana_program::sysvar::instructions::{
    self as sysvar_instructions, load_current_index_checked, load_instruction_at_checked,
};

pub mod constants;
pub mod errors;
pub mod state;

use constants::*;
use errors::TreaOracleError;
use state::*;

declare_id!("Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL");

const ED25519_HEADER_LEN: usize = 16;

pub fn compute_price_msg_hash(feed_id: &[u8; 32], price_e8: i64, publish_time: i64) -> [u8; 32] {
    hashv(&[
        TREA_ORACLE_PRICE_DOMAIN,
        feed_id,
        &price_e8.to_le_bytes(),
        &publish_time.to_le_bytes(),
    ])
    .to_bytes()
}

pub fn compute_outcome_msg_hash(
    feed_id: &[u8; 32],
    winning_index: u16,
    num_outcomes: u16,
    condition_hash: &[u8; 32],
    publish_time: i64,
) -> [u8; 32] {
    hashv(&[
        TREA_ORACLE_OUTCOME_DOMAIN,
        feed_id,
        &winning_index.to_le_bytes(),
        &num_outcomes.to_le_bytes(),
        condition_hash,
        &publish_time.to_le_bytes(),
    ])
    .to_bytes()
}

pub fn verify_ed25519_ix(
    instructions_sysvar: &AccountInfo,
    expected_msg_hash: &[u8; 32],
    expected_signature: &[u8; 64],
    expected_pubkey: &[u8; 32],
) -> Result<()> {
    let cur_idx = load_current_index_checked(instructions_sysvar)?;
    require!(cur_idx > 0, TreaOracleError::InvalidEd25519Proof);
    let prev_ix = load_instruction_at_checked((cur_idx - 1) as usize, instructions_sysvar)?;

    require_keys_eq!(
        prev_ix.program_id,
        ed25519_program::ID,
        TreaOracleError::InvalidEd25519Proof
    );
    require!(prev_ix.accounts.is_empty(), TreaOracleError::InvalidEd25519Proof);
    let data = &prev_ix.data;
    require!(data.len() >= ED25519_HEADER_LEN, TreaOracleError::InvalidEd25519Proof);
    require!(data[0] == 1, TreaOracleError::InvalidEd25519Proof);

    let sig_offset = u16::from_le_bytes([data[2], data[3]]) as usize;
    let sig_ix_idx = u16::from_le_bytes([data[4], data[5]]);
    let pk_offset = u16::from_le_bytes([data[6], data[7]]) as usize;
    let pk_ix_idx = u16::from_le_bytes([data[8], data[9]]);
    let msg_offset = u16::from_le_bytes([data[10], data[11]]) as usize;
    let msg_size = u16::from_le_bytes([data[12], data[13]]) as usize;
    let msg_ix_idx = u16::from_le_bytes([data[14], data[15]]);

    require!(
        sig_ix_idx == u16::MAX && pk_ix_idx == u16::MAX && msg_ix_idx == u16::MAX,
        TreaOracleError::InvalidEd25519Proof
    );
    require!(msg_size == 32, TreaOracleError::InvalidEd25519Proof);
    require!(
        sig_offset.checked_add(64).map_or(false, |e| e <= data.len()),
        TreaOracleError::InvalidEd25519Proof
    );
    require!(
        pk_offset.checked_add(32).map_or(false, |e| e <= data.len()),
        TreaOracleError::InvalidEd25519Proof
    );
    require!(
        msg_offset.checked_add(32).map_or(false, |e| e <= data.len()),
        TreaOracleError::InvalidEd25519Proof
    );

    require!(
        &data[sig_offset..sig_offset + 64] == expected_signature,
        TreaOracleError::InvalidEd25519Proof
    );
    require!(
        &data[pk_offset..pk_offset + 32] == expected_pubkey,
        TreaOracleError::InvalidEd25519Proof
    );
    require!(
        &data[msg_offset..msg_offset + 32] == expected_msg_hash,
        TreaOracleError::InvalidEd25519Proof
    );
    Ok(())
}

#[program]
pub mod trea_oracle {
    use super::*;

    pub fn init_config(
        ctx: Context<InitConfig>,
        pinned_signer: [u8; 32],
        reclaim_witness: [u8; 32],
        max_spread_bps: u16,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.trea_oracle_config;
        if cfg.admin != Pubkey::default() {
            // Once initialized, signer/witness changes must go through timelocked propose_signer_rotation.
            require_keys_eq!(cfg.admin, ctx.accounts.admin.key(), TreaOracleError::UnauthorizedAdmin);
            cfg.max_spread_bps = max_spread_bps;
            return Ok(());
        }
        cfg.admin = ctx.accounts.admin.key();
        cfg.pinned_signer = pinned_signer;
        cfg.reclaim_witness = reclaim_witness;
        cfg.max_spread_bps = max_spread_bps;
        cfg.bump = ctx.bumps.trea_oracle_config;
        Ok(())
    }

    pub fn propose_admin_transfer(ctx: Context<ProposeGovernance>, new_admin: Pubkey) -> Result<()> {
        require!(new_admin != Pubkey::default(), TreaOracleError::UnauthorizedAdmin);
        let gov = &mut ctx.accounts.oracle_gov;
        gov.pending_admin = new_admin;
        gov.bump = ctx.bumps.oracle_gov;
        Ok(())
    }

    pub fn accept_admin_transfer(ctx: Context<AcceptAdminTransfer>) -> Result<()> {
        let gov = &mut ctx.accounts.oracle_gov;
        require!(gov.pending_admin != Pubkey::default(), TreaOracleError::NoPendingAction);
        require_keys_eq!(gov.pending_admin, ctx.accounts.new_admin.key(), TreaOracleError::UnauthorizedAdmin);
        ctx.accounts.trea_oracle_config.admin = gov.pending_admin;
        gov.pending_admin = Pubkey::default();
        Ok(())
    }

    pub fn propose_signer_rotation(
        ctx: Context<ProposeGovernance>,
        new_pinned_signer: [u8; 32],
        new_reclaim_witness: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let gov = &mut ctx.accounts.oracle_gov;
        gov.pending_pinned_signer = new_pinned_signer;
        gov.pending_reclaim_witness = new_reclaim_witness;
        gov.signer_eta_ts = now
            .checked_add(SIGNER_TIMELOCK_SECS)
            .ok_or(TreaOracleError::MathOverflow)?;
        gov.has_pending_signer = true;
        gov.bump = ctx.bumps.oracle_gov;
        Ok(())
    }

    pub fn execute_signer_rotation(ctx: Context<ExecuteSignerRotation>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let gov = &mut ctx.accounts.oracle_gov;
        require!(gov.has_pending_signer, TreaOracleError::NoPendingAction);
        require!(now >= gov.signer_eta_ts, TreaOracleError::TimelockNotElapsed);
        let cfg = &mut ctx.accounts.trea_oracle_config;
        cfg.pinned_signer = gov.pending_pinned_signer;
        cfg.reclaim_witness = gov.pending_reclaim_witness;
        gov.has_pending_signer = false;
        gov.signer_eta_ts = 0;
        Ok(())
    }

    pub fn post_coingecko_price(
        ctx: Context<PostCoinGeckoPrice>,
        feed_id: [u8; 32],
        price_e8: i64,
        publish_time: i64,
        signature: [u8; 64],
    ) -> Result<()> {
        let clock = Clock::get()?;
        require!(price_e8 > 0, TreaOracleError::StaleOrInvalidPrice);
        let age = clock
            .unix_timestamp
            .checked_sub(publish_time)
            .ok_or(TreaOracleError::StaleOrInvalidPrice)?;
        require!(
            age >= 0 && (age as u64) <= MAX_PRICE_AGE_SECS,
            TreaOracleError::StaleOrInvalidPrice
        );

        let msg_hash = compute_price_msg_hash(&feed_id, price_e8, publish_time);
        verify_ed25519_ix(
            &ctx.accounts.instructions_sysvar.to_account_info(),
            &msg_hash,
            &signature,
            &ctx.accounts.trea_oracle_config.pinned_signer,
        )?;

        let feed = &mut ctx.accounts.price_feed;
        if feed.publish_time > 0 {
            require!(
                publish_time > feed.publish_time
                    || (publish_time == feed.publish_time && price_e8 == feed.price_e8),
                TreaOracleError::StaleOrInvalidPrice
            );
        }
        feed.feed_id = feed_id;
        feed.price_e8 = price_e8;
        feed.publish_time = publish_time;
        feed.source_kind = SOURCE_COINGECKO;
        feed.bump = ctx.bumps.price_feed;
        Ok(())
    }

    pub fn post_outcome_update(
        ctx: Context<PostOutcomeUpdate>,
        feed_id: [u8; 32],
        winning_index: u16,
        num_outcomes: u16,
        condition_hash: [u8; 32],
        publish_time: i64,
        use_zktls_witness: bool,
        signature: [u8; 64],
    ) -> Result<()> {
        require!(
            num_outcomes >= 2 && winning_index < num_outcomes,
            TreaOracleError::InvalidOutcomeParams
        );
        let clock = Clock::get()?;
        let age = clock
            .unix_timestamp
            .checked_sub(publish_time)
            .ok_or(TreaOracleError::StaleOrInvalidPrice)?;
        require!(
            age >= 0 && (age as u64) <= MAX_PRICE_AGE_SECS,
            TreaOracleError::StaleOrInvalidPrice
        );

        let msg_hash = compute_outcome_msg_hash(
            &feed_id,
            winning_index,
            num_outcomes,
            &condition_hash,
            publish_time,
        );
        let expected_pubkey = if use_zktls_witness {
            &ctx.accounts.trea_oracle_config.reclaim_witness
        } else {
            &ctx.accounts.trea_oracle_config.pinned_signer
        };
        verify_ed25519_ix(
            &ctx.accounts.instructions_sysvar.to_account_info(),
            &msg_hash,
            &signature,
            expected_pubkey,
        )?;

        let feed = &mut ctx.accounts.outcome_feed;
        require!(feed.publish_time == 0, TreaOracleError::OutcomeAlreadyFinalized);
        feed.feed_id = feed_id;
        feed.winning_index = winning_index;
        feed.num_outcomes = num_outcomes;
        feed.condition_hash = condition_hash;
        feed.publish_time = publish_time;
        feed.source_kind = if use_zktls_witness { SOURCE_ZKTLS } else { SOURCE_ED25519 };
        feed.bump = ctx.bumps.outcome_feed;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        init_if_needed,
        payer = admin,
        space = TreaOracleConfig::LEN,
        seeds = [TREA_ORACLE_CONFIG_SEED],
        bump
    )]
    pub trea_oracle_config: Account<'info, TreaOracleConfig>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ProposeGovernance<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        has_one = admin @ TreaOracleError::UnauthorizedAdmin,
        seeds = [TREA_ORACLE_CONFIG_SEED],
        bump = trea_oracle_config.bump
    )]
    pub trea_oracle_config: Account<'info, TreaOracleConfig>,
    #[account(
        init_if_needed,
        payer = admin,
        space = OracleGovernance::LEN,
        seeds = [ORACLE_GOV_SEED],
        bump
    )]
    pub oracle_gov: Account<'info, OracleGovernance>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AcceptAdminTransfer<'info> {
    pub new_admin: Signer<'info>,
    #[account(
        mut,
        seeds = [TREA_ORACLE_CONFIG_SEED],
        bump = trea_oracle_config.bump
    )]
    pub trea_oracle_config: Account<'info, TreaOracleConfig>,
    #[account(
        mut,
        seeds = [ORACLE_GOV_SEED],
        bump = oracle_gov.bump
    )]
    pub oracle_gov: Account<'info, OracleGovernance>,
}

#[derive(Accounts)]
pub struct ExecuteSignerRotation<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        has_one = admin @ TreaOracleError::UnauthorizedAdmin,
        seeds = [TREA_ORACLE_CONFIG_SEED],
        bump = trea_oracle_config.bump
    )]
    pub trea_oracle_config: Account<'info, TreaOracleConfig>,
    #[account(
        mut,
        seeds = [ORACLE_GOV_SEED],
        bump = oracle_gov.bump
    )]
    pub oracle_gov: Account<'info, OracleGovernance>,
}

#[derive(Accounts)]
#[instruction(feed_id: [u8; 32])]
pub struct PostCoinGeckoPrice<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        seeds = [TREA_ORACLE_CONFIG_SEED],
        bump = trea_oracle_config.bump
    )]
    pub trea_oracle_config: Account<'info, TreaOracleConfig>,

    #[account(
        init_if_needed,
        payer = payer,
        space = PriceFeed::LEN,
        seeds = [PRICE_FEED_SEED, feed_id.as_ref()],
        bump
    )]
    pub price_feed: Account<'info, PriceFeed>,

    /// CHECK: Solana Instructions sysvar.
    #[account(address = sysvar_instructions::ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(feed_id: [u8; 32])]
pub struct PostOutcomeUpdate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        seeds = [TREA_ORACLE_CONFIG_SEED],
        bump = trea_oracle_config.bump
    )]
    pub trea_oracle_config: Account<'info, TreaOracleConfig>,

    #[account(
        init_if_needed,
        payer = payer,
        space = OutcomeFeed::LEN,
        seeds = [OUTCOME_FEED_SEED, feed_id.as_ref()],
        bump
    )]
    pub outcome_feed: Account<'info, OutcomeFeed>,

    /// CHECK: Solana Instructions sysvar.
    #[account(address = sysvar_instructions::ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_outcome_msg_hash_deterministic() {
        let feed_id = [9u8; 32];
        let cond = [3u8; 32];
        let h1 = compute_outcome_msg_hash(&feed_id, 2, 3, &cond, 1_700_000_000);
        let h2 = compute_outcome_msg_hash(&feed_id, 2, 3, &cond, 1_700_000_000);
        let h3 = compute_outcome_msg_hash(&feed_id, 1, 3, &cond, 1_700_000_000);
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);
    }
}

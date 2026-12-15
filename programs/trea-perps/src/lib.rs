use anchor_lang::prelude::*;
use anchor_lang::solana_program::ed25519_program;
use anchor_lang::solana_program::hash::{hash, hashv};
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::{invoke, invoke_signed};
use anchor_lang::solana_program::pubkey;
use anchor_lang::solana_program::sysvar::instructions::{
    self as sysvar_instructions, load_current_index_checked, load_instruction_at_checked,
};

declare_id!("8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW");

pub const PERP_MARKET_SEED: &[u8] = b"perp_market";
pub const PERP_POS_SEED: &[u8] = b"perp_pos";
pub const PERPS_POOL_AUTH_SEED: &[u8] = b"perps_pool_auth";
pub const PERPS_CONFIG_SEED: &[u8] = b"perps_config";
pub const TREA_LIMIT_DOMAIN: &[u8] = b"TREA_PERP_LIMIT_V1";

pub const TREA_ORACLE_PROGRAM_ID: Pubkey = pubkey!("Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL");
pub const TREA_POOLS_PROGRAM_ID: Pubkey = pubkey!("Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es");
pub const SPL_TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

pub const MAX_ORACLE_AGE_SECS: i64 = 15;
pub const MAX_PAYOUT_MULTIPLE: u64 = 3;
pub const LIQUIDATOR_REWARD_BPS: u64 = 1_000; // 10% of remaining equity

#[error_code]
pub enum TreaPerpsError {
    #[msg("Market is inactive")]
    MarketInactive,
    #[msg("Invalid leverage or collateral")]
    InvalidPositionParams,
    #[msg("Oracle price is stale or invalid")]
    StaleOrInvalidOracle,
    #[msg("Oracle feed_id mismatch")]
    FeedMismatch,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Position already closed")]
    AlreadyClosed,
    #[msg("Position is not liquidatable")]
    NotLiquidatable,
    #[msg("Limit order price condition not met")]
    LimitConditionNotMet,
    #[msg("Limit order intent expired")]
    LimitIntentExpired,
    #[msg("Invalid Ed25519 limit order intent signature")]
    InvalidIntentSignature,
    #[msg("Invalid program or token account")]
    InvalidAccount,
    #[msg("Unauthorized admin")]
    UnauthorizedAdmin,
    #[msg("Collateral mint is not approved")]
    UnapprovedMint,
    #[msg("Slippage tolerance exceeded")]
    SlippageExceeded,
    #[msg("Market open interest cap exceeded")]
    MaxOpenInterestExceeded,
}

#[account]
pub struct PerpsConfig {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    pub approved_collateral_mint: Pubkey,
    pub default_max_oi_usd: u64,
    pub bump: u8,
}

impl PerpsConfig {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 8 + 1;
}

#[account]
pub struct PerpMarket {
    pub cg_feed_id: [u8; 32],
    pub collateral_mint: Pubkey,
    pub max_leverage: u8,
    pub maint_margin_bps: u16,
    pub fee_bps: u16,
    pub spread_bps: u16,
    pub borrow_rate_per_sec_e9: u64,
    pub oi_long_usd: u64,
    pub oi_short_usd: u64,
    pub active: bool,
    pub bump: u8,
}

impl PerpMarket {
    pub const LEN: usize = 8 + 32 + 32 + 1 + 2 + 2 + 2 + 8 + 8 + 8 + 1 + 1;
}

#[account]
pub struct PerpPosition {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub pool: Pubkey,
    pub pos_id: u64,
    pub is_long: bool,
    pub collateral_usdc: u64,
    pub size_usd: u64,
    pub entry_price_e8: i64,
    pub liq_price_e8: i64,
    pub reserved_usdc: u64,
    pub opened_at: i64,
    pub closed: bool,
    pub bump: u8,
}

impl PerpPosition {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 8 + 1 + 8 + 8 + 8 + 8 + 8 + 8 + 1 + 1;
}

pub fn read_trea_oracle_price(oracle_acc: &AccountInfo, expected_feed_id: &[u8; 32], now: i64) -> Result<i64> {
    require!(oracle_acc.owner == &TREA_ORACLE_PROGRAM_ID, TreaPerpsError::InvalidAccount);
    let data = oracle_acc.try_borrow_data()?;
    // PriceFeed layout: 8 disc + 32 feed_id + 8 price_e8 + 8 publish_time + 1 source_kind + 1 bump = 58
    require!(data.len() >= 58, TreaPerpsError::StaleOrInvalidOracle);
    require!(&data[8..40] == expected_feed_id, TreaPerpsError::FeedMismatch);
    let price_e8 = i64::from_le_bytes(data[40..48].try_into().unwrap());
    let publish_time = i64::from_le_bytes(data[48..56].try_into().unwrap());
    require!(price_e8 > 0, TreaPerpsError::StaleOrInvalidOracle);
    let age = now.saturating_sub(publish_time);
    require!(age >= -5 && age <= MAX_ORACLE_AGE_SECS, TreaPerpsError::StaleOrInvalidOracle);
    Ok(price_e8)
}

pub fn apply_spread(price_e8: i64, spread_bps: u16, is_buy: bool) -> Result<i64> {
    let delta = ((price_e8 as i128) * (spread_bps as i128)) / 10_000;
    if is_buy {
        i64::try_from((price_e8 as i128) + delta).map_err(|_| error!(TreaPerpsError::MathOverflow))
    } else {
        i64::try_from((price_e8 as i128) - delta).map_err(|_| error!(TreaPerpsError::MathOverflow))
    }
}

pub fn compute_liq_price(
    entry_price_e8: i64,
    collateral_usdc: u64,
    size_usd: u64,
    maint_margin_bps: u16,
    is_long: bool,
) -> Result<i64> {
    require!(entry_price_e8 > 0 && size_usd > 0, TreaPerpsError::InvalidPositionParams);
    let maint_margin = (size_usd as i128) * (maint_margin_bps as i128) / 10_000;
    let max_loss = (collateral_usdc as i128) - maint_margin;
    let move_e8 = ((entry_price_e8 as i128) * max_loss) / (size_usd as i128);
    let liq = if is_long {
        (entry_price_e8 as i128) - move_e8
    } else {
        (entry_price_e8 as i128) + move_e8
    };
    i64::try_from(liq.max(1)).map_err(|_| error!(TreaPerpsError::MathOverflow))
}

pub fn compute_pnl_and_fees(
    is_long: bool,
    size_usd: u64,
    entry_price_e8: i64,
    exit_price_e8: i64,
    elapsed_secs: i64,
    borrow_rate_per_sec_e9: u64,
    close_fee_bps: u16,
) -> Result<(i128, u64)> {
    let price_delta = if is_long {
        (exit_price_e8 as i128) - (entry_price_e8 as i128)
    } else {
        (entry_price_e8 as i128) - (exit_price_e8 as i128)
    };
    let pnl = ((size_usd as i128) * price_delta) / (entry_price_e8 as i128);
    let secs = elapsed_secs.max(0) as u128;
    let borrow_fee = ((size_usd as u128) * (borrow_rate_per_sec_e9 as u128) * secs) / 1_000_000_000;
    let close_fee = ((size_usd as u128) * (close_fee_bps as u128)) / 10_000;
    let total_fees = u64::try_from(borrow_fee.saturating_add(close_fee))
        .map_err(|_| error!(TreaPerpsError::MathOverflow))?;
    Ok((pnl, total_fees))
}

pub fn compute_limit_intent_hash(
    owner: &Pubkey,
    market: &Pubkey,
    pos_id: u64,
    is_long: bool,
    collateral_usdc: u64,
    leverage: u8,
    limit_price_e8: i64,
    expiry_ts: i64,
) -> [u8; 32] {
    hashv(&[
        TREA_LIMIT_DOMAIN,
        owner.as_ref(),
        market.as_ref(),
        &pos_id.to_le_bytes(),
        &[if is_long { 1 } else { 0 }],
        &collateral_usdc.to_le_bytes(),
        &[leverage],
        &limit_price_e8.to_le_bytes(),
        &expiry_ts.to_le_bytes(),
    ])
    .to_bytes()
}

fn anchor_disc(name: &str) -> [u8; 8] {
    let h = hash(format!("global:{}", name).as_bytes());
    let mut out = [0u8; 8];
    out.copy_from_slice(&h.to_bytes()[..8]);
    out
}

fn account_disc(name: &str) -> [u8; 8] {
    let h = hash(format!("account:{}", name).as_bytes());
    let mut out = [0u8; 8];
    out.copy_from_slice(&h.to_bytes()[..8]);
    out
}

pub fn verify_spl_token_account(
    acc: &AccountInfo,
    expected_mint: &Pubkey,
    expected_owner: Option<&Pubkey>,
) -> Result<()> {
    require!(acc.owner == &SPL_TOKEN_PROGRAM_ID, TreaPerpsError::InvalidAccount);
    let data = acc.try_borrow_data()?;
    require!(data.len() >= 64, TreaPerpsError::InvalidAccount);
    let mint = Pubkey::try_from(&data[0..32]).map_err(|_| TreaPerpsError::InvalidAccount)?;
    let owner = Pubkey::try_from(&data[32..64]).map_err(|_| TreaPerpsError::InvalidAccount)?;
    require!(&mint == expected_mint, TreaPerpsError::InvalidAccount);
    if let Some(exp_owner) = expected_owner {
        require!(&owner == exp_owner, TreaPerpsError::InvalidAccount);
    }
    Ok(())
}

pub fn verify_trea_pool_and_vault(
    pool_acc: &AccountInfo,
    pool_usdc_vault: &AccountInfo,
    expected_mint: &Pubkey,
) -> Result<(u64, u64)> {
    require!(pool_acc.owner == &TREA_POOLS_PROGRAM_ID, TreaPerpsError::InvalidAccount);
    let data = pool_acc.try_borrow_data()?;
    require!(data.len() >= 166, TreaPerpsError::InvalidAccount);
    require!(&data[0..8] == account_disc("TreaPool"), TreaPerpsError::InvalidAccount);
    let pool_kind = data[16];
    // Only PerpBackstop (0) or UserStrategy (2) pools may back perp markets
    require!(pool_kind == 0 || pool_kind == 2, TreaPerpsError::InvalidAccount);
    let pool_mint = Pubkey::try_from(&data[49..81]).map_err(|_| TreaPerpsError::InvalidAccount)?;
    require!(&pool_mint == expected_mint, TreaPerpsError::InvalidAccount);
    let pool_vault = Pubkey::try_from(&data[81..113]).map_err(|_| TreaPerpsError::InvalidAccount)?;
    require!(&pool_vault == pool_usdc_vault.key, TreaPerpsError::InvalidAccount);
    require!(pool_usdc_vault.owner == &SPL_TOKEN_PROGRAM_ID, TreaPerpsError::InvalidAccount);
    let total_usdc = u64::from_le_bytes(data[113..121].try_into().unwrap());
    let reserved_usdc = u64::from_le_bytes(data[121..129].try_into().unwrap());
    Ok((total_usdc, reserved_usdc))
}

fn spl_transfer<'info>(
    token_program: &AccountInfo<'info>,
    source: &AccountInfo<'info>,
    destination: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    let mut data = [0u8; 9];
    data[0] = 3;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: SPL_TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*source.key, false),
            AccountMeta::new(*destination.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data: data.to_vec(),
    };
    invoke(
        &ix,
        &[source.clone(), destination.clone(), authority.clone(), token_program.clone()],
    )
    .map_err(Into::into)
}

fn cpi_reserve_for_perp<'info>(
    pools_program: &AccountInfo<'info>,
    perps_auth: &AccountInfo<'info>,
    pool: &AccountInfo<'info>,
    reserve_amount: u64,
    open_fee_usdc: u64,
    auth_bump: u8,
) -> Result<()> {
    let mut data = Vec::with_capacity(24);
    data.extend_from_slice(&anchor_disc("reserve_for_perp"));
    data.extend_from_slice(&reserve_amount.to_le_bytes());
    data.extend_from_slice(&open_fee_usdc.to_le_bytes());
    let ix = Instruction {
        program_id: TREA_POOLS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(*perps_auth.key, true),
            AccountMeta::new(*pool.key, false),
        ],
        data,
    };
    let seeds: &[&[u8]] = &[PERPS_POOL_AUTH_SEED, &[auth_bump]];
    invoke_signed(&ix, &[perps_auth.clone(), pool.clone(), pools_program.clone()], &[seeds])
        .map_err(Into::into)
}

fn cpi_settle_perp_pnl<'info>(
    pools_program: &AccountInfo<'info>,
    perps_auth: &AccountInfo<'info>,
    pool: &AccountInfo<'info>,
    vault_signer: &AccountInfo<'info>,
    usdc_vault: &AccountInfo<'info>,
    trader_usdc: &AccountInfo<'info>,
    liquidator_usdc: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    reserved_to_release: u64,
    collateral_usdc: u64,
    payout_to_trader: u64,
    liquidator_reward: u64,
    auth_bump: u8,
) -> Result<()> {
    let mut data = Vec::with_capacity(40);
    data.extend_from_slice(&anchor_disc("settle_perp_pnl"));
    data.extend_from_slice(&reserved_to_release.to_le_bytes());
    data.extend_from_slice(&collateral_usdc.to_le_bytes());
    data.extend_from_slice(&payout_to_trader.to_le_bytes());
    data.extend_from_slice(&liquidator_reward.to_le_bytes());
    let ix = Instruction {
        program_id: TREA_POOLS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(*perps_auth.key, true),
            AccountMeta::new(*pool.key, false),
            AccountMeta::new_readonly(*vault_signer.key, false),
            AccountMeta::new(*usdc_vault.key, false),
            AccountMeta::new(*trader_usdc.key, false),
            AccountMeta::new(*liquidator_usdc.key, false),
            AccountMeta::new_readonly(*token_program.key, false),
        ],
        data,
    };
    let seeds: &[&[u8]] = &[PERPS_POOL_AUTH_SEED, &[auth_bump]];
    invoke_signed(
        &ix,
        &[
            perps_auth.clone(),
            pool.clone(),
            vault_signer.clone(),
            usdc_vault.clone(),
            trader_usdc.clone(),
            liquidator_usdc.clone(),
            token_program.clone(),
            pools_program.clone(),
        ],
        &[seeds],
    )
    .map_err(Into::into)
}

fn verify_ed25519_intent(
    instructions_sysvar: &AccountInfo,
    expected_signer: &Pubkey,
    expected_msg: &[u8; 32],
) -> Result<()> {
    let current_idx = load_current_index_checked(instructions_sysvar)?;
    for idx in 0..current_idx {
        let ix = load_instruction_at_checked(idx as usize, instructions_sysvar)?;
        if ix.program_id != ed25519_program::ID || ix.data.len() < 16 {
            continue;
        }
        let num_sigs = ix.data[0];
        if num_sigs != 1 {
            continue;
        }
        let sig_ix = u16::from_le_bytes([ix.data[4], ix.data[5]]);
        let pk_offset = u16::from_le_bytes([ix.data[6], ix.data[7]]) as usize;
        let pk_ix = u16::from_le_bytes([ix.data[8], ix.data[9]]);
        let msg_offset = u16::from_le_bytes([ix.data[10], ix.data[11]]) as usize;
        let msg_size = u16::from_le_bytes([ix.data[12], ix.data[13]]) as usize;
        let msg_ix = u16::from_le_bytes([ix.data[14], ix.data[15]]);
        if sig_ix != u16::MAX || pk_ix != u16::MAX || msg_ix != u16::MAX {
            continue;
        }
        if ix.data.len() < pk_offset + 32 || ix.data.len() < msg_offset + msg_size || msg_size != 32 {
            continue;
        }
        if &ix.data[pk_offset..pk_offset + 32] == expected_signer.as_ref()
            && &ix.data[msg_offset..msg_offset + 32] == expected_msg
        {
            return Ok(());
        }
    }
    err!(TreaPerpsError::InvalidIntentSignature)
}

#[program]
pub mod trea_perps {
    use super::*;

    pub fn init_perps_config(
        ctx: Context<InitPerpsConfig>,
        approved_collateral_mint: Pubkey,
        default_max_oi_usd: u64,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.perps_config;
        if cfg.admin != Pubkey::default() {
            require_keys_eq!(cfg.admin, ctx.accounts.admin.key(), TreaPerpsError::UnauthorizedAdmin);
        }
        cfg.admin = ctx.accounts.admin.key();
        cfg.pending_admin = Pubkey::default();
        cfg.approved_collateral_mint = approved_collateral_mint;
        cfg.default_max_oi_usd = default_max_oi_usd;
        cfg.bump = ctx.bumps.perps_config;
        Ok(())
    }

    pub fn transfer_perps_admin(ctx: Context<PerpsAdminAction>, new_admin: Pubkey) -> Result<()> {
        require!(new_admin != Pubkey::default(), TreaPerpsError::InvalidAccount);
        ctx.accounts.perps_config.pending_admin = new_admin;
        Ok(())
    }

    pub fn accept_perps_admin(ctx: Context<AcceptPerpsAdmin>) -> Result<()> {
        let cfg = &mut ctx.accounts.perps_config;
        require_keys_eq!(cfg.pending_admin, ctx.accounts.new_admin.key(), TreaPerpsError::UnauthorizedAdmin);
        cfg.admin = cfg.pending_admin;
        cfg.pending_admin = Pubkey::default();
        Ok(())
    }

    pub fn create_perp_market(
        ctx: Context<CreatePerpMarket>,
        cg_feed_id: [u8; 32],
        max_leverage: u8,
        maint_margin_bps: u16,
        fee_bps: u16,
        spread_bps: u16,
        borrow_rate_per_sec_e9: u64,
    ) -> Result<()> {
        require!(
            ctx.accounts.collateral_mint.key() == ctx.accounts.perps_config.approved_collateral_mint,
            TreaPerpsError::UnapprovedMint
        );
        require!(
            ctx.accounts.collateral_mint.owner == &SPL_TOKEN_PROGRAM_ID,
            TreaPerpsError::UnapprovedMint
        );
        require!(max_leverage >= 1 && max_leverage <= 50, TreaPerpsError::InvalidPositionParams);
        require!(maint_margin_bps >= 50 && maint_margin_bps <= 2_500, TreaPerpsError::InvalidPositionParams);

        let m = &mut ctx.accounts.market;
        m.cg_feed_id = cg_feed_id;
        m.collateral_mint = ctx.accounts.collateral_mint.key();
        m.max_leverage = max_leverage;
        m.maint_margin_bps = maint_margin_bps;
        m.fee_bps = fee_bps;
        m.spread_bps = spread_bps;
        m.borrow_rate_per_sec_e9 = borrow_rate_per_sec_e9;
        m.oi_long_usd = 0;
        m.oi_short_usd = 0;
        m.active = true;
        m.bump = ctx.bumps.market;
        Ok(())
    }

    pub fn open_position(
        ctx: Context<OpenPosition>,
        pos_id: u64,
        is_long: bool,
        collateral_usdc: u64,
        leverage: u8,
        acceptable_price_e8: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.active, TreaPerpsError::MarketInactive);
        require!(
            collateral_usdc > 0 && leverage >= 1 && leverage <= market.max_leverage,
            TreaPerpsError::InvalidPositionParams
        );
        verify_trea_pool_and_vault(
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &market.collateral_mint,
        )?;
        verify_spl_token_account(
            &ctx.accounts.trader_usdc.to_account_info(),
            &market.collateral_mint,
            Some(&ctx.accounts.owner.key()),
        )?;

        let oracle_price = read_trea_oracle_price(&ctx.accounts.price_feed, &market.cg_feed_id, now)?;
        let entry_price_e8 = apply_spread(oracle_price, market.spread_bps, is_long)?;
        if acceptable_price_e8 > 0 {
            if is_long {
                require!(entry_price_e8 <= acceptable_price_e8, TreaPerpsError::SlippageExceeded);
            } else {
                require!(entry_price_e8 >= acceptable_price_e8, TreaPerpsError::SlippageExceeded);
            }
        }
        let size_usd = collateral_usdc
            .checked_mul(leverage as u64)
            .ok_or(TreaPerpsError::MathOverflow)?;
        let max_oi = ctx.accounts.perps_config.default_max_oi_usd;
        if max_oi > 0 {
            let next_oi = if is_long {
                market.oi_long_usd.checked_add(size_usd)
            } else {
                market.oi_short_usd.checked_add(size_usd)
            }
            .ok_or(TreaPerpsError::MathOverflow)?;
            require!(next_oi <= max_oi, TreaPerpsError::MaxOpenInterestExceeded);
        }
        let open_fee = ((size_usd as u128) * (market.fee_bps as u128) / 10_000) as u64;
        require!(collateral_usdc > open_fee, TreaPerpsError::InvalidPositionParams);
        let net_collateral = collateral_usdc - open_fee;
        let reserve_usdc = collateral_usdc
            .checked_mul(MAX_PAYOUT_MULTIPLE)
            .ok_or(TreaPerpsError::MathOverflow)?;

        spl_transfer(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.trader_usdc.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &ctx.accounts.owner.to_account_info(),
            collateral_usdc,
        )?;

        cpi_reserve_for_perp(
            &ctx.accounts.trea_pools_program.to_account_info(),
            &ctx.accounts.perps_pool_auth.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            reserve_usdc,
            open_fee,
            ctx.bumps.perps_pool_auth,
        )?;

        let liq_price_e8 = compute_liq_price(
            entry_price_e8,
            net_collateral,
            size_usd,
            market.maint_margin_bps,
            is_long,
        )?;

        if is_long {
            market.oi_long_usd = market.oi_long_usd.saturating_add(size_usd);
        } else {
            market.oi_short_usd = market.oi_short_usd.saturating_add(size_usd);
        }

        let pos = &mut ctx.accounts.position;
        pos.owner = ctx.accounts.owner.key();
        pos.market = market.key();
        pos.pool = ctx.accounts.pool.key();
        pos.pos_id = pos_id;
        pos.is_long = is_long;
        pos.collateral_usdc = net_collateral;
        pos.size_usd = size_usd;
        pos.entry_price_e8 = entry_price_e8;
        pos.liq_price_e8 = liq_price_e8;
        pos.reserved_usdc = reserve_usdc;
        pos.opened_at = now;
        pos.closed = false;
        pos.bump = ctx.bumps.position;
        Ok(())
    }

    pub fn fill_limit_intent(
        ctx: Context<FillLimitIntent>,
        pos_id: u64,
        is_long: bool,
        collateral_usdc: u64,
        leverage: u8,
        limit_price_e8: i64,
        expiry_ts: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now <= expiry_ts, TreaPerpsError::LimitIntentExpired);
        let market = &mut ctx.accounts.market;
        require!(market.active, TreaPerpsError::MarketInactive);
        require!(
            collateral_usdc > 0 && leverage >= 1 && leverage <= market.max_leverage,
            TreaPerpsError::InvalidPositionParams
        );
        verify_trea_pool_and_vault(
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &market.collateral_mint,
        )?;
        verify_spl_token_account(
            &ctx.accounts.trader_usdc.to_account_info(),
            &market.collateral_mint,
            Some(&ctx.accounts.trader.key()),
        )?;

        let msg_hash = compute_limit_intent_hash(
            &ctx.accounts.trader.key(),
            &market.key(),
            pos_id,
            is_long,
            collateral_usdc,
            leverage,
            limit_price_e8,
            expiry_ts,
        );
        verify_ed25519_intent(&ctx.accounts.instructions_sysvar, &ctx.accounts.trader.key(), &msg_hash)?;

        let oracle_price = read_trea_oracle_price(&ctx.accounts.price_feed, &market.cg_feed_id, now)?;
        if is_long {
            require!(oracle_price <= limit_price_e8, TreaPerpsError::LimitConditionNotMet);
        } else {
            require!(oracle_price >= limit_price_e8, TreaPerpsError::LimitConditionNotMet);
        }

        let entry_price_e8 = apply_spread(oracle_price, market.spread_bps, is_long)?;
        let size_usd = collateral_usdc
            .checked_mul(leverage as u64)
            .ok_or(TreaPerpsError::MathOverflow)?;
        let max_oi = ctx.accounts.perps_config.default_max_oi_usd;
        if max_oi > 0 {
            let next_oi = if is_long {
                market.oi_long_usd.checked_add(size_usd)
            } else {
                market.oi_short_usd.checked_add(size_usd)
            }
            .ok_or(TreaPerpsError::MathOverflow)?;
            require!(next_oi <= max_oi, TreaPerpsError::MaxOpenInterestExceeded);
        }
        let open_fee = ((size_usd as u128) * (market.fee_bps as u128) / 10_000) as u64;
        require!(collateral_usdc > open_fee, TreaPerpsError::InvalidPositionParams);
        let net_collateral = collateral_usdc - open_fee;
        let reserve_usdc = collateral_usdc
            .checked_mul(MAX_PAYOUT_MULTIPLE)
            .ok_or(TreaPerpsError::MathOverflow)?;

        if ctx.accounts.trader.is_signer {
            spl_transfer(
                &ctx.accounts.token_program.to_account_info(),
                &ctx.accounts.trader_usdc.to_account_info(),
                &ctx.accounts.pool_usdc_vault.to_account_info(),
                &ctx.accounts.trader.to_account_info(),
                collateral_usdc,
            )?;
        } else {
            let mut ix_data = [0u8; 9];
            ix_data[0] = 3;
            ix_data[1..9].copy_from_slice(&collateral_usdc.to_le_bytes());
            let ix = Instruction {
                program_id: SPL_TOKEN_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(ctx.accounts.trader_usdc.key(), false),
                    AccountMeta::new(ctx.accounts.pool_usdc_vault.key(), false),
                    AccountMeta::new_readonly(ctx.accounts.perps_pool_auth.key(), true),
                ],
                data: ix_data.to_vec(),
            };
            let seeds: &[&[u8]] = &[PERPS_POOL_AUTH_SEED, &[ctx.bumps.perps_pool_auth]];
            invoke_signed(
                &ix,
                &[
                    ctx.accounts.trader_usdc.to_account_info(),
                    ctx.accounts.pool_usdc_vault.to_account_info(),
                    ctx.accounts.perps_pool_auth.to_account_info(),
                    ctx.accounts.token_program.to_account_info(),
                ],
                &[seeds],
            )?;
        }

        cpi_reserve_for_perp(
            &ctx.accounts.trea_pools_program.to_account_info(),
            &ctx.accounts.perps_pool_auth.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            reserve_usdc,
            open_fee,
            ctx.bumps.perps_pool_auth,
        )?;

        let liq_price_e8 = compute_liq_price(
            entry_price_e8,
            net_collateral,
            size_usd,
            market.maint_margin_bps,
            is_long,
        )?;

        if is_long {
            market.oi_long_usd = market.oi_long_usd.saturating_add(size_usd);
        } else {
            market.oi_short_usd = market.oi_short_usd.saturating_add(size_usd);
        }

        let pos = &mut ctx.accounts.position;
        pos.owner = ctx.accounts.trader.key();
        pos.market = market.key();
        pos.pool = ctx.accounts.pool.key();
        pos.pos_id = pos_id;
        pos.is_long = is_long;
        pos.collateral_usdc = net_collateral;
        pos.size_usd = size_usd;
        pos.entry_price_e8 = entry_price_e8;
        pos.liq_price_e8 = liq_price_e8;
        pos.reserved_usdc = reserve_usdc;
        pos.opened_at = now;
        pos.closed = false;
        pos.bump = ctx.bumps.position;
        Ok(())
    }

    pub fn close_position(ctx: Context<ClosePosition>, acceptable_price_e8: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        let pos = &mut ctx.accounts.position;
        require!(!pos.closed, TreaPerpsError::AlreadyClosed);
        verify_trea_pool_and_vault(
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &market.collateral_mint,
        )?;
        verify_spl_token_account(
            &ctx.accounts.trader_usdc.to_account_info(),
            &market.collateral_mint,
            Some(&ctx.accounts.owner.key()),
        )?;

        let oracle_price = read_trea_oracle_price(&ctx.accounts.price_feed, &market.cg_feed_id, now)?;
        let exit_price_e8 = apply_spread(oracle_price, market.spread_bps, !pos.is_long)?;
        if acceptable_price_e8 > 0 {
            if pos.is_long {
                require!(exit_price_e8 >= acceptable_price_e8, TreaPerpsError::SlippageExceeded);
            } else {
                require!(exit_price_e8 <= acceptable_price_e8, TreaPerpsError::SlippageExceeded);
            }
        }
        let (pnl, fees) = compute_pnl_and_fees(
            pos.is_long,
            pos.size_usd,
            pos.entry_price_e8,
            exit_price_e8,
            now.saturating_sub(pos.opened_at),
            market.borrow_rate_per_sec_e9,
            market.fee_bps,
        )?;

        let equity = (pos.collateral_usdc as i128) + pnl - (fees as i128);
        let max_payout = (pos.collateral_usdc as i128) + (pos.reserved_usdc as i128);
        let payout = u64::try_from(equity.clamp(0, max_payout))
            .map_err(|_| error!(TreaPerpsError::MathOverflow))?;

        cpi_settle_perp_pnl(
            &ctx.accounts.trea_pools_program.to_account_info(),
            &ctx.accounts.perps_pool_auth.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.vault_signer.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &ctx.accounts.trader_usdc.to_account_info(),
            &ctx.accounts.trader_usdc.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            pos.reserved_usdc,
            pos.collateral_usdc,
            payout,
            0,
            ctx.bumps.perps_pool_auth,
        )?;

        if pos.is_long {
            market.oi_long_usd = market.oi_long_usd.saturating_sub(pos.size_usd);
        } else {
            market.oi_short_usd = market.oi_short_usd.saturating_sub(pos.size_usd);
        }
        pos.closed = true;
        Ok(())
    }

    pub fn liquidate_position(ctx: Context<LiquidatePosition>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        let pos = &mut ctx.accounts.position;
        require!(!pos.closed, TreaPerpsError::AlreadyClosed);
        verify_trea_pool_and_vault(
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &market.collateral_mint,
        )?;
        verify_spl_token_account(
            &ctx.accounts.trader_usdc.to_account_info(),
            &market.collateral_mint,
            None,
        )?;
        verify_spl_token_account(
            &ctx.accounts.liquidator_usdc.to_account_info(),
            &market.collateral_mint,
            None,
        )?;

        let oracle_price = read_trea_oracle_price(&ctx.accounts.price_feed, &market.cg_feed_id, now)?;
        let (pnl, fees) = compute_pnl_and_fees(
            pos.is_long,
            pos.size_usd,
            pos.entry_price_e8,
            oracle_price,
            now.saturating_sub(pos.opened_at),
            market.borrow_rate_per_sec_e9,
            market.fee_bps,
        )?;

        let equity = (pos.collateral_usdc as i128) + pnl - (fees as i128);
        let maint_margin = ((pos.size_usd as i128) * (market.maint_margin_bps as i128)) / 10_000;
        require!(equity <= maint_margin, TreaPerpsError::NotLiquidatable);

        let rem = u64::try_from(equity.max(0)).map_err(|_| error!(TreaPerpsError::MathOverflow))?;
        let reward = ((rem as u128) * (LIQUIDATOR_REWARD_BPS as u128) / 10_000) as u64;

        cpi_settle_perp_pnl(
            &ctx.accounts.trea_pools_program.to_account_info(),
            &ctx.accounts.perps_pool_auth.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.vault_signer.to_account_info(),
            &ctx.accounts.pool_usdc_vault.to_account_info(),
            &ctx.accounts.trader_usdc.to_account_info(),
            &ctx.accounts.liquidator_usdc.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            pos.reserved_usdc,
            pos.collateral_usdc,
            0,
            reward,
            ctx.bumps.perps_pool_auth,
        )?;

        if pos.is_long {
            market.oi_long_usd = market.oi_long_usd.saturating_sub(pos.size_usd);
        } else {
            market.oi_short_usd = market.oi_short_usd.saturating_sub(pos.size_usd);
        }
        pos.closed = true;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitPerpsConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init_if_needed,
        payer = admin,
        space = PerpsConfig::LEN,
        seeds = [PERPS_CONFIG_SEED],
        bump
    )]
    pub perps_config: Account<'info, PerpsConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PerpsAdminAction<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        has_one = admin @ TreaPerpsError::UnauthorizedAdmin,
        seeds = [PERPS_CONFIG_SEED],
        bump = perps_config.bump
    )]
    pub perps_config: Account<'info, PerpsConfig>,
}

#[derive(Accounts)]
pub struct AcceptPerpsAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(
        mut,
        seeds = [PERPS_CONFIG_SEED],
        bump = perps_config.bump
    )]
    pub perps_config: Account<'info, PerpsConfig>,
}

#[derive(Accounts)]
#[instruction(cg_feed_id: [u8; 32])]
pub struct CreatePerpMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        has_one = admin @ TreaPerpsError::UnauthorizedAdmin,
        seeds = [PERPS_CONFIG_SEED],
        bump = perps_config.bump
    )]
    pub perps_config: Account<'info, PerpsConfig>,
    #[account(
        init,
        payer = admin,
        space = PerpMarket::LEN,
        seeds = [PERP_MARKET_SEED, &cg_feed_id],
        bump
    )]
    pub market: Account<'info, PerpMarket>,
    /// CHECK: Collateral mint validated against perps_config.approved_collateral_mint.
    pub collateral_mint: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(pos_id: u64)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [PERPS_CONFIG_SEED], bump = perps_config.bump)]
    pub perps_config: Account<'info, PerpsConfig>,
    #[account(mut)]
    pub market: Account<'info, PerpMarket>,
    #[account(
        init,
        payer = owner,
        space = PerpPosition::LEN,
        seeds = [PERP_POS_SEED, owner.key().as_ref(), market.key().as_ref(), &pos_id.to_le_bytes()],
        bump
    )]
    pub position: Account<'info, PerpPosition>,
    /// CHECK: TreaOracle PriceFeed PDA.
    pub price_feed: UncheckedAccount<'info>,
    /// CHECK: TreaPool PDA in trea_pools.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: Pool USDC vault SPL token account.
    #[account(mut)]
    pub pool_usdc_vault: UncheckedAccount<'info>,
    /// CHECK: Trader SPL token account.
    #[account(mut)]
    pub trader_usdc: UncheckedAccount<'info>,
    /// CHECK: CPI signer PDA for trea_pools.
    #[account(seeds = [PERPS_POOL_AUTH_SEED], bump)]
    pub perps_pool_auth: UncheckedAccount<'info>,
    /// CHECK: trea_pools program.
    #[account(address = TREA_POOLS_PROGRAM_ID)]
    pub trea_pools_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(pos_id: u64)]
pub struct FillLimitIntent<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    /// CHECK: Trader owning the limit order & SPL account; verified via Ed25519 intent signature.
    pub trader: UncheckedAccount<'info>,
    #[account(seeds = [PERPS_CONFIG_SEED], bump = perps_config.bump)]
    pub perps_config: Account<'info, PerpsConfig>,
    #[account(mut)]
    pub market: Account<'info, PerpMarket>,
    #[account(
        init,
        payer = relayer,
        space = PerpPosition::LEN,
        seeds = [PERP_POS_SEED, trader.key().as_ref(), market.key().as_ref(), &pos_id.to_le_bytes()],
        bump
    )]
    pub position: Account<'info, PerpPosition>,
    /// CHECK: TreaOracle PriceFeed PDA.
    pub price_feed: UncheckedAccount<'info>,
    /// CHECK: TreaPool PDA in trea_pools.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: Pool USDC vault SPL token account.
    #[account(mut)]
    pub pool_usdc_vault: UncheckedAccount<'info>,
    /// CHECK: Trader SPL token account.
    #[account(mut)]
    pub trader_usdc: UncheckedAccount<'info>,
    /// CHECK: CPI signer PDA.
    #[account(seeds = [PERPS_POOL_AUTH_SEED], bump)]
    pub perps_pool_auth: UncheckedAccount<'info>,
    /// CHECK: trea_pools program.
    #[account(address = TREA_POOLS_PROGRAM_ID)]
    pub trea_pools_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: Sysvar Instructions.
    #[account(address = sysvar_instructions::ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    pub owner: Signer<'info>,
    #[account(mut)]
    pub market: Account<'info, PerpMarket>,
    #[account(
        mut,
        has_one = owner,
        has_one = market,
        has_one = pool,
        seeds = [PERP_POS_SEED, owner.key().as_ref(), market.key().as_ref(), &position.pos_id.to_le_bytes()],
        bump = position.bump
    )]
    pub position: Account<'info, PerpPosition>,
    /// CHECK: TreaOracle PriceFeed PDA.
    pub price_feed: UncheckedAccount<'info>,
    /// CHECK: TreaPool PDA.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: Pool vault_signer PDA.
    pub vault_signer: UncheckedAccount<'info>,
    /// CHECK: Pool USDC vault.
    #[account(mut)]
    pub pool_usdc_vault: UncheckedAccount<'info>,
    /// CHECK: Trader SPL token account.
    #[account(mut)]
    pub trader_usdc: UncheckedAccount<'info>,
    /// CHECK: CPI signer PDA.
    #[account(seeds = [PERPS_POOL_AUTH_SEED], bump)]
    pub perps_pool_auth: UncheckedAccount<'info>,
    /// CHECK: trea_pools program.
    #[account(address = TREA_POOLS_PROGRAM_ID)]
    pub trea_pools_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct LiquidatePosition<'info> {
    pub liquidator: Signer<'info>,
    #[account(mut)]
    pub market: Account<'info, PerpMarket>,
    #[account(
        mut,
        has_one = market,
        has_one = pool,
        seeds = [PERP_POS_SEED, position.owner.as_ref(), market.key().as_ref(), &position.pos_id.to_le_bytes()],
        bump = position.bump
    )]
    pub position: Account<'info, PerpPosition>,
    /// CHECK: TreaOracle PriceFeed PDA.
    pub price_feed: UncheckedAccount<'info>,
    /// CHECK: TreaPool PDA.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: Pool vault_signer PDA.
    pub vault_signer: UncheckedAccount<'info>,
    /// CHECK: Pool USDC vault.
    #[account(mut)]
    pub pool_usdc_vault: UncheckedAccount<'info>,
    /// CHECK: Trader SPL token account.
    #[account(mut)]
    pub trader_usdc: UncheckedAccount<'info>,
    /// CHECK: Liquidator SPL token account.
    #[account(mut)]
    pub liquidator_usdc: UncheckedAccount<'info>,
    /// CHECK: CPI signer PDA.
    #[account(seeds = [PERPS_POOL_AUTH_SEED], bump)]
    pub perps_pool_auth: UncheckedAccount<'info>,
    /// CHECK: trea_pools program.
    #[account(address = TREA_POOLS_PROGRAM_ID)]
    pub trea_pools_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_long_and_short_pnl_math() {
        // $1,000 size Long at $100, exit at $110 (+10%) -> +$100 profit minus 10 bps fee ($1)
        let (pnl_long, fees) = compute_pnl_and_fees(true, 1_000_000_000, 100_0000_0000, 110_0000_0000, 0, 0, 10).unwrap();
        assert_eq!(pnl_long, 100_000_000);
        assert_eq!(fees, 1_000_000);

        // $1,000 size Short at $100, exit at $90 (-10%) -> +$100 profit
        let (pnl_short, _) = compute_pnl_and_fees(false, 1_000_000_000, 100_0000_0000, 90_0000_0000, 0, 0, 10).unwrap();
        assert_eq!(pnl_short, 100_000_000);
    }

    #[test]
    fn test_liq_price_long_and_short() {
        // 10x Long: $100 collateral, $1,000 size, 1% maint margin ($10) -> max loss $90 -> liq at $91
        let liq_long = compute_liq_price(100_0000_0000, 100_000_000, 1_000_000_000, 100, true).unwrap();
        assert_eq!(liq_long, 91_0000_0000);

        // 10x Short: liq at $109
        let liq_short = compute_liq_price(100_0000_0000, 100_000_000, 1_000_000_000, 100, false).unwrap();
        assert_eq!(liq_short, 109_0000_0000);
    }
}

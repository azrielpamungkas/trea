use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::{invoke, invoke_signed};
use anchor_lang::solana_program::pubkey;

declare_id!("Dusb4dQBTLYx1X2KTv4FTvTodUwE1X9WgqgmZ4Gsm5Es");

pub const TREA_POOL_SEED: &[u8] = b"trea_pool";
pub const POOLS_REGISTRY_SEED: &[u8] = b"pools_registry";
pub const POOL_DEPOSITOR_SEED: &[u8] = b"pool_depositor";
pub const VAULT_SIGNER_SEED: &[u8] = b"vault_signer";
pub const PERPS_POOL_AUTH_SEED: &[u8] = b"perps_pool_auth";
pub const POOL_MARKET_ALLOC_SEED: &[u8] = b"pool_alloc";
pub const TUSDC_FAUCET_SEED: &[u8] = b"tusdc_faucet";
pub const MAX_FAUCET_MINT_RAW: u64 = 100_000_000_000; // 100,000 tUSDC max per tx

pub const TREA_PERPS_PROGRAM_ID: Pubkey = pubkey!("8pwJL9UHpUfa1cyULUYqdHodkjnhR69bTVrkp5h7LHRW");
pub const PM_AMM_PROGRAM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const SPL_TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

const DEPOSIT_LIQUIDITY_DISC: [u8; 8] = [245, 99, 59, 25, 151, 71, 233, 249];
const WITHDRAW_LIQUIDITY_DISC: [u8; 8] = [149, 158, 33, 185, 47, 243, 253, 31];
const REDEEM_PAIR_DISC: [u8; 8] = [157, 102, 125, 192, 31, 48, 165, 114];
const CLAIM_WINNINGS_DISC: [u8; 8] = [161, 215, 24, 59, 14, 236, 242, 221];

pub const VIRTUAL_SHARES_OFFSET: u128 = 1_000;
pub const VIRTUAL_ASSETS_OFFSET: u128 = 1_000;
pub const MAX_OPERATOR_FEE_BPS: u16 = 2_000;
pub const WITHDRAW_COOLDOWN_SECS: i64 = 10;

pub const POOL_KIND_PERP_BACKSTOP: u8 = 0;
pub const POOL_KIND_OUTCOME_LP: u8 = 1;
pub const POOL_KIND_USER_STRATEGY: u8 = 2;

#[error_code]
pub enum TreaPoolsError {
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Operator fee exceeds 2000 bps (20%)")]
    InvalidOperatorFee,
    #[msg("Invalid pool kind")]
    InvalidPoolKind,
    #[msg("Pool is paused")]
    PoolPaused,
    #[msg("Withdrawal cooldown active")]
    CooldownActive,
    #[msg("Insufficient shares")]
    InsufficientShares,
    #[msg("Insufficient available (unreserved) pool liquidity")]
    InsufficientAvailableLiquidity,
    #[msg("Unauthorized caller")]
    Unauthorized,
    #[msg("Invalid SPL token account")]
    InvalidTokenAccount,
    #[msg("Pool ID must equal next sequential registry ID")]
    InvalidPoolId,
}

#[account]
pub struct PoolsRegistry {
    pub next_pool_id: u64,
    pub bump: u8,
}

impl PoolsRegistry {
    pub const LEN: usize = 8 + 8 + 1;
}

#[account]
pub struct TreaPool {
    pub pool_id: u64,
    pub pool_kind: u8,
    pub operator: Pubkey,
    pub collateral_mint: Pubkey,
    pub usdc_vault: Pubkey,
    pub total_usdc: u64,
    pub reserved_usdc: u64,
    pub total_shares: u128,
    pub operator_fee_bps: u16,
    pub accrued_operator_fees: u64,
    pub realized_pnl: i64,
    pub paused: bool,
    pub created_at: i64,
    pub bump: u8,
    pub signer_bump: u8,
}

impl TreaPool {
    pub const LEN: usize = 8 + 8 + 1 + 32 + 32 + 32 + 8 + 8 + 16 + 2 + 8 + 8 + 1 + 8 + 1 + 1;
}

#[account]
pub struct PoolDepositor {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub shares: u128,
    pub deposited_usdc: u64,
    pub last_deposit_ts: i64,
    pub bump: u8,
}

impl PoolDepositor {
    pub const LEN: usize = 8 + 32 + 32 + 16 + 8 + 8 + 1;
}

#[account]
pub struct PoolMarketAllocation {
    pub pool: Pubkey,
    pub market: Pubkey,
    pub allocated_usdc: u64,
    pub bump: u8,
}

impl PoolMarketAllocation {
    pub const LEN: usize = 8 + 32 + 32 + 8 + 1;
}

pub fn compute_deposit_shares(amount: u64, total_assets: u64, total_shares: u128) -> Result<u128> {
    require!(amount > 0, TreaPoolsError::InvalidAmount);
    let num = (amount as u128)
        .checked_mul(
            total_shares
                .checked_add(VIRTUAL_SHARES_OFFSET)
                .ok_or(TreaPoolsError::MathOverflow)?,
        )
        .ok_or(TreaPoolsError::MathOverflow)?;
    let den = (total_assets as u128)
        .checked_add(VIRTUAL_ASSETS_OFFSET)
        .ok_or(TreaPoolsError::MathOverflow)?;
    num.checked_div(den).ok_or_else(|| error!(TreaPoolsError::MathOverflow))
}

pub fn compute_withdraw_amount(shares: u128, total_assets: u64, total_shares: u128) -> Result<u64> {
    require!(shares > 0, TreaPoolsError::InvalidAmount);
    let num = shares
        .checked_mul(
            (total_assets as u128)
                .checked_add(VIRTUAL_ASSETS_OFFSET)
                .ok_or(TreaPoolsError::MathOverflow)?,
        )
        .ok_or(TreaPoolsError::MathOverflow)?;
    let den = total_shares
        .checked_add(VIRTUAL_SHARES_OFFSET)
        .ok_or(TreaPoolsError::MathOverflow)?;
    let out = num.checked_div(den).ok_or(TreaPoolsError::MathOverflow)?;
    u64::try_from(out).map_err(|_| error!(TreaPoolsError::MathOverflow))
}

fn spl_transfer<'info>(
    token_program: &AccountInfo<'info>,
    source: &AccountInfo<'info>,
    destination: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
    signer_seeds: Option<&[&[&[u8]]]>,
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
    match signer_seeds {
        Some(seeds) => invoke_signed(
            &ix,
            &[source.clone(), destination.clone(), authority.clone(), token_program.clone()],
            seeds,
        ),
        None => invoke(
            &ix,
            &[source.clone(), destination.clone(), authority.clone(), token_program.clone()],
        ),
    }
    .map_err(Into::into)
}

fn verify_token_account(acc: &AccountInfo, expected_mint: &Pubkey, expected_owner: &Pubkey) -> Result<()> {
    require!(acc.owner == &SPL_TOKEN_PROGRAM_ID, TreaPoolsError::InvalidTokenAccount);
    let data = acc.try_borrow_data()?;
    require!(data.len() >= 64, TreaPoolsError::InvalidTokenAccount);
    let mint = Pubkey::try_from(&data[0..32]).map_err(|_| TreaPoolsError::InvalidTokenAccount)?;
    let owner = Pubkey::try_from(&data[32..64]).map_err(|_| TreaPoolsError::InvalidTokenAccount)?;
    require!(&mint == expected_mint && &owner == expected_owner, TreaPoolsError::InvalidTokenAccount);
    Ok(())
}

fn read_token_balance(acc: &AccountInfo, expected_mint: &Pubkey, expected_owner: &Pubkey) -> Result<u64> {
    verify_token_account(acc, expected_mint, expected_owner)?;
    let data = acc.try_borrow_data()?;
    require!(data.len() >= 72, TreaPoolsError::InvalidTokenAccount);
    let amt = u64::from_le_bytes(data[64..72].try_into().map_err(|_| TreaPoolsError::InvalidTokenAccount)?);
    Ok(amt)
}

fn verify_perps_cpi_auth(perps_auth: &Signer) -> Result<()> {
    let (expected, _) = Pubkey::find_program_address(&[PERPS_POOL_AUTH_SEED], &TREA_PERPS_PROGRAM_ID);
    require_keys_eq!(perps_auth.key(), expected, TreaPoolsError::Unauthorized);
    Ok(())
}

#[program]
pub mod trea_pools {
    use super::*;

    pub fn init_pools_registry(ctx: Context<InitPoolsRegistry>, next_pool_id: u64) -> Result<()> {
        let reg = &mut ctx.accounts.registry;
        if reg.next_pool_id == 0 {
            reg.next_pool_id = next_pool_id;
            reg.bump = ctx.bumps.registry;
        }
        Ok(())
    }

    pub fn create_pool(
        ctx: Context<CreatePool>,
        pool_id: u64,
        pool_kind: u8,
        operator_fee_bps: u16,
    ) -> Result<()> {
        let reg = &mut ctx.accounts.registry;
        require!(pool_id == reg.next_pool_id, TreaPoolsError::InvalidPoolId);
        reg.next_pool_id = reg.next_pool_id.checked_add(1).ok_or(TreaPoolsError::MathOverflow)?;
        reg.bump = ctx.bumps.registry;
        require!(pool_kind <= POOL_KIND_USER_STRATEGY, TreaPoolsError::InvalidPoolKind);
        require!(operator_fee_bps <= MAX_OPERATOR_FEE_BPS, TreaPoolsError::InvalidOperatorFee);
        verify_token_account(
            &ctx.accounts.usdc_vault.to_account_info(),
            &ctx.accounts.collateral_mint.key(),
            &ctx.accounts.vault_signer.key(),
        )?;

        let pool = &mut ctx.accounts.pool;
        pool.pool_id = pool_id;
        pool.pool_kind = pool_kind;
        pool.operator = ctx.accounts.operator.key();
        pool.collateral_mint = ctx.accounts.collateral_mint.key();
        pool.usdc_vault = ctx.accounts.usdc_vault.key();
        pool.total_usdc = 0;
        pool.reserved_usdc = 0;
        pool.total_shares = 0;
        pool.operator_fee_bps = operator_fee_bps;
        pool.accrued_operator_fees = 0;
        pool.realized_pnl = 0;
        pool.paused = false;
        pool.created_at = Clock::get()?.unix_timestamp;
        pool.bump = ctx.bumps.pool;
        pool.signer_bump = ctx.bumps.vault_signer;
        Ok(())
    }

    pub fn deposit_pool(ctx: Context<DepositPool>, amount_usdc: u64) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        require!(!pool.paused, TreaPoolsError::PoolPaused);
        verify_token_account(
            &ctx.accounts.user_usdc.to_account_info(),
            &pool.collateral_mint,
            &ctx.accounts.owner.key(),
        )?;
        verify_token_account(
            &ctx.accounts.usdc_vault.to_account_info(),
            &pool.collateral_mint,
            &ctx.accounts.vault_signer.key(),
        )?;

        let lp_assets = pool.total_usdc.saturating_sub(pool.accrued_operator_fees);
        let shares = compute_deposit_shares(amount_usdc, lp_assets, pool.total_shares)?;
        require!(shares > 0, TreaPoolsError::InvalidAmount);

        spl_transfer(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.user_usdc.to_account_info(),
            &ctx.accounts.usdc_vault.to_account_info(),
            &ctx.accounts.owner.to_account_info(),
            amount_usdc,
            None,
        )?;

        pool.total_usdc = pool
            .total_usdc
            .checked_add(amount_usdc)
            .ok_or(TreaPoolsError::MathOverflow)?;
        pool.total_shares = pool
            .total_shares
            .checked_add(shares)
            .ok_or(TreaPoolsError::MathOverflow)?;

        let dep = &mut ctx.accounts.depositor;
        dep.pool = pool.key();
        dep.owner = ctx.accounts.owner.key();
        dep.shares = dep.shares.checked_add(shares).ok_or(TreaPoolsError::MathOverflow)?;
        dep.deposited_usdc = dep
            .deposited_usdc
            .checked_add(amount_usdc)
            .ok_or(TreaPoolsError::MathOverflow)?;
        dep.last_deposit_ts = Clock::get()?.unix_timestamp;
        dep.bump = ctx.bumps.depositor;
        Ok(())
    }

    pub fn withdraw_pool(ctx: Context<WithdrawPool>, shares: u128) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        let dep = &mut ctx.accounts.depositor;
        let now = Clock::get()?.unix_timestamp;
        require!(now - dep.last_deposit_ts >= WITHDRAW_COOLDOWN_SECS, TreaPoolsError::CooldownActive);
        require!(shares > 0 && shares <= dep.shares, TreaPoolsError::InsufficientShares);

        verify_token_account(
            &ctx.accounts.user_usdc.to_account_info(),
            &pool.collateral_mint,
            &ctx.accounts.owner.key(),
        )?;

        let lp_assets = pool.total_usdc.saturating_sub(pool.accrued_operator_fees);
        let amount_out = compute_withdraw_amount(shares, lp_assets, pool.total_shares)?;
        let available = lp_assets.saturating_sub(pool.reserved_usdc);
        require!(amount_out <= available, TreaPoolsError::InsufficientAvailableLiquidity);

        let pool_key = pool.key();
        let signer_seeds: &[&[u8]] = &[VAULT_SIGNER_SEED, pool_key.as_ref(), &[pool.signer_bump]];
        spl_transfer(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.usdc_vault.to_account_info(),
            &ctx.accounts.user_usdc.to_account_info(),
            &ctx.accounts.vault_signer.to_account_info(),
            amount_out,
            Some(&[signer_seeds]),
        )?;

        pool.total_usdc = pool
            .total_usdc
            .checked_sub(amount_out)
            .ok_or(TreaPoolsError::MathOverflow)?;
        pool.total_shares = pool
            .total_shares
            .checked_sub(shares)
            .ok_or(TreaPoolsError::MathOverflow)?;
        dep.shares = dep.shares.checked_sub(shares).ok_or(TreaPoolsError::MathOverflow)?;
        dep.deposited_usdc = dep.deposited_usdc.saturating_sub(amount_out);
        Ok(())
    }

    pub fn reserve_for_perp(ctx: Context<ReserveForPerp>, reserve_amount: u64, open_fee_usdc: u64) -> Result<()> {
        verify_perps_cpi_auth(&ctx.accounts.perps_auth)?;
        let pool = &mut ctx.accounts.pool;
        require!(!pool.paused, TreaPoolsError::PoolPaused);

        pool.total_usdc = pool
            .total_usdc
            .checked_add(open_fee_usdc)
            .ok_or(TreaPoolsError::MathOverflow)?;
        let next_reserved = pool
            .reserved_usdc
            .checked_add(reserve_amount)
            .ok_or(TreaPoolsError::MathOverflow)?;
        require!(next_reserved <= pool.total_usdc, TreaPoolsError::InsufficientAvailableLiquidity);
        pool.reserved_usdc = next_reserved;
        Ok(())
    }

    pub fn settle_perp_pnl(
        ctx: Context<SettlePerpPnl>,
        reserved_to_release: u64,
        collateral_usdc: u64,
        payout_to_trader: u64,
        liquidator_reward: u64,
    ) -> Result<()> {
        verify_perps_cpi_auth(&ctx.accounts.perps_auth)?;
        let pool = &mut ctx.accounts.pool;
        pool.reserved_usdc = pool.reserved_usdc.saturating_sub(reserved_to_release);

        // Collateral was deposited into usdc_vault on open_position; add it to pool accounting before paying out.
        let gross = pool
            .total_usdc
            .checked_add(collateral_usdc)
            .ok_or(TreaPoolsError::MathOverflow)?;
        let total_out = payout_to_trader
            .checked_add(liquidator_reward)
            .ok_or(TreaPoolsError::MathOverflow)?;
        require!(total_out <= gross, TreaPoolsError::InsufficientAvailableLiquidity);

        let pool_key = pool.key();
        let signer_seeds: &[&[u8]] = &[VAULT_SIGNER_SEED, pool_key.as_ref(), &[pool.signer_bump]];

        if payout_to_trader > 0 {
            spl_transfer(
                &ctx.accounts.token_program.to_account_info(),
                &ctx.accounts.usdc_vault.to_account_info(),
                &ctx.accounts.trader_usdc.to_account_info(),
                &ctx.accounts.vault_signer.to_account_info(),
                payout_to_trader,
                Some(&[signer_seeds]),
            )?;
        }
        if liquidator_reward > 0 {
            spl_transfer(
                &ctx.accounts.token_program.to_account_info(),
                &ctx.accounts.usdc_vault.to_account_info(),
                &ctx.accounts.liquidator_usdc.to_account_info(),
                &ctx.accounts.vault_signer.to_account_info(),
                liquidator_reward,
                Some(&[signer_seeds]),
            )?;
        }

        let net_pool_delta = (collateral_usdc as i64)
            .checked_sub(total_out as i64)
            .ok_or(TreaPoolsError::MathOverflow)?;
        pool.realized_pnl = pool.realized_pnl.saturating_add(net_pool_delta);
        pool.total_usdc = gross
            .checked_sub(total_out)
            .ok_or(TreaPoolsError::MathOverflow)?;

        if net_pool_delta > 0 && pool.operator_fee_bps > 0 {
            let fee = ((net_pool_delta as u128) * (pool.operator_fee_bps as u128) / 10_000) as u64;
            pool.accrued_operator_fees = pool.accrued_operator_fees.saturating_add(fee);
        }
        Ok(())
    }

    pub fn claim_operator_fees(ctx: Context<ClaimOperatorFees>) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        let fee = pool.accrued_operator_fees;
        require!(fee > 0, TreaPoolsError::InvalidAmount);
        let available = pool.total_usdc.saturating_sub(pool.reserved_usdc);
        require!(fee <= available, TreaPoolsError::InsufficientAvailableLiquidity);

        let pool_key = pool.key();
        let signer_seeds: &[&[u8]] = &[VAULT_SIGNER_SEED, pool_key.as_ref(), &[pool.signer_bump]];
        spl_transfer(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.usdc_vault.to_account_info(),
            &ctx.accounts.operator_usdc.to_account_info(),
            &ctx.accounts.vault_signer.to_account_info(),
            fee,
            Some(&[signer_seeds]),
        )?;
        pool.accrued_operator_fees = 0;
        pool.total_usdc = pool.total_usdc.saturating_sub(fee);
        Ok(())
    }

    pub fn mint_test_usdc(ctx: Context<MintTestUsdc>, amount_raw: u64) -> Result<()> {
        require!(amount_raw > 0 && amount_raw <= MAX_FAUCET_MINT_RAW, TreaPoolsError::InvalidAmount);
        let mut data = [0u8; 9];
        data[0] = 7; // SPL Token MintTo instruction
        data[1..9].copy_from_slice(&amount_raw.to_le_bytes());
        let ix = Instruction {
            program_id: SPL_TOKEN_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.tusdc_mint.key(), false),
                AccountMeta::new(ctx.accounts.destination.key(), false),
                AccountMeta::new_readonly(ctx.accounts.faucet_authority.key(), true),
            ],
            data: data.to_vec(),
        };
        let seeds: &[&[u8]] = &[TUSDC_FAUCET_SEED, &[ctx.bumps.faucet_authority]];
        invoke_signed(
            &ix,
            &[
                ctx.accounts.tusdc_mint.to_account_info(),
                ctx.accounts.destination.to_account_info(),
                ctx.accounts.faucet_authority.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
            ],
            &[seeds],
        )?;
        Ok(())
    }

    pub fn allocate_to_pm_amm(ctx: Context<AllocateToPmAmm>, amount_usdc: u64) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        require!(!pool.paused, TreaPoolsError::PoolPaused);
        require!(
            pool.pool_kind == POOL_KIND_OUTCOME_LP || pool.pool_kind == POOL_KIND_USER_STRATEGY,
            TreaPoolsError::InvalidPoolKind
        );
        require!(amount_usdc > 0, TreaPoolsError::InvalidAmount);
        let available = pool.total_usdc.saturating_sub(pool.reserved_usdc);
        require!(amount_usdc <= available, TreaPoolsError::InsufficientAvailableLiquidity);

        let pool_key = pool.key();
        let signer_seeds: &[&[u8]] = &[VAULT_SIGNER_SEED, pool_key.as_ref(), &[pool.signer_bump]];

        let mut data = Vec::with_capacity(16);
        data.extend_from_slice(&DEPOSIT_LIQUIDITY_DISC);
        data.extend_from_slice(&amount_usdc.to_le_bytes());
        let ix = Instruction {
            program_id: PM_AMM_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.vault_signer.key(), true),
                AccountMeta::new(ctx.accounts.market.key(), false),
                AccountMeta::new_readonly(ctx.accounts.collateral_mint.key(), false),
                AccountMeta::new(ctx.accounts.market_vault.key(), false),
                AccountMeta::new(ctx.accounts.usdc_vault.key(), false),
                AccountMeta::new(ctx.accounts.lp_position.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
                AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
            ],
            data,
        };
        invoke_signed(
            &ix,
            &[
                ctx.accounts.vault_signer.to_account_info(),
                ctx.accounts.market.to_account_info(),
                ctx.accounts.collateral_mint.to_account_info(),
                ctx.accounts.market_vault.to_account_info(),
                ctx.accounts.usdc_vault.to_account_info(),
                ctx.accounts.lp_position.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
                ctx.accounts.pm_amm_program.to_account_info(),
            ],
            &[signer_seeds],
        )?;

        pool.reserved_usdc = pool
            .reserved_usdc
            .checked_add(amount_usdc)
            .ok_or(TreaPoolsError::MathOverflow)?;
        let alloc = &mut ctx.accounts.allocation;
        alloc.pool = pool_key;
        alloc.market = ctx.accounts.market.key();
        alloc.allocated_usdc = alloc
            .allocated_usdc
            .checked_add(amount_usdc)
            .ok_or(TreaPoolsError::MathOverflow)?;
        alloc.bump = ctx.bumps.allocation;
        Ok(())
    }

    pub fn deallocate_from_pm_amm(
        ctx: Context<DeallocateFromPmAmm>,
        shares_to_burn: u128,
        _is_resolved: bool,
    ) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        let alloc = &mut ctx.accounts.allocation;
        require!(shares_to_burn > 0, TreaPoolsError::InvalidAmount);

        require!(ctx.accounts.market.owner == &PM_AMM_PROGRAM_ID, TreaPoolsError::Unauthorized);
        let (is_resolved, winning_side) = {
            let m_data = ctx.accounts.market.try_borrow_data()?;
            require!(m_data.len() >= 314, TreaPoolsError::InvalidAmount);
            (m_data[312] != 0, m_data[313])
        };

        require!(ctx.accounts.lp_position.owner == &PM_AMM_PROGRAM_ID, TreaPoolsError::Unauthorized);
        let total_lp_shares = {
            let lp_data = ctx.accounts.lp_position.try_borrow_data()?;
            require!(lp_data.len() >= 88, TreaPoolsError::InsufficientShares);
            u128::from_le_bytes(lp_data[72..88].try_into().unwrap())
        };
        require!(total_lp_shares > 0 && shares_to_burn <= total_lp_shares, TreaPoolsError::InsufficientShares);
        let principal_released = if shares_to_burn == total_lp_shares {
            alloc.allocated_usdc
        } else {
            ((alloc.allocated_usdc as u128) * shares_to_burn / total_lp_shares) as u64
        };

        let before_bal = read_token_balance(
            &ctx.accounts.usdc_vault.to_account_info(),
            &pool.collateral_mint,
            &ctx.accounts.vault_signer.key(),
        )?;

        let pool_key = pool.key();
        let signer_seeds: &[&[u8]] = &[VAULT_SIGNER_SEED, pool_key.as_ref(), &[pool.signer_bump]];

        // 1. Burn pm-AMM LP shares -> receive YES & NO tokens into vault_signer ATAs
        let mut w_data = Vec::with_capacity(24);
        w_data.extend_from_slice(&WITHDRAW_LIQUIDITY_DISC);
        w_data.extend_from_slice(&shares_to_burn.to_le_bytes());
        let w_ix = Instruction {
            program_id: PM_AMM_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.vault_signer.key(), true),
                AccountMeta::new(ctx.accounts.market.key(), false),
                AccountMeta::new_readonly(ctx.accounts.collateral_mint.key(), false),
                AccountMeta::new(ctx.accounts.yes_mint.key(), false),
                AccountMeta::new(ctx.accounts.no_mint.key(), false),
                AccountMeta::new(ctx.accounts.lp_position.key(), false),
                AccountMeta::new(ctx.accounts.vault_yes.key(), false),
                AccountMeta::new(ctx.accounts.vault_no.key(), false),
                AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
            ],
            data: w_data,
        };
        invoke_signed(
            &w_ix,
            &[
                ctx.accounts.vault_signer.to_account_info(),
                ctx.accounts.market.to_account_info(),
                ctx.accounts.collateral_mint.to_account_info(),
                ctx.accounts.yes_mint.to_account_info(),
                ctx.accounts.no_mint.to_account_info(),
                ctx.accounts.lp_position.to_account_info(),
                ctx.accounts.vault_yes.to_account_info(),
                ctx.accounts.vault_no.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
                ctx.accounts.pm_amm_program.to_account_info(),
            ],
            &[signer_seeds],
        )?;

        // 2. Redeem pairs or claim winnings back to usdc_vault
        let yes_bal = read_token_balance(
            &ctx.accounts.vault_yes.to_account_info(),
            &ctx.accounts.yes_mint.key(),
            &ctx.accounts.vault_signer.key(),
        )?;
        let no_bal = read_token_balance(
            &ctx.accounts.vault_no.to_account_info(),
            &ctx.accounts.no_mint.key(),
            &ctx.accounts.vault_signer.key(),
        )?;
        let claim_amt = if is_resolved {
            match winning_side {
                1 => yes_bal,
                2 => no_bal,
                _ => 0,
            }
        } else {
            yes_bal.min(no_bal)
        };
        if claim_amt > 0 {
            let disc = if is_resolved { CLAIM_WINNINGS_DISC } else { REDEEM_PAIR_DISC };
            let mut c_data = Vec::with_capacity(16);
            c_data.extend_from_slice(&disc);
            c_data.extend_from_slice(&claim_amt.to_le_bytes());
            let c_ix = Instruction {
                program_id: PM_AMM_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(ctx.accounts.vault_signer.key(), true),
                    AccountMeta::new_readonly(ctx.accounts.market.key(), false),
                    AccountMeta::new_readonly(ctx.accounts.collateral_mint.key(), false),
                    AccountMeta::new(ctx.accounts.yes_mint.key(), false),
                    AccountMeta::new(ctx.accounts.no_mint.key(), false),
                    AccountMeta::new(ctx.accounts.market_vault.key(), false),
                    AccountMeta::new(ctx.accounts.vault_yes.key(), false),
                    AccountMeta::new(ctx.accounts.vault_no.key(), false),
                    AccountMeta::new(ctx.accounts.usdc_vault.key(), false),
                    AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
                ],
                data: c_data,
            };
            invoke_signed(
                &c_ix,
                &[
                    ctx.accounts.vault_signer.to_account_info(),
                    ctx.accounts.market.to_account_info(),
                    ctx.accounts.collateral_mint.to_account_info(),
                    ctx.accounts.yes_mint.to_account_info(),
                    ctx.accounts.no_mint.to_account_info(),
                    ctx.accounts.market_vault.to_account_info(),
                    ctx.accounts.vault_yes.to_account_info(),
                    ctx.accounts.vault_no.to_account_info(),
                    ctx.accounts.usdc_vault.to_account_info(),
                    ctx.accounts.token_program.to_account_info(),
                    ctx.accounts.pm_amm_program.to_account_info(),
                ],
                &[signer_seeds],
            )?;
        }

        let after_bal = read_token_balance(
            &ctx.accounts.usdc_vault.to_account_info(),
            &pool.collateral_mint,
            &ctx.accounts.vault_signer.key(),
        )?;
        let returned = after_bal.saturating_sub(before_bal);
        pool.reserved_usdc = pool.reserved_usdc.saturating_sub(principal_released);
        alloc.allocated_usdc = alloc.allocated_usdc.saturating_sub(principal_released);

        let pnl = (returned as i64).saturating_sub(principal_released as i64);
        pool.realized_pnl = pool.realized_pnl.saturating_add(pnl);
        if pnl >= 0 {
            pool.total_usdc = pool.total_usdc.saturating_add(pnl as u64);
            if pnl > 0 && pool.operator_fee_bps > 0 {
                let fee = ((pnl as u128) * (pool.operator_fee_bps as u128) / 10_000) as u64;
                pool.accrued_operator_fees = pool.accrued_operator_fees.saturating_add(fee);
            }
        } else {
            pool.total_usdc = pool.total_usdc.saturating_sub((-pnl) as u64);
        }
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitPoolsRegistry<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init_if_needed,
        payer = payer,
        space = PoolsRegistry::LEN,
        seeds = [POOLS_REGISTRY_SEED],
        bump
    )]
    pub registry: Account<'info, PoolsRegistry>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(
        init_if_needed,
        payer = operator,
        space = PoolsRegistry::LEN,
        seeds = [POOLS_REGISTRY_SEED],
        bump
    )]
    pub registry: Account<'info, PoolsRegistry>,
    #[account(
        init,
        payer = operator,
        space = TreaPool::LEN,
        seeds = [TREA_POOL_SEED, &pool_id.to_le_bytes()],
        bump
    )]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA owning usdc_vault.
    #[account(seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump)]
    pub vault_signer: UncheckedAccount<'info>,
    /// CHECK: Collateral SPL mint.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: SPL token account owned by vault_signer.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DepositPool<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = usdc_vault)]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA.
    #[account(seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump = pool.signer_bump)]
    pub vault_signer: UncheckedAccount<'info>,
    #[account(
        init_if_needed,
        payer = owner,
        space = PoolDepositor::LEN,
        seeds = [POOL_DEPOSITOR_SEED, pool.key().as_ref(), owner.key().as_ref()],
        bump
    )]
    pub depositor: Account<'info, PoolDepositor>,
    /// CHECK: User SPL token account.
    #[account(mut)]
    pub user_usdc: UncheckedAccount<'info>,
    /// CHECK: Pool SPL token account.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WithdrawPool<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = usdc_vault)]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA.
    #[account(seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump = pool.signer_bump)]
    pub vault_signer: UncheckedAccount<'info>,
    #[account(
        mut,
        has_one = pool,
        has_one = owner,
        seeds = [POOL_DEPOSITOR_SEED, pool.key().as_ref(), owner.key().as_ref()],
        bump = depositor.bump
    )]
    pub depositor: Account<'info, PoolDepositor>,
    /// CHECK: User SPL token account.
    #[account(mut)]
    pub user_usdc: UncheckedAccount<'info>,
    /// CHECK: Pool SPL token account.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ReserveForPerp<'info> {
    pub perps_auth: Signer<'info>,
    #[account(mut)]
    pub pool: Account<'info, TreaPool>,
}

#[derive(Accounts)]
pub struct SettlePerpPnl<'info> {
    pub perps_auth: Signer<'info>,
    #[account(mut, has_one = usdc_vault)]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA.
    #[account(seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump = pool.signer_bump)]
    pub vault_signer: UncheckedAccount<'info>,
    /// CHECK: Pool SPL token account.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    /// CHECK: Trader SPL token account.
    #[account(mut)]
    pub trader_usdc: UncheckedAccount<'info>,
    /// CHECK: Liquidator SPL token account.
    #[account(mut)]
    pub liquidator_usdc: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ClaimOperatorFees<'info> {
    pub operator: Signer<'info>,
    #[account(mut, has_one = operator, has_one = usdc_vault)]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA.
    #[account(seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump = pool.signer_bump)]
    pub vault_signer: UncheckedAccount<'info>,
    /// CHECK: Pool SPL token account.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    /// CHECK: Operator SPL token account.
    #[account(mut)]
    pub operator_usdc: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct MintTestUsdc<'info> {
    pub payer: Signer<'info>,
    /// CHECK: tUSDC SPL mint whose mint_authority is faucet_authority PDA.
    #[account(mut)]
    pub tusdc_mint: UncheckedAccount<'info>,
    /// CHECK: Destination SPL token account for tUSDC.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
    /// CHECK: Permissionless faucet mint authority PDA.
    #[account(seeds = [TUSDC_FAUCET_SEED], bump)]
    pub faucet_authority: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct AllocateToPmAmm<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(mut, has_one = operator, has_one = usdc_vault, has_one = collateral_mint)]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA owning usdc_vault & pm-AMM LP position.
    #[account(mut, seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump = pool.signer_bump)]
    pub vault_signer: UncheckedAccount<'info>,
    #[account(
        init_if_needed,
        payer = operator,
        space = PoolMarketAllocation::LEN,
        seeds = [POOL_MARKET_ALLOC_SEED, pool.key().as_ref(), market.key().as_ref()],
        bump
    )]
    pub allocation: Account<'info, PoolMarketAllocation>,
    /// CHECK: pm_amm market account.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: Collateral mint.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: pm_amm market vault.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: Pool USDC vault.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    /// CHECK: pm_amm LP position PDA for vault_signer.
    #[account(mut)]
    pub lp_position: UncheckedAccount<'info>,
    /// CHECK: pm_amm program.
    #[account(address = PM_AMM_PROGRAM_ID)]
    pub pm_amm_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DeallocateFromPmAmm<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(mut, has_one = operator, has_one = usdc_vault, has_one = collateral_mint)]
    pub pool: Account<'info, TreaPool>,
    /// CHECK: Zero-data PDA.
    #[account(mut, seeds = [VAULT_SIGNER_SEED, pool.key().as_ref()], bump = pool.signer_bump)]
    pub vault_signer: UncheckedAccount<'info>,
    #[account(
        mut,
        has_one = pool,
        has_one = market,
        seeds = [POOL_MARKET_ALLOC_SEED, pool.key().as_ref(), market.key().as_ref()],
        bump = allocation.bump
    )]
    pub allocation: Account<'info, PoolMarketAllocation>,
    /// CHECK: pm_amm market account.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: Collateral mint.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: YES mint.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: NO mint.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: pm_amm market vault.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: Pool USDC vault.
    #[account(mut)]
    pub usdc_vault: UncheckedAccount<'info>,
    /// CHECK: pm_amm LP position PDA.
    #[account(mut)]
    pub lp_position: UncheckedAccount<'info>,
    /// CHECK: vault_signer YES ATA.
    #[account(mut)]
    pub vault_yes: UncheckedAccount<'info>,
    /// CHECK: vault_signer NO ATA.
    #[account(mut)]
    pub vault_no: UncheckedAccount<'info>,
    /// CHECK: pm_amm program.
    #[account(address = PM_AMM_PROGRAM_ID)]
    pub pm_amm_program: UncheckedAccount<'info>,
    /// CHECK: SPL Token program.
    #[account(address = SPL_TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_virtual_shares_deposit_and_withdraw() {
        let s1 = compute_deposit_shares(100_000_000, 0, 0).unwrap();
        assert_eq!(s1, 100_000_000);
        let w1 = compute_withdraw_amount(s1, 100_000_000, s1).unwrap();
        assert_eq!(w1, 100_000_000);

        // Pool gains $50 profit -> share price rises 1.5x
        let w2 = compute_withdraw_amount(s1, 150_000_000, s1).unwrap();
        assert!(w2 > 149_999_000 && w2 <= 150_000_000);
    }

    #[test]
    fn test_zero_amount_rejected() {
        assert!(compute_deposit_shares(0, 100, 100).is_err());
        assert!(compute_withdraw_amount(0, 100, 100).is_err());
    }
}

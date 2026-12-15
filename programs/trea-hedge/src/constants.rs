use anchor_lang::prelude::*;

pub const MARKET_RULE_SEED: &[u8] = b"market_rule";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const HEDGE_POLICY_SEED: &[u8] = b"hedge_policy";
pub const LP_VAULT_SEED: &[u8] = b"lp_vault";
pub const LP_SIGNER_SEED: &[u8] = b"lp_signer";
pub const VAULT_DEPOSITOR_SEED: &[u8] = b"vault_depositor";
pub const VAULT_ALLOC_SEED: &[u8] = b"vault_alloc";
pub const RECLAIM_VERIFIER_SEED: &[u8] = b"reclaim_verifier";
pub const TREA_ORACLE_PROGRAM_ID: Pubkey = pubkey!("Ay3dzGuWrKMKGU5BybtjjhzcsMeXKR7fVfejJVSwRZxL");

pub const PM_AMM_PROGRAM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const VELOCITY_PROGRAM_ID: Pubkey = pubkey!("vELoC1audYbSYVRXn1vPaV8Axoa9oU6BYmNGZZBDZ1P");
pub const SPL_TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

pub const VIRTUAL_SHARES_OFFSET: u128 = 1_000;
pub const VIRTUAL_ASSETS_OFFSET: u128 = 1_000;
pub const DEPOSIT_WITHDRAW_COOLDOWN_SECS: i64 = 60;

pub const VELOCITY_SOL_ORACLE: Pubkey = pubkey!("2k3UHX6ehRFzx5fTVvbL6FwXhMjkucjJDL9MuVKLo8TV");
pub const VELOCITY_BTC_ORACLE: Pubkey = pubkey!("J7Fp8iTKuKdCM7PnzqHXTdTo5Jr7ykAmiDyvpz58GJGZ");
pub const VELOCITY_ETH_ORACLE: Pubkey = pubkey!("6wQ5RiQ7usJ3TqYZSiuAPZHrVCeSWNrvace84khDKEmH");

pub const RULE_KIND_PYTH: u8 = 0;
pub const RULE_KIND_VELOCITY: u8 = 1;
pub const RULE_KIND_EVENT_ZKTLS: u8 = 2;
pub const RULE_KIND_TREA_ORACLE: u8 = 3;

pub const VELOCITY_PRICE_EXPONENT: i32 = -8;
pub const VELOCITY_ORACLE_MIN_LEN: usize = 24;

pub const MAX_PRICE_AGE_SECS: u64 = 300;
pub const ADMIN_DISPUTE_GRACE_SECS: i64 = 86_400; // 24h post-expiry grace before admin dispute fallback
pub const DEFAULT_MAX_CONF_BPS: u16 = 100; // 1.00%
pub const MAX_ALLOWED_CONF_BPS: u16 = 500; // 5.00% hard ceiling

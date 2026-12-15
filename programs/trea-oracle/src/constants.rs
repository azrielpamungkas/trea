use anchor_lang::prelude::*;

pub const TREA_ORACLE_CONFIG_SEED: &[u8] = b"trea_oracle_config";
pub const ORACLE_GOV_SEED: &[u8] = b"oracle_gov";
pub const PRICE_FEED_SEED: &[u8] = b"price_feed";
pub const OUTCOME_FEED_SEED: &[u8] = b"outcome_feed";

pub const SIGNER_TIMELOCK_SECS: i64 = 3_600;

pub const TREA_ORACLE_PRICE_DOMAIN: &[u8] = b"TREA_ORACLE_V1";
pub const TREA_ORACLE_OUTCOME_DOMAIN: &[u8] = b"TREA_OUTCOME_V1";

pub const SOURCE_PYTH: u8 = 0;
pub const SOURCE_COINGECKO: u8 = 1;
pub const SOURCE_ED25519: u8 = 2;
pub const SOURCE_ZKTLS: u8 = 3;

pub const TARGET_EXPONENT: i32 = -8;
pub const MAX_PRICE_AGE_SECS: u64 = 300;
pub const MAX_ALLOWED_CONF_BPS: u16 = 500;

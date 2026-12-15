use anchor_lang::prelude::*;

#[error_code]
pub enum TreaOracleError {
    #[msg("Unauthorized config admin")]
    UnauthorizedAdmin,
    #[msg("Invalid or stale price")]
    StaleOrInvalidPrice,
    #[msg("Confidence interval exceeds max_conf_bps")]
    ConfidenceTooWide,
    #[msg("Invalid max_conf_bps (must be 1..=500)")]
    InvalidMaxConfBps,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Invalid Ed25519 precompile proof")]
    InvalidEd25519Proof,
    #[msg("Invalid outcome parameters (num_outcomes >= 2 and winning_index < num_outcomes)")]
    InvalidOutcomeParams,
    #[msg("Unsupported Pyth exponent")]
    UnsupportedExponent,
    #[msg("Outcome feed already finalized")]
    OutcomeAlreadyFinalized,
    #[msg("Timelock delay has not elapsed")]
    TimelockNotElapsed,
    #[msg("No pending governance action")]
    NoPendingAction,
}

use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Vault is paused: deposits are disabled")]
    VaultPaused,
    #[msg("Deposit would exceed the vault cap")]
    CapExceeded,
    #[msg("Deposit is too small to mint a share")]
    ZeroShares,
    #[msg("Not enough shares in the position")]
    InsufficientShares,
    #[msg("Signer is not allowed to do this")]
    Unauthorized,
    #[msg("Math overflow")]
    MathOverflow,
}

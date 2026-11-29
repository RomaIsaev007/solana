use anchor_lang::prelude::*;

/// One vault per authority: PDA `["vault", authority]`.
#[account]
#[derive(InitSpace)]
pub struct VaultState {
    pub authority: Pubkey,
    pub mint: Pubkey,
    /// PDA `["vault_tokens", vault]`, owned by the vault PDA.
    pub vault_token_account: Pubkey,
    /// Tokens held by the vault (tracked on-chain, not read from the token account).
    pub total_assets: u64,
    /// Shares issued to all depositors.
    pub total_shares: u64,
    /// Max `total_assets`; 0 = no cap.
    pub deposit_cap: u64,
    pub paused: bool,
    pub bump: u8,
    pub tokens_bump: u8,
}

/// Shares of one user in one vault: PDA `["position", vault, user]`.
#[account]
#[derive(InitSpace)]
pub struct UserPosition {
    pub owner: Pubkey,
    pub vault: Pubkey,
    pub shares: u64,
    pub bump: u8,
}

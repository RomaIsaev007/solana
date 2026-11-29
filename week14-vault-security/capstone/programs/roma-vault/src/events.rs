use anchor_lang::prelude::*;

#[event]
pub struct VaultInitialized {
    pub vault: Pubkey,
    pub authority: Pubkey,
    pub mint: Pubkey,
    pub deposit_cap: u64,
}

#[event]
pub struct Deposited {
    pub vault: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub shares: u64,
    pub total_assets: u64,
    pub total_shares: u64,
}

#[event]
pub struct Withdrawn {
    pub vault: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub shares: u64,
    pub total_assets: u64,
    pub total_shares: u64,
}

#[event]
pub struct PausedChanged {
    pub vault: Pubkey,
    pub paused: bool,
}

#[event]
pub struct CapChanged {
    pub vault: Pubkey,
    pub deposit_cap: u64,
}

#[event]
pub struct AssetsSynced {
    pub vault: Pubkey,
    pub gained: u64,
    pub total_assets: u64,
    pub total_shares: u64,
}

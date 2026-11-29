//! ROMA Liquidity Vault — capstone program (weeks 8–14 merged).
//!
//! A share-based vault for a Token-2022 (or classic SPL) mint:
//! * any wallet can deposit tokens and receives vault shares;
//! * shares are redeemed for a proportional part of the vault balance;
//! * the vault authority can pause the vault and change the deposit cap.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

pub mod errors;
pub mod events;
pub mod math;
pub mod state;

use errors::VaultError;
use events::*;
use state::{UserPosition, VaultState};

declare_id!("F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2");

pub const VAULT_SEED: &[u8] = b"vault";
pub const VAULT_TOKENS_SEED: &[u8] = b"vault_tokens";
pub const POSITION_SEED: &[u8] = b"position";

#[program]
pub mod roma_vault {
    use super::*;

    /// Creates the vault PDA and its token account. `deposit_cap` = 0 means "no cap".
    pub fn initialize_vault(ctx: Context<InitializeVault>, deposit_cap: u64) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.authority = ctx.accounts.authority.key();
        vault.mint = ctx.accounts.mint.key();
        vault.vault_token_account = ctx.accounts.vault_token_account.key();
        vault.total_assets = 0;
        vault.total_shares = 0;
        vault.deposit_cap = deposit_cap;
        vault.paused = false;
        vault.bump = ctx.bumps.vault;
        vault.tokens_bump = ctx.bumps.vault_token_account;

        emit!(VaultInitialized {
            vault: vault.key(),
            authority: vault.authority,
            mint: vault.mint,
            deposit_cap,
        });
        Ok(())
    }

    /// Deposits `amount` tokens and mints shares to the caller's position.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::InvalidAmount);
        let vault = &ctx.accounts.vault;
        require!(!vault.paused, VaultError::VaultPaused);

        let new_total = vault
            .total_assets
            .checked_add(amount)
            .ok_or(VaultError::MathOverflow)?;
        if vault.deposit_cap > 0 {
            require!(new_total <= vault.deposit_cap, VaultError::CapExceeded);
        }

        let shares = math::shares_for_deposit(amount, vault.total_assets, vault.total_shares)?;
        require!(shares > 0, VaultError::ZeroShares);

        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.user_token_account.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;

        let position = &mut ctx.accounts.position;
        if position.owner == Pubkey::default() {
            position.owner = ctx.accounts.user.key();
            position.vault = ctx.accounts.vault.key();
            position.bump = ctx.bumps.position;
        }
        position.shares = position
            .shares
            .checked_add(shares)
            .ok_or(VaultError::MathOverflow)?;

        let vault = &mut ctx.accounts.vault;
        vault.total_assets = new_total;
        vault.total_shares = vault
            .total_shares
            .checked_add(shares)
            .ok_or(VaultError::MathOverflow)?;

        emit!(Deposited {
            vault: vault.key(),
            user: position.owner,
            amount,
            shares,
            total_assets: vault.total_assets,
            total_shares: vault.total_shares,
        });
        Ok(())
    }

    /// Burns `shares` from the caller's position and sends back the matching tokens.
    /// Works even while the vault is paused, so users can always exit.
    pub fn withdraw(ctx: Context<Withdraw>, shares: u64) -> Result<()> {
        require!(shares > 0, VaultError::InvalidAmount);
        require!(
            ctx.accounts.position.shares >= shares,
            VaultError::InsufficientShares
        );

        let vault = &ctx.accounts.vault;
        let amount = math::assets_for_shares(shares, vault.total_assets, vault.total_shares)?;
        require!(amount > 0, VaultError::InvalidAmount);

        let authority_key = vault.authority;
        let seeds: &[&[u8]] = &[VAULT_SEED, authority_key.as_ref(), &[vault.bump]];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault_token_account.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.user_token_account.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;

        let position = &mut ctx.accounts.position;
        position.shares = position
            .shares
            .checked_sub(shares)
            .ok_or(VaultError::MathOverflow)?;

        let vault = &mut ctx.accounts.vault;
        vault.total_assets = vault
            .total_assets
            .checked_sub(amount)
            .ok_or(VaultError::MathOverflow)?;
        vault.total_shares = vault
            .total_shares
            .checked_sub(shares)
            .ok_or(VaultError::MathOverflow)?;

        emit!(Withdrawn {
            vault: vault.key(),
            user: position.owner,
            amount,
            shares,
            total_assets: vault.total_assets,
            total_shares: vault.total_shares,
        });
        Ok(())
    }

    /// Authority only: stop or resume new deposits.
    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        ctx.accounts.vault.paused = paused;
        emit!(PausedChanged {
            vault: ctx.accounts.vault.key(),
            paused,
        });
        Ok(())
    }

    /// Authority only: book yield. Tokens sent straight to the vault token account
    /// (rewards, fees, donations) are added to `total_assets`, so every share is
    /// worth more. Can only increase `total_assets`, never decrease it.
    pub fn sync_assets(ctx: Context<SyncAssets>) -> Result<()> {
        let balance = ctx.accounts.vault_token_account.amount;
        let vault = &mut ctx.accounts.vault;
        require!(vault.total_shares > 0, VaultError::InsufficientShares);
        if balance > vault.total_assets {
            let gained = balance - vault.total_assets;
            vault.total_assets = balance;
            emit!(AssetsSynced {
                vault: vault.key(),
                gained,
                total_assets: vault.total_assets,
                total_shares: vault.total_shares,
            });
        }
        Ok(())
    }

    /// Authority only: change the deposit cap (0 = no cap).
    pub fn set_deposit_cap(ctx: Context<AdminOnly>, deposit_cap: u64) -> Result<()> {
        ctx.accounts.vault.deposit_cap = deposit_cap;
        emit!(CapChanged {
            vault: ctx.accounts.vault.key(),
            deposit_cap,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = authority,
        space = 8 + VaultState::INIT_SPACE,
        seeds = [VAULT_SEED, authority.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, VaultState>,

    #[account(
        init,
        payer = authority,
        seeds = [VAULT_TOKENS_SEED, vault.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = vault,
        token::token_program = token_program
    )]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        has_one = mint,
        has_one = vault_token_account,
        seeds = [VAULT_SEED, vault.authority.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultState>,

    #[account(mut)]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = mint,
        token::authority = user,
        token::token_program = token_program
    )]
    pub user_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = user,
        space = 8 + UserPosition::INIT_SPACE,
        seeds = [POSITION_SEED, vault.key().as_ref(), user.key().as_ref()],
        bump
    )]
    pub position: Account<'info, UserPosition>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        has_one = mint,
        has_one = vault_token_account,
        seeds = [VAULT_SEED, vault.authority.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultState>,

    #[account(mut)]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = mint,
        token::authority = user,
        token::token_program = token_program
    )]
    pub user_token_account: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        has_one = vault,
        constraint = position.owner == user.key() @ VaultError::Unauthorized,
        seeds = [POSITION_SEED, vault.key().as_ref(), user.key().as_ref()],
        bump = position.bump
    )]
    pub position: Account<'info, UserPosition>,

    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = authority @ VaultError::Unauthorized,
        seeds = [VAULT_SEED, authority.key().as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultState>,
}

#[derive(Accounts)]
pub struct SyncAssets<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = authority @ VaultError::Unauthorized,
        has_one = vault_token_account,
        seeds = [VAULT_SEED, authority.key().as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultState>,

    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,
}

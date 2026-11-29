//! Share math. Pure functions, so they are unit-tested without a validator.
//! Rounding always goes in favour of the vault (down), which blocks
//! "deposit 1, withdraw 2" style rounding attacks.

use crate::errors::VaultError;
use anchor_lang::prelude::*;

/// Shares minted for `amount` tokens. First deposit is 1:1.
pub fn shares_for_deposit(amount: u64, total_assets: u64, total_shares: u64) -> Result<u64> {
    if total_shares == 0 || total_assets == 0 {
        return Ok(amount);
    }
    let shares = (amount as u128)
        .checked_mul(total_shares as u128)
        .ok_or(VaultError::MathOverflow)?
        / (total_assets as u128);
    u64::try_from(shares).map_err(|_| error!(VaultError::MathOverflow))
}

/// Tokens returned for burning `shares`.
pub fn assets_for_shares(shares: u64, total_assets: u64, total_shares: u64) -> Result<u64> {
    require!(total_shares > 0, VaultError::InsufficientShares);
    let assets = (shares as u128)
        .checked_mul(total_assets as u128)
        .ok_or(VaultError::MathOverflow)?
        / (total_shares as u128);
    u64::try_from(assets).map_err(|_| error!(VaultError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_deposit_is_one_to_one() {
        assert_eq!(shares_for_deposit(1_000, 0, 0).unwrap(), 1_000);
    }

    #[test]
    fn proportional_after_growth() {
        // 1000 shares back 2000 tokens -> 1 share = 2 tokens
        assert_eq!(shares_for_deposit(500, 2_000, 1_000).unwrap(), 250);
        assert_eq!(assets_for_shares(250, 2_500, 1_250).unwrap(), 500);
    }

    #[test]
    fn rounding_favours_vault() {
        assert_eq!(shares_for_deposit(1, 3, 2).unwrap(), 0);
        assert_eq!(assets_for_shares(1, 2, 3).unwrap(), 0);
    }

    #[test]
    fn full_exit_returns_everything() {
        assert_eq!(assets_for_shares(1_000, 1_234, 1_000).unwrap(), 1_234);
    }

    #[test]
    fn no_overflow_on_large_values() {
        let big = u64::MAX / 2;
        assert_eq!(shares_for_deposit(big, big, big).unwrap(), big);
    }
}

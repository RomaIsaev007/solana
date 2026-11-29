// Share math, a 1:1 port of programs/roma-vault/src/math.rs.
// All values are BigInt base units (u64). Division floors, like Rust integer
// division on u128, so rounding always favours the vault.
// Pure module: no browser globals.

export const U64_MAX = (1n << 64n) - 1n;

export class VaultMathError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // matches a VaultError variant name, e.g. "MathOverflow"
  }
}

function toU64(x) {
  const v = typeof x === 'bigint' ? x : BigInt(x);
  if (v < 0n || v > U64_MAX) throw new VaultMathError('MathOverflow');
  return v;
}

/** Shares minted for `amount` tokens. First deposit is 1:1. */
export function sharesForDeposit(amount, totalAssets, totalShares) {
  const a = toU64(amount), ta = toU64(totalAssets), ts = toU64(totalShares);
  if (ts === 0n || ta === 0n) return a;
  return toU64((a * ts) / ta);
}

/** Tokens returned for burning `shares`. */
export function assetsForShares(shares, totalAssets, totalShares) {
  const s = toU64(shares), ta = toU64(totalAssets), ts = toU64(totalShares);
  if (ts === 0n) throw new VaultMathError('InsufficientShares');
  return toU64((s * ta) / ts);
}

/** Snake-case aliases matching the Rust names. */
export const shares_for_deposit = sharesForDeposit;
export const assets_for_shares = assetsForShares;

/** Price of one share in tokens, scaled by 10^scale (1:1 when the vault is empty). */
export function sharePriceScaled(totalAssets, totalShares, scale = 9) {
  const ta = BigInt(totalAssets), ts = BigInt(totalShares);
  const one = 10n ** BigInt(scale);
  if (ts === 0n || ta === 0n) return one;
  return (ta * one) / ts;
}

/**
 * Parse a decimal string ("12.5") into base units with `decimals` places.
 * Returns null when the string is not a valid non-negative number or has too
 * many fractional digits.
 */
export function parseUnits(str, decimals) {
  if (typeof str !== 'string') return null;
  const s = str.trim().replace(/[\s_]/g, '').replace(',', '.');
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) return null;
  const v = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return v > U64_MAX ? null : v;
}

/** Format base units as a decimal string, trimming trailing zeros. */
export function formatUnits(value, decimals, maxFrac = decimals) {
  const v = BigInt(value);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (neg ? '-' : '') + wholeStr + (frac ? '.' + frac : '');
}

/** Percentage of `part` in `total` with 2 decimals, as a string. */
export function percent(part, total, digits = 2) {
  const p = BigInt(part), t = BigInt(total);
  if (t === 0n) return '0';
  const scale = 10n ** BigInt(digits);
  const v = (p * 100n * scale) / t;
  const whole = v / scale;
  const frac = (v % scale).toString().padStart(digits, '0');
  return `${whole}.${frac}`;
}

// Error codes of the program (errors.rs) and helpers that turn RPC / wallet
// failures into a stable key the UI can translate. Pure module.

// Anchor numbers #[error_code] variants from 6000 in declaration order.
export const VAULT_ERRORS = [
  'InvalidAmount',
  'VaultPaused',
  'CapExceeded',
  'ZeroShares',
  'InsufficientShares',
  'Unauthorized',
  'MathOverflow',
];

export const VAULT_ERROR_CODES = Object.fromEntries(VAULT_ERRORS.map((n, i) => [n, 6000 + i]));

// A few Anchor framework errors that this program can hit.
const ANCHOR_ERRORS = {
  2001: 'ConstraintHasOne',
  2003: 'ConstraintRaw',
  2006: 'ConstraintSeeds',
  2012: 'ConstraintAddress',
  2014: 'ConstraintTokenMint',
  2015: 'ConstraintTokenOwner',
  3001: 'AccountDiscriminatorNotFound',
  3002: 'AccountDiscriminatorMismatch',
  3007: 'AccountOwnedByWrongProgram',
  3012: 'AccountNotInitialized',
};

/** An error with a translation key; `detail` keeps raw text for the console. */
export class AppError extends Error {
  constructor(key, detail = '') {
    super(key);
    this.key = key;
    this.detail = detail;
  }
}

/**
 * Classify any error thrown while building, signing or sending a transaction.
 * Returns a key such as "VaultPaused", "UserRejected", "TokenInsufficientFunds"
 * or "Unknown".
 */
export function classifyError(err, programId = '') {
  if (!err) return 'Unknown';
  if (err instanceof AppError) return err.key;
  if (err.code && VAULT_ERRORS.includes(err.code)) return err.code; // VaultMathError / demo errors

  const logs = Array.isArray(err.logs) ? err.logs : Array.isArray(err?.transactionLogs) ? err.transactionLogs : [];
  const text = [String(err.message || err), ...logs].join('\n');

  if (err.code === 4001 || /user rejected|rejected the request|declined/i.test(text)) return 'UserRejected';

  // Anchor writes "Error Code: <Name>. Error Number: <n>." into the logs.
  const named = /Error Code: (\w+)\. Error Number: (\d+)/.exec(text);
  if (named) {
    if (VAULT_ERRORS.includes(named[1])) return named[1];
    const n = Number(named[2]);
    if (ANCHOR_ERRORS[n]) return ANCHOR_ERRORS[n];
    return 'Anchor:' + named[1];
  }

  // "Program <id> failed: custom program error: 0x1771"
  const failed = /Program (\w+) failed: custom program error: 0x([0-9a-f]+)/i.exec(text);
  const anyCustom = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  if (failed || anyCustom) {
    const failingProgram = failed ? failed[1] : programId;
    const n = parseInt((failed ? failed[2] : anyCustom[1]), 16);
    if (failingProgram === programId) {
      if (n >= 6000 && n < 6000 + VAULT_ERRORS.length) return VAULT_ERRORS[n - 6000];
      if (ANCHOR_ERRORS[n]) return ANCHOR_ERRORS[n];
    } else if (n === 1) {
      return 'TokenInsufficientFunds';
    }
  }

  if (/insufficient funds/i.test(text)) return 'TokenInsufficientFunds';
  if (/no record of a prior credit|insufficient lamports/i.test(text)) return 'NoSol';
  if (/program that does not exist|is not deployed|ProgramAccountNotFound|invalid program id/i.test(text)) return 'ProgramMissing';
  if (/blockhash not found|block height exceeded/i.test(text)) return 'BlockhashExpired';
  if (/failed to fetch|NetworkError|ECONN|429/i.test(text)) return 'Network';
  return 'Unknown';
}

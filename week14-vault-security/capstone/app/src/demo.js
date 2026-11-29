// In-browser simulation of the roma_vault state machine (Demo mode).
// Every check runs in the same order as in lib.rs, so the same errors show up.
// Pure module: no browser globals; persistence is handled by the caller.

import { sharesForDeposit, assetsForShares, U64_MAX } from './math.js';
import { AppError } from './errors.js';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function fakeBase58(len, rnd = Math.random) {
  let s = '';
  for (let i = 0; i < len; i++) s += B58[Math.floor(rnd() * 58)];
  return s;
}

export const DEMO_DECIMALS = 9;
const UNIT = 10n ** BigInt(DEMO_DECIMALS);

export const DEMO_WALLETS = [
  { id: 'aigerim', name: 'Aigerim', address: 'AigRm7vXq3kP9tWnB2cYhD4sLfE8uJ6zN1oQaVgM5rTx', role: 'authority' },
  { id: 'bolat', name: 'Bolat', address: 'BoLaTq8ZcW2nV5xR7mK3jH9gF4dS6aP1yU8iT2eQwZkN', role: 'user' },
  { id: 'dana', name: 'Dana', address: 'DaNa5hJ2kL8mN4bV6cX9zQ3wE7rT1yU5iO8pA2sDfGhK', role: 'user' },
];

export function initialDemoState() {
  const wallets = {};
  for (const w of DEMO_WALLETS) wallets[w.address] = 10_000n * UNIT;
  return {
    authority: DEMO_WALLETS[0].address,
    vaultAddress: 'VauLtPDA9xRoMa3qK7sW2nB5vC8zX4mL6jH1gF9dS3aP',
    decimals: DEMO_DECIMALS,
    totalAssets: 0n, // booked by the program (VaultState.total_assets)
    totalShares: 0n,
    vaultTokens: 0n, // real balance of the vault token account (can be > totalAssets)
    depositCap: 25_000n * UNIT,
    paused: false,
    balances: wallets, // wallet -> ROMA base units in the wallet's token account
    positions: {}, // wallet -> shares (absent = position account not created yet)
    events: [],
    slot: 312_000_000,
  };
}

export class DemoVault {
  constructor(state = initialDemoState(), { now = () => Date.now(), rnd = Math.random } = {}) {
    this.s = state;
    this.now = now;
    this.rnd = rnd;
  }

  get vault() {
    const s = this.s;
    return {
      address: s.vaultAddress,
      authority: s.authority,
      totalAssets: s.totalAssets,
      totalShares: s.totalShares,
      depositCap: s.depositCap,
      paused: s.paused,
      decimals: s.decimals,
      vaultTokens: s.vaultTokens,
    };
  }

  position(user) {
    return this.s.positions[user] ?? null;
  }

  balance(user) {
    return this.s.balances[user] ?? 0n;
  }

  emit(name, data, user) {
    this.s.slot += 1 + Math.floor(this.rnd() * 40);
    const ev = { name, data, user, sig: fakeBase58(88, this.rnd), slot: this.s.slot, ts: this.now(), demo: true };
    this.s.events.unshift(ev);
    if (this.s.events.length > 60) this.s.events.length = 60;
    return ev;
  }

  deposit(user, amount) {
    const s = this.s;
    amount = BigInt(amount);
    if (!(amount > 0n)) throw new AppError('InvalidAmount');
    if (s.paused) throw new AppError('VaultPaused');
    const newTotal = s.totalAssets + amount;
    if (newTotal > U64_MAX) throw new AppError('MathOverflow');
    if (s.depositCap > 0n && newTotal > s.depositCap) throw new AppError('CapExceeded');
    const shares = sharesForDeposit(amount, s.totalAssets, s.totalShares);
    if (!(shares > 0n)) throw new AppError('ZeroShares');
    // token_interface::transfer_checked
    if (this.balance(user) < amount) throw new AppError('TokenInsufficientFunds');
    s.balances[user] = this.balance(user) - amount;
    s.positions[user] = (s.positions[user] ?? 0n) + shares;
    s.vaultTokens += amount;
    s.totalAssets = newTotal;
    s.totalShares += shares;
    return this.emit('Deposited', {
      vault: s.vaultAddress, user, amount, shares, totalAssets: s.totalAssets, totalShares: s.totalShares,
    }, user);
  }

  withdraw(user, shares) {
    const s = this.s;
    shares = BigInt(shares);
    // Anchor loads and checks accounts before the handler runs.
    if (s.positions[user] === undefined) throw new AppError('AccountNotInitialized');
    if (!(shares > 0n)) throw new AppError('InvalidAmount');
    if (s.positions[user] < shares) throw new AppError('InsufficientShares');
    const amount = assetsForShares(shares, s.totalAssets, s.totalShares);
    if (!(amount > 0n)) throw new AppError('InvalidAmount');
    s.balances[user] = this.balance(user) + amount;
    s.positions[user] -= shares;
    s.vaultTokens -= amount;
    s.totalAssets -= amount;
    s.totalShares -= shares;
    return this.emit('Withdrawn', {
      vault: s.vaultAddress, user, amount, shares, totalAssets: s.totalAssets, totalShares: s.totalShares,
    }, user);
  }

  setPaused(signer, paused) {
    if (signer !== this.s.authority) throw new AppError('Unauthorized');
    this.s.paused = !!paused;
    return this.emit('PausedChanged', { vault: this.s.vaultAddress, paused: this.s.paused }, signer);
  }

  setDepositCap(signer, cap) {
    cap = BigInt(cap);
    if (signer !== this.s.authority) throw new AppError('Unauthorized');
    if (cap < 0n || cap > U64_MAX) throw new AppError('MathOverflow');
    this.s.depositCap = cap;
    return this.emit('CapChanged', { vault: this.s.vaultAddress, depositCap: cap }, signer);
  }

  /**
   * Demo only: a strategy / donor transfers `pct`% of total_assets (floor)
   * straight into the vault token account. The program does not see it yet:
   * total_assets is unchanged until the authority calls sync_assets.
   */
  transferYield(pct = 5n) {
    const s = this.s;
    if (s.totalAssets === 0n || s.totalShares === 0n) throw new AppError('EmptyVault');
    const amount = (s.totalAssets * BigInt(pct)) / 100n;
    if (amount === 0n) throw new AppError('EmptyVault');
    if (s.vaultTokens + amount > U64_MAX) throw new AppError('MathOverflow');
    s.vaultTokens += amount;
    return this.emit('YieldTransferred', { vault: s.vaultAddress, amount, vaultTokens: s.vaultTokens }, null);
  }

  /** Unbooked tokens: vault token balance above total_assets. */
  get pendingYield() {
    const s = this.s;
    return s.vaultTokens > s.totalAssets ? s.vaultTokens - s.totalAssets : 0n;
  }

  /**
   * sync_assets: authority only; requires total_shares > 0; books the vault
   * token balance into total_assets when it is higher (never decreases).
   * Returns the AssetsSynced event, or null when there was nothing to book
   * (the program emits no event in that case).
   */
  syncAssets(signer) {
    const s = this.s;
    if (signer !== s.authority) throw new AppError('Unauthorized'); // has_one = authority
    if (!(s.totalShares > 0n)) throw new AppError('InsufficientShares');
    if (!(s.vaultTokens > s.totalAssets)) return null;
    const gained = s.vaultTokens - s.totalAssets;
    s.totalAssets = s.vaultTokens;
    return this.emit('AssetsSynced', { vault: s.vaultAddress, gained, totalAssets: s.totalAssets, totalShares: s.totalShares }, signer);
  }

  // ---- persistence helpers (BigInt <-> string) ----
  toJSON() {
    return JSON.stringify(this.s, (_, v) => (typeof v === 'bigint' ? { $b: v.toString() } : v));
  }

  static fromJSON(json, opts) {
    const s = JSON.parse(json, (_, v) => (v && typeof v === 'object' && typeof v.$b === 'string' ? BigInt(v.$b) : v));
    if (typeof s.totalAssets !== 'bigint' || !s.balances) throw new Error('bad demo state');
    if (typeof s.vaultTokens !== 'bigint') s.vaultTokens = s.totalAssets; // older saved state
    s.events = (s.events || []).filter((e) => e.name !== 'YieldAccrued');
    return new DemoVault(s, opts);
  }
}

// Run from the capstone folder: node --test app/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  shares_for_deposit, assets_for_shares, sharesForDeposit, assetsForShares,
  parseUnits, formatUnits, U64_MAX,
} from '../src/math.js';
import {
  instructionDiscriminator, accountDiscriminator, eventDiscriminator, encodeU64, encodeBool,
  encodeInstruction, decodeU64LE, parseEventsFromLogs, decodeVaultState, decodeUserPosition, decodeEvent,
  base58Encode, base58Decode, concatBytes,
} from '../src/encoding.js';
import { classifyError, VAULT_ERROR_CODES } from '../src/errors.js';
import { DemoVault, DEMO_WALLETS, initialDemoState } from '../src/demo.js';
import { t, STRINGS } from '../src/i18n.js';

const sha8 = (s) => new Uint8Array(createHash('sha256').update(s).digest().subarray(0, 8));

test('shares_for_deposit: first deposit is 1:1', () => {
  assert.equal(shares_for_deposit(1000n, 0n, 0n), 1000n);
});

test('proportional after growth (math.rs cases)', () => {
  assert.equal(shares_for_deposit(500n, 2000n, 1000n), 250n);
  assert.equal(assets_for_shares(250n, 2500n, 1250n), 500n);
});

test('rounding favours the vault (floor)', () => {
  assert.equal(shares_for_deposit(1n, 3n, 2n), 0n);
  assert.equal(assets_for_shares(1n, 2n, 3n), 0n);
});

test('full exit and large values', () => {
  assert.equal(assetsForShares(1000n, 1234n, 1000n), 1234n);
  const big = U64_MAX / 2n;
  assert.equal(sharesForDeposit(big, big, big), big);
  assert.throws(() => assetsForShares(1n, 1n, 0n), { code: 'InsufficientShares' });
  assert.throws(() => sharesForDeposit(U64_MAX, 1n, U64_MAX), { code: 'MathOverflow' });
});

test('discriminator of "deposit" = sha256("global:deposit")[0..8]', async () => {
  const d = await instructionDiscriminator('deposit');
  assert.deepEqual(d, sha8('global:deposit'));
  assert.equal(d.length, 8);
  for (const n of ['withdraw', 'set_paused', 'set_deposit_cap', 'initialize_vault']) {
    assert.deepEqual(await instructionDiscriminator(n), sha8(`global:${n}`));
  }
  assert.deepEqual(await accountDiscriminator('VaultState'), sha8('account:VaultState'));
  assert.deepEqual(await eventDiscriminator('Deposited'), sha8('event:Deposited'));
});

test('u64 little-endian encoding', () => {
  assert.deepEqual(encodeU64(1n), Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0]));
  assert.deepEqual(encodeU64(0x0102030405060708n), Uint8Array.from([8, 7, 6, 5, 4, 3, 2, 1]));
  assert.deepEqual(encodeU64(1000), Uint8Array.from([0xe8, 0x03, 0, 0, 0, 0, 0, 0]));
  assert.deepEqual(encodeU64(U64_MAX), new Uint8Array(8).fill(255));
  assert.equal(decodeU64LE(encodeU64(123456789012345n)), 123456789012345n);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(987654321987654321n);
  assert.deepEqual(encodeU64(987654321987654321n), new Uint8Array(buf));
  assert.throws(() => encodeU64(-1n), RangeError);
  assert.throws(() => encodeU64(U64_MAX + 1n), RangeError);
  assert.deepEqual(encodeBool(true), Uint8Array.of(1));
  assert.deepEqual(encodeBool(false), Uint8Array.of(0));
});

test('instruction data = discriminator + borsh args', async () => {
  const data = await encodeInstruction('deposit', { amount: 42n });
  assert.deepEqual(data, concatBytes(sha8('global:deposit'), encodeU64(42n)));
  const p = await encodeInstruction('set_paused', { paused: true });
  assert.deepEqual(p, concatBytes(sha8('global:set_paused'), Uint8Array.of(1)));
  assert.equal(p.length, 9);
});

test('decode VaultState / UserPosition layouts', async () => {
  const k = (n) => new Uint8Array(32).fill(n);
  const raw = concatBytes(sha8('account:VaultState'), k(1), k(2), k(3),
    encodeU64(5000n), encodeU64(4000n), encodeU64(0n), Uint8Array.of(1, 254, 253));
  assert.equal(raw.length, 8 + 32 * 3 + 8 * 3 + 3);
  const v = decodeVaultState(raw);
  assert.equal(v.authority, base58Encode(k(1)));
  assert.equal(v.totalAssets, 5000n);
  assert.equal(v.totalShares, 4000n);
  assert.equal(v.depositCap, 0n);
  assert.equal(v.paused, true);
  assert.equal(v.bump, 254);
  assert.equal(v.tokensBump, 253);

  const pos = decodeUserPosition(concatBytes(sha8('account:UserPosition'), k(7), k(8), encodeU64(77n), Uint8Array.of(250)));
  assert.equal(pos.shares, 77n);
  assert.equal(pos.bump, 250);

  const ev = await decodeEvent(concatBytes(sha8('event:PausedChanged'), k(9), Uint8Array.of(1)));
  assert.equal(ev.name, 'PausedChanged');
  assert.equal(ev.data.paused, true);
});

test('base58 round-trip for a real address', () => {
  const a = 'EUpX3WNe7Uv3YP1nya2h2bBo6sRJCMVdDcsFhLc6fESQ';
  const bytes = base58Decode(a);
  assert.equal(bytes.length, 32);
  assert.equal(base58Encode(bytes), a);
  assert.equal(base58Encode(new Uint8Array(32)), '11111111111111111111111111111111');
});

test('parse / format units', () => {
  assert.equal(parseUnits('1.5', 9), 1_500_000_000n);
  assert.equal(parseUnits('0,000000001', 9), 1n);
  assert.equal(parseUnits('1.0000000001', 9), null);
  assert.equal(parseUnits('abc', 9), null);
  assert.equal(formatUnits(1_500_000_000n, 9), '1.5');
  assert.equal(formatUnits(12_345_000_000_000n, 9).replace(/ /g, ','), '12,345');
});

test('error classification', () => {
  assert.equal(VAULT_ERROR_CODES.VaultPaused, 6001);
  const pid = 'F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2';
  assert.equal(classifyError({ message: 'x', logs: [`Program ${pid} failed: custom program error: 0x1772`] }, pid), 'CapExceeded');
  assert.equal(classifyError({ message: 'AnchorError occurred. Error Code: ZeroShares. Error Number: 6003.' }, pid), 'ZeroShares');
  assert.equal(classifyError({ message: 'x', logs: ['Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb failed: custom program error: 0x1'] }, pid), 'TokenInsufficientFunds');
  assert.equal(classifyError({ code: 4001, message: 'User rejected the request.' }, pid), 'UserRejected');
});

test('demo simulation follows the program rules', () => {
  let n = 0;
  const vault = new DemoVault(initialDemoState(), { now: () => 0, rnd: () => ((n = (n * 9301 + 49297) % 233280) / 233280) });
  const [admin, bob] = DEMO_WALLETS.map((w) => w.address);
  const U = 10n ** 9n;
  assert.throws(() => vault.withdraw(bob, 1n), { key: 'AccountNotInitialized' });
  assert.throws(() => vault.deposit(bob, 0n), { key: 'InvalidAmount' });
  vault.deposit(bob, 1000n * U);
  assert.equal(vault.position(bob), 1000n * U); // 1:1
  vault.transferYield(5n); // tokens land in the vault token account only
  assert.equal(vault.vault.totalAssets, 1000n * U);
  assert.equal(vault.vault.vaultTokens, 1050n * U);
  vault.syncAssets(admin);
  assert.equal(vault.vault.totalAssets, 1050n * U);
  // 1 base unit at a price of 1.05 floors to 0 shares.
  assert.throws(() => vault.deposit(admin, 1n), { key: 'ZeroShares' });
  assert.equal(vault.deposit(admin, 21n).data.shares, 20n); // 21 * 1000 / 1050 = 20
  assert.throws(() => vault.setPaused(bob, true), { key: 'Unauthorized' });
  vault.setPaused(admin, true);
  assert.throws(() => vault.deposit(bob, U), { key: 'VaultPaused' });
  vault.withdraw(bob, 10n * U); // withdraw still works while paused
  assert.throws(() => vault.withdraw(bob, 10_000n * U), { key: 'InsufficientShares' });
  vault.setPaused(admin, false);
  vault.setDepositCap(admin, 1100n * U);
  assert.throws(() => vault.deposit(bob, 200n * U), { key: 'CapExceeded' });
  const restored = DemoVault.fromJSON(vault.toJSON());
  assert.equal(restored.vault.totalAssets, vault.vault.totalAssets);
});

test('demo: deposit too small to mint a share -> ZeroShares', () => {
  const vault = new DemoVault(initialDemoState());
  const [, bob, dana] = DEMO_WALLETS.map((w) => w.address);
  vault.deposit(bob, 2n);
  vault.s.totalAssets = 3n; // price 1.5 tokens per share
  assert.throws(() => vault.deposit(dana, 1n), { key: 'ZeroShares' });
});

test('i18n: every language has every key', () => {
  const keys = Object.keys(STRINGS.en);
  for (const lang of ['kk', 'ru']) {
    const missing = keys.filter((k) => !(k in STRINGS[lang]));
    assert.deepEqual(missing, [], `${lang} is missing keys`);
  }
  assert.equal(t('en', 'vault.capUsed', { p: '50.00' }), '50.00% of cap used');
});

test('sync_assets discriminator, instruction data and AssetsSynced decode', async () => {
  const d = await instructionDiscriminator('sync_assets');
  assert.deepEqual(d, sha8('global:sync_assets'));
  assert.deepEqual(await encodeInstruction('sync_assets'), sha8('global:sync_assets')); // no args
  assert.deepEqual(await eventDiscriminator('AssetsSynced'), sha8('event:AssetsSynced'));
  const vaultKey = new Uint8Array(32).fill(4);
  const raw = concatBytes(sha8('event:AssetsSynced'), vaultKey, encodeU64(50n), encodeU64(1050n), encodeU64(1000n));
  const ev = await decodeEvent(raw);
  assert.equal(ev.name, 'AssetsSynced');
  assert.equal(ev.data.vault, base58Encode(vaultKey));
  assert.equal(ev.data.gained, 50n);
  assert.equal(ev.data.totalAssets, 1050n);
  assert.equal(ev.data.totalShares, 1000n);
  const logs = ['Program log: Instruction: SyncAssets', `Program data: ${Buffer.from(raw).toString('base64')}`];
  const parsed = await parseEventsFromLogs(logs);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'AssetsSynced');
});

test('demo sync_assets rules: authority only, total_shares > 0, never decreases', () => {
  const vault = new DemoVault(initialDemoState());
  const [admin, bob] = DEMO_WALLETS.map((w) => w.address);
  const U = 10n ** 9n;
  // empty vault: total_shares == 0 -> InsufficientShares (after the authority check)
  assert.throws(() => vault.syncAssets(bob), { key: 'Unauthorized' });
  assert.throws(() => vault.syncAssets(admin), { key: 'InsufficientShares' });
  assert.throws(() => vault.transferYield(5n), { key: 'EmptyVault' });

  vault.deposit(bob, 2000n * U);
  assert.equal(vault.vault.vaultTokens, 2000n * U);
  // nothing to book -> no event, nothing changes
  assert.equal(vault.syncAssets(admin), null);
  assert.equal(vault.vault.totalAssets, 2000n * U);

  vault.transferYield(5n);
  assert.equal(vault.pendingYield, 100n * U);
  // share price is unchanged until sync: deposit preview still 1:1
  assert.equal(sharesForDeposit(100n * U, vault.vault.totalAssets, vault.vault.totalShares), 100n * U);
  assert.throws(() => vault.syncAssets(bob), { key: 'Unauthorized' });
  const ev = vault.syncAssets(admin);
  assert.equal(ev.name, 'AssetsSynced');
  assert.equal(ev.data.gained, 100n * U);
  assert.equal(ev.data.totalAssets, 2100n * U);
  assert.equal(ev.data.totalShares, 2000n * U);
  assert.equal(vault.pendingYield, 0n);
  // never decreases: even if the token balance were lower, total_assets stays
  vault.s.vaultTokens = 1n;
  assert.equal(vault.syncAssets(admin), null);
  assert.equal(vault.vault.totalAssets, 2100n * U);
  vault.s.vaultTokens = 2100n * U;

  // withdraw pays out the booked value and keeps both balances in step
  const w = vault.withdraw(bob, 1000n * U);
  assert.equal(w.data.amount, 1050n * U);
  assert.equal(vault.vault.vaultTokens, vault.vault.totalAssets);

  // old saved state (no vaultTokens) is migrated on load
  const old = JSON.parse(vault.toJSON());
  delete old.vaultTokens;
  const json = JSON.stringify(old);
  assert.equal(DemoVault.fromJSON(json).vault.vaultTokens, vault.vault.totalAssets);
});

// Devnet mode: talks to the real program with hand-built transactions
// (no Anchor client). @solana/web3.js is loaded from a CDN on first use only.

import { CONFIG } from './config.js';
import {
  encodeInstruction, accountDiscriminator, decodeVaultState, decodeUserPosition,
  bytesEqual, parseEventsFromLogs,
} from './encoding.js';
import { AppError } from './errors.js';
import { getPhantom } from './wallet.js';

let web3 = null;
let conn = null;
const enc = new TextEncoder();

export async function loadWeb3() {
  if (web3) return web3;
  try {
    web3 = await import(/* @vite-ignore */ CONFIG.web3Cdn);
  } catch (e) {
    console.error(e);
    throw new AppError('Web3Load', String(e));
  }
  conn = new web3.Connection(CONFIG.rpcUrl, 'confirmed');
  return web3;
}

export const isLoaded = () => !!web3;

function pk(x) {
  return x instanceof web3.PublicKey ? x : new web3.PublicKey(x);
}

// The Buffer class that web3.js uses internally (no extra CDN import needed).
function toBuf(bytes) {
  const Buf = web3.PublicKey.default.toBuffer().constructor;
  return Buf.from(bytes);
}

export function programId() {
  return pk(CONFIG.programId);
}

/** PDAs from lib.rs seeds. */
export function deriveVault(authority = CONFIG.vaultAuthority) {
  const [vault] = web3.PublicKey.findProgramAddressSync(
    [enc.encode(CONFIG.seeds.vault), pk(authority).toBytes()], programId());
  return vault;
}

export function deriveVaultTokens(vault) {
  const [addr] = web3.PublicKey.findProgramAddressSync(
    [enc.encode(CONFIG.seeds.vaultTokens), pk(vault).toBytes()], programId());
  return addr;
}

export function derivePosition(vault, user) {
  const [addr] = web3.PublicKey.findProgramAddressSync(
    [enc.encode(CONFIG.seeds.position), pk(vault).toBytes(), pk(user).toBytes()], programId());
  return addr;
}

/** Associated token address: seeds [owner, token_program, mint] under the ATA program. */
export function deriveAta(owner, mint, tokenProgram = CONFIG.tokenProgramId) {
  const [addr] = web3.PublicKey.findProgramAddressSync(
    [pk(owner).toBytes(), pk(tokenProgram).toBytes(), pk(mint).toBytes()], pk(CONFIG.ataProgramId));
  return addr;
}

// ---------------- reads ----------------

let cachedMint = null; // { mint, decimals, tokenProgram }

async function readMint(mintAddr) {
  if (cachedMint?.mint === mintAddr) return cachedMint;
  const info = await conn.getAccountInfo(pk(mintAddr));
  if (!info) throw new AppError('NoMint', mintAddr);
  // SPL / Token-2022 mint layout: decimals is the u8 at offset 44.
  cachedMint = { mint: mintAddr, decimals: info.data[44], tokenProgram: info.owner.toBase58() };
  return cachedMint;
}

/** Returns null when the vault account does not exist. */
export async function fetchVault() {
  await loadWeb3();
  const address = deriveVault();
  const info = await conn.getAccountInfo(address);
  if (!info) return { address: address.toBase58(), exists: false };
  if (!info.owner.equals(programId())) throw new AppError('AccountOwnedByWrongProgram');
  const data = new Uint8Array(info.data);
  if (!bytesEqual(data.slice(0, 8), await accountDiscriminator('VaultState'))) {
    throw new AppError('AccountDiscriminatorMismatch');
  }
  const v = decodeVaultState(data);
  const mintAddr = v.mint || CONFIG.token.mint;
  let mintInfo = { decimals: CONFIG.token.decimals, tokenProgram: CONFIG.tokenProgramId };
  try {
    mintInfo = await readMint(mintAddr);
  } catch (e) {
    console.warn('mint read failed, using config fallback', e);
  }
  return { ...v, address: address.toBase58(), exists: true, decimals: mintInfo.decimals, tokenProgram: mintInfo.tokenProgram };
}

export async function fetchPosition(vaultAddr, user) {
  await loadWeb3();
  const address = derivePosition(vaultAddr, user);
  const info = await conn.getAccountInfo(address);
  if (!info) return null;
  const data = new Uint8Array(info.data);
  if (!bytesEqual(data.slice(0, 8), await accountDiscriminator('UserPosition'))) return null;
  return { ...decodeUserPosition(data), address: address.toBase58() };
}

export async function fetchTokenBalance(user, mint, tokenProgram) {
  await loadWeb3();
  const ata = deriveAta(user, mint, tokenProgram);
  try {
    const res = await conn.getTokenAccountBalance(ata);
    return { ata: ata.toBase58(), amount: BigInt(res.value.amount), exists: true };
  } catch {
    return { ata: ata.toBase58(), amount: 0n, exists: false };
  }
}

/** Recent program events for the vault, newest first. */
export async function fetchEvents(vaultAddr, limit = 15) {
  await loadWeb3();
  const sigs = await conn.getSignaturesForAddress(pk(vaultAddr), { limit });
  const ok = sigs.filter((s) => !s.err);
  if (!ok.length) return [];
  const txs = await conn.getTransactions(ok.map((s) => s.signature), { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
  const out = [];
  for (let i = 0; i < ok.length; i++) {
    const logs = txs[i]?.meta?.logMessages ?? [];
    for (const ev of await parseEventsFromLogs(logs)) {
      out.push({ ...ev, sig: ok[i].signature, slot: ok[i].slot, ts: (ok[i].blockTime ?? 0) * 1000, user: ev.data.user ?? null });
    }
  }
  return out;
}

// ---------------- writes ----------------

async function send(ixs, feePayer, onStatus = () => {}) {
  const provider = getPhantom();
  if (!provider?.publicKey) throw new AppError('NoWallet');
  const tx = new web3.Transaction();
  ixs.forEach((ix) => tx.add(ix));
  tx.feePayer = pk(feePayer);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  onStatus('tx.signing');
  const signed = await provider.signTransaction(tx);
  onStatus('tx.sending');
  let signature;
  try {
    signature = await conn.sendRawTransaction(signed.serialize(), { preflightCommitment: 'confirmed' });
  } catch (e) {
    // SendTransactionError keeps the simulation logs: attach them for classifyError.
    if (!e.logs && typeof e.getLogs === 'function') {
      try { e.logs = await e.getLogs(conn); } catch { /* ignore */ }
    }
    throw e;
  }
  const res = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
  if (res.value.err) {
    const tx2 = await conn.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
    const err = new Error(JSON.stringify(res.value.err));
    err.logs = tx2?.meta?.logMessages ?? [];
    throw err;
  }
  return signature;
}

const meta = (pubkey, isSigner, isWritable) => ({ pubkey: pk(pubkey), isSigner, isWritable });

async function ix(name, args, keys) {
  return new web3.TransactionInstruction({ programId: programId(), keys, data: toBuf(await encodeInstruction(name, args)) });
}

/** CreateIdempotent (instruction 1) of the ATA program. */
function createAtaIdempotentIx(payer, ata, owner, mint, tokenProgram) {
  return new web3.TransactionInstruction({
    programId: pk(CONFIG.ataProgramId),
    keys: [
      meta(payer, true, true),
      meta(ata, false, true),
      meta(owner, false, false),
      meta(mint, false, false),
      meta(CONFIG.systemProgramId, false, false),
      meta(tokenProgram, false, false),
    ],
    data: toBuf(Uint8Array.of(1)),
  });
}

function requireVault(vault) {
  if (!vault?.exists) throw new AppError('NoVault');
}

/** deposit: accounts in the order of `struct Deposit`. */
export async function deposit(vault, user, amount, onStatus) {
  await loadWeb3();
  requireVault(vault);
  const tokenProgram = vault.tokenProgram || CONFIG.tokenProgramId;
  const userAta = deriveAta(user, vault.mint, tokenProgram);
  const bal = await fetchTokenBalance(user, vault.mint, tokenProgram);
  if (!bal.exists) throw new AppError('NoTokenAccount');
  const keys = [
    meta(user, true, true), // user
    meta(vault.mint, false, false), // mint
    meta(vault.address, false, true), // vault
    meta(vault.vaultTokenAccount, false, true), // vault_token_account
    meta(userAta, false, true), // user_token_account
    meta(derivePosition(vault.address, user), false, true), // position (init_if_needed)
    meta(tokenProgram, false, false), // token_program
    meta(CONFIG.systemProgramId, false, false), // system_program
  ];
  return send([await ix('deposit', { amount }, keys)], user, onStatus);
}

/** withdraw: accounts in the order of `struct Withdraw`. */
export async function withdraw(vault, user, shares, onStatus) {
  await loadWeb3();
  requireVault(vault);
  const tokenProgram = vault.tokenProgram || CONFIG.tokenProgramId;
  const userAta = deriveAta(user, vault.mint, tokenProgram);
  const keys = [
    meta(user, true, true), // user
    meta(vault.mint, false, false), // mint
    meta(vault.address, false, true), // vault
    meta(vault.vaultTokenAccount, false, true), // vault_token_account
    meta(userAta, false, true), // user_token_account
    meta(derivePosition(vault.address, user), false, true), // position
    meta(tokenProgram, false, false), // token_program
  ];
  return send([
    createAtaIdempotentIx(user, userAta, user, vault.mint, tokenProgram),
    await ix('withdraw', { shares }, keys),
  ], user, onStatus);
}

/** set_paused / set_deposit_cap: accounts in the order of `struct AdminOnly`. */
export async function setPaused(vault, authority, paused, onStatus) {
  await loadWeb3();
  requireVault(vault);
  const keys = [meta(authority, true, false), meta(vault.address, false, true)];
  return send([await ix('set_paused', { paused }, keys)], authority, onStatus);
}

export async function setDepositCap(vault, authority, depositCap, onStatus) {
  await loadWeb3();
  requireVault(vault);
  const keys = [meta(authority, true, false), meta(vault.address, false, true)];
  return send([await ix('set_deposit_cap', { depositCap }, keys)], authority, onStatus);
}

/** sync_assets: accounts in the order of `struct SyncAssets`. */
export async function syncAssets(vault, authority, onStatus) {
  await loadWeb3();
  requireVault(vault);
  const keys = [
    meta(authority, true, false), // authority
    meta(vault.address, false, true), // vault
    meta(vault.vaultTokenAccount, false, false), // vault_token_account
  ];
  return send([await ix('sync_assets', {}, keys)], authority, onStatus);
}

/** Real token balance of the vault token account (may be above total_assets). */
export async function fetchVaultTokens(vault) {
  await loadWeb3();
  try {
    const res = await conn.getTokenAccountBalance(pk(vault.vaultTokenAccount));
    return BigInt(res.value.amount);
  } catch {
    return null;
  }
}

export function explorerTx(sig) {
  return `${CONFIG.explorerBase}/tx/${sig}?cluster=${CONFIG.cluster}`;
}

export function explorerAddress(addr) {
  return `${CONFIG.explorerBase}/address/${addr}?cluster=${CONFIG.cluster}`;
}

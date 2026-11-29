/**
 * Shared helpers for the ROMA Vault scripts and tests.
 *
 * Everything here mirrors the on-chain program in programs/roma-vault/src:
 *   - PDA seeds            -> lib.rs  (VAULT_SEED, VAULT_TOKENS_SEED, POSITION_SEED)
 *   - account layouts      -> state.rs (VaultState, UserPosition)
 *   - share math           -> math.rs (shares_for_deposit, assets_for_shares)
 *
 * The raw decoders work without the generated IDL, so `client.ts status`
 * can read a vault even before `anchor build` has produced target/idl.
 */
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Connection, Keypair, PublicKey, clusterApiUrl } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";

/** Placeholder id from declare_id!/Anchor.toml. Replace after `anchor keys sync`. */
export const DEFAULT_PROGRAM_ID = "F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2";

export const VAULT_SEED = Buffer.from("vault");
export const VAULT_TOKENS_SEED = Buffer.from("vault_tokens");
export const POSITION_SEED = Buffer.from("position");

// ---------------------------------------------------------------- PDAs

export function findVaultPda(authority: PublicKey, programId: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([VAULT_SEED, authority.toBuffer()], programId);
}

export function findVaultTokensPda(vault: PublicKey, programId: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([VAULT_TOKENS_SEED, vault.toBuffer()], programId);
}

export function findPositionPda(
  vault: PublicKey,
  user: PublicKey,
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [POSITION_SEED, vault.toBuffer(), user.toBuffer()],
    programId
  );
}

// ---------------------------------------------------------------- share math (mirror of math.rs)

/** Shares minted for `amount` tokens. First deposit is 1:1. Rounds down (in favour of the vault). */
export function sharesForDeposit(amount: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  if (totalShares === 0n || totalAssets === 0n) return amount;
  return (amount * totalShares) / totalAssets;
}

/** Tokens returned for burning `shares`. Rounds down (in favour of the vault). */
export function assetsForShares(shares: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  if (totalShares === 0n) throw new Error("InsufficientShares: vault has no shares");
  return (shares * totalAssets) / totalShares;
}

// ---------------------------------------------------------------- raw account decoding

/** Anchor account discriminator: first 8 bytes of sha256("account:<Name>"). */
export function accountDiscriminator(name: string): Buffer {
  return createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
}

export interface VaultStateData {
  authority: PublicKey;
  mint: PublicKey;
  vaultTokenAccount: PublicKey;
  totalAssets: bigint;
  totalShares: bigint;
  depositCap: bigint;
  paused: boolean;
  bump: number;
  tokensBump: number;
}

export interface UserPositionData {
  owner: PublicKey;
  vault: PublicKey;
  shares: bigint;
  bump: number;
}

/** VaultState size: 8 (disc) + 32*3 + 8*3 + 1 + 1 + 1 = 131 bytes. */
export const VAULT_STATE_SIZE = 131;
/** UserPosition size: 8 (disc) + 32*2 + 8 + 1 = 81 bytes. */
export const USER_POSITION_SIZE = 81;

export function decodeVaultState(data: Buffer): VaultStateData {
  if (data.length < VAULT_STATE_SIZE) throw new Error("VaultState: account too small");
  if (!data.subarray(0, 8).equals(accountDiscriminator("VaultState"))) {
    throw new Error("VaultState: wrong discriminator (not a vault account)");
  }
  return {
    authority: new PublicKey(data.subarray(8, 40)),
    mint: new PublicKey(data.subarray(40, 72)),
    vaultTokenAccount: new PublicKey(data.subarray(72, 104)),
    totalAssets: data.readBigUInt64LE(104),
    totalShares: data.readBigUInt64LE(112),
    depositCap: data.readBigUInt64LE(120),
    paused: data[128] !== 0,
    bump: data[129],
    tokensBump: data[130],
  };
}

export function decodeUserPosition(data: Buffer): UserPositionData {
  if (data.length < USER_POSITION_SIZE) throw new Error("UserPosition: account too small");
  if (!data.subarray(0, 8).equals(accountDiscriminator("UserPosition"))) {
    throw new Error("UserPosition: wrong discriminator (not a position account)");
  }
  return {
    owner: new PublicKey(data.subarray(8, 40)),
    vault: new PublicKey(data.subarray(40, 72)),
    shares: data.readBigUInt64LE(72),
    bump: data[80],
  };
}

// ---------------------------------------------------------------- amounts

/** "12.5" with 9 decimals -> 12_500_000_000n. Throws on too many decimals or junk. */
export function parseUnits(value: string, decimals: number): bigint {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) throw new Error(`Not a positive number: "${value}"`);
  const [whole, frac = ""] = v.split(".");
  if (frac.length > decimals) throw new Error(`Too many decimals (max ${decimals}): "${value}"`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

/** 12_500_000_000n with 9 decimals -> "12.5". */
export function formatUnits(value: bigint, decimals: number): string {
  if (decimals === 0) return value.toString();
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

// ---------------------------------------------------------------- environment

export function rpcUrl(): string {
  return process.env.RPC_URL || process.env.ANCHOR_PROVIDER_URL || clusterApiUrl("devnet");
}

export function loadKeypair(file?: string): Keypair {
  const p =
    file ||
    process.env.ANCHOR_WALLET ||
    process.env.WALLET ||
    path.join(os.homedir(), ".config", "solana", "id.json");
  const resolved = p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
  const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

/** Reads the IDL produced by `anchor build`. */
export function loadIdl(): any {
  const p = path.resolve(__dirname, "..", "target", "idl", "roma_vault.json");
  if (!fs.existsSync(p)) {
    throw new Error(`IDL not found at ${p}. Run \`anchor build\` in capstone/ first.`);
  }
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function programIdFromEnvOrIdl(): PublicKey {
  if (process.env.PROGRAM_ID) return new PublicKey(process.env.PROGRAM_ID);
  try {
    return new PublicKey(loadIdl().address);
  } catch {
    return new PublicKey(DEFAULT_PROGRAM_ID);
  }
}

/** Token-2022 or classic SPL Token, detected from the mint account owner. */
export async function detectTokenProgram(connection: Connection, mint: PublicKey): Promise<PublicKey> {
  const info = await connection.getAccountInfo(mint);
  if (!info) throw new Error(`Mint ${mint.toBase58()} not found on this cluster`);
  if (info.owner.equals(TOKEN_2022_PROGRAM_ID)) return TOKEN_2022_PROGRAM_ID;
  if (info.owner.equals(TOKEN_PROGRAM_ID)) return TOKEN_PROGRAM_ID;
  throw new Error(`Account ${mint.toBase58()} is not a token mint (owner ${info.owner.toBase58()})`);
}

export function explorerTx(sig: string, cluster = process.env.CLUSTER || "devnet"): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=${cluster}`;
}

export function explorerAddress(addr: PublicKey | string, cluster = process.env.CLUSTER || "devnet"): string {
  const a = typeof addr === "string" ? addr : addr.toBase58();
  return `https://explorer.solana.com/address/${a}?cluster=${cluster}`;
}

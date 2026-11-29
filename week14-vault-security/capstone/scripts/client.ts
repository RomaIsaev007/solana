/**
 * ROMA Vault CLI.
 *
 *   npm run client -- status
 *   npm run client -- deposit <amount>        # whole tokens, e.g. 12.5
 *   npm run client -- withdraw <shares|all>   # shares use the mint's decimals (first deposit is 1:1)
 *   npm run client -- pause | unpause         # authority only
 *   npm run client -- cap <n>                 # authority only, whole tokens, 0 = no cap
 *   npm run client -- sync                    # authority only, book tokens sent to the vault as yield
 *
 * Reads settings from the environment, falling back to .env.devnet written by setup-devnet.ts:
 *   VAULT_AUTHORITY (default: your wallet), PROGRAM_ID, RPC_URL, ANCHOR_WALLET.
 *
 * `status` decodes the vault and position bytes directly (scripts/common.ts) and works
 * without the IDL. The other commands need `anchor build` (target/idl/roma_vault.json).
 */
import * as fs from "fs";
import * as path from "path";
import { AnchorError, AnchorProvider, BN, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAccount, getAssociatedTokenAddressSync, getMint } from "@solana/spl-token";
import type { RomaVault } from "../target/types/roma_vault";
import {
  UserPositionData,
  VaultStateData,
  assetsForShares,
  decodeUserPosition,
  decodeVaultState,
  explorerAddress,
  explorerTx,
  findPositionPda,
  findVaultPda,
  formatUnits,
  loadIdl,
  loadKeypair,
  parseUnits,
  programIdFromEnvOrIdl,
  rpcUrl,
} from "./common";

const USAGE = `Usage: npm run client -- <command>

  status                 show vault, your position and balances
  deposit <amount>       deposit tokens (e.g. 10 or 2.5)
  withdraw <shares|all>  burn shares and receive tokens
  pause | unpause        authority only: stop / resume deposits
  cap <n>                authority only: set deposit cap in tokens (0 = no cap)
  sync                   authority only: book tokens sent straight to the vault as yield`;

/** Minimal .env loader so we don't need the dotenv package. Existing env wins. */
function loadEnvFile(file: string): void {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

interface Ctx {
  connection: Connection;
  payer: Keypair;
  programId: PublicKey;
  vault: PublicKey;
  state: VaultStateData;
  tokenProgram: PublicKey;
  decimals: number;
}

async function loadCtx(): Promise<Ctx> {
  const connection = new Connection(rpcUrl(), "confirmed");
  const payer = loadKeypair();
  const programId = programIdFromEnvOrIdl();
  const authority = process.env.VAULT_AUTHORITY ? new PublicKey(process.env.VAULT_AUTHORITY) : payer.publicKey;
  const [vault] = findVaultPda(authority, programId);

  const info = await connection.getAccountInfo(vault);
  if (!info) {
    throw new Error(
      `Vault ${vault.toBase58()} not found (authority ${authority.toBase58()}).\n` +
        "  Run `npm run setup:devnet` first or set VAULT_AUTHORITY."
    );
  }
  if (!info.owner.equals(programId)) {
    throw new Error(`Account ${vault.toBase58()} is not owned by program ${programId.toBase58()}`);
  }
  const state = decodeVaultState(info.data);
  const mintAcc = await connection.getAccountInfo(state.mint);
  if (!mintAcc) throw new Error(`Mint ${state.mint.toBase58()} not found`);
  const tokenProgram = mintAcc.owner;
  const decimals = (await getMint(connection, state.mint, "confirmed", tokenProgram)).decimals;
  return { connection, payer, programId, vault, state, tokenProgram, decimals };
}

function makeProgram(ctx: Ctx): Program<RomaVault> {
  const idl = loadIdl();
  idl.address = ctx.programId.toBase58();
  const provider = new AnchorProvider(ctx.connection, new Wallet(ctx.payer), { commitment: "confirmed" });
  return new Program<RomaVault>(idl, provider);
}

async function readPosition(ctx: Ctx, user: PublicKey): Promise<UserPositionData | null> {
  const [pos] = findPositionPda(ctx.vault, user, ctx.programId);
  const info = await ctx.connection.getAccountInfo(pos);
  return info ? decodeUserPosition(info.data) : null;
}

async function tokenBalance(ctx: Ctx, address: PublicKey): Promise<bigint> {
  try {
    return (await getAccount(ctx.connection, address, "confirmed", ctx.tokenProgram)).amount;
  } catch {
    return 0n;
  }
}

async function status(ctx: Ctx): Promise<void> {
  const s = ctx.state;
  const f = (v: bigint) => formatUnits(v, ctx.decimals);
  const held = await tokenBalance(ctx, s.vaultTokenAccount);
  const price = s.totalShares === 0n ? "1 (empty vault)" : (Number(s.totalAssets) / Number(s.totalShares)).toFixed(6);

  console.log("== Vault ==================================================");
  console.log(`address           ${ctx.vault.toBase58()}`);
  console.log(`program           ${ctx.programId.toBase58()}`);
  console.log(`authority         ${s.authority.toBase58()}`);
  console.log(`mint              ${s.mint.toBase58()} (${ctx.decimals} decimals)`);
  console.log(`token program     ${ctx.tokenProgram.toBase58()}`);
  console.log(`vault tokens      ${s.vaultTokenAccount.toBase58()}`);
  console.log(`paused            ${s.paused}`);
  console.log(`deposit cap       ${s.depositCap === 0n ? "none" : f(s.depositCap)}`);
  console.log(`total_assets      ${f(s.totalAssets)}   (on-chain accounting)`);
  console.log(`total_shares      ${f(s.totalShares)}`);
  console.log(`token balance     ${f(held)}   (unbooked: ${f(held - s.totalAssets)}${held > s.totalAssets ? ", run `sync` to book it" : ""})`);
  console.log(`price per share   ${price}`);
  console.log(`explorer          ${explorerAddress(ctx.vault)}`);

  const me = ctx.payer.publicKey;
  const pos = await readPosition(ctx, me);
  const ata = getAssociatedTokenAddressSync(s.mint, me, false, ctx.tokenProgram);
  console.log("== You ====================================================");
  console.log(`wallet            ${me.toBase58()}`);
  console.log(`wallet tokens     ${f(await tokenBalance(ctx, ata))}`);
  if (!pos) {
    console.log("position          none (deposit to create it)");
  } else {
    const value = s.totalShares === 0n ? 0n : assetsForShares(pos.shares, s.totalAssets, s.totalShares);
    console.log(`position          ${findPositionPda(ctx.vault, me, ctx.programId)[0].toBase58()}`);
    console.log(`shares            ${f(pos.shares)}`);
    console.log(`redeemable        ${f(value)} tokens`);
  }
}

async function deposit(ctx: Ctx, amountArg: string): Promise<void> {
  const amount = parseUnits(amountArg, ctx.decimals);
  if (amount === 0n) throw new Error("Amount must be greater than zero");
  if (ctx.state.paused) throw new Error("Vault is paused: deposits are disabled");
  if (ctx.state.depositCap > 0n && ctx.state.totalAssets + amount > ctx.state.depositCap) {
    throw new Error(`Deposit would exceed the cap (room left: ${formatUnits(ctx.state.depositCap - ctx.state.totalAssets, ctx.decimals)})`);
  }
  const program = makeProgram(ctx);
  const user = ctx.payer.publicKey;
  const sig = await program.methods
    .deposit(new BN(amount.toString()))
    .accountsPartial({
      user,
      mint: ctx.state.mint,
      vault: ctx.vault,
      vaultTokenAccount: ctx.state.vaultTokenAccount,
      userTokenAccount: getAssociatedTokenAddressSync(ctx.state.mint, user, false, ctx.tokenProgram),
      position: findPositionPda(ctx.vault, user, ctx.programId)[0],
      tokenProgram: ctx.tokenProgram,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log(`Deposited ${amountArg} -> ${explorerTx(sig)}`);
}

async function withdraw(ctx: Ctx, sharesArg: string): Promise<void> {
  const user = ctx.payer.publicKey;
  const pos = await readPosition(ctx, user);
  if (!pos || pos.shares === 0n) throw new Error("You have no shares in this vault");
  const shares = sharesArg === "all" ? pos.shares : parseUnits(sharesArg, ctx.decimals);
  if (shares === 0n) throw new Error("Shares must be greater than zero");
  if (shares > pos.shares) throw new Error(`Not enough shares (you have ${formatUnits(pos.shares, ctx.decimals)})`);

  const program = makeProgram(ctx);
  const sig = await program.methods
    .withdraw(new BN(shares.toString()))
    .accountsPartial({
      user,
      mint: ctx.state.mint,
      vault: ctx.vault,
      vaultTokenAccount: ctx.state.vaultTokenAccount,
      userTokenAccount: getAssociatedTokenAddressSync(ctx.state.mint, user, false, ctx.tokenProgram),
      position: findPositionPda(ctx.vault, user, ctx.programId)[0],
      tokenProgram: ctx.tokenProgram,
    })
    .rpc();
  console.log(`Withdrew ${formatUnits(shares, ctx.decimals)} shares -> ${explorerTx(sig)}`);
}

function requireAuthority(ctx: Ctx): void {
  if (!ctx.state.authority.equals(ctx.payer.publicKey)) {
    throw new Error(`Only the vault authority ${ctx.state.authority.toBase58()} can do this`);
  }
}

async function setPaused(ctx: Ctx, paused: boolean): Promise<void> {
  requireAuthority(ctx);
  const sig = await makeProgram(ctx)
    .methods.setPaused(paused)
    .accountsPartial({ authority: ctx.payer.publicKey, vault: ctx.vault })
    .rpc();
  console.log(`${paused ? "Paused" : "Unpaused"} -> ${explorerTx(sig)}`);
}

async function setCap(ctx: Ctx, capArg: string): Promise<void> {
  requireAuthority(ctx);
  const cap = parseUnits(capArg, ctx.decimals);
  const sig = await makeProgram(ctx)
    .methods.setDepositCap(new BN(cap.toString()))
    .accountsPartial({ authority: ctx.payer.publicKey, vault: ctx.vault })
    .rpc();
  console.log(`Cap set to ${cap === 0n ? "none" : capArg} -> ${explorerTx(sig)}`);
}

async function syncAssets(ctx: Ctx): Promise<void> {
  requireAuthority(ctx);
  if (ctx.state.totalShares === 0n) throw new Error("Vault has no shares yet: sync is only allowed after the first deposit");
  const held = await tokenBalance(ctx, ctx.state.vaultTokenAccount);
  const gained = held > ctx.state.totalAssets ? held - ctx.state.totalAssets : 0n;
  if (gained === 0n) {
    console.log("Nothing to sync: token balance equals total_assets");
    return;
  }
  const sig = await makeProgram(ctx)
    .methods.syncAssets()
    .accountsPartial({
      authority: ctx.payer.publicKey,
      vault: ctx.vault,
      vaultTokenAccount: ctx.state.vaultTokenAccount,
    })
    .rpc();
  const before = Number(ctx.state.totalAssets) / Number(ctx.state.totalShares);
  const after = Number(ctx.state.totalAssets + gained) / Number(ctx.state.totalShares);
  console.log(`Synced +${formatUnits(gained, ctx.decimals)} -> price per share ${before.toFixed(6)} -> ${after.toFixed(6)}`);
  console.log(`  tx ${explorerTx(sig)}`);
}

async function main(): Promise<void> {
  loadEnvFile(path.resolve(__dirname, "..", ".env.devnet"));
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(USAGE);
    return;
  }
  const needsArg = ["deposit", "withdraw", "cap"];
  if (needsArg.includes(cmd) && !arg) throw new Error(`"${cmd}" needs an argument\n\n${USAGE}`);

  const ctx = await loadCtx();
  switch (cmd) {
    case "status":
      return status(ctx);
    case "deposit":
      return deposit(ctx, arg);
    case "withdraw":
      return withdraw(ctx, arg);
    case "pause":
      return setPaused(ctx, true);
    case "unpause":
      return setPaused(ctx, false);
    case "cap":
      return setCap(ctx, arg);
    case "sync":
      return syncAssets(ctx);
    default:
      throw new Error(`Unknown command "${cmd}"\n\n${USAGE}`);
  }
}

main().catch((err) => {
  if (err instanceof AnchorError) {
    console.error(`Program error ${err.error.errorCode.code}: ${err.error.errorMessage}`);
  } else {
    console.error(err instanceof Error ? err.message : err);
  }
  process.exit(1);
});

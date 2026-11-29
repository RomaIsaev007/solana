/**
 * One-shot devnet setup for the ROMA Vault.
 *
 *   npm run setup:devnet                      # create a fresh Token-2022 "ROMA" test mint
 *   MINT=<mint address> npm run setup:devnet  # reuse an existing mint (e.g. the week-7 ROMA mint)
 *
 * Optional env:
 *   RPC_URL       devnet RPC (default https://api.devnet.solana.com)
 *   ANCHOR_WALLET keypair file (default ~/.config/solana/id.json)
 *   PROGRAM_ID    override the program id from target/idl/roma_vault.json
 *   CAP           deposit cap in whole tokens, 0 = no cap (default 1000000)
 *   DECIMALS      decimals for a newly created mint (default 9)
 *   SUPPLY        tokens minted to the wallet when a new mint is created (default 1000)
 *
 * Prerequisites: `anchor build` and `anchor deploy --provider.cluster devnet`.
 * Prints the addresses as KEY=value lines and writes them to .env.devnet.
 */
import * as fs from "fs";
import * as path from "path";
import { AnchorProvider, BN, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  createMint,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import type { RomaVault } from "../target/types/roma_vault";
import {
  decodeVaultState,
  detectTokenProgram,
  explorerAddress,
  explorerTx,
  findVaultPda,
  findVaultTokensPda,
  formatUnits,
  loadIdl,
  loadKeypair,
  parseUnits,
  rpcUrl,
} from "./common";

async function main(): Promise<void> {
  const connection = new Connection(rpcUrl(), "confirmed");
  const payer = loadKeypair();
  const provider = new AnchorProvider(connection, new Wallet(payer), { commitment: "confirmed" });

  const idl = loadIdl();
  if (process.env.PROGRAM_ID) idl.address = process.env.PROGRAM_ID;
  const program = new Program<RomaVault>(idl, provider);
  const programId = program.programId;

  console.log(`RPC        ${connection.rpcEndpoint}`);
  console.log(`Wallet     ${payer.publicKey.toBase58()}`);
  console.log(`Program    ${programId.toBase58()}`);

  const sol = await connection.getBalance(payer.publicKey);
  console.log(`Balance    ${(sol / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  if (sol < 0.05 * LAMPORTS_PER_SOL) {
    console.warn("! Low SOL balance. Run `solana airdrop 2` or use https://faucet.solana.com");
  }

  const programInfo = await connection.getAccountInfo(programId);
  if (!programInfo || !programInfo.executable) {
    throw new Error(
      `Program ${programId.toBase58()} is not deployed on this cluster.\n` +
        "  Run: anchor keys sync && anchor build && anchor deploy --provider.cluster devnet"
    );
  }

  // ---- mint ---------------------------------------------------------------------------------
  let mint: PublicKey;
  let tokenProgram: PublicKey;
  if (process.env.MINT) {
    mint = new PublicKey(process.env.MINT);
    tokenProgram = await detectTokenProgram(connection, mint);
    console.log(`Mint       ${mint.toBase58()} (reused from MINT)`);
  } else {
    tokenProgram = TOKEN_2022_PROGRAM_ID;
    const decimals = Number(process.env.DECIMALS ?? 9);
    const supply = parseUnits(process.env.SUPPLY ?? "1000", decimals);
    mint = await createMint(connection, payer, payer.publicKey, null, decimals, undefined, undefined, tokenProgram);
    const ata = await getOrCreateAssociatedTokenAccount(
      connection, payer, mint, payer.publicKey, false, "confirmed", undefined, tokenProgram
    );
    await mintTo(connection, payer, mint, ata.address, payer, supply, [], undefined, tokenProgram);
    console.log(`Mint       ${mint.toBase58()} (new Token-2022 test mint, ${formatUnits(supply, decimals)} minted)`);
  }
  const mintInfo = await getMint(connection, mint, "confirmed", tokenProgram);

  // ---- vault --------------------------------------------------------------------------------
  const [vault] = findVaultPda(payer.publicKey, programId);
  const [vaultTokens] = findVaultTokensPda(vault, programId);

  const existing = await connection.getAccountInfo(vault);
  if (existing) {
    const state = decodeVaultState(existing.data);
    if (!state.mint.equals(mint)) {
      throw new Error(
        `Vault ${vault.toBase58()} already exists for mint ${state.mint.toBase58()}.\n` +
          "  One vault per authority: rerun with MINT=" + state.mint.toBase58() + " or use another wallet."
      );
    }
    console.log(`Vault      ${vault.toBase58()} (already initialized, reusing)`);
  } else {
    const cap = parseUnits(process.env.CAP ?? "1000000", mintInfo.decimals);
    const sig = await program.methods
      .initializeVault(new BN(cap.toString()))
      .accountsPartial({
        authority: payer.publicKey,
        mint,
        vault,
        vaultTokenAccount: vaultTokens,
        tokenProgram,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log(`Vault      ${vault.toBase58()} (initialized, cap ${formatUnits(cap, mintInfo.decimals)})`);
    console.log(`  tx       ${explorerTx(sig)}`);
  }

  // ---- output -------------------------------------------------------------------------------
  const lines = [
    "CLUSTER=devnet",
    `RPC_URL=${connection.rpcEndpoint}`,
    `PROGRAM_ID=${programId.toBase58()}`,
    `MINT=${mint.toBase58()}`,
    `TOKEN_PROGRAM=${tokenProgram.toBase58()}`,
    `DECIMALS=${mintInfo.decimals}`,
    `VAULT_AUTHORITY=${payer.publicKey.toBase58()}`,
    `VAULT=${vault.toBase58()}`,
    `VAULT_TOKEN_ACCOUNT=${vaultTokens.toBase58()}`,
  ];
  const out = path.resolve(__dirname, "..", ".env.devnet");
  fs.writeFileSync(out, lines.join("\n") + "\n");

  console.log("\n# --- copy into the dApp Devnet settings or your shell ---");
  console.log(lines.join("\n"));
  console.log(`\nSaved to ${out}`);
  console.log(`Explorer: ${explorerAddress(vault)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

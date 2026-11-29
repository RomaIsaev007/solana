/**
 * ROMA Vault — Anchor integration tests (Token-2022).
 *
 * Run with:   anchor test --provider.cluster localnet
 * (Anchor.toml defaults to devnet; the flag starts a local validator instead.)
 *
 * Requires `anchor build` first: the typed client comes from target/types/roma_vault.ts.
 *
 * About "yield": the vault tracks `total_assets` in its own state (see state.rs). A plain
 * SPL transfer into the vault token account is invisible to the program until the authority
 * calls `sync_assets`, which books the surplus (balance - total_assets) into `total_assets`.
 * From then on every share is worth more: new deposits get fewer shares, withdrawals pay more.
 * sync_assets never decreases total_assets and needs total_shares > 0.
 */
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccount,
  createMint,
  getAccount,
  mintTo,
  transferChecked,
} from "@solana/spl-token";
import { expect } from "chai";
import { RomaVault } from "../target/types/roma_vault";
import {
  assetsForShares,
  decodeUserPosition,
  decodeVaultState,
  findPositionPda,
  findVaultPda,
  findVaultTokensPda,
  sharesForDeposit,
} from "../scripts/common";

const DECIMALS = 9;
const ONE = 10n ** BigInt(DECIMALS); // 1 ROMA in base units
const roma = (n: number | bigint): bigint => BigInt(n) * ONE;
const bn = (v: bigint): BN => new BN(v.toString());
const big = (v: BN): bigint => BigInt(v.toString());

/** Awaits a tx that must fail and checks the Anchor error code name. */
async function expectAnchorError(tx: Promise<unknown>, codes: string[]): Promise<string> {
  let err: any;
  try {
    await tx;
  } catch (e) {
    err = e;
  }
  if (!err) expect.fail(`expected one of [${codes.join(", ")}], but tx succeeded`);
  const code: string | undefined =
    err?.error?.errorCode?.code ??
    (err?.logs ? anchor.AnchorError.parse(err.logs)?.error.errorCode.code : undefined);
  expect(codes, `unexpected error: ${code ?? String(err)}`).to.include(code);
  return code as string;
}

describe("roma-vault", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.RomaVault as Program<RomaVault>;
  const connection = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;
  const authority = provider.wallet.publicKey;

  const alice = Keypair.generate();
  const bob = Keypair.generate();
  const tokenProgram = TOKEN_2022_PROGRAM_ID;

  let mint: PublicKey;
  let otherMint: PublicKey;
  let vault: PublicKey;
  let vaultTokens: PublicKey;
  let aliceAta: PublicKey;
  let bobAta: PublicKey;
  let authorityAta: PublicKey;
  let bobOtherAta: PublicKey;
  let alicePos: PublicKey;
  let bobPos: PublicKey;

  const INITIAL_CAP = roma(1_000);
  const DONATION = roma(25);

  // ---- small helpers ------------------------------------------------------------------------

  const fetchVault = () => program.account.vaultState.fetch(vault);
  const fetchPosition = (p: PublicKey) => program.account.userPosition.fetch(p);
  const tokenBalance = async (ata: PublicKey) =>
    (await getAccount(connection, ata, "confirmed", tokenProgram)).amount;

  const deposit = (user: Keypair, ata: PublicKey, amount: bigint) =>
    program.methods
      .deposit(bn(amount))
      .accountsPartial({
        user: user.publicKey,
        mint,
        vault,
        vaultTokenAccount: vaultTokens,
        userTokenAccount: ata,
        position: findPositionPda(vault, user.publicKey, program.programId)[0],
        tokenProgram,
        systemProgram: SystemProgram.programId,
      })
      .signers([user])
      .rpc();

  const withdraw = (user: Keypair, ata: PublicKey, shares: bigint, position?: PublicKey) =>
    program.methods
      .withdraw(bn(shares))
      .accountsPartial({
        user: user.publicKey,
        mint,
        vault,
        vaultTokenAccount: vaultTokens,
        userTokenAccount: ata,
        position: position ?? findPositionPda(vault, user.publicKey, program.programId)[0],
        tokenProgram,
      })
      .signers([user])
      .rpc();

  const setPaused = (paused: boolean, signer?: Keypair) => {
    const b = program.methods
      .setPaused(paused)
      .accountsPartial({ authority: signer ? signer.publicKey : authority, vault });
    return signer ? b.signers([signer]).rpc() : b.rpc();
  };

  const setCap = (cap: bigint, signer?: Keypair) => {
    const b = program.methods
      .setDepositCap(bn(cap))
      .accountsPartial({ authority: signer ? signer.publicKey : authority, vault });
    return signer ? b.signers([signer]).rpc() : b.rpc();
  };

  const syncAssets = (signer?: Keypair) => {
    const b = program.methods
      .syncAssets()
      .accountsPartial({ authority: signer ? signer.publicKey : authority, vault, vaultTokenAccount: vaultTokens });
    return signer ? b.signers([signer]).rpc() : b.rpc();
  };

  // ---- setup: SOL for test users, Token-2022 mint, ATAs ----------------------------------------

  before(async () => {
    // Fund users from the provider wallet (works on localnet and devnet, no airdrop limits).
    const fund = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: authority, toPubkey: alice.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: authority, toPubkey: bob.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL })
    );
    await provider.sendAndConfirm(fund);

    mint = await createMint(connection, payer, authority, null, DECIMALS, undefined, undefined, tokenProgram);
    otherMint = await createMint(connection, payer, authority, null, DECIMALS, undefined, undefined, tokenProgram);

    aliceAta = await createAssociatedTokenAccount(connection, payer, mint, alice.publicKey, undefined, tokenProgram);
    bobAta = await createAssociatedTokenAccount(connection, payer, mint, bob.publicKey, undefined, tokenProgram);
    authorityAta = await createAssociatedTokenAccount(connection, payer, mint, authority, undefined, tokenProgram);
    bobOtherAta = await createAssociatedTokenAccount(connection, payer, otherMint, bob.publicKey, undefined, tokenProgram);

    await mintTo(connection, payer, mint, aliceAta, payer, roma(500), [], undefined, tokenProgram);
    await mintTo(connection, payer, mint, bobAta, payer, roma(500), [], undefined, tokenProgram);
    await mintTo(connection, payer, mint, authorityAta, payer, roma(100), [], undefined, tokenProgram);
    await mintTo(connection, payer, otherMint, bobOtherAta, payer, roma(100), [], undefined, tokenProgram);

    [vault] = findVaultPda(authority, program.programId);
    [vaultTokens] = findVaultTokensPda(vault, program.programId);
    [alicePos] = findPositionPda(vault, alice.publicKey, program.programId);
    [bobPos] = findPositionPda(vault, bob.publicKey, program.programId);
  });

  // ---- initialize -------------------------------------------------------------------------------

  it("initializes the vault with a deposit cap", async () => {
    await program.methods
      .initializeVault(bn(INITIAL_CAP))
      .accountsPartial({
        authority,
        mint,
        vault,
        vaultTokenAccount: vaultTokens,
        tokenProgram,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const v = await fetchVault();
    expect(v.authority.toBase58()).to.eq(authority.toBase58());
    expect(v.mint.toBase58()).to.eq(mint.toBase58());
    expect(v.vaultTokenAccount.toBase58()).to.eq(vaultTokens.toBase58());
    expect(big(v.totalAssets)).to.eq(0n);
    expect(big(v.totalShares)).to.eq(0n);
    expect(big(v.depositCap)).to.eq(INITIAL_CAP);
    expect(v.paused).to.eq(false);

    // The vault token account is a Token-2022 account owned by the vault PDA.
    const vta = await getAccount(connection, vaultTokens, "confirmed", tokenProgram);
    expect(vta.owner.toBase58()).to.eq(vault.toBase58());
    expect(vta.mint.toBase58()).to.eq(mint.toBase58());

    // The raw decoder used by scripts/client.ts agrees with the Anchor coder.
    const raw = await connection.getAccountInfo(vault);
    const decoded = decodeVaultState(raw!.data);
    expect(decoded.depositCap).to.eq(INITIAL_CAP);
    expect(decoded.bump).to.eq(v.bump);
  });

  it("cannot initialize the same vault twice", async () => {
    let failed = false;
    try {
      await program.methods
        .initializeVault(bn(0n))
        .accountsPartial({
          authority,
          mint,
          vault,
          vaultTokenAccount: vaultTokens,
          tokenProgram,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (e: any) {
      failed = true;
      // `init` fails inside the System Program ("already in use"), not with an Anchor code.
      const text = `${JSON.stringify(e?.logs ?? [])} ${e?.message ?? String(e)}`;
      expect(text).to.match(/already in use/);
    }
    expect(failed).to.eq(true);
  });

  // ---- deposits ---------------------------------------------------------------------------------

  it("alice deposits 100 ROMA and gets 100 shares (first deposit is 1:1)", async () => {
    await deposit(alice, aliceAta, roma(100));

    const pos = await fetchPosition(alicePos);
    expect(pos.owner.toBase58()).to.eq(alice.publicKey.toBase58());
    expect(pos.vault.toBase58()).to.eq(vault.toBase58());
    expect(big(pos.shares)).to.eq(roma(100));

    const v = await fetchVault();
    expect(big(v.totalAssets)).to.eq(roma(100));
    expect(big(v.totalShares)).to.eq(roma(100));
    expect(await tokenBalance(vaultTokens)).to.eq(roma(100));
    expect(await tokenBalance(aliceAta)).to.eq(roma(400));

    const raw = await connection.getAccountInfo(alicePos);
    expect(decodeUserPosition(raw!.data).shares).to.eq(roma(100));
  });

  it("bob deposits 50 ROMA and gets shares by the on-chain formula", async () => {
    const before = await fetchVault();
    const expected = sharesForDeposit(roma(50), big(before.totalAssets), big(before.totalShares));

    await deposit(bob, bobAta, roma(50));

    const pos = await fetchPosition(bobPos);
    expect(big(pos.shares)).to.eq(expected);
    const v = await fetchVault();
    expect(big(v.totalAssets)).to.eq(roma(150));
    expect(big(v.totalShares)).to.eq(roma(100) + expected);
  });

  it("a second deposit reuses the position (init_if_needed does not reset it)", async () => {
    await deposit(alice, aliceAta, roma(10));
    const pos = await fetchPosition(alicePos);
    expect(big(pos.shares)).to.eq(roma(110));
    expect(pos.owner.toBase58()).to.eq(alice.publicKey.toBase58());
  });

  // ---- "yield" / donation -----------------------------------------------------------------------

  it("a direct transfer into the vault token account does NOT change total_assets (until sync)", async () => {
    const before = await fetchVault();
    await transferChecked(
      connection, payer, authorityAta, mint, vaultTokens, payer, DONATION, DECIMALS, [], undefined, tokenProgram
    );
    const after = await fetchVault();

    // Accounting is unchanged — the program has not seen this transfer yet.
    expect(big(after.totalAssets)).to.eq(big(before.totalAssets));
    expect(big(after.totalShares)).to.eq(big(before.totalShares));
    // ...but the real token balance is higher by exactly the donation.
    expect(await tokenBalance(vaultTokens)).to.eq(big(after.totalAssets) + DONATION);
  });

  it("a non-authority cannot sync assets", async () => {
    await expectAnchorError(syncAssets(bob), ["ConstraintSeeds", "Unauthorized"]);
    const v = await fetchVault();
    expect(await tokenBalance(vaultTokens)).to.eq(big(v.totalAssets) + DONATION); // still unbooked
  });

  it("authority sync_assets books the donation as yield: share price > 1", async () => {
    const before = await fetchVault();
    await syncAssets();
    const after = await fetchVault();

    expect(big(after.totalAssets)).to.eq(big(before.totalAssets) + DONATION);
    expect(big(after.totalShares)).to.eq(big(before.totalShares)); // no new shares
    expect(await tokenBalance(vaultTokens)).to.eq(big(after.totalAssets)); // fully booked
    expect(big(after.totalAssets) > big(after.totalShares)).to.eq(true); // price > 1

    // 160 shares now back 185 ROMA: alice's 110 shares are worth more than 110 ROMA.
    const aliceValue = assetsForShares(roma(110), big(after.totalAssets), big(after.totalShares));
    expect(aliceValue > roma(110)).to.eq(true);
  });

  it("sync_assets never decreases total_assets (no surplus -> no change)", async () => {
    const before = await fetchVault();
    await syncAssets();
    const after = await fetchVault();
    expect(big(after.totalAssets)).to.eq(big(before.totalAssets));
    expect(big(after.totalShares)).to.eq(big(before.totalShares));
  });

  it("after yield, a new deposit gets fewer shares than tokens", async () => {
    const v = await fetchVault();
    const expectedShares = sharesForDeposit(roma(20), big(v.totalAssets), big(v.totalShares));
    expect(expectedShares < roma(20)).to.eq(true);

    const bobBefore = big((await fetchPosition(bobPos)).shares);
    await deposit(bob, bobAta, roma(20));
    const bobAfter = big((await fetchPosition(bobPos)).shares);
    expect(bobAfter - bobBefore).to.eq(expectedShares);

    const after = await fetchVault();
    expect(big(after.totalAssets)).to.eq(big(v.totalAssets) + roma(20));
    expect(big(after.totalShares)).to.eq(big(v.totalShares) + expectedShares);
  });

  it("after yield, a 1-base-unit deposit mints 0 shares and is rejected (ZeroShares)", async () => {
    const v = await fetchVault();
    expect(sharesForDeposit(1n, big(v.totalAssets), big(v.totalShares))).to.eq(0n);
    await expectAnchorError(deposit(alice, aliceAta, 1n), ["ZeroShares"]);
  });

  it("share math mirror: worked example from docs/ARCHITECTURE.md", () => {
    // Same numbers as the unit tests in math.rs — a vault where 1 share = 2 tokens.
    expect(sharesForDeposit(500n, 2_000n, 1_000n)).to.eq(250n);
    expect(assetsForShares(250n, 2_500n, 1_250n)).to.eq(500n);
    // Rounding always goes down, i.e. in favour of the vault.
    expect(sharesForDeposit(1n, 3n, 2n)).to.eq(0n);
    expect(assetsForShares(1n, 2n, 3n)).to.eq(0n);
  });

  // ---- withdraw ---------------------------------------------------------------------------------

  it("after yield, alice withdraws 40 shares and receives more than 40 ROMA", async () => {
    const v = await fetchVault();
    const expectedAmount = assetsForShares(roma(40), big(v.totalAssets), big(v.totalShares));
    expect(expectedAmount > roma(40)).to.eq(true);
    const balBefore = await tokenBalance(aliceAta);

    await withdraw(alice, aliceAta, roma(40));

    expect((await tokenBalance(aliceAta)) - balBefore).to.eq(expectedAmount);
    expect(big((await fetchPosition(alicePos)).shares)).to.eq(roma(70));
    const after = await fetchVault();
    expect(big(after.totalAssets)).to.eq(big(v.totalAssets) - expectedAmount);
    expect(big(after.totalShares)).to.eq(big(v.totalShares) - roma(40));
  });

  // ---- input validation -------------------------------------------------------------------------

  it("rejects a zero deposit (InvalidAmount)", async () => {
    await expectAnchorError(deposit(alice, aliceAta, 0n), ["InvalidAmount"]);
  });

  it("rejects a zero withdraw (InvalidAmount)", async () => {
    await expectAnchorError(withdraw(alice, aliceAta, 0n), ["InvalidAmount"]);
  });

  it("rejects withdrawing more shares than the position holds (InsufficientShares)", async () => {
    const shares = big((await fetchPosition(alicePos)).shares);
    await expectAnchorError(withdraw(alice, aliceAta, shares + 1n), ["InsufficientShares"]);
  });

  it("rejects a deposit with a different mint (has_one = mint)", async () => {
    const tx = program.methods
      .deposit(bn(roma(1)))
      .accountsPartial({
        user: bob.publicKey,
        mint: otherMint,
        vault,
        vaultTokenAccount: vaultTokens,
        userTokenAccount: bobOtherAta,
        position: bobPos,
        tokenProgram,
        systemProgram: SystemProgram.programId,
      })
      .signers([bob])
      .rpc();
    await expectAnchorError(tx, ["ConstraintHasOne"]);
  });

  // ---- deposit cap ------------------------------------------------------------------------------

  it("enforces the deposit cap (CapExceeded) and accepts a deposit exactly at the cap", async () => {
    const ta = big((await fetchVault()).totalAssets);
    await setCap(ta + roma(5));

    await expectAnchorError(deposit(bob, bobAta, roma(5) + 1n), ["CapExceeded"]);
    await deposit(bob, bobAta, roma(5)); // new_total == cap is allowed
    expect(big((await fetchVault()).totalAssets)).to.eq(ta + roma(5));

    await expectAnchorError(deposit(bob, bobAta, 1n), ["CapExceeded"]);
  });

  it("cap = 0 means no cap", async () => {
    await setCap(0n);
    expect(big((await fetchVault()).depositCap)).to.eq(0n);
    await deposit(bob, bobAta, roma(1));
  });

  // ---- admin access control ---------------------------------------------------------------------

  it("a non-authority cannot pause the vault", async () => {
    // Bob signs as `authority`. The vault PDA seeds use the signer key, so Anchor's seeds
    // check fails first (ConstraintSeeds); `has_one = authority @ Unauthorized` is the
    // second line of defence. Either way the call is rejected.
    await expectAnchorError(setPaused(true, bob), ["ConstraintSeeds", "Unauthorized"]);
    expect((await fetchVault()).paused).to.eq(false);
  });

  it("a non-authority cannot change the cap", async () => {
    await expectAnchorError(setCap(1n, bob), ["ConstraintSeeds", "Unauthorized"]);
    expect(big((await fetchVault()).depositCap)).to.eq(0n);
  });

  // ---- pause ------------------------------------------------------------------------------------

  it("pause blocks deposits (VaultPaused) but still allows withdrawals", async () => {
    await setPaused(true);
    expect((await fetchVault()).paused).to.eq(true);

    await expectAnchorError(deposit(alice, aliceAta, roma(1)), ["VaultPaused"]);

    // Users are never trapped: withdraw works while paused.
    const sharesBefore = big((await fetchPosition(alicePos)).shares);
    await withdraw(alice, aliceAta, roma(10));
    expect(big((await fetchPosition(alicePos)).shares)).to.eq(sharesBefore - roma(10));

    await setPaused(false);
    await deposit(alice, aliceAta, roma(1));
  });

  // ---- position ownership -----------------------------------------------------------------------

  it("bob cannot withdraw using alice's position", async () => {
    // Position PDA = ["position", vault, user]. Passing alice's PDA while bob signs breaks
    // the seeds check; `position.owner == user @ Unauthorized` backs it up.
    await expectAnchorError(withdraw(bob, bobAta, roma(1), alicePos), ["ConstraintSeeds", "Unauthorized"]);
  });

  it("alice cannot redirect her withdrawal into bob's token account", async () => {
    // user_token_account has `token::authority = user`.
    await expectAnchorError(withdraw(alice, bobAta, roma(1)), ["ConstraintTokenOwner"]);
  });

  it("a wallet without a position cannot withdraw", async () => {
    const eve = Keypair.generate();
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: authority, toPubkey: eve.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })
      )
    );
    const eveAta = await createAssociatedTokenAccount(connection, payer, mint, eve.publicKey, undefined, tokenProgram);
    await expectAnchorError(withdraw(eve, eveAta, 1n), ["AccountNotInitialized"]);
  });

  // ---- full exit --------------------------------------------------------------------------------

  it("everyone exits: shares and assets go to zero, the yield was shared by the depositors", async () => {
    const aliceShares = big((await fetchPosition(alicePos)).shares);
    const bobShares = big((await fetchPosition(bobPos)).shares);
    await withdraw(alice, aliceAta, aliceShares);
    await withdraw(bob, bobAta, bobShares);

    const v = await fetchVault();
    expect(big(v.totalAssets)).to.eq(0n);
    expect(big(v.totalShares)).to.eq(0n);
    // The last withdrawal pays out exactly the remaining total_assets, and the donation was
    // booked, so nothing is left behind.
    expect(await tokenBalance(vaultTokens)).to.eq(0n);

    // Both started with 500 ROMA; together they now hold 500 + 500 + the 25 ROMA of yield.
    const aliceEnd = await tokenBalance(aliceAta);
    const bobEnd = await tokenBalance(bobAta);
    expect(aliceEnd + bobEnd).to.eq(roma(1_025));
    expect(aliceEnd > roma(500)).to.eq(true);
    expect(bobEnd > roma(500)).to.eq(true);
  });

  it("sync_assets with zero shares fails (InsufficientShares): donations can't inflate an empty vault", async () => {
    await transferChecked(
      connection, payer, authorityAta, mint, vaultTokens, payer, 1n, DECIMALS, [], undefined, tokenProgram
    );
    await expectAnchorError(syncAssets(), ["InsufficientShares"]);
    expect(big((await fetchVault()).totalAssets)).to.eq(0n);
  });
});

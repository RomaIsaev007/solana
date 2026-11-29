# ROMA Vault — Security Review

> Scope: `programs/roma-vault/src/*.rs` at v1.0.0 (Anchor 0.30.1).
> Line numbers refer to `lib.rs` unless another file is named.
> This is a student self-review, not a professional audit. The program has **not** been audited
> and must not hold real value.

## 1. Threat model

| Actor | Can do | Must NOT be able to |
|---|---|---|
| Depositor | deposit own tokens, withdraw own shares | take someone else's shares or tokens, mint shares without paying, withdraw more than owed |
| Other user / attacker | send any accounts and any args to any instruction, send tokens to the vault | redirect withdrawals, use a fake vault / mint / token account, pause the vault, change the cap, move the share price |
| Vault authority | pause deposits, change the cap, book yield (`sync_assets`) | move user funds, block withdrawals, lower the share price |
| Mint authority (outside the program) | mint / freeze per Token-2022 rules | — (trust assumption, see limitations) |

Assets at risk: tokens in the vault token account (`["vault_tokens", vault]`) and the share
balances in `UserPosition` accounts.

## 2. Checklist mapped to code

### 2.1 Signer checks

| Check | Where | Status |
|---|---|---|
| `initialize_vault` signed by the authority who pays and becomes admin | `lib.rs:213-214` `authority: Signer` | ✅ |
| `deposit` signed by the user whose tokens move | `lib.rs:245-246` `user: Signer` + CPI authority = `user` (`lib.rs:76`) | ✅ |
| `withdraw` signed by the position owner | `lib.rs:286-287` `user: Signer` | ✅ |
| admin instructions signed by the authority | `lib.rs:326` (`AdminOnly`), `lib.rs:339` (`SyncAssets`) `authority: Signer` | ✅ |
| outgoing transfers signed only by the vault PDA | `lib.rs:125-137` `new_with_signer` with `["vault", authority, bump]` | ✅ |

### 2.2 `has_one` / ownership relations

| Check | Where | Status |
|---|---|---|
| vault ↔ mint | `lib.rs:253`, `lib.rs:294` `has_one = mint` | ✅ test: *rejects a deposit with a different mint* |
| vault ↔ vault token account | `lib.rs:254`, `lib.rs:295` `has_one = vault_token_account` | ✅ |
| position ↔ vault | `lib.rs:314` `has_one = vault` | ✅ |
| position ↔ user | `lib.rs:315` `constraint = position.owner == user.key() @ Unauthorized` | ✅ test: *bob cannot withdraw using alice's position* |
| vault ↔ admin | `lib.rs:330`, `lib.rs:343` `has_one = authority @ Unauthorized` | ✅ tests: *a non-authority cannot pause / change the cap / sync assets* |
| `sync_assets` reads the vault's own token account | `lib.rs:344` `has_one = vault_token_account` | ✅ |
| user token account belongs to the signer | `lib.rs:266`, `lib.rs:307` `token::authority = user` | ✅ test: *alice cannot redirect her withdrawal into bob's token account* |

### 2.3 PDA seeds and bumps

| Check | Where | Status |
|---|---|---|
| vault = `["vault", authority]`, canonical bump stored | `lib.rs:223-224`, `lib.rs:40` | ✅ |
| vault token account = `["vault_tokens", vault]`, bump stored | `lib.rs:231-232`, `lib.rs:41` | ✅ |
| vault re-derived on every call with the **stored** bump | `lib.rs:255-256`, `296-297`, `331-332`, `345-346` | ✅ |
| position = `["position", vault, user]` | `lib.rs:275`, `316-317` | ✅ |

Note on error names: in Anchor 0.30 the `seeds` constraint is checked before `has_one` / custom
`constraint`s on the same account. Because the vault and position PDAs include the signer key, a
wrong signer is normally rejected with **`ConstraintSeeds`** first; `Unauthorized` is the second
line of defence (same for `set_paused`, `set_deposit_cap` and `sync_assets`). The tests accept either code for these cases.

### 2.4 Mint and token-program checks

| Check | Where | Status |
|---|---|---|
| mint is owned by the passed token program | `lib.rs:216`, `248`, `289` `mint::token_program = token_program` | ✅ |
| token program is SPL Token or Token-2022 only | `Interface<'info, TokenInterface>` (`lib.rs:239`, `280`, `321`) | ✅ |
| user token account: right mint, right owner, right program | `lib.rs:263-268`, `304-309` | ✅ |
| vault token account: created by the program with `token::mint`, `token::authority = vault` | `lib.rs:228-237` | ✅ |
| `transfer_checked` (decimals verified by the token program) instead of `transfer` | `lib.rs:69-81`, `128-141` | ✅ |

### 2.5 Arithmetic

| Check | Where | Status |
|---|---|---|
| all adds/subs on state are `checked_*` → `MathOverflow` | `lib.rs:58-61`, `89-99`, `144-157` | ✅ |
| products computed in `u128` with `checked_mul`, result via `u64::try_from` | `math.rs:13-17`, `math.rs:23-27` | ✅ |
| division by zero impossible | `math.rs:10` (deposit branch), `math.rs:22` `require!(total_shares > 0)` | ✅ |
| `sync_assets` subtraction `balance - total_assets` cannot underflow: guarded by `balance > total_assets` | `lib.rs:187-188` | ✅ |
| release build keeps overflow checks | `Cargo.toml` `[profile.release] overflow-checks = true` | ✅ |

### 2.6 Rounding favours the vault

| Check | Where | Status |
|---|---|---|
| shares minted round down | `math.rs:13-16` integer division | ✅ |
| tokens paid out round down | `math.rs:23-26` | ✅ |
| zero-share deposit rejected (reachable once price > 1) | `lib.rs:66-67` `ZeroShares` | ✅ test: *a 1-base-unit deposit … (ZeroShares)* |
| zero-token withdraw rejected | `lib.rs:122-123` `InvalidAmount` | ✅ |
| unit test | `math.rs:47` `rounding_favours_vault` | ✅ |

### 2.7 Pause does not trap funds

| Check | Where | Status |
|---|---|---|
| `deposit` checks `paused` | `lib.rs:56` | ✅ test: *pause blocks deposits…* |
| `withdraw` does **not** check `paused` | `lib.rs:112-168` (doc comment `lib.rs:113`) | ✅ same test withdraws while paused |
| authority has no instruction that moves tokens or edits positions (`sync_assets` only raises `total_assets`) | whole `#[program]` block, `lib.rs:183-198` | ✅ |

### 2.8 Input validation

| Check | Where | Status |
|---|---|---|
| `amount > 0` | `lib.rs:54` | ✅ test |
| `shares > 0` | `lib.rs:115` | ✅ test |
| `position.shares >= shares` | `lib.rs:116-119` | ✅ test |
| deposit cap (0 = none), compared against the *new* total | `lib.rs:58-64` | ✅ test (exactly-at-cap passes, +1 base unit fails) |

### 2.9 Checks-effects ordering

State is updated after the CPI in both `deposit` and `withdraw`. This is safe on Solana: the
token program cannot re-enter `roma_vault` (Token-2022 transfer hooks are not supported here,
see limitations), and if any later step fails the whole transaction — including the CPI —
is rolled back.

## 3. `init_if_needed` re-initialization analysis

`deposit` creates the position with `init_if_needed` (`lib.rs:271-277`). The usual risk is that an
attacker resets an existing account's state. Why that does not happen here:

1. **Anchor only initializes if the account is empty.** If it already exists, Anchor checks the
   owner (this program), the discriminator (`UserPosition`) and the PDA seeds, then deserializes
   it unchanged.
2. **The handler writes identity fields only once.** `owner`, `vault`, `bump` are set only when
   `position.owner == Pubkey::default()` (`lib.rs:84-88`); `shares` is always *added to*
   (`lib.rs:89-92`), never overwritten.
3. **Nobody else can create that address.** The PDA `["position", vault, user]` has no private key,
   so only `roma_vault` can allocate it; the seeds also bind it to exactly one user.
4. **No close instruction exists**, so there is no "close then revive with stale data" path.
5. A position whose shares went back to 0 keeps its `owner`, so the next deposit simply adds shares.

Residual risk: if a future version adds a `close_position` instruction, it must zero the data
and the identity fields, otherwise step 2 would skip re-setting `owner`. Test:
*a second deposit reuses the position (init_if_needed does not reset it)*.

## 3a. `sync_assets` analysis (yield booking)

`sync_assets` (`lib.rs:183-198`, context `SyncAssets` at `lib.rs:337-351`) sets
`total_assets = vault_token_account.amount` when the balance is higher. It is the only way the
share price can change.

| Property | Where | Why it matters |
|---|---|---|
| Authority only | `lib.rs:339` signer, `lib.rs:343` `has_one = authority @ Unauthorized`, `lib.rs:345-346` seeds | random users can't decide when donations become "yield" |
| Reads the vault's **own** token account | `lib.rs:344` `has_one = vault_token_account` | can't pass a richer account to inflate `total_assets` |
| Never decreases `total_assets` | `lib.rs:187` `if balance > vault.total_assets` | can't be used to lower the price and buy shares cheap |
| Needs existing shares | `lib.rs:186` `require!(total_shares > 0, InsufficientShares)` | blocks the empty-vault inflation attack below |
| Event | `lib.rs:190-195` `AssetsSynced { gained, … }` | every price change is visible to indexers |

**First-depositor / donation inflation attack — mitigated.** In ERC-4626 vaults that read the live
balance, an attacker deposits 1 unit, donates a large amount, and the next depositor's shares round
to 0, so the attacker takes their tokens. Here (1) donations do nothing until the authority books
them, and (2) booking is refused while `total_shares == 0`. Residual risk: the authority itself
(or someone the authority cooperates with) could be the first depositor and then sync a large
donation; with honest authority this is not exploitable, and `ZeroShares` stops victims from
depositing into a position that would get 0 shares (the transaction fails instead of losing funds).
Tests: *sync_assets with zero shares fails*, *a non-authority cannot sync assets*.

**`ZeroShares` is now reachable.** Once the price is above 1, a deposit smaller than one share's
price mints 0 shares and is rejected rather than silently donated. Tested.

**Authority trust & timing.** The authority chooses *when* to sync. Unbooked yield is visible
on-chain (`balance − total_assets`), so anyone who deposits right before a sync and withdraws right
after captures part of yield earned before they arrived ("just-in-time" deposit). The authority
could do the same. Mitigations not yet implemented: sync often (small steps), pause deposits
before syncing, or stream yield over time.

**Losses are not reflected.** Because sync never decreases `total_assets`, a real loss of tokens
(e.g. a Token-2022 permanent delegate pulling funds) would leave `total_assets > balance`; the last
withdrawers would fail at the token transfer. With a plain mint the program itself never lets the
balance drop below `total_assets`.

## 4. Attacks considered

| Attack | Result |
|---|---|
| Pass a fake `VaultState` owned by another program | `Account<VaultState>` checks owner + discriminator → rejected |
| Pass a different vault token account (e.g. attacker's) | `has_one = vault_token_account` → `ConstraintHasOne` |
| Deposit a worthless mint into the ROMA vault | `has_one = mint` → `ConstraintHasOne` (tested) |
| Withdraw into someone else's token account | `token::authority = user` → `ConstraintTokenOwner` (tested) |
| Burn another user's shares | position seeds include `user` → `ConstraintSeeds` (tested) |
| Pause someone else's vault / change cap / sync | seeds `["vault", signer]` + `has_one = authority` (tested) |
| First-depositor / donation inflation attack | mitigated: donations count only after an authority `sync_assets`, which is refused while `total_shares == 0` (tested) |
| Sync with a fake / richer token account | `has_one = vault_token_account` → `ConstraintHasOne` |
| Lower the price to buy cheap shares | `sync_assets` never decreases `total_assets` |
| Just-in-time deposit around a sync | **not prevented** — see §3a and limitation 2 |
| Rounding drain (many tiny deposits/withdrawals) | rounding down + `ZeroShares` / `InvalidAmount` guards |
| u64 overflow on big amounts | `u128` math + `checked_*` + `MathOverflow` |
| Re-initialize the vault | `init` on an existing PDA fails in the System Program (tested) |

## 5. Known limitations (honest list)

1. **`total_assets` is booked, not live.** Tokens sent directly to the vault token account count
   only after the authority calls `sync_assets`; until then they are not anyone's. There is no
   on-chain yield strategy — yield must be sent in from outside.
2. **The authority key is a single point of trust.** One keypair can pause deposits, change the
   cap and decide when yield is booked (timing can favour a just-in-time depositor). It cannot
   steal funds or lower the price, but it can block new deposits forever. No multisig (e.g. Squads)
   is used yet.
3. **No timelock** on admin actions, and admin changes take effect in the same slot.
4. **No authority rotation.** The authority is also a PDA seed, so it can never be changed;
   moving to a multisig means deploying a new vault and asking users to migrate.
5. **Program upgrade authority.** Whoever holds the upgrade authority can replace the code. For a
   real launch it should be a multisig or the program should be made immutable.
6. **Program id is a placeholder.** `F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2` in `declare_id!` /
   `Anchor.toml` / `app/src/config.js` must be replaced via `anchor keys sync` before deploying.
7. **Token-2022 extensions are not inspected.** Use a plain mint (metadata / metadata-pointer are
   fine). Mints with *transfer fee* (vault receives less than it credits), *transfer hook* (CPI lacks
   extra accounts), *permanent delegate* (can pull vault tokens) or a hostile *freeze authority*
   (can freeze the vault token account) break the accounting or can trap funds.
8. **Mint authority is trusted** only in the sense above; inflation of the mint does not affect the
   vault's accounting.
9. **Rent is not refundable.** Users pay rent for their `UserPosition` and there is no close
   instruction to get it back.
10. **One vault per authority** because the vault seeds are `["vault", authority]` only.
11. **Losses are not modelled:** `sync_assets` only increases `total_assets` (see §3a).
12. **Not audited**, devnet only.

## 6. How to verify

```bash
anchor build                                 # compile program + IDL + TS types
cargo test -p roma-vault                     # math.rs unit tests
anchor test --provider.cluster localnet      # 20+ integration tests in tests/roma-vault.ts
```

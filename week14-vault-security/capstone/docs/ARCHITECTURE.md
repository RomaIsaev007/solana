# ROMA Vault — Architecture

> Program: `roma_vault` · Anchor **0.30.1** · Token-2022 (classic SPL Token also works) · cluster **devnet**
> Program id (placeholder until deployed with its own keypair): `F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2`

Source: [`programs/roma-vault/src`](../programs/roma-vault/src)

| File | What is in it |
|---|---|
| `lib.rs` | instructions and `#[derive(Accounts)]` contexts, PDA seed constants |
| `state.rs` | `VaultState`, `UserPosition` |
| `math.rs` | `shares_for_deposit`, `assets_for_shares` + Rust unit tests |
| `errors.rs` | `VaultError` codes |
| `events.rs` | `VaultInitialized`, `Deposited`, `Withdrawn`, `PausedChanged`, `CapChanged`, `AssetsSynced` |

## 1. Big picture

A wallet deposits ROMA into a vault and receives **shares**. Shares are tracked per user in a
`UserPosition` PDA. Burning shares returns a proportional part of the vault's assets. The vault
authority can pause new deposits, change the deposit cap and **book yield** with `sync_assets`
(tokens that arrived in the vault token account are added to `total_assets`, so every share is
worth more), but has **no instruction that moves user funds**.

```mermaid
flowchart LR
    subgraph Users
        A[Alice wallet]
        B[Bob wallet]
    end
    subgraph Program["roma_vault program"]
        V["VaultState PDA<br/>seeds: vault, authority"]
        T["Vault token account PDA<br/>seeds: vault_tokens, vault<br/>token authority = VaultState"]
        PA["UserPosition PDA<br/>seeds: position, vault, Alice"]
        PB["UserPosition PDA<br/>seeds: position, vault, Bob"]
    end
    M[("ROMA mint<br/>Token-2022")]
    AUTH[Vault authority]

    A -- "deposit / withdraw" --> V
    B -- "deposit / withdraw" --> V
    V -- "signs CPI transfer_checked" --> T
    V --- PA
    V --- PB
    T -. "mint" .-> M
    AUTH -- "set_paused / set_deposit_cap / sync_assets" --> V
    Y["Yield source<br/>(rewards, fees, donations)"] -. "plain token transfer" .-> T
```

## 2. Accounts

### `VaultState` (`state.rs:6`) — 131 bytes (8 discriminator + 123)

| Offset | Field | Type | Meaning |
|---:|---|---|---|
| 0 | discriminator | `[u8; 8]` | `sha256("account:VaultState")[..8]` |
| 8 | `authority` | `Pubkey` | admin; also a PDA seed |
| 40 | `mint` | `Pubkey` | the only accepted mint |
| 72 | `vault_token_account` | `Pubkey` | PDA token account that holds the tokens |
| 104 | `total_assets` | `u64` | tokens the program has booked: deposits − withdrawals + synced yield |
| 112 | `total_shares` | `u64` | shares issued to all depositors |
| 120 | `deposit_cap` | `u64` | max `total_assets`; `0` = no cap |
| 128 | `paused` | `bool` | blocks deposits only |
| 129 | `bump` | `u8` | bump of the vault PDA |
| 130 | `tokens_bump` | `u8` | bump of the vault token account PDA |

### `UserPosition` (`state.rs:25`) — 81 bytes (8 + 73)

| Offset | Field | Type | Meaning |
|---:|---|---|---|
| 0 | discriminator | `[u8; 8]` | `sha256("account:UserPosition")[..8]` |
| 8 | `owner` | `Pubkey` | the depositor |
| 40 | `vault` | `Pubkey` | the vault this position belongs to |
| 72 | `shares` | `u64` | shares held |
| 80 | `bump` | `u8` | PDA bump |

The same offsets are used by the raw decoders in [`scripts/common.ts`](../scripts/common.ts)
(`decodeVaultState`, `decodeUserPosition`) and by the dApp in `app/src/encoding.js`.

### PDAs

| Account | Seeds | Signer for |
|---|---|---|
| Vault | `["vault", authority]` | outgoing token transfers (withdraw) |
| Vault token account | `["vault_tokens", vault]` | — (its token authority is the vault PDA) |
| User position | `["position", vault, user]` | — |

One vault per authority wallet. One position per (vault, user).

## 3. Instructions

| Instruction | Args | Signer | Accounts (in order) | Checks | Effect | Event |
|---|---|---|---|---|---|---|
| `initialize_vault` | `deposit_cap: u64` | authority | authority, mint, vault (init), vault_token_account (init), token_program, system_program | mint owned by `token_program`; PDAs derived from seeds | creates vault + token account, totals = 0 | `VaultInitialized` |
| `deposit` | `amount: u64` | user | user, mint, vault, vault_token_account, user_token_account, position (init_if_needed), token_program, system_program | `amount > 0`, not paused, cap, `shares > 0` | user → vault `transfer_checked`, mint shares | `Deposited` |
| `withdraw` | `shares: u64` | user | user, mint, vault, vault_token_account, user_token_account, position, token_program | `shares > 0`, `position.shares >= shares`, `amount > 0` | vault → user `transfer_checked` signed by vault PDA, burn shares | `Withdrawn` |
| `set_paused` | `paused: bool` | authority | authority, vault | `has_one = authority`, seeds | toggles `paused` | `PausedChanged` |
| `sync_assets` | — | authority | authority, vault, vault_token_account (read-only) | `has_one = authority`, `has_one = vault_token_account`, seeds, `total_shares > 0` | `total_assets = balance` if `balance > total_assets` (never decreases) | `AssetsSynced` (only if something was gained) |
| `set_deposit_cap` | `deposit_cap: u64` | authority | authority, vault | `has_one = authority`, seeds | sets cap (`0` = none) | `CapChanged` |

### Errors (`errors.rs`)

| Code | Name | When |
|---:|---|---|
| 6000 | `InvalidAmount` | `amount == 0`, `shares == 0`, or a withdraw that would pay out 0 tokens |
| 6001 | `VaultPaused` | deposit while paused |
| 6002 | `CapExceeded` | `total_assets + amount > deposit_cap` (cap ≠ 0) |
| 6003 | `ZeroShares` | deposit too small to mint one share (possible once the share price is above 1) |
| 6004 | `InsufficientShares` | withdraw more shares than the position holds; `sync_assets` while `total_shares == 0` |
| 6005 | `Unauthorized` | admin call (`set_paused`, `set_deposit_cap`, `sync_assets`) by a non-authority / position owner mismatch |
| 6006 | `MathOverflow` | any checked add/sub/mul overflow |

## 4. Account constraints

| Context | Account | Constraint | Why |
|---|---|---|---|
| all | `authority` / `user` | `Signer` | only the key owner can act |
| all | `mint` | `mint::token_program = token_program` | mint and token program belong together (Token-2022 or SPL) |
| `InitializeVault` | `vault` | `init, seeds = ["vault", authority], bump` | deterministic, one per authority |
| `InitializeVault` | `vault_token_account` | `init, seeds = ["vault_tokens", vault], token::mint = mint, token::authority = vault, token::token_program` | only the vault PDA can move tokens out |
| `Deposit` / `Withdraw` | `vault` | `has_one = mint, has_one = vault_token_account, seeds = ["vault", vault.authority], bump = vault.bump` | can't swap in another mint or token account; vault is a real PDA |
| `Deposit` / `Withdraw` | `user_token_account` | `token::mint = mint, token::authority = user, token::token_program` | tokens come from / go to the signer's own account |
| `Deposit` | `position` | `init_if_needed, seeds = ["position", vault, user]` | first deposit creates it, later deposits reuse it |
| `Withdraw` | `position` | `has_one = vault, constraint = position.owner == user @ Unauthorized, seeds = ["position", vault, user], bump = position.bump` | only the owner can burn their shares |
| `AdminOnly` | `vault` | `has_one = authority @ Unauthorized, seeds = ["vault", authority], bump` | only the vault's authority can pause / set the cap |
| `SyncAssets` | `vault` | `has_one = authority @ Unauthorized, has_one = vault_token_account, seeds = ["vault", authority], bump` | only the authority can book yield, and only from the vault's own token account |
| `SyncAssets` | `vault_token_account` | `InterfaceAccount<TokenAccount>` (read-only, address pinned by `has_one`) | the balance is read from the real token account |

## 5. Share math

Implemented in `math.rs`, mirrored in TypeScript in `scripts/common.ts` (and `app/src/math.js`).

```text
shares_for_deposit(amount) = amount                                  if total_shares == 0 or total_assets == 0
                           = floor(amount * total_shares / total_assets)   otherwise

assets_for_shares(shares)  = floor(shares * total_assets / total_shares)
```

* Intermediate products are computed in `u128` with `checked_mul`, then converted back with
  `u64::try_from` → no overflow, no silent truncation.
* Both functions round **down**, so rounding dust always stays in the vault.

### How yield gets in: `sync_assets`

`total_assets` is **booked**, not read live from the token account. It changes in three places:

| Instruction | `total_assets` | `total_shares` | Share price |
|---|---|---|---|
| `deposit(amount)` | `+ amount` | `+ shares_for_deposit(amount)` | unchanged (± rounding in favour of the vault) |
| `withdraw(shares)` | `− assets_for_shares(shares)` | `− shares` | unchanged (± rounding in favour of the vault) |
| `sync_assets()` | `= token balance`, only if higher | unchanged | **goes up** |

Yield (staking rewards, fees, a sponsor top-up) is sent to the vault token account with a plain
token transfer. Until the authority calls `sync_assets`, those tokens are "unbooked" and the price
does not move. `sync_assets`:

* requires `total_shares > 0` — there must be depositors to receive the yield;
* sets `total_assets = vault_token_account.amount` only if the balance is higher, so it can never
  lower the price;
* emits `AssetsSynced { vault, gained, total_assets, total_shares }`.

### Worked example (the live demo numbers)

Whole ROMA for readability (on-chain values are in base units, 1 ROMA = 10⁹).

| Step | Action | total_assets | total_shares | Price | Token balance | Result |
|---|---|---:|---:|---:|---:|---|
| 1 | Alice deposits 100 | 100 | 100 | 1.00 | 100 | first deposit 1:1 → Alice **100 shares** |
| 2 | Bob deposits 50 | 150 | 150 | 1.00 | 150 | `50 × 150 / 150` → Bob **50 shares** |
| 3 | 30 ROMA of yield transferred in | 150 | 150 | 1.00 | **180** | not booked yet |
| 4 | authority `sync_assets` | **180** | 150 | **1.20** | 180 | `AssetsSynced { gained: 30 }` |
| 5 | Carol deposits 60 | 240 | 200 | 1.20 | 240 | `60 × 150 / 180` → Carol **50 shares** (fewer than tokens) |
| 6 | Alice withdraws 100 shares | 120 | 100 | 1.20 | 120 | `100 × 240 / 200` → Alice gets **120 ROMA** |
| 7 | Bob's 50 shares are worth | | | | | `50 × 120 / 100` = **60 ROMA** |

Alice and Bob split the 30 ROMA of yield 2:1 — exactly their share of the pool when it arrived.
Carol, who came after the sync, gets none of it.

### Rounding

| total_assets | total_shares | Action | Result |
|---:|---:|---|---|
| 3 | 2 | deposit 1 base unit | `1 × 2 / 3` = 0 → **`ZeroShares`** |
| 2 | 3 | withdraw 1 share | `1 × 2 / 3` = 0 → **`InvalidAmount`** |

"Deposit 1, withdraw 2" rounding attacks fail: a user never gets more than they are owed, and
the dust stays with the remaining shareholders.

### Donations and the inflation attack

The classic ERC-4626 first-depositor attack (deposit 1 unit, donate a lot, so the next depositor's
shares round to 0) needs the donation to raise the price immediately. Here a donation is ignored
until the **authority** syncs it, and `sync_assets` is refused while `total_shares == 0`. See
[SECURITY.md §4](SECURITY.md#4-attacks-considered).

In the dApp's Demo mode, **"Yield +5% → vault"** does step 3 (a transfer into the vault token
account; the UI shows it as "not booked yet") and the admin button **"Sync yield"** does step 4.

## 6. Flows

### Deposit

```mermaid
sequenceDiagram
    autonumber
    actor U as User (signer)
    participant P as roma_vault
    participant V as VaultState PDA
    participant POS as UserPosition PDA
    participant T as Token-2022 program

    U->>P: deposit(amount)
    P->>P: Anchor checks: signer, mint::token_program, has_one mint/vault_token_account, seeds
    P->>POS: init_if_needed (user pays rent on first deposit)
    P->>V: require amount > 0, !paused, total_assets + amount <= cap
    P->>P: shares = shares_for_deposit(amount), require shares > 0
    P->>T: transfer_checked(user ATA -> vault tokens, amount, decimals), signed by user
    T-->>P: ok
    P->>POS: shares += shares (checked)
    P->>V: total_assets += amount, total_shares += shares
    P-->>U: emit Deposited
```

### Withdraw (works while paused)

```mermaid
sequenceDiagram
    autonumber
    actor U as User (signer)
    participant P as roma_vault
    participant V as VaultState PDA
    participant POS as UserPosition PDA
    participant T as Token-2022 program

    U->>P: withdraw(shares)
    P->>POS: seeds = position, vault, user and owner == user
    P->>P: require shares > 0 and position.shares >= shares
    P->>P: amount = assets_for_shares(shares), require amount > 0
    P->>T: transfer_checked(vault tokens -> user ATA), signed by vault PDA seeds
    T-->>P: ok
    P->>POS: shares -= shares (checked)
    P->>V: total_assets -= amount, total_shares -= shares
    P-->>U: emit Withdrawn
```

### Yield: transfer + `sync_assets`

```mermaid
sequenceDiagram
    autonumber
    participant Y as Yield source
    participant T as Vault token account
    actor A as Authority (signer)
    participant P as roma_vault
    participant V as VaultState PDA

    Y->>T: plain transfer_checked (+30 ROMA)
    Note over T,V: balance 180, total_assets 150, price still 1.00
    A->>P: sync_assets()
    P->>P: Anchor checks: signer, has_one authority and vault_token_account, seeds
    P->>V: require total_shares > 0
    P->>T: read amount
    alt balance > total_assets
        P->>V: total_assets = balance (price 1.00 -> 1.20)
        P-->>A: emit AssetsSynced(gained = 30)
    else balance <= total_assets
        P-->>A: no change, no event
    end
```

### Admin

```mermaid
flowchart TD
    S([set_paused / set_deposit_cap / sync_assets]) --> SIG{authority signed?}
    SIG -- no --> E1[[tx rejected: missing signature]]
    SIG -- yes --> SEED{"vault == PDA(vault, authority)?"}
    SEED -- no --> E2[[ConstraintSeeds]]
    SEED -- yes --> HAS{vault.authority == signer?}
    HAS -- no --> E3[[Unauthorized]]
    HAS -- yes --> OK[update paused / deposit_cap / total_assets, emit event]
```

### Vault lifecycle

```mermaid
stateDiagram-v2
    [*] --> Active: initialize_vault(cap)
    Active --> Paused: set_paused(true)
    Paused --> Active: set_paused(false)
    Active --> Active: deposit / withdraw / set_deposit_cap / sync_assets
    Paused --> Paused: withdraw / set_deposit_cap / sync_assets
    note right of Paused
        deposits fail with VaultPaused
        withdrawals still work
    end note
```

## 7. Off-chain components

| Component | Path | Uses |
|---|---|---|
| Anchor tests | `tests/roma-vault.ts` | typed client from `target/types/roma_vault.ts` |
| Devnet setup | `scripts/setup-devnet.ts` | IDL from `target/idl/roma_vault.json`, writes `.env.devnet` |
| CLI | `scripts/client.ts` | raw decoders for `status`, IDL for transactions |
| Web dApp | `app/` | static HTML/JS, Demo mode (simulated in browser) and Devnet mode (Phantom), KZ / RU / EN |

All of them need the program to be compiled with `anchor build` first; nothing in this repo is a
prebuilt binary.

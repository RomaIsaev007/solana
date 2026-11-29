# Capstone — how ROMA Vault grew out of weeks 8–14

**Student:** RomaIsaev007 · **Wallet:** `EUpX3WNe7Uv3YP1nya2h2bBo6sRJCMVdDcsFhLc6fESQ`
**Token:** `romaisaev` (`ROMA`, Token-2022, mint `5mYLe...XU9az`) · **Cluster:** devnet
**Week 14:** Capstone Build Week → **Solana Demo Day** (5–7 min presentation + live demo)

The capstone is not a new project: it is the liquidity vault from week 8, rebuilt step by step
with everything learned in the following weeks, plus the features a multi-user vault needs.

## Foundations (weeks 4–7)

| Week | Folder | What it gave the capstone |
|---|---|---|
| 4 | `week04-first-program` | Anchor project layout, `declare_id!`, `#[program]`, deploy to devnet |
| 5 | `week05-counter` | account state, `instructions/` split, custom errors, Rust tests |
| 6 | `week06-profile` | PDAs with seeds + bump — the pattern behind `UserPosition` |
| 7 | `week07-token` | the **ROMA** Token-2022 mint with metadata that the vault holds |

## Evolution (weeks 8–14)

| Week | Folder | What was there | What changed in the capstone |
|---|---|---|---|
| 8 | `week08-vault` | MVP: vault PDA `["vault", authority]`, vault token account, `deposit(amount)` / `withdraw(amount)` via `transfer_checked`, one counter `total_deposited`, errors `InvalidAmount`, `InsufficientVaultBalance` | Same vault seeds and `token_interface` CPI. `total_deposited` became `total_assets` + `total_shares`; any wallet can now deposit, not just the authority; the vault token account became a PDA `["vault_tokens", vault]` |
| 9 | `week09-vault-ui` | `derive-vault.mjs` deriving the vault PDA, devnet check list | PDA derivation now lives in `scripts/common.ts` (vault, vault tokens, position) and in the dApp `app/` |
| 10 | `week10-vault-final` | architecture summary of weeks 7–10 | grew into `docs/ARCHITECTURE.md` with byte layouts, constraint tables and mermaid flows |
| 11 | `week11-vault-events` | `VaultInitialized`, `DepositEvent`, `WithdrawEvent` | `events.rs` now has 6 events; `Deposited` / `Withdrawn` carry user, shares and new totals, plus `PausedChanged` / `CapChanged` / `AssetsSynced` for admin actions |
| 12 | `week12-vault-release` | release checklist: seeds, `amount > 0`, checked math, no secrets in git; release v0.1.0 | every item kept; version bumped to **1.0.0**; `.gitignore` blocks keypairs and `.env` files |
| 13 | `week13-vault-client` | `vault-client.mjs`: derive PDA, read SOL balance | `scripts/client.ts`: full CLI (`status`, `deposit`, `withdraw`, `pause`, `unpause`, `cap`) with raw account decoding; `scripts/setup-devnet.ts` for one-shot setup |
| 14 | `week14-vault-security` | audit checklist (signers, seeds, checked math, Token-2022), a placeholder test | **this capstone**: new security model (positions, pause that can't trap funds, cap, `has_one` everywhere), yield booking with `sync_assets`, `docs/SECURITY.md` mapped to code lines, 20+ real Anchor tests |

### Fixes compared to the weekly versions

* **Week 8 `withdraw` let the authority withdraw the whole pool** — fine for a single-owner MVP,
  wrong for a shared vault. Now each user can withdraw only their own shares.
* **Week 14 checklist said "only authority can deposit and withdraw"** — the capstone deliberately
  changes that: users act for themselves, the authority only administers.
* **Program id `11111111111111111111111111111111`** in weeks 8–13 was the System Program id used as a
  placeholder. The capstone uses its own placeholder `F9c7dM...x9n2` that must be replaced with
  `anchor keys sync` before deploying.
* **Yield:** week 8's `total_deposited` could only go up and down with deposits. The capstone
  separates assets from shares and adds `sync_assets`, so yield sent to the vault raises the price
  of every share — without opening the donation/inflation attack (sync is authority-only and
  refused while there are no shares).
* **Rounding / overflow:** week 8 used `checked_add/sub` on one counter; the capstone adds `u128`
  share math with rounding in favour of the vault and unit tests for it.

## Program at a glance

| | |
|---|---|
| Instructions | `initialize_vault`, `deposit`, `withdraw`, `set_paused`, `set_deposit_cap`, `sync_assets` |
| Accounts | `VaultState`, `UserPosition` (+ PDA token account) |
| Errors | `InvalidAmount`, `VaultPaused`, `CapExceeded`, `ZeroShares`, `InsufficientShares`, `Unauthorized`, `MathOverflow` |
| Events | `VaultInitialized`, `Deposited`, `Withdrawn`, `PausedChanged`, `CapChanged`, `AssetsSynced` |
| Tests | `math.rs` unit tests + `tests/roma-vault.ts` (Anchor / mocha, Token-2022, localnet) |
| Clients | `scripts/client.ts` (CLI), `app/` (web dApp, Demo + Devnet, KZ / RU / EN) |

## Capstone requirements checklist

### Program
- [x] Anchor program (0.30.1) with more than one instruction and custom state
- [x] PDAs with stored bumps (vault, vault token account, user position)
- [x] CPI into the token program (`transfer_checked`), PDA-signed CPI on withdraw
- [x] Works with Token-2022 (the ROMA mint) through `TokenInterface`
- [x] Access control: signer checks, `has_one`, seeds, admin-only instructions
- [x] Custom error codes with messages
- [x] Events for every state change
- [x] Yield booking (`sync_assets`): share price grows, never decreases, inflation attack blocked
- [x] Safe math (checked ops, `u128`, `overflow-checks = true` in release)
- [ ] Deployed to devnet with its own program id (placeholder id in repo; run `anchor keys sync && anchor build && anchor deploy --provider.cluster devnet`)

### Tests
- [x] Rust unit tests for share math (`cargo test`)
- [x] Anchor integration tests: happy paths, two users, yield + sync (fewer shares on deposit, more tokens on withdraw), pause, cap, zero / insufficient amounts, `ZeroShares`
- [x] Negative tests for attacks: wrong mint, someone else's position, someone else's token account, non-authority admin calls (incl. sync), sync on an empty vault
- [x] Errors asserted by code name
- [ ] Test run recorded on a machine with the Solana toolchain (not possible in the authoring environment)

### Client & UX
- [x] TypeScript CLI (incl. `sync`) and devnet setup script
- [x] Web dApp with Phantom on devnet and an offline Demo mode
- [x] Three languages: Kazakh, Russian, English

### Documentation & presentation
- [x] `README.md` with quick start
- [x] `docs/ARCHITECTURE.md` (accounts, PDAs, instruction table, constraints, share math, diagrams)
- [x] `docs/SECURITY.md` (threat model, checklist mapped to code, known limitations)
- [x] `docs/DEMO_DAY.md` (5–7 min script, live demo steps, backup plan, judge Q&A — in Russian)
- [ ] Devnet transaction links for `initialize_vault`, `deposit`, `withdraw`, `set_paused` added after deployment
- [ ] Demo rehearsed twice with a timer (target 6:00–6:30)

## Build note

Nothing in this folder is prebuilt. Everything (program, IDL, TypeScript types used by the tests
and scripts) is produced by:

```bash
anchor build
```

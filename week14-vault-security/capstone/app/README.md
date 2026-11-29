# ROMA Liquidity Vault — web dApp

A static web front end for the `roma_vault` Anchor program (`programs/roma-vault`).
There is no build step and no npm dependencies: it's just `index.html`, `styles.css`, and ES modules in `src/`.

## Run

Serve the `app` folder over HTTP. ES modules and `crypto.subtle` don't work from `file://`.

```bash
# from the capstone folder
npx serve app
# or
cd app && python3 -m http.server 8080   # then open http://localhost:8080
```

## Modes

**Demo** (the default) runs offline with no CDN. The whole program state machine is simulated in the browser (`src/demo.js`). Its checks run in the same order as in `lib.rs`:

- `InvalidAmount`, `VaultPaused` (blocks deposits but not withdrawals), `CapExceeded`, `ZeroShares`, `InsufficientShares`, `Unauthorized`, plus "position not initialised" and "not enough tokens".
- There are three fake wallets (Aigerim is the vault authority; Bolat and Dana are users). Switch between them in the "My position" card.
- **Yield +5% → vault** transfers 5% of `total_assets` straight into the vault token account, which the demo tracks separately. The vault card shows the token balance next to `total_assets`, with the unbooked difference. The share price changes only when the authority presses **Sync yield** (`sync_assets`). That call is authority-only, needs `total_shares > 0` (otherwise `InsufficientShares`), and never decreases `total_assets`. When there is nothing to book, it emits no event.
- The state is saved in `localStorage`. **Reset** clears it.
- The admin panel is always visible in Demo. Use it from a non-authority wallet to see `Unauthorized`.

**Devnet** loads `@solana/web3.js@1.95.3` from esm.sh the first time you switch to it, then talks to the real program through Phantom.

- Transactions are built by hand, without an Anchor client:
  - The instruction data is `sha256("global:<name>")[0..8]` followed by the borsh arguments (u64 as 8 bytes little-endian, bool as 1 byte).
  - Accounts are passed in the same order as the `#[derive(Accounts)]` structs.
- PDAs:
  - vault: `["vault", authority]`
  - vault tokens: `["vault_tokens", vault]`
  - position: `["position", vault, user]`
- The user's token account is the associated token address (ATA) for Token-2022. A withdrawal first adds an idempotent "create ATA" instruction.
- `VaultState` and `UserPosition` are decoded straight from the account data. The activity feed is read from the `Program data:` event logs of recent vault transactions, with Explorer links.
- Errors from the program, Anchor, the token program, and the wallet are turned into readable messages (`src/errors.js`).
- The admin panel appears only when the connected wallet is the vault authority. It offers pause/unpause, set cap, and **Sync yield** (`sync_assets`, no arguments; accounts: authority, vault, vault_token_account). The vault card shows the live vault token account balance next to `total_assets`. The feed decodes `AssetsSynced` events.

## Configuration — `src/config.js`

| key | value |
| --- | --- |
| `programId` | `F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2` (placeholder from `declare_id!`) |
| `vaultAuthority` | `EUpX3WNe7Uv3YP1nya2h2bBo6sRJCMVdDcsFhLc6fESQ` (owner wallet) |
| `cluster` / `rpcUrl` | `devnet` / `https://api.devnet.solana.com` |
| `token.mint` | **TODO**: only `5mYLe...XU9az` is known. Devnet mode reads the mint from `VaultState` instead, so this is only a fallback. |
| `token.decimals` | 9. This is a fallback only; the real value is read from the mint account. |

## Files

```
index.html         layout
styles.css         theme (dark, turquoise + gold), responsive down to 360px
src/config.js      addresses and constants
src/math.js        shares_for_deposit / assets_for_shares (port of math.rs, BigInt, floor) + unit parsing
src/encoding.js    discriminators, borsh u64/bool, account and event decoders, base58
src/errors.js      error codes 6000+ and error classification
src/demo.js        offline simulation of the program (incl. vault token balance + sync_assets)
src/devnet.js      web3.js loader, PDAs/ATA, transaction builders, account and event reads
src/wallet.js      Phantom (window.phantom.solana / window.solana)
src/i18n.js        Kazakh (default), Russian, English
src/main.js        UI controller
test/math.test.mjs node:test suite
```

## Tests

```bash
# from the capstone folder
node --test app/test/
```

`app/test/package.json` lets this exact command work on Node 22, which no longer accepts a bare directory for `--test`. `node --test 'app/test/*.test.mjs'` works as well.

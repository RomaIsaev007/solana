<div align="center">

# ◎ Solana Developer Journey — weeks 4–15

**From a first Anchor program to a share-based Token-2022 vault presented at Solana Demo Day.**

[![Solana devnet](https://img.shields.io/badge/Solana-devnet-9945FF?logo=solana&logoColor=white)](https://explorer.solana.com/address/EUpX3WNe7Uv3YP1nya2h2bBo6sRJCMVdDcsFhLc6fESQ?cluster=devnet)
[![Anchor 0.30.1](https://img.shields.io/badge/Anchor-0.30.1-blue)](https://www.anchor-lang.com/)
[![Rust](https://img.shields.io/badge/Rust-2021-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Token-2022](https://img.shields.io/badge/SPL-Token--2022-14F195)](https://spl.solana.com/token-2022)
[![Weeks](https://img.shields.io/badge/weeks-4%E2%80%9315-orange)](#-weeks)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

</div>

---

| | |
|---|---|
| **Author** | [RomaIsaev007](https://github.com/RomaIsaev007) |
| **Devnet wallet** | `EUpX3WNe7Uv3YP1nya2h2bBo6sRJCMVdDcsFhLc6fESQ` |
| **Token** | `romaisaev` · **ROMA** · Token-2022 · mint `5mYLe...XU9az` |
| **Cluster** | devnet |

## 🏆 Capstone — ROMA Liquidity Vault

> **[`week14-vault-security/capstone/`](week14-vault-security/capstone/)** — built in *Capstone Build Week* (week 14) and presented at **Solana Demo Day**.

A share-based vault for the ROMA token: users deposit and receive shares in a personal PDA,
withdraw their proportional part at any time (even while paused). Yield sent to the vault is
booked with `sync_assets` and raises the share price; the authority can only pause deposits, set a
cap and book yield — never move user funds. Anchor 0.30.1 program, 20+ integration tests, CLI, and a web dApp
with Demo and Devnet (Phantom) modes in Kazakh, Russian and English.

| | |
|---|---|
| 📖 Overview & quick start | [capstone/README.md](week14-vault-security/capstone/README.md) |
| 🧭 Architecture | [docs/ARCHITECTURE.md](week14-vault-security/capstone/docs/ARCHITECTURE.md) |
| 🔐 Security review | [docs/SECURITY.md](week14-vault-security/capstone/docs/SECURITY.md) |
| 🎤 Demo Day script (RU) | [docs/DEMO_DAY.md](week14-vault-security/capstone/docs/DEMO_DAY.md) |
| 🧱 Weeks 8–14 → capstone | [docs/CAPSTONE.md](week14-vault-security/capstone/docs/CAPSTONE.md) |

```mermaid
flowchart LR
    W4["4 · first program"] --> W5["5 · counter"] --> W6["6 · profile PDA"] --> W7["7 · ROMA token"]
    W7 --> W8["8 · vault MVP"] --> W9["9 · PDA scripts"] --> W10["10 · vault summary"]
    W10 --> W11["11 · events"] --> W12["12 · release"] --> W13["13 · client"]
    W13 --> W14["14 · security + CAPSTONE"]:::cap --> W15["15 · portfolio"]
    classDef cap fill:#9945FF,color:#fff,stroke:#14F195,stroke-width:3px
```

## 📅 Weeks

| Week | Topic | Folder | Key files |
|:---:|---|---|---|
| 4 | First Anchor program (initialize / increment) | [`week04-first-program`](week04-first-program/) | `Anchor.toml`, `programs/week4-first-program/src/lib.rs` |
| 5 | Counter: state, instructions, custom errors, Rust tests | [`week05-counter`](week05-counter/) | `programs/week5-counter/src/instructions/`, `programs/week5-counter/tests/test_initialize.rs`, `app/client.ts` |
| 6 | Profile PDA (`seeds` + `bump`) | [`week06-profile`](week06-profile/) | `programs/week6-profile/src/instructions/initialize.rs`, `app/client.ts` |
| 7 | ROMA token: Token-2022 mint + metadata, transfer on devnet | [`week07-token`](week07-token/) | `README.md` |
| 8 | Liquidity Vault MVP: vault PDA, deposit / withdraw via `transfer_checked` | [`week08-vault`](week08-vault/) | `src/lib.rs`, `ARCHITECTURE.md` |
| 9 | Vault integration: PDA derivation script, devnet checks | [`week09-vault-ui`](week09-vault-ui/) | `derive-vault.mjs`, `DEVNET_CHECK.md` |
| 10 | Vault final & summary of weeks 7–10 | [`week10-vault-final`](week10-vault-final/) | `README.md`, `SUMMARY.md` |
| 11 | Vault events & activity log | [`week11-vault-events`](week11-vault-events/) | `src/events.rs`, `src/lib.rs`, `EVENTS_LOG.md` |
| 12 | Review & release v0.1.0 | [`week12-vault-release`](week12-vault-release/) | `RELEASE_NOTES.md`, `CHECKLIST.md` |
| 13 | Web3 client & devnet transaction log | [`week13-vault-client`](week13-vault-client/) | `vault-client.mjs`, `DEVNET_TX.md` |
| **14** | **Security audit + Capstone Build Week** ⭐ | [**`week14-vault-security`**](week14-vault-security/) | `SECURITY.md`, `tests/security.ts`, **[`capstone/`](week14-vault-security/capstone/)** |
| 15 | Final portfolio & devnet verification | [`week15-final-portfolio`](week15-final-portfolio/) | `PORTFOLIO.md`, `DEVNET_VERIFICATION.md` |

## 🛠️ Toolchain

| Tool | Version |
|---|---|
| Rust | stable (edition 2021) |
| Solana CLI | 1.18+ |
| Anchor CLI | 0.30.1 (`avm install 0.30.1 && avm use 0.30.1`) |
| Node.js | 18+ |
| `@coral-xyz/anchor` / `@solana/web3.js` / `@solana/spl-token` | ^0.30.1 / ^1.95 / ^0.4 |

Each week is self-contained — `cd` into its folder and follow its README. Programs are built
from source with `anchor build`; no binaries are committed.

```bash
git clone https://github.com/RomaIsaev007/solana.git
cd solana/week14-vault-security/capstone
npm install && anchor build && npm test
```

## 🔒 Repository hygiene

- No private keys, seed phrases or `.env` files are committed (see [`.gitignore`](.gitignore)).
- Everything targets **devnet**; nothing here is audited for mainnet use.

## 📄 License

[MIT](LICENSE) © 2026 RomaIsaev007

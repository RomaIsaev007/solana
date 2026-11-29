// Static configuration for the ROMA Liquidity Vault dApp.
// Pure data: safe to import from Node tests (no browser globals).

export const CONFIG = {
  appName: 'ROMA Liquidity Vault',

  // Program id from declare_id!() in programs/roma-vault/src/lib.rs.
  // NOTE: placeholder until the program is deployed with its own keypair.
  programId: 'F9c7dMh8KXwZEJGwyPE8GQHLQUtycF4jp1b6QPaLx9n2',

  cluster: 'devnet',
  rpcUrl: 'https://api.devnet.solana.com',
  explorerBase: 'https://explorer.solana.com',

  // Vault authority = owner wallet. The vault PDA is ["vault", authority].
  vaultAuthority: 'EUpX3WNe7Uv3YP1nya2h2bBo6sRJCMVdDcsFhLc6fESQ',

  token: {
    name: 'romaisaev',
    symbol: 'ROMA',
    // TODO: put the full ROMA mint address here. Only "5mYLe...XU9az" is known.
    // In Devnet mode the app reads the mint from the on-chain VaultState first,
    // so this value is only a fallback used when the vault does not exist yet.
    mint: '',
    mintHint: '5mYLe...XU9az',
    // Fallback only: the real value is read from the mint account on devnet.
    decimals: 9,
  },

  tokenProgramId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', // Token-2022
  ataProgramId: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  systemProgramId: '11111111111111111111111111111111',

  web3Cdn: 'https://esm.sh/@solana/web3.js@1.95.3',

  seeds: {
    vault: 'vault',
    vaultTokens: 'vault_tokens',
    position: 'position',
  },
};

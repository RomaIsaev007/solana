// Borsh-style encoding / decoding and Anchor discriminators.
// Pure module: globals (crypto.subtle) are only touched when a function runs,
// never at import time, so Node tests can import it.

const textEncoder = new TextEncoder();

/** SHA-256 via WebCrypto (browser and Node >= 19 expose globalThis.crypto.subtle). */
export async function sha256(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('WebCrypto (crypto.subtle) is not available. Open the app over http://localhost or https.');
  const data = typeof bytes === 'string' ? textEncoder.encode(bytes) : bytes;
  return new Uint8Array(await subtle.digest('SHA-256', data));
}

/** First 8 bytes of sha256(preimage). */
async function disc(preimage) {
  return (await sha256(preimage)).slice(0, 8);
}

/** Instruction discriminator: sha256("global:<snake_case_name>")[0..8]. */
export const instructionDiscriminator = (name) => disc(`global:${name}`);
/** Account discriminator: sha256("account:<StructName>")[0..8]. */
export const accountDiscriminator = (name) => disc(`account:${name}`);
/** Event discriminator: sha256("event:<StructName>")[0..8]. */
export const eventDiscriminator = (name) => disc(`event:${name}`);

/** u64 as 8 little-endian bytes. */
export function encodeU64(value) {
  let v = BigInt(value);
  if (v < 0n || v > 0xffffffffffffffffn) throw new RangeError('u64 out of range');
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** bool as 1 byte. */
export function encodeBool(b) {
  return Uint8Array.of(b ? 1 : 0);
}

export function concatBytes(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Instruction data for each program instruction (discriminator + borsh args). */
export async function encodeInstruction(name, args = {}) {
  const d = await instructionDiscriminator(name);
  switch (name) {
    case 'initialize_vault':
      return concatBytes(d, encodeU64(args.depositCap));
    case 'deposit':
      return concatBytes(d, encodeU64(args.amount));
    case 'withdraw':
      return concatBytes(d, encodeU64(args.shares));
    case 'set_paused':
      return concatBytes(d, encodeBool(args.paused));
    case 'set_deposit_cap':
      return concatBytes(d, encodeU64(args.depositCap));
    case 'sync_assets':
      return d; // no args
    default:
      throw new Error(`Unknown instruction ${name}`);
  }
}

// ---------- base58 (Bitcoin alphabet), used to render raw pubkey bytes ----------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}

export function base58Decode(str) {
  let n = 0n;
  for (const c of str) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('Invalid base58 character');
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of str) {
    if (c !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export function base64ToBytes(b64) {
  if (typeof atob === 'function') return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return Uint8Array.from(Buffer.from(b64, 'base64'));
}

// ---------- Readers ----------

class Reader {
  constructor(bytes) {
    this.b = bytes;
    this.o = 0;
  }
  need(n) {
    if (this.o + n > this.b.length) throw new Error('Account data is too short');
  }
  bytes(n) {
    this.need(n);
    const v = this.b.slice(this.o, this.o + n);
    this.o += n;
    return v;
  }
  pubkey() {
    return base58Encode(this.bytes(32));
  }
  u64() {
    this.need(8);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(this.b[this.o + i]);
    this.o += 8;
    return v;
  }
  u8() {
    this.need(1);
    return this.b[this.o++];
  }
  bool() {
    return this.u8() !== 0;
  }
}

export function decodeU64LE(bytes, offset = 0) {
  const r = new Reader(bytes);
  r.o = offset;
  return r.u64();
}

/** VaultState: 8-byte discriminator, then fields in state.rs order. */
export function decodeVaultState(data) {
  const r = new Reader(data);
  const discriminator = r.bytes(8);
  return {
    discriminator,
    authority: r.pubkey(),
    mint: r.pubkey(),
    vaultTokenAccount: r.pubkey(),
    totalAssets: r.u64(),
    totalShares: r.u64(),
    depositCap: r.u64(),
    paused: r.bool(),
    bump: r.u8(),
    tokensBump: r.u8(),
  };
}

/** UserPosition: 8-byte discriminator, then fields in state.rs order. */
export function decodeUserPosition(data) {
  const r = new Reader(data);
  const discriminator = r.bytes(8);
  return {
    discriminator,
    owner: r.pubkey(),
    vault: r.pubkey(),
    shares: r.u64(),
    bump: r.u8(),
  };
}

/** Event layouts from events.rs (fields after the 8-byte discriminator). */
const EVENT_LAYOUTS = {
  VaultInitialized: [['vault', 'pubkey'], ['authority', 'pubkey'], ['mint', 'pubkey'], ['depositCap', 'u64']],
  Deposited: [['vault', 'pubkey'], ['user', 'pubkey'], ['amount', 'u64'], ['shares', 'u64'], ['totalAssets', 'u64'], ['totalShares', 'u64']],
  Withdrawn: [['vault', 'pubkey'], ['user', 'pubkey'], ['amount', 'u64'], ['shares', 'u64'], ['totalAssets', 'u64'], ['totalShares', 'u64']],
  PausedChanged: [['vault', 'pubkey'], ['paused', 'bool']],
  CapChanged: [['vault', 'pubkey'], ['depositCap', 'u64']],
  AssetsSynced: [['vault', 'pubkey'], ['gained', 'u64'], ['totalAssets', 'u64'], ['totalShares', 'u64']],
};

let eventDiscCache = null;
async function eventDiscs() {
  if (!eventDiscCache) {
    eventDiscCache = await Promise.all(
      Object.keys(EVENT_LAYOUTS).map(async (name) => [name, await eventDiscriminator(name)]),
    );
  }
  return eventDiscCache;
}

/** Decode an Anchor event from the bytes of a "Program data: <base64>" log line. */
export async function decodeEvent(bytes) {
  if (bytes.length < 8) return null;
  const head = bytes.slice(0, 8);
  for (const [name, d] of await eventDiscs()) {
    if (!bytesEqual(head, d)) continue;
    const r = new Reader(bytes);
    r.o = 8;
    const data = {};
    for (const [field, type] of EVENT_LAYOUTS[name]) data[field] = r[type]();
    return { name, data };
  }
  return null;
}

/** Extract events from transaction log lines. */
export async function parseEventsFromLogs(logs = []) {
  const out = [];
  for (const line of logs) {
    const m = /^Program data: (.+)$/.exec(line);
    if (!m) continue;
    try {
      const ev = await decodeEvent(base64ToBytes(m[1].trim()));
      if (ev) out.push(ev);
    } catch {
      /* not one of ours */
    }
  }
  return out;
}

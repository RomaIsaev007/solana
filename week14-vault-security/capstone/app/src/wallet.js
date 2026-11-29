// Thin wrapper around the Phantom injected provider.
// Browser-only, but it only touches `window` inside functions.

export function getPhantom() {
  if (typeof window === 'undefined') return null;
  const p = window.phantom?.solana ?? window.solana;
  return p ?? null;
}

export async function connectPhantom({ onlyIfTrusted = false } = {}) {
  const provider = getPhantom();
  if (!provider) return null;
  const res = await provider.connect(onlyIfTrusted ? { onlyIfTrusted: true } : undefined);
  const pk = res?.publicKey ?? provider.publicKey;
  return pk ? pk.toString() : null;
}

export async function disconnectPhantom() {
  const provider = getPhantom();
  if (provider?.disconnect) await provider.disconnect();
}

export function onPhantomChange(cb) {
  const provider = getPhantom();
  if (!provider?.on) return;
  provider.on('accountChanged', (pk) => cb(pk ? pk.toString() : null));
  provider.on('disconnect', () => cb(null));
}

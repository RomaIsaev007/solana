// UI controller: wires the DOM to Demo (simulation) or Devnet (real program).

import { CONFIG } from './config.js';
import { LANGS, DEFAULT_LANG, t, errorText } from './i18n.js';
import {
  sharesForDeposit, assetsForShares, sharePriceScaled, parseUnits, formatUnits, percent,
} from './math.js';
import { classifyError } from './errors.js';
import { DemoVault, DEMO_WALLETS, initialDemoState } from './demo.js';
import { connectPhantom, disconnectPhantom, getPhantom, onPhantomChange } from './wallet.js';

const $ = (id) => document.getElementById(id);
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const DEMO_KEY = 'roma-vault-demo-v1';

// ---------------------------------------------------------------- state
function loadDemo() {
  const saved = LS.get(DEMO_KEY);
  if (saved) {
    try { return DemoVault.fromJSON(saved); } catch { LS.del(DEMO_KEY); }
  }
  return new DemoVault(initialDemoState());
}

const S = {
  lang: STRINGS_OK(LS.get('roma-lang')) || DEFAULT_LANG,
  mode: LS.get('roma-mode') === 'devnet' ? 'devnet' : 'demo',
  tab: 'deposit',
  demo: loadDemo(),
  demoUser: LS.get('roma-demo-user') || DEMO_WALLETS[0].address,
  phantom: null,
  chain: { loading: false, error: null, vault: null, position: null, balance: null, events: [] },
  busy: false,
};

function STRINGS_OK(code) {
  return LANGS.some((l) => l.code === code) ? code : null;
}

const tr = (key, vars) => t(S.lang, key, vars);
const saveDemo = () => LS.set(DEMO_KEY, S.demo.toJSON());

/** A unified read-only view of whatever mode we are in. */
function view() {
  if (S.mode === 'demo') {
    const v = S.demo.vault;
    const user = S.demoUser;
    return {
      ready: true,
      vault: { ...v, exists: true },
      decimals: v.decimals,
      user,
      shares: S.demo.position(user),
      balance: S.demo.balance(user),
      events: S.demo.s.events,
      isAuthority: user === v.authority,
      showAdmin: true,
    };
  }
  const c = S.chain;
  const v = c.vault;
  return {
    ready: !!v?.exists,
    vault: v,
    decimals: v?.decimals ?? CONFIG.token.decimals,
    user: S.phantom,
    shares: c.position ? c.position.shares : null,
    balance: c.balance ? c.balance.amount : null,
    events: c.events,
    isAuthority: !!(v?.exists && S.phantom && S.phantom === v.authority),
    showAdmin: !!(v?.exists && S.phantom && S.phantom === v.authority),
  };
}

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '—');
const fmt = (v, d, max = 4) => (v === null || v === undefined ? '—' : formatUnits(v, d, max));
const plain = (v, d) => formatUnits(v, d).replace(/ /g, '');

function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return tr('time.now');
  if (s < 3600) return tr('time.min', { n: Math.round(s / 60) });
  if (s < 86400) return tr('time.hour', { n: Math.round(s / 3600) });
  return tr('time.day', { n: Math.round(s / 86400) });
}

function walletName(addr) {
  const w = DEMO_WALLETS.find((x) => x.address === addr);
  return w ? w.name : short(addr);
}

let devnetMod = null;
async function devnet() {
  if (!devnetMod) devnetMod = await import('./devnet.js');
  return devnetMod;
}

// ---------------------------------------------------------------- toasts
function toast(kind, text, { link, linkText, sticky = false } = {}) {
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-ico">${kind === 'ok' ? '✓' : kind === 'err' ? '!' : '…'}</span><span class="toast-msg">${esc(text)}</span>${
    link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(linkText || tr('act.explorer'))} ↗</a>` : ''}`;
  el.addEventListener('click', (e) => { if (e.target.tagName !== 'A') el.remove(); });
  $('toasts').prepend(el);
  if (!sticky) setTimeout(() => el.classList.add('out'), 4800);
  if (!sticky) setTimeout(() => el.remove(), 5200);
  return el;
}

function showError(err) {
  const key = classifyError(err, CONFIG.programId);
  if (key === 'Unknown' || err?.detail) console.error(err);
  toast('err', errorText(S.lang, key));
  return key;
}

// ---------------------------------------------------------------- i18n
function applyI18n() {
  document.documentElement.lang = S.lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = tr(el.dataset.i18n); });
  $('langSwitch').innerHTML = LANGS.map((l) =>
    `<button type="button" data-lang="${l.code}" aria-pressed="${l.code === S.lang}">${l.label}</button>`).join('');
}

// ---------------------------------------------------------------- render
function renderHeader() {
  document.querySelectorAll('#modeToggle button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode)));
  const badge = $('clusterBadge');
  badge.className = `badge ${S.mode === 'demo' ? 'badge-demo' : 'badge-live'}`;
  $('clusterText').textContent = S.mode === 'demo' ? 'demo · offline' : CONFIG.cluster;
  $('demoBanner').hidden = S.mode !== 'demo';
  $('refreshBtn').hidden = S.mode !== 'devnet';
  $('refreshBtn').setAttribute('aria-label', tr('vault.refresh'));
  $('refreshBtn').title = tr('vault.refresh');
  const btn = $('connectBtn');
  btn.classList.toggle('is-connected', !!S.phantom);
  $('connectText').textContent = S.phantom ? short(S.phantom) : tr('wallet.connect');
  btn.title = S.phantom ? tr('wallet.disconnect') : '';
  $('programId').textContent = short(CONFIG.programId);
  $('programId').title = CONFIG.programId;
}

function renderVault() {
  const V = view();
  const body = $('vaultBody');
  const pill = $('statusPill');

  if (S.mode === 'devnet' && !V.ready) {
    pill.className = 'pill';
    pill.textContent = '';
    const c = S.chain;
    let msg = tr('vault.loading');
    if (!c.loading && c.error) msg = errorText(S.lang, c.error);
    else if (!c.loading && c.vault && !c.vault.exists) msg = tr('vault.notFound');
    body.innerHTML = `
      <div class="empty ${c.loading ? 'is-loading' : ''}">
        ${c.loading ? '<span class="spinner"></span>' : '<span class="empty-ico">◌</span>'}
        <p>${esc(msg)}</p>
        ${c.vault?.address ? `<p class="mono small muted">${esc(tr('vault.address'))}: <a href="${esc(devnetMod.explorerAddress(c.vault.address))}" target="_blank" rel="noopener">${esc(short(c.vault.address))}</a></p>` : ''}
      </div>`;
    return;
  }

  const v = V.vault;
  const d = V.decimals;
  pill.className = `pill ${v.paused ? 'pill-warn' : 'pill-ok'}`;
  pill.innerHTML = `<span class="dot"></span>${esc(tr(v.paused ? 'vault.paused' : 'vault.active'))}`;

  const price = sharePriceScaled(v.totalAssets, v.totalShares, 9);
  const capPct = v.depositCap > 0n ? Number(percent(v.totalAssets, v.depositCap, 2)) : 0;
  const capFill = Math.min(100, capPct);
  const addrHtml = S.mode === 'devnet'
    ? `<a class="mono" href="${esc(devnetMod.explorerAddress(v.address))}" target="_blank" rel="noopener">${esc(short(v.address))} ↗</a>`
    : `<span class="mono">${esc(short(v.address))}</span>`;

  body.innerHTML = `
    <div class="price-block">
      <div class="label">${esc(tr('vault.sharePrice'))}</div>
      <div class="price"><span class="price-num" id="priceNum">${esc(formatUnits(price, 9, 6))}</span><span class="price-unit">${esc(tr('vault.perShare'))}</span></div>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">${esc(tr('vault.totalAssets'))}</div><div class="value">${esc(fmt(v.totalAssets, d))}<span class="unit">ROMA</span></div></div>
      <div class="stat"><div class="label">${esc(tr('vault.totalShares'))}</div><div class="value">${esc(fmt(v.totalShares, d))}<span class="unit">SHR</span></div></div>
    </div>
    ${syncStrip(v, d)}
    <div class="cap">
      <div class="cap-top">
        <span class="label">${esc(tr('vault.depositCap'))}</span>
        <span class="cap-val">${v.depositCap > 0n ? `${esc(fmt(v.depositCap, d, 2))} ROMA` : esc(tr('vault.noCap'))}</span>
      </div>
      <div class="bar ${capPct >= 90 ? 'bar-hot' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${capFill.toFixed(0)}">
        <span style="width:${v.depositCap > 0n ? capFill : 0}%"></span>
      </div>
      <div class="cap-foot muted small">${v.depositCap > 0n ? esc(tr('vault.capUsed', { p: capPct.toFixed(2) })) : '&nbsp;'}</div>
    </div>
    <div class="vault-foot">
      <span class="muted small">${esc(tr('vault.address'))}: ${addrHtml}</span>
      ${S.mode === 'demo' ? `
        <span class="demo-actions">
          <button type="button" class="btn btn-gold btn-sm" id="yieldBtn" title="${esc(tr('demo.yieldDesc'))}">${esc(tr('demo.yield'))}</button>
          <button type="button" class="btn btn-ghost btn-sm" id="resetBtn">${esc(tr('demo.reset'))}</button>
        </span>` : ''}
    </div>`;
}

function pendingOf(v) {
  if (!v || v.vaultTokens === null || v.vaultTokens === undefined) return null;
  return v.vaultTokens > v.totalAssets ? v.vaultTokens - v.totalAssets : 0n;
}

/** Vault token balance vs booked total_assets. */
function syncStrip(v, d) {
  const pending = pendingOf(v);
  if (pending === null) return '';
  return `<div class="sync-strip ${pending > 0n ? 'has-pending' : ''}">
      <div class="sync-row"><span class="label">${esc(tr('vault.tokens'))}</span><strong>${esc(fmt(v.vaultTokens, d))} <small>ROMA</small></strong></div>
      <div class="sync-row"><span class="label">total_assets</span><strong>${esc(fmt(v.totalAssets, d))} <small>ROMA</small></strong></div>
      <div class="sync-note">${pending > 0n ? esc(tr('vault.pending', { v: fmt(pending, d) })) : esc(tr('vault.synced'))}</div>
    </div>`;
}

function renderPosition() {
  const V = view();
  const body = $('positionBody');
  const d = V.decimals;
  let head = '';

  if (S.mode === 'demo') {
    head = `
      <div class="wallets" role="radiogroup" aria-label="${esc(tr('demo.wallets'))}">
        ${DEMO_WALLETS.map((w) => `
          <button type="button" class="wallet ${w.address === S.demoUser ? 'is-active' : ''}" role="radio" aria-checked="${w.address === S.demoUser}" data-wallet="${w.address}">
            <span class="avatar av-${w.id}">${w.name[0]}</span>
            <span class="wallet-txt"><span class="wallet-name">${esc(w.name)}</span><span class="wallet-addr mono">${esc(short(w.address))}</span></span>
            ${w.role === 'authority' ? `<span class="tag">${esc(tr('pos.authority'))}</span>` : ''}
          </button>`).join('')}
      </div>`;
  } else if (!S.phantom) {
    body.innerHTML = `<div class="empty"><span class="empty-ico">⌁</span><p>${esc(tr('pos.connect'))}</p>
      <button type="button" class="btn btn-primary btn-sm" data-action="connect">${esc(tr('wallet.connect'))}</button></div>`;
    return;
  } else {
    head = `<div class="me"><span class="avatar av-me">◎</span><span class="mono">${esc(short(S.phantom))}</span>${V.isAuthority ? `<span class="tag">${esc(tr('pos.authority'))}</span>` : ''}</div>`;
  }

  const v = V.vault;
  const shares = V.shares ?? 0n;
  let value = 0n;
  if (v && shares > 0n && v.totalShares > 0n) value = assetsForShares(shares, v.totalAssets, v.totalShares);
  const pct = v && v.totalShares > 0n ? percent(shares, v.totalShares, 2) : '0.00';
  const pctNum = Math.min(100, Number(pct));

  body.innerHTML = `${head}
    <div class="pos-grid">
      <div class="ring" style="--p:${pctNum}" aria-label="${esc(tr('pos.pct'))} ${pct}%">
        <div class="ring-inner"><span class="ring-num">${esc(pct)}%</span><span class="ring-lbl">${esc(tr('pos.pct'))}</span></div>
      </div>
      <div class="pos-stats">
        <div class="stat"><div class="label">${esc(tr('pos.shares'))}</div><div class="value">${esc(V.shares === null ? '0' : fmt(shares, d))}<span class="unit">SHR</span></div></div>
        <div class="stat"><div class="label">${esc(tr('pos.value'))}</div><div class="value accent">${esc(fmt(value, d))}<span class="unit">ROMA</span></div></div>
        <div class="stat"><div class="label">${esc(tr('pos.balance'))}</div><div class="value small-val">${esc(fmt(V.balance, d))}<span class="unit">ROMA</span></div></div>
      </div>
    </div>`;
}

function previewRow(label, value, cls = '') {
  return `<div class="pv-row ${cls}"><span>${esc(label)}</span><strong>${value}</strong></div>`;
}

/** Same checks as the program, in the same order, for a live hint. */
function predictDepositError(V, amount) {
  const v = V.vault;
  if (amount === 0n) return 'InvalidAmount';
  if (v.paused) return 'VaultPaused';
  if (v.depositCap > 0n && v.totalAssets + amount > v.depositCap) return 'CapExceeded';
  if (sharesForDeposit(amount, v.totalAssets, v.totalShares) === 0n) return 'ZeroShares';
  if (V.balance !== null && V.balance < amount) return 'TokenInsufficientFunds';
  return null;
}

function predictWithdrawError(V, shares) {
  const v = V.vault;
  if (V.shares === null) return 'AccountNotInitialized';
  if (shares === 0n) return 'InvalidAmount';
  if (V.shares < shares) return 'InsufficientShares';
  if (assetsForShares(shares, v.totalAssets, v.totalShares) === 0n) return 'InvalidAmount';
  return null;
}

function renderForms() {
  const V = view();
  document.querySelectorAll('.tab').forEach((b) => {
    const on = b.dataset.tab === S.tab;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('actionCard').dataset.tab = S.tab;
  $('depositForm').hidden = S.tab !== 'deposit';
  $('withdrawForm').hidden = S.tab !== 'withdraw';

  const d = V.decimals;
  const canAct = V.ready && (S.mode === 'demo' || !!S.phantom) && !S.busy;
  $('depositBtn').disabled = !canAct;
  $('withdrawBtn').disabled = !canAct;
  $('depositAvail').textContent = V.balance !== null && V.balance !== undefined ? tr('form.available', { v: fmt(V.balance, d) }) : '';
  $('withdrawAvail').textContent = V.shares !== null && V.shares !== undefined ? tr('form.available', { v: fmt(V.shares, d) }) : '';

  // deposit preview
  const dp = $('depositPreview');
  if (!V.ready) { dp.innerHTML = ''; } else {
    const v = V.vault;
    const raw = $('depositInput').value;
    const amount = raw.trim() ? parseUnits(raw, d) : null;
    const first = v.totalShares === 0n || v.totalAssets === 0n;
    let html = '';
    if (raw.trim() && amount === null) {
      html = `<div class="pv-err">${esc(errorText(S.lang, 'BadInput'))}</div>`;
    } else {
      const shares = amount !== null ? sharesForDeposit(amount, v.totalAssets, v.totalShares) : 0n;
      html += previewRow(tr('preview.getShares'), `${esc(formatUnits(shares, d))} <small>SHR</small>`, 'pv-main');
      html += previewRow(tr('preview.rate'), first ? esc(tr('preview.first')) : `1 SHR = ${esc(formatUnits(sharePriceScaled(v.totalAssets, v.totalShares, 9), 9, 6))} ROMA`);
      const err = amount !== null ? predictDepositError(V, amount) : (v.paused ? 'VaultPaused' : null);
      if (err) html += `<div class="pv-err">${esc(errorText(S.lang, err))}</div>`;
      else html += `<div class="pv-note">${esc(tr('preview.rounding'))}</div>`;
    }
    if (v.paused) html += `<div class="pv-note">${esc(tr('hint.paused'))}</div>`;
    dp.innerHTML = html;
  }

  // withdraw preview
  const wp = $('withdrawPreview');
  if (!V.ready) { wp.innerHTML = ''; } else {
    const v = V.vault;
    const raw = $('withdrawInput').value;
    const shares = raw.trim() ? parseUnits(raw, d) : null;
    let html = '';
    if (raw.trim() && shares === null) {
      html = `<div class="pv-err">${esc(errorText(S.lang, 'BadInput'))}</div>`;
    } else {
      const tokens = shares !== null && v.totalShares > 0n ? assetsForShares(shares, v.totalAssets, v.totalShares) : 0n;
      html += previewRow(tr('preview.getTokens'), `${esc(formatUnits(tokens, d))} <small>ROMA</small>`, 'pv-main');
      html += previewRow(tr('preview.rate'), `1 SHR = ${esc(formatUnits(sharePriceScaled(v.totalAssets, v.totalShares, 9), 9, 6))} ROMA`);
      const err = shares !== null ? predictWithdrawError(V, shares) : null;
      if (err) html += `<div class="pv-err">${esc(errorText(S.lang, err))}</div>`;
      else html += `<div class="pv-note">${esc(tr('preview.rounding'))}</div>`;
    }
    wp.innerHTML = html;
  }
}

function renderAdmin() {
  const V = view();
  const card = $('adminCard');
  card.hidden = !V.showAdmin;
  if (card.hidden) return;
  const v = V.vault;
  $('adminDesc').textContent = S.mode === 'demo'
    ? `${tr('admin.desc')} ${tr('admin.demoNote')}`
    : tr('admin.desc');
  const pb = $('pauseBtn');
  pb.textContent = v.paused ? tr('admin.unpause') : tr('admin.pause');
  pb.className = `btn ${v.paused ? 'btn-primary' : 'btn-warn'}`;
  pb.disabled = S.busy;
  $('capBtn').disabled = S.busy;
  const pending = pendingOf(v);
  $('syncDesc').textContent = tr('admin.syncDesc');
  $('syncBtn').textContent = pending > 0n ? `${tr('admin.sync')} · +${fmt(pending, V.decimals)} ROMA` : tr('admin.sync');
  $('syncBtn').classList.toggle('btn-gold', pending > 0n);
  $('syncBtn').classList.toggle('btn-ghost', !(pending > 0n));
  $('syncBtn').disabled = S.busy;
  $('capInput').placeholder = v.depositCap > 0n ? plain(v.depositCap, V.decimals) : '0';
}

function eventLine(ev, d) {
  const x = ev.data;
  switch (ev.name) {
    case 'Deposited': return tr('ev.depositLine', { amount: fmt(x.amount, d), shares: fmt(x.shares, d) });
    case 'Withdrawn': return tr('ev.withdrawLine', { amount: fmt(x.amount, d), shares: fmt(x.shares, d) });
    case 'PausedChanged': return tr(x.paused ? 'ev.pausedOn' : 'ev.pausedOff');
    case 'CapChanged': return tr('ev.capLine', { cap: x.depositCap > 0n ? `${fmt(x.depositCap, d, 2)} ROMA` : tr('vault.noCap') });
    case 'YieldTransferred': return tr('ev.yieldLine', { amount: fmt(x.amount, d) });
    case 'AssetsSynced': return tr('ev.syncLine', { amount: fmt(x.gained, d), total: `${fmt(x.totalAssets, d)} ROMA` });
    case 'VaultInitialized': return tr('ev.capLine', { cap: x.depositCap > 0n ? `${fmt(x.depositCap, d, 2)} ROMA` : tr('vault.noCap') });
    default: return '';
  }
}

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
const EV_ICON = {
  Deposited: svg('M12 5v14M6 13l6 6 6-6'),
  Withdrawn: svg('M12 19V5M6 11l6-6 6 6'),
  PausedChanged: svg('M9 6v12M15 6v12'),
  CapChanged: svg('M4 18h16M7 14l3-6 4 4 3-6'),
  AssetsSynced: svg('M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4'),
  YieldTransferred: svg('M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6'),
  VaultInitialized: svg('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z'),
};

function renderFeed() {
  const V = view();
  const d = V.decimals;
  const list = V.events || [];
  $('actCount').textContent = list.length ? String(list.length) : '';
  if (!list.length) {
    $('feed').innerHTML = `<li class="feed-empty">${esc(S.mode === 'devnet' && S.chain.loading ? tr('vault.loading') : tr('act.empty'))}</li>`;
    return;
  }
  $('feed').innerHTML = list.map((ev) => {
    const who = ev.user ? (S.mode === 'demo' ? walletName(ev.user) : short(ev.user)) : '';
    const link = S.mode === 'devnet' && ev.sig && devnetMod
      ? `<a class="feed-link" href="${esc(devnetMod.explorerTx(ev.sig))}" target="_blank" rel="noopener">${esc(tr('act.explorer'))} ↗</a>`
      : `<span class="feed-sig mono" title="${esc(ev.sig || '')}">${esc(ev.sig ? short(ev.sig) : '')}</span>`;
    return `<li class="feed-item ev-${esc(ev.name)}">
      <span class="feed-ico">${EV_ICON[ev.name] || '•'}</span>
      <div class="feed-main">
        <div class="feed-top"><strong>${esc(tr('ev.' + ev.name))}</strong><span class="muted small">${esc(timeAgo(ev.ts))}</span></div>
        <div class="feed-line">${esc(eventLine(ev, d))}</div>
        <div class="feed-meta muted small">${who ? `<span>${esc(who)}</span>` : ''}${link}</div>
      </div>
    </li>`;
  }).join('');
}

function render() {
  renderHeader();
  renderVault();
  renderPosition();
  renderForms();
  renderAdmin();
  renderFeed();
}

// ---------------------------------------------------------------- devnet data
let refreshSeq = 0;
async function refreshChain({ quiet = false } = {}) {
  if (S.mode !== 'devnet') return;
  const seq = ++refreshSeq;
  S.chain.loading = true;
  if (!quiet) { S.chain.error = null; render(); }
  try {
    const dn = await devnet();
    if (!quiet && !dn.isLoaded()) toast('info', tr('tx.loadingWeb3'));
    const vault = await dn.fetchVault();
    if (seq !== refreshSeq) return;
    if (vault.exists) vault.vaultTokens = await dn.fetchVaultTokens(vault);
    S.chain.vault = vault;
    S.chain.position = null;
    S.chain.balance = null;
    if (vault.exists && S.phantom) {
      const [pos, bal] = await Promise.all([
        dn.fetchPosition(vault.address, S.phantom),
        dn.fetchTokenBalance(S.phantom, vault.mint, vault.tokenProgram),
      ]);
      S.chain.position = pos;
      S.chain.balance = bal;
    }
    if (vault.exists) {
      try { S.chain.events = await dn.fetchEvents(vault.address); } catch (e) { console.warn('events', e); }
    } else {
      S.chain.events = [];
    }
    S.chain.error = null;
  } catch (e) {
    console.error(e);
    S.chain.error = classifyError(e, CONFIG.programId);
    if (S.chain.error === 'Unknown') S.chain.error = 'Network';
  } finally {
    if (seq === refreshSeq) {
      S.chain.loading = false;
      render();
    }
  }
}

// ---------------------------------------------------------------- actions
async function runDevnetTx(fn, okText) {
  const dn = await devnet();
  S.busy = true;
  render();
  const status = toast('info', tr('tx.signing'), { sticky: true });
  try {
    const sig = await fn(dn, (k) => { status.querySelector('.toast-msg').textContent = tr(k); });
    status.remove();
    toast('ok', okText(), { link: dn.explorerTx(sig) });
    return true;
  } catch (e) {
    status.remove();
    showError(e);
    return false;
  } finally {
    S.busy = false;
    await refreshChain({ quiet: true });
  }
}

function pulse(id) {
  const el = $(id);
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}

async function onDeposit(e) {
  e.preventDefault();
  const V = view();
  const amount = parseUnits($('depositInput').value, V.decimals);
  if (amount === null) return void toast('err', errorText(S.lang, 'BadInput'));
  if (S.mode === 'demo') {
    try {
      const ev = S.demo.deposit(S.demoUser, amount);
      saveDemo();
      toast('ok', tr('ok.deposit', { amount: fmt(ev.data.amount, V.decimals), shares: fmt(ev.data.shares, V.decimals) }));
      $('depositInput').value = '';
      render();
      pulse('priceNum');
    } catch (err) { showError(err); }
    return;
  }
  if (!S.phantom) return void toast('err', errorText(S.lang, 'NoWallet'));
  const v = V.vault;
  const shares = sharesForDeposit(amount, v.totalAssets, v.totalShares);
  const ok = await runDevnetTx(
    (dn, st) => dn.deposit(v, S.phantom, amount, st),
    () => tr('ok.deposit', { amount: fmt(amount, V.decimals), shares: fmt(shares, V.decimals) }),
  );
  if (ok) { $('depositInput').value = ''; renderForms(); }
}

async function onWithdraw(e) {
  e.preventDefault();
  const V = view();
  const shares = parseUnits($('withdrawInput').value, V.decimals);
  if (shares === null) return void toast('err', errorText(S.lang, 'BadInput'));
  if (S.mode === 'demo') {
    try {
      const ev = S.demo.withdraw(S.demoUser, shares);
      saveDemo();
      toast('ok', tr('ok.withdraw', { amount: fmt(ev.data.amount, V.decimals), shares: fmt(ev.data.shares, V.decimals) }));
      $('withdrawInput').value = '';
      render();
    } catch (err) { showError(err); }
    return;
  }
  if (!S.phantom) return void toast('err', errorText(S.lang, 'NoWallet'));
  const v = V.vault;
  const amount = v.totalShares > 0n ? assetsForShares(shares, v.totalAssets, v.totalShares) : 0n;
  const ok = await runDevnetTx(
    (dn, st) => dn.withdraw(v, S.phantom, shares, st),
    () => tr('ok.withdraw', { amount: fmt(amount, V.decimals), shares: fmt(shares, V.decimals) }),
  );
  if (ok) { $('withdrawInput').value = ''; renderForms(); }
}

async function onPause() {
  const V = view();
  const next = !V.vault.paused;
  if (S.mode === 'demo') {
    try {
      S.demo.setPaused(S.demoUser, next);
      saveDemo();
      toast('ok', tr(next ? 'ok.paused' : 'ok.unpaused'));
      render();
    } catch (err) { showError(err); }
    return;
  }
  await runDevnetTx((dn, st) => dn.setPaused(V.vault, S.phantom, next, st), () => tr(next ? 'ok.paused' : 'ok.unpaused'));
}

async function onCap(e) {
  e.preventDefault();
  const V = view();
  const raw = $('capInput').value;
  const cap = parseUnits(raw.trim() === '' ? '' : raw, V.decimals);
  if (cap === null) return void toast('err', errorText(S.lang, 'BadInput'));
  if (S.mode === 'demo') {
    try {
      S.demo.setDepositCap(S.demoUser, cap);
      saveDemo();
      toast('ok', tr('ok.cap'));
      $('capInput').value = '';
      render();
    } catch (err) { showError(err); }
    return;
  }
  const ok = await runDevnetTx((dn, st) => dn.setDepositCap(V.vault, S.phantom, cap, st), () => tr('ok.cap'));
  if (ok) $('capInput').value = '';
}

function onYield() {
  try {
    const ev = S.demo.transferYield(5n);
    saveDemo();
    toast('ok', tr('ok.yield', { amount: fmt(ev.data.amount, S.demo.vault.decimals) }));
    render();
    pulse('priceNum');
  } catch (err) { showError(err); }
}

async function onSync() {
  const V = view();
  if (S.mode === 'demo') {
    try {
      const ev = S.demo.syncAssets(S.demoUser);
      saveDemo();
      if (ev) toast('ok', tr('ok.sync', { amount: fmt(ev.data.gained, V.decimals) }));
      else toast('info', tr('ok.syncNothing'));
      render();
      if (ev) pulse('priceNum');
    } catch (err) { showError(err); }
    return;
  }
  const pending = pendingOf(V.vault);
  await runDevnetTx(
    (dn, st) => dn.syncAssets(V.vault, S.phantom, st),
    () => (pending > 0n ? tr('ok.sync', { amount: fmt(pending, V.decimals) }) : tr('ok.syncNothing')),
  );
}

function onReset() {
  S.demo = new DemoVault(initialDemoState());
  S.demoUser = DEMO_WALLETS[0].address;
  LS.del(DEMO_KEY);
  LS.set('roma-demo-user', S.demoUser);
  toast('info', tr('ok.reset'));
  render();
}

async function onConnect() {
  if (S.phantom) {
    try { await disconnectPhantom(); } catch { /* ignore */ }
    S.phantom = null;
    render();
    refreshChain({ quiet: true });
    return;
  }
  if (!getPhantom()) {
    toast('err', tr('wallet.noPhantom'), { link: 'https://phantom.app', linkText: 'phantom.app' });
    return;
  }
  try {
    S.phantom = await connectPhantom();
    toast('ok', `${tr('wallet.connected')}: ${short(S.phantom)}`);
    if (S.mode === 'demo') toast('info', tr('wallet.devnetOnly'));
    render();
    refreshChain();
  } catch (err) { showError(err); }
}

function setMode(mode) {
  if (mode === S.mode) return;
  S.mode = mode;
  LS.set('roma-mode', mode);
  $('depositInput').value = '';
  $('withdrawInput').value = '';
  render();
  if (mode === 'devnet') refreshChain();
}

// ---------------------------------------------------------------- events
function bind() {
  $('modeToggle').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
  });
  $('langSwitch').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lang]');
    if (!b) return;
    S.lang = b.dataset.lang;
    LS.set('roma-lang', S.lang);
    applyI18n();
    render();
  });
  $('connectBtn').addEventListener('click', onConnect);
  $('refreshBtn').addEventListener('click', () => refreshChain());

  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    S.tab = b.dataset.tab;
    renderForms();
  });
  $('depositInput').addEventListener('input', renderForms);
  $('withdrawInput').addEventListener('input', renderForms);
  $('depositMax').addEventListener('click', () => {
    const V = view();
    if (V.balance === null || V.balance === undefined) return;
    $('depositInput').value = plain(V.balance, V.decimals);
    renderForms();
  });
  $('withdrawMax').addEventListener('click', () => {
    const V = view();
    $('withdrawInput').value = plain(V.shares ?? 0n, V.decimals);
    renderForms();
  });
  $('depositForm').addEventListener('submit', onDeposit);
  $('withdrawForm').addEventListener('submit', onWithdraw);
  $('pauseBtn').addEventListener('click', onPause);
  $('capForm').addEventListener('submit', onCap);
  $('syncBtn').addEventListener('click', onSync);

  // Delegated clicks inside re-rendered cards.
  document.addEventListener('click', (e) => {
    const w = e.target.closest('[data-wallet]');
    if (w) {
      S.demoUser = w.dataset.wallet;
      LS.set('roma-demo-user', S.demoUser);
      render();
      return;
    }
    if (e.target.closest('#yieldBtn')) return onYield();
    if (e.target.closest('#resetBtn')) return onReset();
    if (e.target.closest('[data-action="connect"]')) return onConnect();
  });

  onPhantomChange((addr) => {
    S.phantom = addr;
    render();
    refreshChain({ quiet: true });
  });

  setInterval(() => { if (S.mode === 'devnet' && !S.busy && document.visibilityState === 'visible') refreshChain({ quiet: true }); }, 30_000);
  setInterval(renderFeed, 30_000);
}

// ---------------------------------------------------------------- boot
async function boot() {
  if (!DEMO_WALLETS.some((w) => w.address === S.demoUser)) S.demoUser = DEMO_WALLETS[0].address;
  applyI18n();
  bind();
  render();
  // Silent reconnect if the site is already trusted by Phantom.
  if (getPhantom()) {
    try {
      S.phantom = await connectPhantom({ onlyIfTrusted: true });
      render();
    } catch { /* not trusted yet */ }
  }
  if (S.mode === 'devnet') refreshChain();
}

boot();

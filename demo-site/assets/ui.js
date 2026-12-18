// Shared pieces for the public pages: escaping, icons, nav, formatting and the API

import { ICONS } from './art.js';

/** Escape anything that came from a manifest or the network before it touches the DOM */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const ic = (name, size = 18, sw = 1.6) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"></path></svg>`;

export const logo = (s = 22) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="#0d0d0d" stroke-width="4"></circle><circle cx="12" cy="12" r="8" fill="none" stroke="#0f8b8d" stroke-width="4.2" stroke-dasharray="3.2 9.37" transform="rotate(-22 12 12)"></circle></svg>`;

export const DOCS = '/protect';
export const SOURCE = 'https://github.com/martinoyovo/lifeboat';

const LINKS = [['Devices', '/devices'], ['How it works', '/#how'], ['Trustees', '/trustees'], ['Public log', '/log']];

export function chrome(active) {
  const top = document.getElementById('top');
  if (top) {
    top.className = 'wrap top';
    top.innerHTML = `<a href="/" class="brand">${logo()}Lifeboat</a>
      <nav class="nav" aria-label="Main">${LINKS.map(([l, h]) => `<a href="${h}"${l === active ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
      <div class="top-end"><a href="${DOCS}" class="pill dark sm">Add your product</a></div>`;
  }
  const trust = document.getElementById('trust');
  if (trust) {
    trust.className = 'trust';
    trust.innerHTML = `<span>${ic('Sealed', 16)}Lifeboat never holds the key</span>
      <span>${ic('Log', 16)}<span>Everything that happens is on a <a href="/log">public log</a></span></span>
      <span>${ic('Verify', 16)}<span><a href="https://github.com/martinoyovo/lifeboat">Open source</a>, anyone can check it</span></span>`;
  }
  if (!document.querySelector('body > footer')) {
    const f = document.createElement('footer');
    f.className = 'foot';
    const col = (title, links) => `<div><div class="foot-h">${title}</div>${links.map(([l, h]) => `<a href="${h}">${l}</a>`).join('')}</div>`;
    f.innerHTML = `<div class="wrap foot-in">
        <div class="foot-brand"><a href="/" class="brand">${logo()}Lifeboat</a><p>Keeps smart devices working after the company behind them is gone</p></div>
        ${col('Owners', [['Devices', '/devices'], ['How it works', '/#how'], ['Public log', '/log']])}
        ${col('Companies', [['Add your product', '/protect'], ['Release plan spec', `${SOURCE}/blob/main/spec/release-plan.md`]])}
        ${col('Trustees', [['All trustees', '/trustees'], ['Become a trustee', '/trustees/join']])}
      </div>
      <div class="wrap foot-base"><span>Open source under the MIT licence</span><a href="https://github.com/martinoyovo/lifeboat">Source on GitHub${ic("Arrow", 15)}</a></div>`;
    document.body.append(f);
  }
  for (const el of document.querySelectorAll('[data-ic]')) el.innerHTML = ic(el.dataset.ic, Number(el.dataset.size || 18), Number(el.dataset.sw || 1.6));
}

const FROZEN_AT = 1797569607324;
const shift = (d) => {
  if (!d || typeof d !== 'object' || !d.state) return d;
  const by = Date.now() - FROZEN_AT;
  const move = (t) => (t ? new Date(Date.parse(t) + by).toISOString() : t);
  if (d.state === 'COUNTDOWN' && d.countdown) {
    d.countdown.started_at = move(d.countdown.started_at);
    d.countdown.ends_at = move(d.countdown.ends_at);
    d.countdown.remaining_seconds = Math.max(0, Math.round((Date.parse(d.countdown.ends_at) - Date.now()) / 1000));
  }
  if (d.state === 'COUNTDOWN' || d.state === 'PROTECTED') d.last_heartbeat_at = move(d.last_heartbeat_at);
  return d;
};

export async function api(path) {
  const r = await fetch(path, { headers: { accept: 'application/json' } });
  const raw = await r.json().catch(() => ({}));
  const data = Array.isArray(raw) ? raw.map(shift) : shift(raw);
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}

// ── states ────────────────────────────────────────────────────────────────

export const STATE = {
  AWAITING_BUNDLE: { key: 'setup', label: 'Setting up', icon: 'Countdown' },
  AWAITING_CUSTODY: { key: 'setup', label: 'Setting up', icon: 'Countdown' },
  PROTECTED: { key: 'protected', label: 'Protected', icon: 'Verify' },
  COUNTDOWN: { key: 'countdown', label: 'Countdown', icon: 'Hour' },
  RELEASED: { key: 'released', label: 'Released', icon: 'Released' },
  SUPERSEDED: { key: 'superseded', label: 'Replaced', icon: 'Route' },
};

export const statusPill = (state) => {
  const s = STATE[state] ?? STATE.PROTECTED;
  return `<span class="status ${s.key}">${ic(s.icon, 13, s.key === 'countdown' ? 2 : 1.7)}${s.label}</span>`;
};

/** What a bundle file kind means to an owner */
export const KIND = {
  firmware: { label: 'Firmware', icon: 'Firmware', tone: 'blue', note: 'The device software' },
  'signing-key': { label: 'Signing key', icon: 'Key', tone: 'teal', note: 'So you can install your own updates' },
  'server-code': { label: 'Server code', icon: 'Cloud', tone: 'purple', note: 'The cloud side, ready to run yourself' },
  'model-weights': { label: 'Model weights', icon: 'Box', tone: 'purple', note: 'The AI model the device relies on' },
  docs: { label: 'Docs', icon: 'Log', tone: 'green', note: 'Build and setup notes from the maker' },
  app: { label: 'App', icon: 'Device', tone: 'blue', note: 'The companion app' },
};
export const kindOf = (k) => KIND[k] ?? { label: k.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), icon: 'Box', tone: 'grey', note: 'Included in the bundle' };

// ── formatting ────────────────────────────────────────────────────────────

export const pad = (n) => String(n).padStart(2, '0');

export function bytes(n) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

/** "14 days", "6 hours", "45 seconds": for release plan settings */
export function span(sec) {
  const parts = [[604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
  for (const [s, w] of parts) {
    if (sec >= s && sec % s === 0) { const n = sec / s; return `${n} ${w}${n === 1 ? '' : 's'}`; }
  }
  for (const [s, w] of parts) if (sec >= s) { const n = Math.round(sec / s); return `${n} ${w}${n === 1 ? '' : 's'}`; }
  return `${sec} seconds`;
}

/** "every day", "every 6 hours" */
export const every = (sec) => (sec === 86400 ? 'every day' : sec === 3600 ? 'every hour' : sec === 604800 ? 'every week' : `every ${span(sec)}`);

export function ago(iso, now = Date.now()) {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  if (s < 90) return 'a minute ago';
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 5400) return 'an hour ago';
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
  if (s < 172800) return 'yesterday';
  return `${Math.round(s / 86400)} days ago`;
}

const sameYear = (d) => d.getFullYear() === new Date().getFullYear();
export const date = (iso) => { const d = new Date(iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear(d) ? {} : { year: 'numeric' }) }); };
export const dateTime = (iso) => { const d = new Date(iso); return d.toLocaleString(undefined, { month: 'short', day: 'numeric', ...(sameYear(d) ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit' }); };

/** Split seconds into the four clock units */
export function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  return { d: Math.floor(sec / 86400), h: Math.floor((sec % 86400) / 3600), m: Math.floor((sec % 3600) / 60), s: sec % 60 };
}

/** Product names already carry the brand most of the time (Kestrel One by Kestrel Labs) */
export const product = (m) => m.product.name;

let toastTimer;
export function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
}

export function copyButtons(root = document) {
  for (const b of root.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch { toast('Copy failed, select the text instead'); }
    });
  }
}

export function fail(el, err) {
  el.innerHTML = `<div class="empty">${ic('Warning', 28)}<div style="font-size: 17px; color: var(--ink); font-weight: 500">${err.status === 404 ? 'Nothing here' : 'Could not reach the escrow'}</div><div>${esc(err.status === 404 ? 'This escrow has no record of that device' : err.message)}</div><a class="pill light sm" href="/devices">See all devices</a></div>`;
}

/** One line in a list of devices */
export function deviceRow(d) {
  const m = d.manifest;
  const s = STATE[d.state] ?? STATE.PROTECTED;
  const meta = d.state === 'COUNTDOWN' && d.countdown
    ? `Key goes public ${date(d.countdown.ends_at)}`
    : d.state === 'RELEASED' ? `Released ${date(d.released_at)}`
    : d.state === 'PROTECTED' ? `Last check-in ${ago(d.last_heartbeat_at ?? d.protected_at)}`
    : d.state === 'SUPERSEDED' ? 'Replaced by a newer deposit'
    : 'Trustees are confirming their shares';
  return `<a class="item" href="/d/${esc(d.id)}">
    <span class="tile ${s.key === 'countdown' ? 't-teal' : s.key === 'released' ? 't-blue' : s.key === 'protected' ? 't-green' : 't-grey'}">${ic('Device', 20)}</span>
    <span class="grow"><span class="t">${esc(product(m))}</span><br><span class="m">${esc(m.product.vendor)} · ${esc(meta)}</span></span>
    ${statusPill(d.state)}
  </a>`;
}

export function matches(d, q) {
  const m = d.manifest;
  const hay = [m.product.name, m.product.vendor, m.product.kind, ...(m.product.models ?? []), m.vendor.name, d.id].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

{
  const bar = document.createElement('div');
  bar.setAttribute('role', 'note');
  bar.style.cssText = 'background: #0f8b8d; color: #fff; font-size: 13px; text-align: center; padding: 8px 16px; line-height: 1.4';
  bar.textContent = 'This is a demo network, the companies and devices on it are made up';
  document.body.prepend(bar);
}

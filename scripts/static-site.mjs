#!/usr/bin/env node
// Turns a running escrow into a static demo site: the public pages plus a frozen copy of
// the API they read. Any web host that honours .htaccess (Apache, LiteSpeed) can serve it.
//
//   node scripts/static-site.mjs --escrow http://127.0.0.1:7300 --out site
//
// Countdowns and check-ins are moved forward in the browser so the demo never looks stale.
// The public log is left exactly as it was written, so its signatures still verify.

import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { escrow: { type: 'string', default: 'http://127.0.0.1:7300' }, out: { type: 'string', default: 'site' } } });
const escrow = values.escrow.replace(/\/+$/, '');
const out = values.out;
const web = fileURLToPath(new URL('../packages/escrow/web', import.meta.url));

const get = async (path) => {
  const r = await fetch(escrow + path);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r;
};
const json = async (path) => (await get(path)).json();
const put = (rel, body) => {
  const file = join(out, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, body);
};

cpSync(web, out, { recursive: true });

const deposits = await json('/v1/deposits');
put('v1/deposits.json', JSON.stringify(deposits));
put('v1/trustees.json', JSON.stringify(await json('/v1/trustees')));
put('v1/log.json', JSON.stringify(await json('/v1/log?since=0&limit=5000')));
for (const d of deposits) {
  put(`v1/deposits/${d.id}.json`, JSON.stringify(await json(`/v1/deposits/${d.id}`)));
  put(`v1/deposits/${d.id}/shares.json`, JSON.stringify(await json(`/v1/deposits/${d.id}/shares`).catch(() => [])));
  put(`v1/deposits/${d.id}/feed.atom`, await (await get(`/v1/deposits/${d.id}/feed.atom`)).text());
  const bundle = await get(`/v1/deposits/${d.id}/bundle`).catch(() => null);
  if (bundle) put(`v1/deposits/${d.id}/bundle`, Buffer.from(await bundle.arrayBuffer()));
}

// The browser side: keep live-looking times live, and say plainly that this is a demo
const ui = join(out, 'assets/ui.js');
const at = Date.now();
const src = readFileSync(ui, 'utf8').replace(
  /export async function api\(path\) \{\n  const r = await fetch\(path, \{ headers: \{ accept: 'application\/json' \} \}\);\n  const data = await r\.json\(\)\.catch\(\(\) => \(\{\}\)\);/,
  `const FROZEN_AT = ${at};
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
  const data = Array.isArray(raw) ? raw.map(shift) : shift(raw);`,
);
if (src === readFileSync(ui, 'utf8')) throw new Error('could not patch api() in ui.js');
writeFileSync(ui, `${src}
{
  const bar = document.createElement('div');
  bar.setAttribute('role', 'note');
  bar.style.cssText = 'background: #0f8b8d; color: #fff; font-size: 13px; text-align: center; padding: 8px 16px; line-height: 1.4';
  bar.textContent = 'This is a demo network, the companies and devices on it are made up';
  document.body.prepend(bar);
}
`);

const pages = [['devices', 'devices.html'], ['d/[0-9a-f]{16}', 'device.html'], ['trustees', 'trustees.html'], ['trustees/join', 'join.html'], ['protect', 'protect.html'], ['log', 'log.html']];
put('.htaccess', `Options -Indexes
DirectorySlash Off
DirectoryIndex index.html
AddType application/atom+xml .atom
AddType font/woff2 .woff2
AddType text/javascript .js
<Files "bundle">
  ForceType application/octet-stream
</Files>
<IfModule mod_headers.c>
  Header always set Content-Security-Policy "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "no-referrer"
  Header always set Access-Control-Allow-Origin "*"
</IfModule>
RewriteEngine On
${pages.map(([p, f]) => `RewriteRule ^${p}/?$ ${f} [L]`).join('\n')}
RewriteRule ^v1/deposits/?$ v1/deposits.json [L,T=application/json]
RewriteRule ^v1/deposits/([0-9a-f]{16})/?$ v1/deposits/$1.json [L,T=application/json]
RewriteRule ^v1/deposits/([0-9a-f]{16})/shares/?$ v1/deposits/$1/shares.json [L,T=application/json]
RewriteRule ^v1/trustees/?$ v1/trustees.json [L,T=application/json]
RewriteRule ^v1/log/?$ v1/log.json [L,T=application/json]
`);
// The same routes and headers for Vercel, which ignores .htaccess
put('vercel.json', `${JSON.stringify({
  cleanUrls: false,
  trailingSlash: false,
  rewrites: [
    ...pages.map(([p, f]) => ({ source: `/${p.replace('d/[0-9a-f]{16}', 'd/:id([0-9a-f]{16})')}`, destination: `/${f}` })),
    { source: '/v1/deposits', destination: '/v1/deposits.json' },
    { source: '/v1/deposits/:id([0-9a-f]{16})', destination: '/v1/deposits/:id.json' },
    { source: '/v1/deposits/:id([0-9a-f]{16})/shares', destination: '/v1/deposits/:id/shares.json' },
    { source: '/v1/trustees', destination: '/v1/trustees.json' },
    { source: '/v1/log', destination: '/v1/log.json' },
  ],
  headers: [
    { source: '/(.*)', headers: [
      { key: 'Content-Security-Policy', value: "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Access-Control-Allow-Origin', value: '*' },
    ] },
    { source: '/v1/deposits/:id/bundle', headers: [{ key: 'Content-Type', value: 'application/octet-stream' }] },
    { source: '/v1/deposits/:id/feed.atom', headers: [{ key: 'Content-Type', value: 'application/atom+xml' }] },
  ],
}, null, 2)}\n`);
console.log(`Static demo written to ${out} (${deposits.length} devices)`);

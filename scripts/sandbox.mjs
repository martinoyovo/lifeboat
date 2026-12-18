#!/usr/bin/env node
// A local Lifeboat network to look at and play with: one escrow with its public pages,
// five trustee nodes, and five made-up products in every state.
//
//   npm run build && npm run sandbox     then open http://127.0.0.1:7300
//
// State lives in ./sandbox. Delete that folder to start fresh.

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'sandbox');
const bin = (p) => join(root, 'packages', p, 'dist', 'main.js');
const PORT = Number(process.env.PORT ?? 7300);
const ESCROW = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fresh = !existsSync(dir);
const procs = [];

const TRUSTEES = [
  ['repair', 'Community repair network'],
  ['law', 'University law clinic'],
  ['library', 'Public library consortium'],
  ['rights', 'Digital rights group'],
  ['audit', 'Independent security auditor'],
];

// Made-up companies. Timings are shrunk where a state needs to be reached quickly
const PRODUCTS = [
  { slug: 'kestrel', vendor: 'Kestrel Labs', product: 'Kestrel One', kind: 'Thermostat', plan: { heartbeat_every: '1s', missed_after: '3s', countdown: '14d' }, beat: true },
  { slug: 'orbit', vendor: 'Orbit Audio', product: 'Orbit Speaker', kind: 'Speaker', plan: {}, beat: true },
  { slug: 'hearthly', vendor: 'Hearthly', product: 'Hearthly Hub', kind: 'Home hub', plan: { heartbeat_every: '1s', missed_after: '2s', countdown: '4s' }, beat: true },
  { slug: 'pellet', vendor: 'Pellet Co', product: 'Pellet Feeder', kind: 'Pet feeder', plan: {}, eol: 'We are closing the company at the end of the month, thank you for feeding with us' },
  { slug: 'lumen', vendor: 'Lumen Works', product: 'Lumen Strip', kind: 'Light strip', plan: {}, beat: true },
];

function start(name, file, args) {
  const p = spawn(process.execPath, ['--no-warnings', file, ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  procs.push(p);
  return p;
}
const cli = (args, cwd) => run(process.execPath, ['--no-warnings', bin('cli'), ...args], { cwd, env: { ...process.env, NO_COLOR: '1' } });
const api = async (path) => (await fetch(ESCROW + path)).json();
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error('sandbox timed out');
    await sleep(200);
  }
}

mkdirSync(dir, { recursive: true });
start('escrow', bin('escrow'), ['--port', String(PORT), '--data', join(dir, 'escrow'), '--tick-ms', '250']);
await until(() => api('/health'));

for (const [i, [id, name]] of TRUSTEES.entries()) {
  const data = join(dir, 'trustees', id);
  const admin = String(7400 + i);
  if (!existsSync(data)) await run(process.execPath, ['--no-warnings', bin('trustee'), 'init', '--id', id, '--name', name, '--data', data, '--admin-port', admin]);
  start(`trustee ${id}`, bin('trustee'), ['serve', '--escrow', ESCROW, '--mode', 'auto', '--poll', '1', '--data', data, '--admin-port', admin]);
}
await until(async () => (await api('/v1/trustees')).length === TRUSTEES.length);

if (fresh) {
  for (const p of PRODUCTS) {
    const v = join(dir, 'makers', p.slug);
    for (const d of ['server', 'firmware', 'keys', 'docs']) mkdirSync(join(v, d), { recursive: true });
    writeFileSync(join(v, 'server/cloud.js'), `// ${p.vendor} cloud\nconsole.log('ok')\n`);
    writeFileSync(join(v, 'server/schema.sql'), 'create table devices (id text primary key);\n');
    writeFileSync(join(v, `firmware/${p.slug}-2.3.1.bin`), randomBytes(process.env.LIFEBOAT_SANDBOX_FIRMWARE_KB ? 1024 * Number(process.env.LIFEBOAT_SANDBOX_FIRMWARE_KB) : 1024 * 1024 * (2 + Math.floor(Math.random() * 6))));
    writeFileSync(join(v, 'keys/firmware-signing-key.pem'), '-----BEGIN PRIVATE KEY-----\nsandbox\n-----END PRIVATE KEY-----\n');
    writeFileSync(join(v, 'docs/REBUILD.md'), `# Rebuilding ${p.product}\n`);
    await cli(['init', '--vendor', p.vendor, '--product', p.product, '--escrow', ESCROW], v);
    const cfg = JSON.parse(readFileSync(join(v, 'lifeboat.json'), 'utf8'));
    cfg.product.kind = p.kind;
    cfg.custody = { threshold: 3, trustees: TRUSTEES.map(([id]) => id) };
    cfg.release_plan = { ...cfg.release_plan, ...p.plan };
    writeFileSync(join(v, 'lifeboat.json'), JSON.stringify(cfg, null, 2));
    await cli(['deposit'], v);
    const id = JSON.parse(readFileSync(join(v, '.lifeboat/state.json'), 'utf8')).deposits.at(-1).id;
    await until(async () => (await api(`/v1/deposits/${id}`)).state === 'PROTECTED');
    if (p.beat) await cli(['heartbeat'], v);
    if (p.eol) await cli(['end-of-life', '--note', p.eol, '--yes'], v);
    console.log(`  ${p.product.padEnd(16)} /d/${id}`);
  }
}

console.log(`\nLifeboat sandbox running at ${ESCROW}  (Ctrl+C to stop)`);
const stop = () => { for (const p of procs) p.kill('SIGTERM'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

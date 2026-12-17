// End to end, across real processes: an escrow, three trustees (one manual),
// and the vendor and owner CLI. Timings are compressed to seconds.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const pkg = (p) => fileURLToPath(new URL(`../../${p}/dist/main.js`, import.meta.url));
const BIN = { escrow: pkg('escrow'), trustee: pkg('trustee'), cli: pkg('cli') };
const PORT = 17300 + Math.floor(Math.random() * 500);
const ESCROW = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'lifeboat-e2e-'));
const procs = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(name, bin, args) {
  const p = spawn(process.execPath, ['--no-warnings', bin, ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.output = () => out;
  procs.set(name, p);
  return p;
}
async function stop(name) {
  const p = procs.get(name);
  if (!p) return;
  procs.delete(name);
  await new Promise((r) => { p.once('exit', r); p.kill('SIGTERM'); setTimeout(r, 2000); });
}
const startEscrow = () => start('escrow', BIN.escrow, ['--port', String(PORT), '--data', join(dir, 'escrow'), '--tick-ms', '100']);

async function cli(args, cwd = join(dir, 'vendor')) {
  const { stdout } = await run(process.execPath, ['--no-warnings', BIN.cli, ...args], { cwd, env: { ...process.env, NO_COLOR: '1' } });
  return stdout;
}
async function trusteeCli(id, args) {
  const port = { repair: 17401, law: 17402, library: 17403 }[id] + (PORT - 17300);
  const { stdout } = await run(process.execPath, ['--no-warnings', BIN.trustee, ...args, '--data', join(dir, `t-${id}`), '--admin-port', String(port)], { cwd: dir });
  return stdout;
}
async function api(path) {
  const r = await fetch(ESCROW + path);
  return r.json();
}
async function until(fn, ms = 20000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}
const deposits = () => JSON.parse(readFileSync(join(dir, 'vendor/.lifeboat/state.json'), 'utf8')).deposits;
const latest = () => deposits().at(-1).id;

before(async () => {
  startEscrow();
  await until(() => api('/health'), 10000, 'escrow');
  const trustees = [['repair', 'auto'], ['law', 'auto'], ['library', 'manual']];
  for (const [id, mode] of trustees) {
    await trusteeCli(id, ['init', '--id', id, '--name', `Trustee ${id}`]);
    const port = { repair: 17401, law: 17402, library: 17403 }[id] + (PORT - 17300);
    start(`t-${id}`, BIN.trustee, ['serve', '--escrow', ESCROW, '--mode', mode, '--poll', '0.3', '--data', join(dir, `t-${id}`), '--admin-port', String(port)]);
  }
  await until(async () => (await api('/v1/trustees')).length === 3, 10000, 'trustee registration');

  const v = join(dir, 'vendor');
  mkdirSync(join(v, 'server'), { recursive: true });
  mkdirSync(join(v, 'firmware'));
  mkdirSync(join(v, 'keys'));
  writeFileSync(join(v, 'server/cloud.js'), 'console.log("still here")\n');
  writeFileSync(join(v, 'firmware/k1.bin'), randomBytes(2 * 1024 * 1024 + 123));
  writeFileSync(join(v, 'keys/firmware-signing-key.pem'), 'PRIVATE KEY\n');
  await cli(['init', '--vendor', 'Kestrel Labs', '--product', 'Kestrel One', '--escrow', ESCROW], v);
  const cfg = JSON.parse(readFileSync(join(v, 'lifeboat.json'), 'utf8'));
  cfg.include = [{ path: 'server', kind: 'server-code' }, { path: 'firmware', kind: 'firmware' }, { path: 'keys/firmware-signing-key.pem', kind: 'signing-key' }];
  cfg.custody = { threshold: 2, trustees: ['repair', 'law', 'library'] };
  cfg.release_plan = { ...cfg.release_plan, heartbeat_every: '1s', missed_after: '2s', countdown: '3s' };
  writeFileSync(join(v, 'lifeboat.json'), JSON.stringify(cfg, null, 2));
});

after(async () => {
  for (const name of [...procs.keys()]) await stop(name);
  rmSync(dir, { recursive: true, force: true });
});

test('pack lists exactly what will be deposited', async () => {
  const out = await cli(['pack']);
  assert.match(out, /3 files/);
  assert.match(out, /signing-key\s+keys\/firmware-signing-key\.pem/);
});

test('deposit becomes protected once every trustee confirms custody', async () => {
  const out = await cli(['deposit']);
  assert.match(out, /Deposited/);
  const d = await until(async () => { const x = await api(`/v1/deposits/${latest()}`); return x.state === 'PROTECTED' && x; }, 10000, 'protection');
  assert.ok(d.custody.every((c) => c.confirmed));
  assert.equal(d.manifest.contents.length, 3);
  // The escrow holds only sealed shares and ciphertext.
  const sealed = await api(`/v1/deposits/${latest()}/sealed-shares/repair`);
  assert.equal(sealed.sealed.v, 1);
  assert.ok(sealed.sealed.epk && sealed.sealed.ct);
});

test('rescue is refused before release', async () => {
  await assert.rejects(cli(['rescue', latest(), '--escrow', ESCROW, '--out', join(dir, 'early')], dir), /not released|release has not/);
});

test('a heartbeat cancels a silence countdown', async () => {
  await until(async () => (await api(`/v1/deposits/${latest()}`)).state === 'COUNTDOWN', 10000, 'countdown');
  await cli(['heartbeat']);
  const d = await api(`/v1/deposits/${latest()}`);
  assert.equal(d.state, 'PROTECTED');
  const log = await api('/v1/log');
  assert.ok(log.entries.some((e) => e.type === 'COUNTDOWN_CANCELLED'));
});

test('a new deposit supersedes the old one', async () => {
  const first = latest();
  await cli(['deposit']);
  const second = latest();
  assert.notEqual(first, second);
  await until(async () => (await api(`/v1/deposits/${first}`)).state === 'SUPERSEDED', 10000, 'supersede');
  await cli(['heartbeat']);
});

test('escrow restarts mid-countdown without losing state', async () => {
  await until(async () => (await api(`/v1/deposits/${latest()}`)).state === 'COUNTDOWN', 10000, 'countdown');
  await stop('escrow');
  startEscrow();
  await until(() => api('/health'), 10000, 'escrow restart');
  const d = await api(`/v1/deposits/${latest()}`);
  assert.ok(['COUNTDOWN', 'RELEASED'].includes(d.state), `state after restart: ${d.state}`);
});

test('after release, auto trustees publish, the manual one waits for approval', async () => {
  const id = latest();
  const d = await until(async () => { const x = await api(`/v1/deposits/${id}`); return x.threshold_met && x; }, 20000, 'threshold');
  assert.deepEqual(d.shares_published.map((s) => s.trustee).sort(), ['law', 'repair']);
  const st = await until(async () => { const s = await trusteeCli('library', ['status']); return s.includes('awaiting_approval') && s; }, 10000, 'approval wait');
  assert.match(st, /✓ The full countdown/);
  await trusteeCli('library', ['approve', id]);
  await until(async () => (await api(`/v1/deposits/${id}`)).shares_published.length === 3, 10000, 'manual publish');
});

test('owners rescue a byte-identical bundle', async () => {
  const out = join(dir, 'rescued');
  const text = await cli(['rescue', latest(), '--escrow', ESCROW, '--out', out], dir);
  assert.match(text, /Key rebuilt from/);
  for (const f of ['server/cloud.js', 'firmware/k1.bin', 'keys/firmware-signing-key.pem']) {
    assert.deepEqual(readFileSync(join(out, f)), readFileSync(join(dir, 'vendor', f)), f);
  }
});

test('the transparency log verifies end to end', async () => {
  const out = await cli(['log', '--escrow', ESCROW], dir);
  assert.match(out, /chain intact/);
  assert.match(out, /head signed by escrow/);
  for (const t of ['DEPOSITED', 'PROTECTED', 'SUPERSEDED', 'COUNTDOWN_CANCELLED', 'RELEASE_AUTHORISED', 'THRESHOLD_MET']) assert.match(out, new RegExp(t));
});

test('a forged share is rejected by the escrow', async () => {
  const id = latest();
  const r = await fetch(`${ESCROW}/v1/deposits/${id}/shares`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trustee: 'repair', share: '1-00', signature: 'AAAA' }),
  });
  assert.equal(r.status, 401);
});

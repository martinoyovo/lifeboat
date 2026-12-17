#!/usr/bin/env node
// Lifeboat demo launcher.
//
// Starts every party as its own process, the way they'd run in real life:
//   escrow server · 5 trustees · Kestrel's cloud · the thermostat
// then serves the dashboard that drives the story.
//
//   node lifeboat.js            → http://localhost:4400

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORTS, THRESHOLD, TIMING, TRUSTEES, url } from './lib/config.js';
import { call, httpError, serve, sleep } from './lib/http.js';
import { createDeposit } from './vendor/deposit.js';
import { buildFirmware, buildUnsignedFirmware, flash, recover } from './owner/rescue.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const DATA = join(ROOT, process.env.LIFEBOAT_DATA_DIR || 'data');
const RESCUED = join(DATA, 'rescued');
const OFFLINE_AT_START = (process.env.LIFEBOAT_OFFLINE ?? 'E').split(',').filter(Boolean);

const trusteePort = (id) => PORTS.trusteeBase + 1 + TRUSTEES.findIndex((t) => t.id === id);

// ---------------------------------------------------------------------------
// Processes

const procs = new Map(); // name -> ChildProcess
const COLORS = { escrow: 36, vendor: 33, device: 35, 'self-hosted': 32 };

function start(name, script, env = {}, cwd = ROOT) {
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { ...process.env, LIFEBOAT_DATA: DATA, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const color = COLORS[name] || 34;
  const tag = `\x1b[${color}m${name.padEnd(11)}\x1b[0m`;
  const pipe = (stream) => stream.on('data', (buf) => {
    for (const line of buf.toString().split('\n')) if (line.trim()) console.log(`${tag} ${line.replace(/^\[[^\]]+\]\s*/, '')}`);
  });
  pipe(child.stdout);
  pipe(child.stderr);
  child.on('exit', () => { if (procs.get(name) === child) procs.delete(name); });
  procs.set(name, child);
  return child;
}

async function stop(name, signal = 'SIGKILL') {
  const child = procs.get(name);
  if (!child) return;
  procs.delete(name);
  await new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill(signal);
    setTimeout(resolve, 1500);
  });
}

async function waitFor(healthUrl, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { return await call(healthUrl, { timeout: 400 }); } catch { await sleep(100); }
  }
  throw new Error(`timed out waiting for ${healthUrl}`);
}

const startTrustee = (id) => start(`trustee ${id}`, 'services/trustee.js', { TRUSTEE_ID: id, PORT: trusteePort(id), ESCROW_URL: url(PORTS.escrow) });
let depositId = null;

function startVendor() {
  return start('vendor', 'vendor/cloud.js', {
    PORT: PORTS.vendor,
    OPERATOR: 'Kestrel Cloud',
    LIFEBOAT_ESCROW: url(PORTS.escrow),
    LIFEBOAT_DEPOSIT: depositId,
    LIFEBOAT_VENDOR_KEY: join(DATA, 'vendor', 'identity.pem'),
    LIFEBOAT_HEARTBEAT_MS: TIMING.heartbeatEveryMs,
  });
}

// ---------------------------------------------------------------------------
// The world, from scratch

let rescue = { recovered: null, selfHosted: false, flashed: null, unsignedAttempt: null };
let busy = false;

async function genesis() {
  for (const name of [...procs.keys()]) await stop(name);
  rmSync(DATA, { recursive: true, force: true });
  mkdirSync(DATA, { recursive: true });
  rescue = { recovered: null, selfHosted: false, flashed: null, unsignedAttempt: null };

  start('escrow', 'services/escrow.js', { PORT: PORTS.escrow });
  for (const t of TRUSTEES) startTrustee(t.id);
  await waitFor(`${url(PORTS.escrow)}/health`);
  await Promise.all(TRUSTEES.map((t) => waitFor(`${url(trusteePort(t.id))}/identity`)));

  // Kestrel Labs files its deposit at launch.
  const dep = await createDeposit({
    dataDir: DATA,
    escrowUrl: url(PORTS.escrow),
    cloudUrl: url(PORTS.vendor),
    trustees: TRUSTEES.map((t) => ({ id: t.id, url: url(trusteePort(t.id)) })),
  });
  depositId = dep.id;

  startVendor();
  await waitFor(`${url(PORTS.vendor)}/health`);
  start('device', 'services/device.js', { PORT: PORTS.device });
  await waitFor(`${url(PORTS.device)}/status`);

  // Not every trustee is reachable on the day. The threshold covers that.
  for (const id of OFFLINE_AT_START) await stop(`trustee ${id}`);
}

// ---------------------------------------------------------------------------
// Dashboard state

const quiet = (p) => p.catch(() => null);

async function state() {
  const [deposit, log, vendor, device, selfHosted, ...trustees] = await Promise.all([
    quiet(call(`${url(PORTS.escrow)}/v1/deposits/${depositId}`, { timeout: 600 })),
    quiet(call(`${url(PORTS.escrow)}/v1/log`, { timeout: 600 })),
    procs.has('vendor') ? quiet(call(`${url(PORTS.vendor)}/health`, { timeout: 600 })) : null,
    quiet(call(`${url(PORTS.device)}/status`, { timeout: 600 })),
    procs.has('self-hosted') ? quiet(call(`${url(PORTS.selfHosted)}/health`, { timeout: 600 })) : null,
    ...TRUSTEES.map((t) => (procs.has(`trustee ${t.id}`) ? quiet(call(`${url(trusteePort(t.id))}/status`, { timeout: 600 })) : null)),
  ]);

  const revived = device?.phase === 'online' && device.firmware?.channel === 'community';
  const phase = revived ? 6
    : rescue.recovered ? 5
    : deposit?.state === 'RELEASED' ? 4
    : deposit?.state === 'COUNTDOWN' ? 3
    : !vendor ? 2
    : 1;

  return {
    ready: !!deposit,
    busy,
    phase,
    timing: TIMING,
    threshold: THRESHOLD,
    deposit: deposit && {
      id: deposit.id,
      state: deposit.state,
      product: deposit.manifest.product,
      vendor_fingerprint: deposit.manifest.vendor.fingerprint,
      bundle: deposit.manifest.bundle,
      contents: deposit.manifest.contents,
      plan: deposit.manifest.release_plan,
      heartbeats: deposit.heartbeats,
      silent_for_ms: deposit.silent_for_ms,
      countdown: deposit.countdown,
      released_at: deposit.released_at,
      shares_published: deposit.shares_published,
      threshold_met: deposit.threshold_met,
    },
    log: log ? { size: log.size, head: log.head, entries: log.entries.slice(-30) } : null,
    vendor: { running: procs.has('vendor'), health: vendor },
    trustees: TRUSTEES.map((t, i) => ({
      ...t,
      online: !!trustees[i],
      custody: trustees[i]?.deposits?.[depositId] ?? null,
      published: !!deposit?.shares_published?.some((s) => s.trustee === t.id),
    })),
    device,
    selfHosted: { running: procs.has('self-hosted'), health: selfHosted, url: url(PORTS.selfHosted) },
    rescue,
  };
}

// ---------------------------------------------------------------------------
// Actions

function exclusive(fn) {
  return async (ctx) => {
    if (busy) throw httpError(409, 'Another action is running');
    busy = true;
    try { return await fn(ctx); } finally { busy = false; }
  };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const routes = {
  'GET /api/state': state,

  'POST /api/vendor/shutdown': exclusive(async () => {
    await stop('vendor', 'SIGKILL'); // no goodbye: servers just go dark
    return { ok: true };
  }),
  'POST /api/vendor/restart': exclusive(async () => {
    if (!procs.has('vendor')) startVendor();
    await waitFor(`${url(PORTS.vendor)}/health`);
    return { ok: true };
  }),
  'POST /api/vendor/end-of-life': exclusive(async () => {
    await call(`${url(PORTS.vendor)}/admin/end-of-life`, { method: 'POST', body: { note: 'Kestrel Labs has ceased trading.' } });
    await sleep(1700);
    await stop('vendor');
    return { ok: true };
  }),

  'POST /api/trustees/:id/toggle': exclusive(async ({ params }) => {
    const t = TRUSTEES.find((x) => x.id === params.id);
    if (!t) throw httpError(404, 'no such trustee');
    if (procs.has(`trustee ${t.id}`)) await stop(`trustee ${t.id}`);
    else { startTrustee(t.id); await waitFor(`${url(trusteePort(t.id))}/status`); }
    return { online: procs.has(`trustee ${t.id}`) };
  }),

  'POST /api/device/setpoint': async ({ body }) => call(`${url(PORTS.device)}/setpoint`, { method: 'POST', body, timeout: 2000 }),

  'POST /api/rescue/recover': exclusive(async () => {
    rescue.recovered = await recover({ escrowUrl: url(PORTS.escrow), depositId, outDir: RESCUED });
    return rescue.recovered;
  }),
  'POST /api/rescue/self-host': exclusive(async () => {
    if (!rescue.recovered) throw httpError(409, 'Recover the bundle first');
    if (!procs.has('self-hosted')) {
      // Runs the released source code, straight out of the decrypted bundle.
      start('self-hosted', join(RESCUED, 'server', 'kestrel-cloud.mjs'), { PORT: PORTS.selfHosted, OPERATOR: 'Kestrel Cloud (your server)' }, join(RESCUED, 'server'));
      await waitFor(`${url(PORTS.selfHosted)}/health`);
    }
    rescue.selfHosted = true;
    return { url: url(PORTS.selfHosted) };
  }),
  'POST /api/rescue/flash': exclusive(async () => {
    if (!rescue.selfHosted) throw httpError(409, 'Start your server first');
    const fw = buildFirmware({ rescuedDir: RESCUED, cloudUrl: url(PORTS.selfHosted) });
    await flash(url(PORTS.device), fw);
    rescue.flashed = { version: fw.manifest.version, cloud_url: fw.manifest.cloud_url, at: new Date().toISOString() };
    return rescue.flashed;
  }),
  'POST /api/rescue/try-unsigned': exclusive(async () => {
    try {
      await flash(url(PORTS.device), buildUnsignedFirmware({ cloudUrl: url(PORTS.selfHosted) }));
      rescue.unsignedAttempt = { rejected: false };
    } catch (err) {
      rescue.unsignedAttempt = { rejected: true, reason: err.message };
    }
    return rescue.unsignedAttempt;
  }),

  'POST /api/reset': exclusive(async () => {
    await genesis();
    return { ok: true };
  }),
};

async function staticFiles(req, res, u) {
  if (req.method !== 'GET') return false;
  const rel = normalize(u.pathname === '/' ? '/index.html' : u.pathname).replace(/^([/\\])+/, '');
  const file = join(ROOT, 'ui', rel);
  if (!file.startsWith(join(ROOT, 'ui') + sep) || !existsSync(file)) return false;
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
  return true;
}

// ---------------------------------------------------------------------------

async function shutdown() {
  await Promise.all([...procs.keys()].map((n) => stop(n)));
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => { for (const c of procs.values()) c.kill('SIGKILL'); });

try {
  await serve(PORTS.dashboard, routes, { name: 'dashboard', fallback: staticFiles });
} catch (err) {
  console.error(err.code === 'EADDRINUSE'
    ? `\nPort ${PORTS.dashboard} is busy. Is the demo already running? Try LIFEBOAT_PORT=5400 node lifeboat.js\n`
    : err);
  process.exit(1);
}

console.log('\n  Lifeboat demo: starting escrow, trustees, Kestrel Cloud and the thermostat…\n');
try {
  await genesis();
} catch (err) {
  console.error(`\nCould not start the demo: ${err.message}\n(Another copy may still hold ports ${PORTS.escrow}-${PORTS.trusteeBase + 5}.)\n`);
  await shutdown();
}
console.log(`
  ┌──────────────────────────────────────────────┐
  │  Lifeboat is running                         │
  │  Dashboard:  \x1b[1mhttp://localhost:${PORTS.dashboard}\x1b[0m            │
  │  Countdown:  ${String(TIMING.countdownSec).padEnd(3)}s  ·  Ctrl+C to stop        │
  └──────────────────────────────────────────────┘
`);
if (process.platform === 'darwin' && !process.env.LIFEBOAT_NO_OPEN) spawn('open', [`http://localhost:${PORTS.dashboard}`], { stdio: 'ignore' });

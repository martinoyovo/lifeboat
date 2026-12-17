// Runs the whole story against real processes, with the clock compressed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const PORT = 5400;
const BASE = `http://127.0.0.1:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
let proc;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, body) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}
async function until(pred, ms = 20000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const s = await api('/api/state'); if (pred(s)) return s; } catch {}
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

before(async () => {
  proc = spawn(process.execPath, ['lifeboat.js'], {
    cwd: root,
    env: { ...process.env, LIFEBOAT_PORT: PORT, LIFEBOAT_NO_OPEN: '1', LIFEBOAT_COUNTDOWN: '3', LIFEBOAT_MISSED_AFTER: '2', LIFEBOAT_DATA_DIR: 'data-test' },
    stdio: 'ignore',
  });
  await until((s) => s.ready && s.device?.phase === 'online', 20000, 'demo to boot');
});

after(async () => {
  proc.kill('SIGTERM');
  await sleep(800);
  rmSync(join(root, 'data-test'), { recursive: true, force: true });
});

test('device works while the vendor is alive', async () => {
  const s = await until((x) => x.deposit.heartbeats >= 2, 5000, 'heartbeats');
  assert.equal(s.phase, 1);
  assert.equal(s.deposit.state, 'ACTIVE');
  assert.equal((await api('/api/device/setpoint', { setpoint: 22 })).setpoint, 22);
  assert.equal(s.trustees.filter((t) => t.custody?.status === 'holding').length, 4);
});

test('firmware without the vendor key is rejected', async () => {
  const r = await api('/api/rescue/try-unsigned', {});
  assert.equal(r.rejected, true);
});

test('a vendor that comes back cancels the countdown', async () => {
  await api('/api/vendor/shutdown', {});
  await until((s) => s.deposit.state === 'COUNTDOWN', 6000, 'countdown');
  await api('/api/vendor/restart', {});
  const s = await until((x) => x.deposit.state === 'ACTIVE' && x.device.phase === 'online', 8000, 'recovery');
  assert.ok(s.log.entries.some((e) => e.type === 'COUNTDOWN_CANCELLED'));
});

test('a silent vendor triggers release, and owners revive the device', async () => {
  await api('/api/vendor/shutdown', {});
  let s = await until((x) => x.device.phase === 'locked', 8000, 'device lock');
  await assert.rejects(api('/api/device/setpoint', { setpoint: 23 }), /unreachable/i);
  await assert.rejects(api('/api/rescue/recover', {}));

  s = await until((x) => x.deposit.threshold_met, 20000, 'threshold');
  assert.equal(s.deposit.state, 'RELEASED');
  assert.ok(s.deposit.shares_published.length >= 3);
  assert.ok(!s.deposit.shares_published.some((p) => p.trustee === 'E'), 'offline trustee published');

  const rec = await api('/api/rescue/recover', {});
  assert.equal(rec.files.length, 6);
  assert.ok(rec.files.every((f) => f.verified));
  await api('/api/rescue/self-host', {});
  await api('/api/rescue/flash', {});

  s = await until((x) => x.phase === 6, 10000, 'revival');
  assert.equal(s.device.firmware.channel, 'community');
  assert.match(s.device.operator, /your server/);
  assert.equal((await api('/api/device/setpoint', { setpoint: 23 })).setpoint, 23);
});

test('end-of-life notice starts the countdown and heartbeats do not cancel it', async () => {
  await api('/api/reset', {});
  await until((x) => x.ready && x.device?.phase === 'online' && x.deposit.heartbeats > 0, 15000, 'reset');
  await api('/api/vendor/end-of-life', {});
  let s = await until((x) => x.deposit.state === 'COUNTDOWN', 5000, 'EOL countdown');
  assert.equal(s.deposit.countdown.reason, 'end_of_life_declared');
  await api('/api/vendor/restart', {});
  await sleep(1500);
  s = await api('/api/state');
  assert.notEqual(s.deposit.state, 'ACTIVE');
});

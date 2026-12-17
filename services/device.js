// Simulated Kestrel One thermostat.
//
// Behaves like a typical cloud-tethered device:
//   - it syncs with its vendor's cloud every second;
//   - after a few failed syncs it locks itself ("cloud authorisation expired")
//     and stops heating, even though the hardware is fine;
//   - it only accepts firmware signed by the vendor's firmware key, which is
//     burned in at the factory.
// The last point is why the escrowed signing key matters: without it, nobody
// can ever point the device at a new server.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCT } from '../lib/config.js';
import { verifyObject, fingerprint } from '../lib/crypto.js';
import { call, httpError, serve } from '../lib/http.js';

const DATA = process.env.LIFEBOAT_DATA;
const factory = JSON.parse(readFileSync(join(DATA, 'device', 'factory.json'), 'utf8'));
const flashedPath = join(DATA, 'device', 'flashed.json');

const LOCK_AFTER_FAILURES = 3;
const TICK_MS = 500;

const s = {
  phase: 'booting', // booting | online | degraded | locked | rebooting
  firmware: factory.firmware,
  temperature: 20.4,
  setpoint: 21,
  heating: false,
  failures: 0,
  lastSyncAt: null,
  operator: null,
  events: [],
};

if (existsSync(flashedPath)) s.firmware = JSON.parse(readFileSync(flashedPath, 'utf8'));

function event(kind, text) {
  s.events.unshift({ at: new Date().toISOString(), kind, text });
  s.events.length = Math.min(s.events.length, 30);
  console.log(`[device] ${text}`);
}

function setPhase(phase, kind, text) {
  if (s.phase === phase) return;
  s.phase = phase;
  if (text) event(kind, text);
}

async function sync() {
  if (s.phase === 'rebooting') return;
  try {
    const r = await call(`${s.firmware.manifest.cloud_url}/api/v1/devices/${PRODUCT.serial}/sync`, {
      method: 'POST',
      body: { temperature: round(s.temperature), setpoint: s.setpoint, firmware: s.firmware.manifest.version },
      timeout: 800,
    });
    s.failures = 0;
    s.lastSyncAt = Date.now();
    s.setpoint = r.setpoint;
    s.operator = r.operator;
    const was = s.phase;
    setPhase('online', 'ok', was === 'locked' ? `Back online via ${r.operator}` : `Connected to ${r.operator}`);
  } catch {
    s.failures += 1;
    if (s.failures >= LOCK_AFTER_FAILURES) {
      setPhase('locked', 'bad', 'Cloud authorisation expired. Heating disabled.');
    } else if (s.phase === 'online') {
      setPhase('degraded', 'warn', 'Cloud not responding, retrying');
    }
  }
}

function round(t) { return Math.round(t * 10) / 10; }

function physics() {
  const canHeat = s.phase === 'online' || s.phase === 'degraded';
  if (!canHeat) s.heating = false;
  else if (s.temperature < s.setpoint - 0.3) s.heating = true;
  else if (s.temperature >= s.setpoint + 0.2) s.heating = false;

  if (s.heating) s.temperature += 0.14;
  else s.temperature -= (s.temperature - 11) * 0.03; // winter: the house cools fast
}

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

const routes = {
  'GET /status': () => ({
    product: PRODUCT,
    phase: s.phase,
    temperature: round(s.temperature),
    setpoint: s.setpoint,
    heating: s.heating,
    failures: s.failures,
    operator: s.operator,
    last_sync_ms: s.lastSyncAt ? Date.now() - s.lastSyncAt : null,
    firmware: s.firmware.manifest,
    trusted_key: fingerprint(factory.trusted_firmware_key),
    events: s.events,
  }),

  // What the owner's app does: ask the cloud, which tells the device.
  'POST /setpoint': async ({ body }) => {
    const target = Math.round(Number(body.setpoint) * 2) / 2;
    if (!(target >= 5 && target <= 30)) throw httpError(400, 'setpoint must be between 5 and 30 °C');
    try {
      const r = await call(`${s.firmware.manifest.cloud_url}/api/v1/devices/${PRODUCT.serial}/setpoint`, {
        method: 'POST', body: { setpoint: target }, timeout: 800,
      });
      s.setpoint = r.setpoint;
      return { setpoint: s.setpoint };
    } catch (err) {
      if (err.status === 400) throw err;
      event('bad', `Couldn't change temperature: ${new URL(s.firmware.manifest.cloud_url).host} unreachable`);
      throw httpError(503, 'Cloud unreachable. The thermostat cannot be controlled.');
    }
  },

  'POST /firmware': ({ body }) => {
    const { manifest, signature } = body || {};
    if (!manifest || !signature) throw httpError(400, 'manifest and signature required');
    if (!verifyObject(manifest, signature, factory.trusted_firmware_key)) {
      event('bad', `Rejected firmware ${manifest.version}: not signed by the trusted key`);
      throw httpError(403, 'Firmware signature not trusted. Update rejected.');
    }
    if (manifest.product !== 'kestrel-one') throw httpError(400, 'firmware is for another product');
    if (compareVersions(manifest.version, s.firmware.manifest.version) <= 0) throw httpError(400, 'firmware is not newer than the installed version');

    s.firmware = { manifest, signature };
    writeFileSync(flashedPath, JSON.stringify(s.firmware, null, 2));
    event('ok', `Signature verified. Installing firmware ${manifest.version}`);
    s.phase = 'rebooting';
    s.failures = 0;
    s.operator = null;
    setTimeout(() => {
      s.phase = 'booting';
      event('info', `Rebooted. Cloud set to ${manifest.cloud_url.replace(/^https?:\/\//, '')}`);
      sync();
    }, 2500);
    return { accepted: true, version: manifest.version };
  },
};

await serve(Number(process.env.PORT), routes, { name: 'device' });
event('info', `Booted firmware ${s.firmware.manifest.version}`);
setInterval(sync, 1000);
setInterval(physics, TICK_MS);
sync();

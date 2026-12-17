// Kestrel Cloud: the (fictional) vendor backend for the Kestrel One thermostat.
//
// Like many real connected products, the thermostat does nothing useful
// without this server: it stores the schedule and setpoint, and the device
// refuses to heat on its own if it loses the cloud for long.
//
// This exact file is part of the Lifeboat bundle. When the vendor disappears,
// owners get it back and can run it themselves. It only uses Node built-ins so
// that anyone can run it with `node cloud.js`.
//
// Environment:
//   PORT                 port to listen on (default 8080)
//   OPERATOR             shown to devices, e.g. "Kestrel Labs"
//   LIFEBOAT_ESCROW      escrow URL; when set, this server sends signed heartbeats
//   LIFEBOAT_DEPOSIT     deposit id at the escrow
//   LIFEBOAT_VENDOR_KEY  path to the vendor's Ed25519 identity key (never in the bundle)

import { createServer } from 'node:http';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PORT = Number(process.env.PORT || 8080);
const OPERATOR = process.env.OPERATOR || 'Self-hosted';
const devices = new Map();
const startedAt = Date.now();

const DEFAULT_SCHEDULE = [
  { from: '06:30', setpoint: 21 },
  { from: '09:00', setpoint: 18 },
  { from: '17:30', setpoint: 21.5 },
  { from: '22:30', setpoint: 17 },
];

function device(serial, hint) {
  if (!devices.has(serial)) {
    devices.set(serial, {
      serial,
      setpoint: typeof hint === 'number' ? hint : 21,
      schedule: DEFAULT_SCHEDULE,
      firstSeen: new Date().toISOString(),
    });
  }
  return devices.get(serial);
}

const routes = [
  ['GET', /^\/health$/, () => ({
    ok: true, service: 'kestrel-cloud', operator: OPERATOR,
    devices: devices.size, uptime_s: Math.round((Date.now() - startedAt) / 1000),
    heartbeats_sent: heartbeat.sent,
  })],
  ['GET', /^\/api\/v1\/devices$/, () => [...devices.values()]],
  ['POST', /^\/api\/v1\/devices\/([\w-]+)\/sync$/, ([serial], body) => {
    const d = device(serial, body.setpoint);
    d.lastSync = new Date().toISOString();
    d.temperature = body.temperature;
    d.firmware = body.firmware;
    return { setpoint: d.setpoint, schedule: d.schedule, operator: OPERATOR, server_time: d.lastSync };
  }],
  ['POST', /^\/api\/v1\/devices\/([\w-]+)\/setpoint$/, ([serial], body) => {
    const value = Number(body.setpoint);
    if (!(value >= 5 && value <= 30)) throw Object.assign(new Error('setpoint must be between 5 and 30 °C'), { status: 400 });
    const d = device(serial);
    d.setpoint = Math.round(value * 2) / 2;
    return { setpoint: d.setpoint };
  }],
  ['POST', /^\/admin\/end-of-life$/, async (_, body) => {
    if (!heartbeat.enabled) throw Object.assign(new Error('no Lifeboat deposit configured'), { status: 400 });
    await heartbeat.declareEndOfLife(body.note || 'Kestrel Labs is winding down operations.');
    return { declared: true };
  }],
];

createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      const path = new URL(req.url, 'http://x').pathname;
      for (const [method, pattern, handler] of routes) {
        const m = req.method === method && pattern.exec(path);
        if (m) return send(200, await handler(m.slice(1), raw ? JSON.parse(raw) : {}));
      }
      send(404, { error: 'not found' });
    } catch (err) {
      send(err.status || 500, { error: err.message });
    }
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`[kestrel-cloud] ${OPERATOR} listening on ${PORT}`);
});

// ---------------------------------------------------------------------------
// Lifeboat heartbeat agent. Inert unless the vendor configures its deposit and
// identity key, which owners never receive, so a self-hosted copy stays quiet.

const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v);

const heartbeat = {
  enabled: Boolean(process.env.LIFEBOAT_ESCROW && process.env.LIFEBOAT_DEPOSIT && process.env.LIFEBOAT_VENDOR_KEY),
  sent: 0,
  seq: Date.now(),
  key: null,
  async post(path, payload) {
    const signature = sign(null, Buffer.from(canonical(payload)), this.key).toString('base64');
    const res = await fetch(`${process.env.LIFEBOAT_ESCROW}/v1/deposits/${process.env.LIFEBOAT_DEPOSIT}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload, signature }),
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  },
  async beat() {
    try {
      await this.post('heartbeat', { deposit: process.env.LIFEBOAT_DEPOSIT, seq: ++this.seq, ts: new Date().toISOString() });
      this.sent += 1;
    } catch (err) {
      if (this.sent === 0 || this.sent % 30 === 0) console.log(`[kestrel-cloud] heartbeat failed: ${err.message}`);
    }
  },
  async declareEndOfLife(note) {
    await this.post('end-of-life', { deposit: process.env.LIFEBOAT_DEPOSIT, ts: new Date().toISOString(), note });
    console.log('[kestrel-cloud] end of life declared; shutting down');
    setTimeout(() => process.exit(0), 1500);
  },
};

if (heartbeat.enabled) {
  heartbeat.key = createPrivateKey(readFileSync(process.env.LIFEBOAT_VENDOR_KEY, 'utf8'));
  heartbeat.beat();
  setInterval(() => heartbeat.beat(), Number(process.env.LIFEBOAT_HEARTBEAT_MS || 1000));
}

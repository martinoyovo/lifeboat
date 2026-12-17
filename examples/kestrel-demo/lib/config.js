// One place for ports and timings. Real deployments would use days, not seconds;
// the demo compresses everything so the whole story fits in two minutes.

const env = (k, d) => (process.env[k] !== undefined ? Number(process.env[k]) : d);
const BASE = env('LIFEBOAT_PORT', 4400);

export const PORTS = {
  dashboard: BASE,
  escrow: BASE + 1,
  vendor: BASE + 2,
  device: BASE + 3,
  selfHosted: BASE + 4,
  trusteeBase: BASE + 10, // trustees on BASE+11 .. BASE+15
};

export const url = (port) => `http://127.0.0.1:${port}`;

export const TIMING = {
  heartbeatEveryMs: env('LIFEBOAT_HEARTBEAT_MS', 1000),
  // Silence longer than this starts the public countdown.
  missedAfterSec: env('LIFEBOAT_MISSED_AFTER', 5),
  // How long anyone (the vendor included) has to stop a release.
  countdownSec: env('LIFEBOAT_COUNTDOWN', 30),
};

export const TRUSTEES = [
  { id: 'A', name: 'Community repair network', kind: 'Repair group' },
  { id: 'B', name: 'University law clinic', kind: 'Legal' },
  { id: 'C', name: 'Public library consortium', kind: 'Public institution' },
  { id: 'D', name: 'Digital rights NGO', kind: 'Civil society' },
  { id: 'E', name: 'Independent security auditor', kind: 'Technical' },
];

export const THRESHOLD = 3;

export const PRODUCT = {
  vendor: 'Kestrel Labs',
  name: 'Kestrel One',
  kind: 'Smart thermostat',
  serial: 'K1-004271',
};

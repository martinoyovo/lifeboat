// Lifeboat escrow server.
//
// Holds encrypted bundles and their release plans, watches vendor heartbeats,
// runs the public countdown, and collects trustee key shares once a release is
// authorised. It never sees the decryption key: the key only exists, split,
// in the hands of the trustees.
//
// Every state change is written to an append-only, hash-chained transparency
// log, so anyone can audit what happened and when.

import { PORTS, TIMING } from '../lib/config.js';
import { canonical, sha256, verifyObject } from '../lib/crypto.js';
import { httpError, serve } from '../lib/http.js';

const deposits = new Map();
const log = [];

function append(type, data) {
  const prev = log.length ? log[log.length - 1].hash : '0'.repeat(64);
  const entry = { seq: log.length, at: new Date().toISOString(), type, data, prev };
  entry.hash = sha256(prev + canonical({ seq: entry.seq, at: entry.at, type, data }));
  log.push(entry);
  return entry;
}

function getDeposit(id) {
  const d = deposits.get(id);
  if (!d) throw httpError(404, `unknown deposit ${id}`);
  return d;
}

function publicView(d) {
  const now = Date.now();
  return {
    id: d.id,
    manifest: d.manifest,
    state: d.state,
    heartbeats: d.heartbeats,
    last_heartbeat: d.lastHeartbeat,
    silent_for_ms: now - d.lastHeartbeatAt,
    countdown: d.countdown && {
      ...d.countdown,
      remaining_ms: Math.max(0, Date.parse(d.countdown.ends_at) - now),
    },
    released_at: d.releasedAt,
    shares_published: d.shares.map(({ trustee, at }) => ({ trustee, at })),
    threshold: d.manifest.custody.threshold,
    threshold_met: d.shares.length >= d.manifest.custody.threshold,
  };
}

function startCountdown(d, reason, detail) {
  const now = Date.now();
  d.state = 'COUNTDOWN';
  d.countdown = {
    reason,
    started_at: new Date(now).toISOString(),
    ends_at: new Date(now + d.manifest.release_plan.countdown_seconds * 1000).toISOString(),
  };
  append('COUNTDOWN_STARTED', { deposit: d.id, reason, ...detail, ends_at: d.countdown.ends_at });
}

const routes = {
  'GET /health': () => ({ ok: true, service: 'lifeboat-escrow', deposits: deposits.size, log_size: log.length }),

  'POST /v1/deposits': ({ body }) => {
    const { manifest, ciphertext_b64, signature } = body;
    if (!manifest || !ciphertext_b64 || !signature) throw httpError(400, 'manifest, ciphertext_b64 and signature are required');
    if (manifest.lifeboat !== '0.1') throw httpError(400, 'unsupported Lifeboat version');
    if (!verifyObject(manifest, signature, manifest.vendor.public_key)) throw httpError(400, 'deposit signature does not match vendor key');
    const ciphertext = Buffer.from(ciphertext_b64, 'base64');
    if (sha256(ciphertext) !== manifest.bundle.sha256) throw httpError(400, 'bundle hash does not match manifest');
    const { threshold, trustees } = manifest.custody;
    if (!(threshold >= 2 && trustees.length >= threshold)) throw httpError(400, 'invalid custody plan');

    const id = sha256(canonical(manifest)).slice(0, 12);
    if (deposits.has(id)) throw httpError(409, 'deposit already exists');
    const now = Date.now();
    deposits.set(id, {
      id, manifest, signature, ciphertext,
      state: 'ACTIVE',
      heartbeats: 0, lastHeartbeat: null, lastHeartbeatAt: now, lastSeq: -1,
      countdown: null, releasedAt: null, shares: [],
    });
    append('DEPOSITED', {
      deposit: id,
      product: `${manifest.product.vendor} ${manifest.product.name}`,
      bundle_sha256: manifest.bundle.sha256,
      custody: `${threshold} of ${trustees.length}`,
    });
    return { id };
  },

  'GET /v1/deposits': () => [...deposits.values()].map(publicView),
  'GET /v1/deposits/:id': ({ params }) => publicView(getDeposit(params.id)),

  // The ciphertext is public from day one. Without the key it is noise, and
  // publishing it means nobody can quietly swap or lose the bundle later.
  'GET /v1/deposits/:id/bundle': ({ params }) => ({ ciphertext_b64: getDeposit(params.id).ciphertext.toString('base64') }),

  'POST /v1/deposits/:id/heartbeat': ({ params, body }) => {
    const d = getDeposit(params.id);
    const { payload, signature } = body;
    if (!payload || payload.deposit !== d.id) throw httpError(400, 'heartbeat is for another deposit');
    if (!verifyObject(payload, signature, d.manifest.vendor.public_key)) throw httpError(401, 'bad heartbeat signature');
    if (Math.abs(Date.now() - Date.parse(payload.ts)) > 30_000) throw httpError(400, 'stale heartbeat');
    if (payload.seq <= d.lastSeq) throw httpError(400, 'replayed heartbeat');
    if (d.state === 'RELEASED') throw httpError(409, 'bundle already released');

    d.lastSeq = payload.seq;
    d.heartbeats += 1;
    d.lastHeartbeat = { payload, signature };
    d.lastHeartbeatAt = Date.now();
    if (d.state === 'COUNTDOWN' && d.countdown.reason === 'heartbeat_missed') {
      append('COUNTDOWN_CANCELLED', { deposit: d.id, reason: 'vendor heartbeat resumed', seq: payload.seq });
      d.state = 'ACTIVE';
      d.countdown = null;
    }
    return { state: d.state };
  },

  // The vendor can also announce end of life (or a court-appointed
  // administrator can, with the vendor key). That starts the countdown at once
  // and heartbeats no longer cancel it.
  'POST /v1/deposits/:id/end-of-life': ({ params, body }) => {
    const d = getDeposit(params.id);
    const { payload, signature } = body;
    if (!payload || payload.deposit !== d.id) throw httpError(400, 'notice is for another deposit');
    if (!verifyObject(payload, signature, d.manifest.vendor.public_key)) throw httpError(401, 'bad signature');
    if (d.state === 'RELEASED') throw httpError(409, 'bundle already released');
    if (d.state === 'COUNTDOWN' && d.countdown.reason === 'end_of_life_declared') return { state: d.state };
    startCountdown(d, 'end_of_life_declared', { note: payload.note });
    return { state: d.state };
  },

  'POST /v1/deposits/:id/shares': ({ params, body }) => {
    const d = getDeposit(params.id);
    if (d.state !== 'RELEASED') throw httpError(409, 'release has not been authorised');
    const { trustee, share, signature } = body;
    const t = d.manifest.custody.trustees.find((x) => x.id === trustee);
    if (!t) throw httpError(403, 'not a trustee of this deposit');
    if (!verifyObject({ deposit: d.id, trustee, share }, signature, t.public_key)) throw httpError(401, 'bad trustee signature');
    if (sha256(share) !== t.share_sha256) throw httpError(400, 'share does not match its commitment');
    if (d.shares.some((s) => s.trustee === trustee)) return { duplicate: true };

    d.shares.push({ trustee, share, signature, at: new Date().toISOString() });
    append('SHARE_PUBLISHED', { deposit: d.id, trustee, trustee_name: t.name, share_sha256: t.share_sha256 });
    if (d.shares.length === d.manifest.custody.threshold) {
      append('THRESHOLD_MET', { deposit: d.id, shares: d.shares.length, note: 'bundle can now be decrypted by anyone' });
    }
    return { published: true, count: d.shares.length };
  },

  'GET /v1/deposits/:id/shares': ({ params }) => {
    const d = getDeposit(params.id);
    if (d.state !== 'RELEASED') throw httpError(409, 'release has not been authorised');
    return d.shares.map(({ trustee, share, signature, at }) => ({ trustee, share, signature, at }));
  },

  // Exposes the evidence trustees check before they act.
  'GET /v1/deposits/:id/evidence': ({ params }) => {
    const d = getDeposit(params.id);
    return { state: d.state, last_heartbeat: d.lastHeartbeat, countdown: d.countdown, plan: d.manifest.release_plan, log: log.filter((e) => e.data.deposit === d.id) };
  },

  'GET /v1/log': ({ query }) => {
    const since = Number(query.get('since') || 0);
    return { size: log.length, head: log.at(-1)?.hash ?? null, entries: log.slice(since) };
  },
};

// The clock that drives triggers and releases.
setInterval(() => {
  const now = Date.now();
  for (const d of deposits.values()) {
    const plan = d.manifest.release_plan;
    if (d.state === 'ACTIVE' && now - d.lastHeartbeatAt > plan.missed_after_seconds * 1000) {
      startCountdown(d, 'heartbeat_missed', { silent_for_s: Math.round((now - d.lastHeartbeatAt) / 1000), last_seq: d.lastSeq });
    } else if (d.state === 'COUNTDOWN' && now >= Date.parse(d.countdown.ends_at)) {
      d.state = 'RELEASED';
      d.releasedAt = new Date(now).toISOString();
      append('RELEASE_AUTHORISED', { deposit: d.id, reason: d.countdown.reason, note: 'countdown ended without objection; trustees may publish shares' });
    }
  }
}, 200);

const port = Number(process.env.PORT || PORTS.escrow);
await serve(port, routes, { name: 'escrow' });
console.log(`[escrow] listening on ${port} (missed after ${TIMING.missedAfterSec}s)`);

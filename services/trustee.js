// A Lifeboat trustee.
//
// Each trustee is an independent organisation holding one share of a bundle's
// decryption key. A trustee never takes the escrow's word for it: before it
// publishes its share it re-checks the public evidence itself.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORTS, TRUSTEES, url } from '../lib/config.js';
import { canonical, newSigningKey, sha256, signObject, verifyObject } from '../lib/crypto.js';
import { call, httpError, serve, sleep } from '../lib/http.js';

const ID = process.env.TRUSTEE_ID;
const DATA = process.env.LIFEBOAT_DATA;
const ESCROW = process.env.ESCROW_URL || url(PORTS.escrow);
const me = TRUSTEES.find((t) => t.id === ID);
if (!me || !DATA) throw new Error('TRUSTEE_ID and LIFEBOAT_DATA are required');

// Each trustee generates and keeps its own identity key. Nobody else sees it.
const home = join(DATA, 'trustees', ID);
mkdirSync(home, { recursive: true });
const keyPath = join(home, 'identity.json');
if (!existsSync(keyPath)) writeFileSync(keyPath, JSON.stringify(newSigningKey()), { mode: 0o600 });
const { publicPem, privatePem: keyPem } = JSON.parse(readFileSync(keyPath, 'utf8'));
const vaultPath = join(home, 'vault.json');
// deposit id -> { share, status: 'holding' | 'verifying' | 'released', checks, at }
const vault = existsSync(vaultPath) ? JSON.parse(readFileSync(vaultPath, 'utf8')) : {};
const save = () => writeFileSync(vaultPath, JSON.stringify(vault, null, 2));

function verifyChain(entries) {
  // Each entry commits to the previous one; tampering anywhere breaks the chain.
  let prev = entries[0]?.prev;
  for (const e of entries) {
    if (e.prev !== prev) return false;
    if (sha256(e.prev + canonical({ seq: e.seq, at: e.at, type: e.type, data: e.data })) !== e.hash) return false;
    prev = e.hash;
  }
  return true;
}

async function independentChecks(depositId, manifest) {
  const ev = await call(`${ESCROW}/v1/deposits/${depositId}/evidence`);
  const fullLog = await call(`${ESCROW}/v1/log`);
  const released = ev.log.find((e) => e.type === 'RELEASE_AUTHORISED');
  const started = [...ev.log].reverse().find((e) => e.type === 'COUNTDOWN_STARTED');
  const plan = manifest.release_plan;

  const checks = [];
  checks.push({ label: 'Transparency log is intact', ok: verifyChain(fullLog.entries) });
  checks.push({ label: 'Release was authorised publicly', ok: ev.state === 'RELEASED' && !!released });
  const waited = started && released ? (Date.parse(released.at) - Date.parse(started.at)) / 1000 : 0;
  checks.push({ label: `Full ${plan.countdown_seconds}s countdown was honoured`, ok: waited >= plan.countdown_seconds - 0.5 });
  if (ev.countdown?.reason === 'heartbeat_missed') {
    const hb = ev.last_heartbeat;
    const signedOk = !hb || verifyObject(hb.payload, hb.signature, manifest.vendor.public_key);
    const silentSinceStart = !hb || Date.parse(hb.payload.ts) < Date.parse(started.at);
    checks.push({ label: 'Vendor stayed silent through the countdown', ok: signedOk && silentSinceStart });
  } else {
    checks.push({ label: 'End of life was signed by the vendor', ok: !!started });
  }
  return checks;
}

async function watch() {
  for (;;) {
    for (const [depositId, item] of Object.entries(vault)) {
      if (item.status === 'released') continue;
      try {
        const d = await call(`${ESCROW}/v1/deposits/${depositId}`);
        if (d.state !== 'RELEASED') continue;
        item.status = 'verifying';
        item.checks = [];
        save();
        // Trustees are separate organisations; they don't act in lockstep.
        await sleep(600 + Math.random() * 1800);
        item.checks = await independentChecks(depositId, d.manifest);
        if (!item.checks.every((c) => c.ok)) {
          item.status = 'refused';
          save();
          console.log(`[trustee ${ID}] refusing to release ${depositId}:`, item.checks);
          continue;
        }
        const payload = { deposit: depositId, trustee: ID, share: item.share };
        await call(`${ESCROW}/v1/deposits/${depositId}/shares`, {
          method: 'POST',
          body: { ...payload, signature: signObject(payload, keyPem) },
        });
        item.status = 'released';
        item.at = new Date().toISOString();
        save();
        console.log(`[trustee ${ID}] published share for ${depositId}`);
      } catch (err) {
        if (item.status === 'verifying') { item.status = 'holding'; save(); }
        // Escrow unreachable or busy: try again next round.
      }
    }
    await sleep(500);
  }
}

const routes = {
  'GET /identity': () => ({ id: ID, name: me.name, kind: me.kind, public_key: publicPem }),

  'GET /status': () => ({
    id: ID, name: me.name, kind: me.kind,
    deposits: Object.fromEntries(Object.entries(vault).map(([k, v]) => [k, { status: v.status, checks: v.checks, at: v.at }])),
  }),

  // Called once, by the vendor, right after the deposit is accepted.
  'POST /v1/custody': async ({ body }) => {
    const { deposit, share } = body;
    const d = await call(`${ESCROW}/v1/deposits/${deposit}`);
    const mine = d.manifest.custody.trustees.find((t) => t.id === ID);
    if (!mine) throw httpError(403, 'this deposit does not name me as a trustee');
    if (sha256(share) !== mine.share_sha256) throw httpError(400, 'share does not match the public commitment');
    vault[deposit] = { share, status: 'holding', checks: [] };
    save();
    return { accepted: true };
  },
};

await serve(Number(process.env.PORT), routes, { name: `trustee-${ID}` });
console.log(`[trustee ${ID}] ${me.name} online, holding ${Object.keys(vault).length} share(s)`);
watch();

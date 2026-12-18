// A Lifeboat trustee node.
//
// Trustees are independent organisations. Each runs one of these. It needs no
// inbound connections: it polls the escrow, picks up the shares sealed to it,
// confirms custody with a signed receipt, and keeps each share encrypted at
// rest. When a release is authorised it re-checks the public evidence itself
// and then either publishes its share (auto mode) or waits for a person to
// approve (manual mode, the default).

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  call, decodeShare, fingerprint, generateIdentity, httpError, Identity, LogEntry, Manifest, open, seal,
  serve, sha256, shareAad, signObject, verifyChain, verifyHead, verifyObject,
} from '@lifeboat-org/core';

export interface TrusteeProfile extends Identity {
  id: string;
  name: string;
  contact?: string;
}

export type CustodyStatus = 'holding' | 'awaiting_approval' | 'refused' | 'released';

export interface Check { label: string; ok: boolean }

export function initTrustee(dataDir: string, p: { id: string; name: string; contact?: string }): TrusteeProfile {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, 'trustee.json');
  if (existsSync(path)) throw new Error(`${path} already exists`);
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(p.id)) throw new Error('id must be 2-63 lowercase letters, digits or dashes');
  const profile: TrusteeProfile = { id: p.id, name: p.name, ...(p.contact ? { contact: p.contact } : {}), ...generateIdentity() };
  writeFileSync(path, JSON.stringify(profile, null, 2), { mode: 0o600 });
  writeFileSync(join(dataDir, 'admin-token'), randomBytes(24).toString('hex'), { mode: 0o600 });
  return profile;
}

export function loadProfile(dataDir: string): TrusteeProfile {
  const path = join(dataDir, 'trustee.json');
  if (!existsSync(path)) throw new Error(`no trustee profile in ${dataDir}; run "lifeboat-trustee init" first`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const publicProfile = (p: TrusteeProfile) => ({
  id: p.id, name: p.name, sign_key: p.sign_key, enc_key: p.enc_key, ...(p.contact ? { contact: p.contact } : {}),
});

export interface NodeOptions {
  dataDir: string;
  escrowUrl: string;
  mode?: 'manual' | 'auto';
  webhook?: string;
  pollMs?: number;
  log?: (msg: string) => void;
}

export class TrusteeNode {
  readonly profile: TrusteeProfile;
  readonly db: DatabaseSync;
  readonly mode: 'manual' | 'auto';
  private running = false;
  private say: (msg: string) => void;

  constructor(readonly opts: NodeOptions) {
    this.profile = loadProfile(opts.dataDir);
    this.mode = opts.mode ?? 'manual';
    this.say = opts.log ?? ((m) => console.log(`[trustee ${this.profile.id}] ${m}`));
    this.db = new DatabaseSync(join(opts.dataDir, 'trustee.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS custody (
        deposit TEXT PRIMARY KEY, escrow TEXT NOT NULL, product TEXT, share_at_rest TEXT NOT NULL,
        status TEXT NOT NULL, checks TEXT, approved INTEGER NOT NULL DEFAULT 0, updated_at INTEGER);
      CREATE TABLE IF NOT EXISTS escrows (url TEXT PRIMARY KEY, sign_key TEXT NOT NULL);
    `);
  }

  get escrow() { return this.opts.escrowUrl.replace(/\/$/, ''); }

  async register() {
    const identity = publicProfile(this.profile);
    return call(`${this.escrow}/v1/trustees`, { method: 'POST', body: { identity, signature: signObject(identity, this.profile) } });
  }

  /** Trust on first use: remember the escrow's key and refuse if it ever changes. */
  private async escrowKey(): Promise<string> {
    const pinned = this.db.prepare('SELECT sign_key FROM escrows WHERE url = ?').get(this.escrow) as { sign_key: string } | undefined;
    const { sign_key } = await call<{ sign_key: string }>(`${this.escrow}/v1/identity`);
    if (pinned && pinned.sign_key !== sign_key) throw new Error(`escrow key changed (was ${fingerprint(pinned.sign_key)}, now ${fingerprint(sign_key)}); refusing to continue`);
    if (!pinned) this.db.prepare('INSERT INTO escrows (url, sign_key) VALUES (?, ?)').run(this.escrow, sign_key);
    return sign_key;
  }

  status() {
    return {
      id: this.profile.id,
      name: this.profile.name,
      fingerprint: fingerprint(this.profile.sign_key),
      escrow: this.escrow,
      mode: this.mode,
      custody: (this.db.prepare('SELECT deposit, product, status, checks, approved, updated_at FROM custody ORDER BY updated_at DESC').all() as any[])
        .map((r) => ({ ...r, checks: r.checks ? JSON.parse(r.checks) : [], approved: !!r.approved, updated_at: new Date(r.updated_at).toISOString() })),
    };
  }

  approve(deposit: string) {
    const r = this.db.prepare('SELECT status FROM custody WHERE deposit = ?').get(deposit) as { status: CustodyStatus } | undefined;
    if (!r) throw httpError(404, 'not holding a share for that deposit');
    this.db.prepare('UPDATE custody SET approved = 1, updated_at = ? WHERE deposit = ?').run(Date.now(), deposit);
    return { approved: true, status: r.status };
  }

  private setStatus(deposit: string, status: CustodyStatus, checks?: Check[]) {
    const prev = this.db.prepare('SELECT status FROM custody WHERE deposit = ?').get(deposit) as { status: string } | undefined;
    this.db.prepare('UPDATE custody SET status = ?, checks = COALESCE(?, checks), updated_at = ? WHERE deposit = ?')
      .run(status, checks ? JSON.stringify(checks) : null, Date.now(), deposit);
    if (prev?.status !== status) this.notify({ event: `share.${status}`, deposit, checks });
  }

  private notify(event: Record<string, unknown>) {
    if (!this.opts.webhook) return;
    fetch(this.opts.webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trustee: this.profile.id, at: new Date().toISOString(), ...event }),
      signal: AbortSignal.timeout(5000),
    }).catch((err) => this.say(`webhook failed: ${err.message}`));
  }

  /** Take custody of a newly deposited share. */
  private async accept(d: { id: string; manifest: Manifest }) {
    const me = d.manifest.custody.trustees.find((t) => t.id === this.profile.id);
    if (!me) return;
    if (me.sign_key !== this.profile.sign_key || me.enc_key !== this.profile.enc_key) {
      this.say(`deposit ${d.id} names "${me.id}" with different keys; ignoring it`);
      return;
    }
    const { sealed } = await call(`${this.escrow}/v1/deposits/${d.id}/sealed-shares/${me.id}`);
    const share = open(sealed, this.profile, shareAad(d.manifest.bundle.sha256, me.id)).toString();
    if (sha256(share) !== me.share_sha256 || decodeShare(share).x !== me.share_x) throw new Error(`share for ${d.id} does not match its commitment`);

    // At rest the share stays sealed to our own key.
    const atRest = JSON.stringify(seal(Buffer.from(share), this.profile.enc_key, `rest|${d.id}`));
    this.db.prepare('INSERT OR IGNORE INTO custody (deposit, escrow, product, share_at_rest, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(d.id, this.escrow, `${d.manifest.product.vendor} ${d.manifest.product.name}`, atRest, 'holding', Date.now());

    const receipt = { deposit: d.id, trustee: me.id, share_sha256: me.share_sha256 };
    await call(`${this.escrow}/v1/deposits/${d.id}/custody`, { method: 'POST', body: { trustee: me.id, receipt, signature: signObject(receipt, this.profile) } });
    this.say(`holding share for ${d.manifest.product.vendor} ${d.manifest.product.name} (${d.id})`);
    this.notify({ event: 'share.accepted', deposit: d.id, product: `${d.manifest.product.vendor} ${d.manifest.product.name}` });
  }

  /** The independent checks a trustee makes before releasing anything. */
  async checks(d: { id: string; manifest: Manifest }): Promise<Check[]> {
    const escrowKey = await this.escrowKey();
    const ev = await call<{ state: string; last_heartbeat: any; countdown: any; log: LogEntry[] }>(`${this.escrow}/v1/deposits/${d.id}/evidence`);
    const { head } = await call<{ head: any }>(`${this.escrow}/v1/log?since=0&limit=1`);
    const mine = ev.log.filter((e) => e.data.deposit === d.id);
    const released = mine.find((e) => e.type === 'RELEASE_AUTHORISED');
    const started = [...mine].reverse().find((e) => e.type === 'COUNTDOWN_STARTED');
    const plan = d.manifest.release_plan;

    const checks: Check[] = [];
    checks.push({
      label: 'Transparency log is intact and signed by the escrow',
      ok: verifyChain(ev.log) && verifyHead(head, escrowKey) && head.size >= ev.log.length
        && (head.size !== ev.log.length || head.head === ev.log.at(-1)?.hash),
    });
    checks.push({ label: 'Release was authorised publicly', ok: ev.state === 'RELEASED' && !!released });
    const waited = started && released ? (Date.parse(released.at) - Date.parse(started.at)) / 1000 : 0;
    checks.push({ label: `The full countdown (${plan.countdown_seconds}s) was honoured`, ok: waited >= plan.countdown_seconds - 1 });
    if (ev.countdown?.reason === 'end_of_life_declared') {
      checks.push({ label: 'End of life was declared by the vendor', ok: plan.end_of_life_notice && started?.data.reason === 'end_of_life_declared' });
    } else {
      const hb = ev.last_heartbeat;
      const signed = !hb || verifyObject(hb.payload, hb.signature, d.manifest.vendor.sign_key);
      const silent = !!started && (!hb || Date.parse(hb.payload.ts) < Date.parse(started.at));
      checks.push({ label: 'Vendor stayed silent through the countdown', ok: signed && silent });
    }
    return checks;
  }

  private async publish(depositId: string) {
    const row = this.db.prepare('SELECT share_at_rest FROM custody WHERE deposit = ?').get(depositId) as { share_at_rest: string };
    const share = open(JSON.parse(row.share_at_rest), this.profile, `rest|${depositId}`).toString();
    const payload = { deposit: depositId, trustee: this.profile.id, share };
    await call(`${this.escrow}/v1/deposits/${depositId}/shares`, { method: 'POST', body: { ...payload, signature: signObject(payload, this.profile) } });
  }

  async syncOnce() {
    const deposits = await call<any[]>(`${this.escrow}/v1/deposits?trustee=${encodeURIComponent(this.profile.id)}`);
    for (const d of deposits) {
      try {
        const held = this.db.prepare('SELECT status, approved FROM custody WHERE deposit = ?').get(d.id) as { status: CustodyStatus; approved: number } | undefined;
        if (!held) {
          if (d.state !== 'AWAITING_BUNDLE') await this.accept(d);
          continue;
        }
        if (d.state !== 'RELEASED' || held.status === 'released') continue;

        const checks = await this.checks(d);
        if (!checks.every((c) => c.ok)) {
          if (held.status !== 'refused') this.say(`refusing to release ${d.id}: ${checks.filter((c) => !c.ok).map((c) => c.label).join('; ')}`);
          this.setStatus(d.id, 'refused', checks);
          continue;
        }
        if (this.mode === 'manual' && !held.approved) {
          if (held.status !== 'awaiting_approval') this.say(`release of ${d.id} checks out; waiting for approval ("lifeboat-trustee approve ${d.id}")`);
          this.setStatus(d.id, 'awaiting_approval', checks);
          continue;
        }
        await this.publish(d.id);
        this.setStatus(d.id, 'released', checks);
        this.say(`published share for ${d.id}`);
      } catch (err) {
        this.say(`${d.id}: ${(err as Error).message}`);
      }
    }
  }

  async run() {
    this.running = true;
    await this.escrowKey();
    while (this.running) {
      try { await this.syncOnce(); } catch (err) { this.say(`escrow unreachable: ${(err as Error).message}`); }
      await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 5000));
    }
  }

  stop() { this.running = false; }

  /** Local-only admin API (127.0.0.1) guarded by the token in the data dir. */
  async serveAdmin(port: number) {
    const token = readFileSync(join(this.opts.dataDir, 'admin-token'), 'utf8').trim();
    const auth = (h: string | string[] | undefined) => {
      const given = Buffer.from(String(h ?? '').replace(/^Bearer /, ''));
      const want = Buffer.from(token);
      if (given.length !== want.length || !timingSafeEqual(given, want)) throw httpError(401, 'bad admin token');
    };
    return serve(port, {
      'GET /identity': () => ({ ...publicProfile(this.profile), fingerprint: fingerprint(this.profile.sign_key) }),
      'GET /status': ({ req }) => { auth(req.headers.authorization); return this.status(); },
      'POST /approve/:deposit': ({ req, params }) => { auth(req.headers.authorization); return this.approve(params.deposit); },
    }, { name: `trustee-admin ${this.profile.id}` });
  }
}


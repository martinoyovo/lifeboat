// The Lifeboat escrow.
//
// Holds encrypted bundles and their release plans, confirms that trustees hold
// their shares, watches vendor heartbeats, runs the public countdown and
// collects shares once a release is authorised. It never holds the key: the
// shares it stores for trustees are sealed to each trustee's own key.
//
// State lives in SQLite and blob files, so a restart loses nothing. Escrow
// downtime never counts against a vendor: silence is measured from the later
// of the last heartbeat and the escrow's own start.

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import {
  canonical, depositId, entryHash, fingerprint, generateIdentity, GENESIS, httpError, Identity, LogEntry, LogType,
  Manifest, SealedShare, sha256, signHead, validateManifest, verifyObject,
} from '@lifeboat-org/core';

export type DepositState = 'AWAITING_BUNDLE' | 'AWAITING_CUSTODY' | 'PROTECTED' | 'COUNTDOWN' | 'RELEASED' | 'SUPERSEDED';

interface Row {
  id: string;
  manifest: string;
  signature: string;
  sealed_shares: string;
  state: DepositState;
  created_at: number;
  protected_at: number | null;
  heartbeats: number;
  last_seq: number;
  last_heartbeat: string | null;
  last_heartbeat_at: number | null;
  countdown: string | null;
  released_at: number | null;
  superseded_by: string | null;
}

export interface Countdown { reason: 'heartbeat_missed' | 'end_of_life_declared'; started_at: string; ends_at: string; note?: string }

const MAX_BUNDLE = Number(process.env.LIFEBOAT_MAX_BUNDLE_BYTES || 50 * 1024 ** 3);

export class Escrow {
  readonly db: DatabaseSync;
  readonly identity: Identity;
  private readonly blobs: string;
  private readonly bootAt = Date.now();
  private timer?: NodeJS.Timeout;

  constructor(readonly dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.blobs = join(dataDir, 'blobs');
    mkdirSync(join(this.blobs, 'tmp'), { recursive: true });

    const idPath = join(dataDir, 'identity.json');
    if (!existsSync(idPath)) writeFileSync(idPath, JSON.stringify(generateIdentity(), null, 2), { mode: 0o600 });
    this.identity = JSON.parse(readFileSync(idPath, 'utf8'));

    this.db = new DatabaseSync(join(dataDir, 'escrow.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS deposits (
        id TEXT PRIMARY KEY, manifest TEXT NOT NULL, signature TEXT NOT NULL, sealed_shares TEXT NOT NULL,
        state TEXT NOT NULL, created_at INTEGER NOT NULL, protected_at INTEGER,
        heartbeats INTEGER NOT NULL DEFAULT 0, last_seq INTEGER NOT NULL DEFAULT -1,
        last_heartbeat TEXT, last_heartbeat_at INTEGER, countdown TEXT, released_at INTEGER, superseded_by TEXT);
      CREATE TABLE IF NOT EXISTS custody (deposit TEXT, trustee TEXT, receipt TEXT, signature TEXT, at INTEGER, PRIMARY KEY (deposit, trustee));
      CREATE TABLE IF NOT EXISTS shares (deposit TEXT, trustee TEXT, share TEXT, signature TEXT, at INTEGER, PRIMARY KEY (deposit, trustee));
      CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, at TEXT, type TEXT, data TEXT, prev TEXT, hash TEXT);
      CREATE TABLE IF NOT EXISTS trustees (id TEXT PRIMARY KEY, identity TEXT NOT NULL, signature TEXT NOT NULL, registered_at INTEGER);
    `);
  }

  // ── log ──────────────────────────────────────────────────────────────────

  private append(type: LogType, data: Record<string, unknown>): LogEntry {
    const last = this.db.prepare('SELECT seq, hash FROM log ORDER BY seq DESC LIMIT 1').get() as { seq: number; hash: string } | undefined;
    const e = { seq: last ? last.seq + 1 : 0, at: new Date().toISOString(), type, data };
    const prev = last?.hash ?? GENESIS;
    const hash = entryHash(prev, e);
    this.db.prepare('INSERT INTO log (seq, at, type, data, prev, hash) VALUES (?, ?, ?, ?, ?, ?)').run(e.seq, e.at, type, JSON.stringify(data), prev, hash);
    return { ...e, prev, hash };
  }

  log(since = 0, limit = 1000) {
    const rows = this.db.prepare('SELECT * FROM log WHERE seq >= ? ORDER BY seq LIMIT ?').all(since, Math.min(limit, 5000)) as any[];
    const last = this.db.prepare('SELECT seq, hash FROM log ORDER BY seq DESC LIMIT 1').get() as { seq: number; hash: string } | undefined;
    return {
      entries: rows.map((r) => ({ ...r, data: JSON.parse(r.data) })) as LogEntry[],
      head: signHead(last ? last.seq + 1 : 0, last?.hash ?? GENESIS, this.identity),
      escrow_key: this.identity.sign_key,
    };
  }

  // ── trustee registry ─────────────────────────────────────────────────────

  registerTrustee(identity: any, signature: string) {
    const { id, name, sign_key, enc_key } = identity ?? {};
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(id ?? '')) throw httpError(400, 'trustee id must be 2-63 lowercase letters, digits or dashes');
    if (typeof name !== 'string' || !name || typeof sign_key !== 'string' || typeof enc_key !== 'string') throw httpError(400, 'name, sign_key and enc_key are required');
    if (!verifyObject(identity, signature, sign_key)) throw httpError(401, 'identity must be signed by its own key');
    const existing = this.db.prepare('SELECT identity FROM trustees WHERE id = ?').get(id) as { identity: string } | undefined;
    if (existing && JSON.parse(existing.identity).sign_key !== sign_key) throw httpError(409, 'trustee id already taken by another key');
    this.db.prepare('INSERT OR REPLACE INTO trustees (id, identity, signature, registered_at) VALUES (?, ?, ?, ?)').run(id, JSON.stringify(identity), signature, Date.now());
    if (!existing) this.append('TRUSTEE_REGISTERED', { trustee: id, name, fingerprint: fingerprint(sign_key) });
    return { id, fingerprint: fingerprint(sign_key) };
  }

  trustees() {
    return (this.db.prepare('SELECT * FROM trustees ORDER BY id').all() as any[]).map((r) => {
      const identity = JSON.parse(r.identity);
      return { ...identity, fingerprint: fingerprint(identity.sign_key), signature: r.signature, registered_at: new Date(r.registered_at).toISOString() };
    });
  }

  // ── deposits ─────────────────────────────────────────────────────────────

  private row(id: string): Row {
    const r = this.db.prepare('SELECT * FROM deposits WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw httpError(404, `unknown deposit ${id}`);
    return r;
  }

  private manifestOf(r: Row): Manifest { return JSON.parse(r.manifest); }

  view(id: string) {
    const r = this.row(id);
    const m = this.manifestOf(r);
    const custody = this.db.prepare('SELECT trustee, at FROM custody WHERE deposit = ?').all(id) as { trustee: string; at: number }[];
    const shares = this.db.prepare('SELECT trustee, at FROM shares WHERE deposit = ? ORDER BY at').all(id) as { trustee: string; at: number }[];
    const countdown: Countdown | null = r.countdown ? JSON.parse(r.countdown) : null;
    const now = Date.now();
    return {
      id: r.id,
      state: r.state,
      manifest: m,
      signature: r.signature,
      created_at: new Date(r.created_at).toISOString(),
      protected_at: r.protected_at ? new Date(r.protected_at).toISOString() : null,
      custody: m.custody.trustees.map((t) => ({ trustee: t.id, confirmed: custody.some((c) => c.trustee === t.id) })),
      heartbeats: r.heartbeats,
      last_heartbeat_at: r.last_heartbeat_at ? new Date(r.last_heartbeat_at).toISOString() : null,
      silent_for_seconds: r.state === 'PROTECTED' ? Math.floor((now - this.silentSince(r)) / 1000) : null,
      countdown: countdown && { ...countdown, remaining_seconds: Math.max(0, Math.ceil((Date.parse(countdown.ends_at) - now) / 1000)) },
      released_at: r.released_at ? new Date(r.released_at).toISOString() : null,
      superseded_by: r.superseded_by,
      shares_published: shares.map((s) => ({ trustee: s.trustee, at: new Date(s.at).toISOString() })),
      threshold: m.custody.threshold,
      threshold_met: shares.length >= m.custody.threshold,
    };
  }

  list(filter: { trustee?: string; vendor?: string } = {}) {
    const rows = this.db.prepare('SELECT id, manifest FROM deposits ORDER BY created_at DESC').all() as { id: string; manifest: string }[];
    return rows
      .filter((r) => {
        const m: Manifest = JSON.parse(r.manifest);
        if (filter.trustee && !m.custody.trustees.some((t) => t.id === filter.trustee)) return false;
        if (filter.vendor && m.vendor.sign_key !== filter.vendor) return false;
        return true;
      })
      .map((r) => this.view(r.id));
  }

  createDeposit(manifest: Manifest, signature: string, sealed: SealedShare[]) {
    const errs = validateManifest(manifest);
    if (errs.length) throw httpError(400, `invalid manifest: ${errs.join('; ')}`);
    if (!verifyObject(manifest, signature, manifest.vendor.sign_key)) throw httpError(401, 'manifest is not signed by the vendor key it names');
    if (manifest.vendor.fingerprint !== fingerprint(manifest.vendor.sign_key)) throw httpError(400, 'vendor fingerprint does not match its key');
    if (manifest.bundle.size > MAX_BUNDLE) throw httpError(413, 'bundle is larger than this escrow accepts');
    const ids = manifest.custody.trustees.map((t) => t.id);
    if (!Array.isArray(sealed) || sealed.length !== ids.length || !ids.every((id) => sealed.some((s) => s.trustee === id))) {
      throw httpError(400, 'one sealed share is required for every trustee');
    }
    if (manifest.supersedes) {
      const prev = this.row(manifest.supersedes);
      if (this.manifestOf(prev).vendor.sign_key !== manifest.vendor.sign_key) throw httpError(403, 'only the same vendor can supersede a deposit');
      if (prev.state === 'RELEASED') throw httpError(409, 'that deposit was already released');
    }
    const id = depositId(manifest);
    if (this.db.prepare('SELECT 1 FROM deposits WHERE id = ?').get(id)) throw httpError(409, `deposit ${id} already exists`);
    this.db.prepare('INSERT INTO deposits (id, manifest, signature, sealed_shares, state, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, canonical(manifest), signature, JSON.stringify(sealed), 'AWAITING_BUNDLE', Date.now());
    return { id, state: 'AWAITING_BUNDLE' as DepositState, upload: `/v1/deposits/${id}/bundle` };
  }

  async receiveBundle(id: string, req: IncomingMessage) {
    const r = this.row(id);
    if (r.state !== 'AWAITING_BUNDLE') throw httpError(409, 'bundle already received');
    const m = this.manifestOf(r);
    const tmp = join(this.blobs, 'tmp', `${id}-${randomBytes(6).toString('hex')}`);
    const hash = createHash('sha256');
    let size = 0;
    try {
      await pipeline(req, async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > m.bundle.size) throw httpError(400, 'bundle is larger than the manifest says');
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(tmp, { mode: 0o600 }));
      if (size !== m.bundle.size || hash.digest('hex') !== m.bundle.sha256) throw httpError(400, 'bundle does not match the manifest (size or sha256)');
      renameSync(tmp, join(this.blobs, `${m.bundle.sha256}.lbe`));
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    this.db.prepare('UPDATE deposits SET state = ? WHERE id = ?').run('AWAITING_CUSTODY', id);
    this.append('DEPOSITED', {
      deposit: id,
      product: `${m.product.vendor} ${m.product.name}`,
      vendor: m.vendor.fingerprint,
      bundle_sha256: m.bundle.sha256,
      bundle_size: m.bundle.size,
      custody: `${m.custody.threshold} of ${m.custody.trustees.length}`,
      supersedes: m.supersedes,
    });
    return this.view(id);
  }

  async sendBundle(id: string, res: ServerResponse) {
    const m = this.manifestOf(this.row(id));
    const path = join(this.blobs, `${m.bundle.sha256}.lbe`);
    if (!existsSync(path)) throw httpError(404, 'bundle not uploaded yet');
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': m.bundle.size, 'x-lifeboat-sha256': m.bundle.sha256 });
    await pipeline(createReadStream(path), res);
  }

  sealedShare(id: string, trustee: string) {
    const r = this.row(id);
    const s = (JSON.parse(r.sealed_shares) as SealedShare[]).find((x) => x.trustee === trustee);
    if (!s) throw httpError(404, 'no share for that trustee');
    return s;
  }

  confirmCustody(id: string, body: { trustee: string; receipt: any; signature: string }) {
    const r = this.row(id);
    if (r.state === 'AWAITING_BUNDLE') throw httpError(409, 'bundle not uploaded yet');
    const m = this.manifestOf(r);
    const t = m.custody.trustees.find((x) => x.id === body.trustee);
    if (!t) throw httpError(403, 'not a trustee of this deposit');
    const rc = body.receipt ?? {};
    if (rc.deposit !== id || rc.trustee !== t.id || rc.share_sha256 !== t.share_sha256) throw httpError(400, 'receipt does not match this deposit');
    if (!verifyObject(rc, body.signature, t.sign_key)) throw httpError(401, 'bad trustee signature');
    const done = this.db.prepare('SELECT 1 FROM custody WHERE deposit = ? AND trustee = ?').get(id, t.id);
    if (!done) {
      this.db.prepare('INSERT INTO custody (deposit, trustee, receipt, signature, at) VALUES (?, ?, ?, ?, ?)').run(id, t.id, JSON.stringify(rc), body.signature, Date.now());
      this.append('CUSTODY_CONFIRMED', { deposit: id, trustee: t.id, trustee_name: t.name });
    }
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM custody WHERE deposit = ?').get(id) as { n: number }).n;
    if (r.state === 'AWAITING_CUSTODY' && count === m.custody.trustees.length) {
      const now = Date.now();
      this.db.prepare('UPDATE deposits SET state = ?, protected_at = ? WHERE id = ?').run('PROTECTED', now, id);
      this.append('PROTECTED', { deposit: id, note: 'every trustee holds its share; heartbeat watch has started' });
      if (m.supersedes) {
        const prev = this.row(m.supersedes);
        if (prev.state !== 'RELEASED' && prev.state !== 'SUPERSEDED') {
          this.db.prepare('UPDATE deposits SET state = ?, superseded_by = ?, countdown = NULL WHERE id = ?').run('SUPERSEDED', id, prev.id);
          this.append('SUPERSEDED', { deposit: prev.id, by: id });
        }
      }
    }
    return { confirmed: true, state: this.row(id).state };
  }

  heartbeat(id: string, payload: any, signature: string) {
    const r = this.row(id);
    const m = this.manifestOf(r);
    if (!payload || payload.deposit !== id) throw httpError(400, 'heartbeat is for another deposit');
    if (!verifyObject(payload, signature, m.vendor.sign_key)) throw httpError(401, 'bad heartbeat signature');
    if (typeof payload.seq !== 'number' || payload.seq <= r.last_seq) throw httpError(409, 'replayed or out-of-order heartbeat');
    if (Math.abs(Date.now() - Date.parse(payload.ts)) > 5 * 60_000) throw httpError(400, 'heartbeat timestamp is too far from now');
    if (r.state === 'RELEASED' || r.state === 'SUPERSEDED') throw httpError(409, `deposit is ${r.state.toLowerCase()}`);

    const now = Date.now();
    this.db.prepare('UPDATE deposits SET heartbeats = heartbeats + 1, last_seq = ?, last_heartbeat = ?, last_heartbeat_at = ? WHERE id = ?')
      .run(payload.seq, JSON.stringify({ payload, signature }), now, id);
    const cd: Countdown | null = r.countdown ? JSON.parse(r.countdown) : null;
    if (r.state === 'COUNTDOWN' && cd?.reason === 'heartbeat_missed') {
      this.db.prepare('UPDATE deposits SET state = ?, countdown = NULL WHERE id = ?').run('PROTECTED', id);
      this.append('COUNTDOWN_CANCELLED', { deposit: id, reason: 'vendor heartbeat resumed', seq: payload.seq });
    }
    return { state: this.row(id).state };
  }

  endOfLife(id: string, payload: any, signature: string) {
    const r = this.row(id);
    const m = this.manifestOf(r);
    if (!m.release_plan.end_of_life_notice) throw httpError(403, 'this release plan does not accept end-of-life notices');
    if (!payload || payload.deposit !== id || payload.type !== 'end-of-life') throw httpError(400, 'malformed notice');
    if (!verifyObject(payload, signature, m.vendor.sign_key)) throw httpError(401, 'bad signature');
    if (r.state !== 'PROTECTED' && r.state !== 'COUNTDOWN') throw httpError(409, `cannot declare end of life while ${r.state.toLowerCase()}`);
    const cd: Countdown | null = r.countdown ? JSON.parse(r.countdown) : null;
    if (cd?.reason === 'end_of_life_declared') return { state: r.state };
    this.startCountdown(r, 'end_of_life_declared', { note: String(payload.note ?? '').slice(0, 500) });
    return { state: 'COUNTDOWN' };
  }

  private startCountdown(r: Row, reason: Countdown['reason'], detail: Record<string, unknown>) {
    const m = this.manifestOf(r);
    const now = Date.now();
    const cd: Countdown = {
      reason,
      started_at: new Date(now).toISOString(),
      ends_at: new Date(now + m.release_plan.countdown_seconds * 1000).toISOString(),
      ...(detail.note ? { note: String(detail.note) } : {}),
    };
    this.db.prepare('UPDATE deposits SET state = ?, countdown = ? WHERE id = ?').run('COUNTDOWN', JSON.stringify(cd), r.id);
    this.append('COUNTDOWN_STARTED', { deposit: r.id, reason, ...detail, ends_at: cd.ends_at });
  }

  private silentSince(r: Row): number {
    return Math.max(r.last_heartbeat_at ?? 0, r.protected_at ?? 0, this.bootAt);
  }

  publishShare(id: string, body: { trustee: string; share: string; signature: string }) {
    const r = this.row(id);
    if (r.state !== 'RELEASED') throw httpError(409, 'release has not been authorised');
    const m = this.manifestOf(r);
    const t = m.custody.trustees.find((x) => x.id === body.trustee);
    if (!t) throw httpError(403, 'not a trustee of this deposit');
    if (!verifyObject({ deposit: id, trustee: t.id, share: body.share }, body.signature, t.sign_key)) throw httpError(401, 'bad trustee signature');
    if (sha256(body.share) !== t.share_sha256) throw httpError(400, 'share does not match its public commitment');
    if (this.db.prepare('SELECT 1 FROM shares WHERE deposit = ? AND trustee = ?').get(id, t.id)) return { duplicate: true };
    this.db.prepare('INSERT INTO shares (deposit, trustee, share, signature, at) VALUES (?, ?, ?, ?, ?)').run(id, t.id, body.share, body.signature, Date.now());
    this.append('SHARE_PUBLISHED', { deposit: id, trustee: t.id, trustee_name: t.name, share_sha256: t.share_sha256 });
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM shares WHERE deposit = ?').get(id) as { n: number }).n;
    if (n === m.custody.threshold) this.append('THRESHOLD_MET', { deposit: id, shares: n, note: 'anyone can now rebuild the key and decrypt the bundle' });
    return { published: true, count: n };
  }

  shares(id: string) {
    const r = this.row(id);
    if (r.state !== 'RELEASED') throw httpError(409, 'release has not been authorised');
    return (this.db.prepare('SELECT trustee, share, signature, at FROM shares WHERE deposit = ? ORDER BY at').all(id) as any[])
      .map((s) => ({ ...s, at: new Date(s.at).toISOString() }));
  }

  evidence(id: string) {
    const r = this.row(id);
    const entries = (this.db.prepare('SELECT * FROM log ORDER BY seq').all() as any[]).map((e) => ({ ...e, data: JSON.parse(e.data) }));
    return {
      state: r.state,
      last_heartbeat: r.last_heartbeat ? JSON.parse(r.last_heartbeat) : null,
      countdown: r.countdown ? JSON.parse(r.countdown) : null,
      log: entries,
    };
  }

  // ── clock ────────────────────────────────────────────────────────────────

  tick(now = Date.now()) {
    const rows = this.db.prepare("SELECT * FROM deposits WHERE state IN ('PROTECTED', 'COUNTDOWN')").all() as unknown as Row[];
    for (const r of rows) {
      const plan = this.manifestOf(r).release_plan;
      if (r.state === 'PROTECTED' && now - this.silentSince(r) > plan.missed_after_seconds * 1000) {
        this.startCountdown(r, 'heartbeat_missed', {
          silent_for_seconds: Math.round((now - this.silentSince(r)) / 1000),
          last_seq: r.last_seq,
        });
      } else if (r.state === 'COUNTDOWN') {
        const cd: Countdown = JSON.parse(r.countdown!);
        if (now >= Date.parse(cd.ends_at)) {
          this.db.prepare('UPDATE deposits SET state = ?, released_at = ? WHERE id = ?').run('RELEASED', now, r.id);
          this.append('RELEASE_AUTHORISED', { deposit: r.id, reason: cd.reason, note: 'countdown ended with no objection; trustees may publish their shares' });
        }
      }
    }
  }

  start(tickMs = 1000) { this.timer = setInterval(() => this.tick(), tickMs); }
  stop() { clearInterval(this.timer); this.db.close(); }
}

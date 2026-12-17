// The release plan / deposit manifest: the heart of the Lifeboat standard.
// See spec/release-plan.md for the prose version.

import { BundleFile } from './bundle.js';
import { canonical, sha256 } from './encoding.js';
import { Sealed } from './keys.js';

export const LIFEBOAT_VERSION = '0.1';

export interface ReleasePlan {
  /** How often the vendor promises to send a heartbeat. */
  heartbeat_every_seconds: number;
  /** Silence longer than this starts the countdown. */
  missed_after_seconds: number;
  /** Whether a signed end-of-life notice starts the countdown immediately. */
  end_of_life_notice: boolean;
  /** Time between the trigger and the release, during which anyone can object. */
  countdown_seconds: number;
  release_to: 'public';
  /** Licence that applies to the contents once released. */
  licence: string;
}

export interface TrusteeEntry {
  id: string;
  name: string;
  sign_key: string;
  enc_key: string;
  share_x: number;
  /** sha256 of the share as text; lets anyone verify a published share. */
  share_sha256: string;
}

export interface Manifest {
  lifeboat: string;
  product: { vendor: string; name: string; kind?: string; models?: string[]; url?: string };
  vendor: { name: string; sign_key: string; fingerprint: string; contact?: string };
  contents: BundleFile[];
  bundle: { format: 'LBA1+LBE1'; size: number; sha256: string };
  release_plan: ReleasePlan;
  custody: { scheme: 'shamir-gf256'; threshold: number; trustees: TrusteeEntry[] };
  deposited_at: string;
  /** Deposit id this one replaces (a new firmware release, a rotated key). */
  supersedes?: string;
}

export interface SealedShare {
  trustee: string;
  sealed: Sealed;
}

/** A deposit's id is derived from its manifest, so it can't be swapped later. */
export const depositId = (m: Manifest): string => sha256(canonical(m)).slice(0, 16);

/** Bind a sealed share to its deposit and trustee, so it can't be replayed elsewhere. */
export const shareAad = (bundleSha256: string, trustee: string): string => `lifeboat/share/v1|${bundleSha256}|${trustee}`;

/** Sensible defaults for a real product. Tests and demos shrink these. */
export const DEFAULT_PLAN: ReleasePlan = {
  heartbeat_every_seconds: 24 * 3600,
  missed_after_seconds: 14 * 24 * 3600,
  end_of_life_notice: true,
  countdown_seconds: 30 * 24 * 3600,
  release_to: 'public',
  licence: 'LIFEBOAT-RELEASE-1.0',
};

const isInt = (n: unknown, min = 0): n is number => typeof n === 'number' && Number.isInteger(n) && n >= min;
const isStr = (s: unknown, max = 500): s is string => typeof s === 'string' && s.length > 0 && s.length <= max;
const isB64Key = (s: unknown): boolean => typeof s === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(s);
const isHex64 = (s: unknown): boolean => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

/** Returns a list of problems; empty means valid. */
export function validateManifest(m: any): string[] {
  const errs: string[] = [];
  const need = (ok: boolean, msg: string) => { if (!ok) errs.push(msg); };
  if (!m || typeof m !== 'object') return ['manifest must be an object'];

  need(m.lifeboat === LIFEBOAT_VERSION, `lifeboat must be "${LIFEBOAT_VERSION}"`);
  need(isStr(m.product?.vendor) && isStr(m.product?.name), 'product.vendor and product.name are required');
  need(isStr(m.vendor?.name), 'vendor.name is required');
  need(isB64Key(m.vendor?.sign_key), 'vendor.sign_key must be a base64 Ed25519 key');

  need(Array.isArray(m.contents) && m.contents.length > 0, 'contents must list at least one file');
  if (Array.isArray(m.contents)) {
    const seen = new Set<string>();
    for (const f of m.contents) {
      const ok = isStr(f?.path, 1000) && !f.path.startsWith('/') && !f.path.split('/').includes('..') && !f.path.includes('\\');
      need(ok, `unsafe or missing path: ${f?.path}`);
      need(isInt(f?.size) && isHex64(f?.sha256) && isStr(f?.kind, 50), `bad entry for ${f?.path}`);
      need(!seen.has(f?.path), `duplicate path ${f?.path}`);
      seen.add(f?.path);
    }
  }
  need(m.bundle?.format === 'LBA1+LBE1' && isInt(m.bundle?.size, 1) && isHex64(m.bundle?.sha256), 'bundle must give format, size and sha256');

  const p = m.release_plan;
  need(isInt(p?.heartbeat_every_seconds, 1), 'release_plan.heartbeat_every_seconds must be a positive integer');
  need(isInt(p?.missed_after_seconds, 1) && p.missed_after_seconds >= p.heartbeat_every_seconds, 'release_plan.missed_after_seconds must be at least the heartbeat interval');
  need(isInt(p?.countdown_seconds, 1), 'release_plan.countdown_seconds must be a positive integer');
  need(typeof p?.end_of_life_notice === 'boolean', 'release_plan.end_of_life_notice must be true or false');
  need(p?.release_to === 'public', 'release_plan.release_to must be "public" in v0.1');
  need(isStr(p?.licence), 'release_plan.licence is required');

  const c = m.custody;
  need(c?.scheme === 'shamir-gf256', 'custody.scheme must be "shamir-gf256"');
  const ts = Array.isArray(c?.trustees) ? c.trustees : [];
  need(ts.length >= 2 && ts.length <= 255, 'custody needs 2 to 255 trustees');
  need(isInt(c?.threshold, 2) && c.threshold <= ts.length, 'custody.threshold must be between 2 and the number of trustees');
  const ids = new Set(), keys = new Set(), xs = new Set();
  for (const t of ts) {
    need(isStr(t?.id, 64) && isStr(t?.name, 200), 'every trustee needs an id and a name');
    need(isB64Key(t?.sign_key) && isB64Key(t?.enc_key), `trustee ${t?.id} has malformed keys`);
    need(isInt(t?.share_x, 1) && t.share_x <= 255 && isHex64(t?.share_sha256), `trustee ${t?.id} has a malformed share commitment`);
    ids.add(t?.id); keys.add(t?.sign_key); xs.add(t?.share_x);
  }
  need(ids.size === ts.length && keys.size === ts.length && xs.size === ts.length, 'trustee ids, keys and share indexes must be unique');
  need(typeof m.deposited_at === 'string' && !Number.isNaN(Date.parse(m.deposited_at)), 'deposited_at must be an ISO date');
  return errs;
}

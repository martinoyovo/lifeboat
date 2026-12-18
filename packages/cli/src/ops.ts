// What the CLI does, as plain functions (so tests and other tools can call them).

import { createReadStream, createWriteStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  call, combine, decodeShare, decryptFile, depositId, encodeShare, encryptFile, fingerprint, Identity,
  LIFEBOAT_VERSION, Manifest, packArchive, randomKey, seal, sha256, shareAad, signObject, split, unpackArchive,
  validateManifest, verifyObject, BundleFile, SealedShare,
} from '@lifeboat-org/core';
import { ProjectConfig, planFrom } from './project.js';

const trimUrl = (u: string) => u.replace(/\/+$/, '');

export interface DepositResult {
  id: string;
  manifest: Manifest;
  files: BundleFile[];
}

export async function deposit(opts: {
  root: string;
  config: ProjectConfig;
  identity: Identity;
  supersedes?: string;
  progress?: (msg: string) => void;
}): Promise<DepositResult> {
  const { root, config, identity } = opts;
  const say = opts.progress ?? (() => {});
  const escrow = trimUrl(config.escrow);

  // 1. Trustees come from the escrow's registry, by id.
  const registry = await call<any[]>(`${escrow}/v1/trustees`);
  const ids = config.custody.trustees;
  if (ids.length < 2) throw new Error('custody.trustees must name at least 2 trustees');
  if (config.custody.threshold < 2 || config.custody.threshold > ids.length) throw new Error('custody.threshold must be between 2 and the number of trustees');
  const trustees = ids.map((id) => {
    const t = registry.find((r) => r.id === id);
    if (!t) throw new Error(`trustee "${id}" is not registered at ${escrow}; see "lifeboat trustees"`);
    return t;
  });

  const work = mkdtempSync(join(tmpdir(), 'lifeboat-'));
  try {
    // 2. Pack and encrypt.
    say('Packing bundle');
    const files = packArchive(root, config.include, join(work, 'bundle.lba'));
    say(`Encrypting ${files.length} files`);
    const key = randomKey();
    const enc = encryptFile(join(work, 'bundle.lba'), join(work, 'bundle.lbe'), key);

    // 3. Split the key and seal each share to its trustee. The key is then wiped.
    const shares = split(key, trustees.length, config.custody.threshold).map(encodeShare);
    key.fill(0);
    const sealed: SealedShare[] = trustees.map((t, i) => ({ trustee: t.id, sealed: seal(Buffer.from(shares[i]), t.enc_key, shareAad(enc.sha256, t.id)) }));

    const manifest: Manifest = {
      lifeboat: LIFEBOAT_VERSION,
      product: config.product,
      vendor: { name: config.product.vendor, sign_key: identity.sign_key, fingerprint: fingerprint(identity.sign_key), ...(config.vendor?.contact ? { contact: config.vendor.contact } : {}) },
      contents: files,
      bundle: { format: 'LBA1+LBE1', size: enc.size, sha256: enc.sha256 },
      release_plan: planFrom(config),
      custody: {
        scheme: 'shamir-gf256',
        threshold: config.custody.threshold,
        trustees: trustees.map((t, i) => ({ id: t.id, name: t.name, sign_key: t.sign_key, enc_key: t.enc_key, share_x: i + 1, share_sha256: sha256(shares[i]) })),
      },
      deposited_at: new Date().toISOString(),
      ...(opts.supersedes ? { supersedes: opts.supersedes } : {}),
    };
    shares.fill('');
    const errs = validateManifest(manifest);
    if (errs.length) throw new Error(`manifest is invalid: ${errs.join('; ')}`);

    // 4. File the deposit, then stream the ciphertext.
    say('Filing deposit');
    const created = await call<{ id: string }>(`${escrow}/v1/deposits`, {
      method: 'POST', body: { manifest, signature: signObject(manifest, identity), sealed_shares: sealed }, timeout: 30_000,
    });
    if (created.id !== depositId(manifest)) throw new Error('escrow returned an unexpected deposit id');
    say(`Uploading ${(enc.size / 1024 / 1024).toFixed(1)} MB`);
    const res = await fetch(`${escrow}/v1/deposits/${created.id}/bundle`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(enc.size) },
      body: Readable.toWeb(createReadStream(join(work, 'bundle.lbe'))) as any,
      duplex: 'half',
    } as RequestInit);
    if (!res.ok) throw new Error(`upload failed: ${((await res.json().catch(() => ({}))) as any).error ?? res.status}`);
    return { id: created.id, manifest, files };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function heartbeat(escrow: string, id: string, identity: Identity, seq: number) {
  const payload = { deposit: id, seq, ts: new Date().toISOString() };
  return call(`${trimUrl(escrow)}/v1/deposits/${id}/heartbeat`, { method: 'POST', body: { payload, signature: signObject(payload, identity) } });
}

export async function endOfLife(escrow: string, id: string, identity: Identity, note: string) {
  const payload = { type: 'end-of-life', deposit: id, ts: new Date().toISOString(), note };
  return call(`${trimUrl(escrow)}/v1/deposits/${id}/end-of-life`, { method: 'POST', body: { payload, signature: signObject(payload, identity) } });
}

export interface RescueResult {
  manifest: Manifest;
  shares_used: { id: string; name: string }[];
  files: BundleFile[];
  out: string;
}

/** Everything an owner needs once a bundle is released. Trusts nothing it can check. */
export async function rescue(opts: { escrow: string; id: string; out: string; progress?: (msg: string) => void }): Promise<RescueResult> {
  const escrow = trimUrl(opts.escrow);
  const say = opts.progress ?? (() => {});
  const d = await call<any>(`${escrow}/v1/deposits/${opts.id}`);
  const m: Manifest = d.manifest;

  // The manifest must be the vendor's, and the id must be derived from it.
  if (!verifyObject(m, d.signature, m.vendor.sign_key)) throw new Error('manifest signature does not match the vendor key');
  if (depositId(m) !== opts.id) throw new Error('deposit id does not match its manifest');
  if (d.state !== 'RELEASED') throw new Error(`not released (state: ${d.state})`);

  say('Collecting key shares');
  const published = await call<any[]>(`${escrow}/v1/deposits/${opts.id}/shares`);
  const valid = published.flatMap((p) => {
    const t = m.custody.trustees.find((x) => x.id === p.trustee);
    if (!t) return [];
    const ok = verifyObject({ deposit: opts.id, trustee: t.id, share: p.share }, p.signature, t.sign_key)
      && sha256(p.share) === t.share_sha256 && decodeShare(p.share).x === t.share_x;
    return ok ? [{ t, share: decodeShare(p.share) }] : [];
  });
  if (valid.length < m.custody.threshold) throw new Error(`only ${valid.length} valid shares published; ${m.custody.threshold} needed`);
  const used = valid.slice(0, m.custody.threshold);
  const key = combine(used.map((u) => u.share));

  const work = mkdtempSync(join(tmpdir(), 'lifeboat-rescue-'));
  try {
    say(`Downloading ${(m.bundle.size / 1024 / 1024).toFixed(1)} MB`);
    const res = await fetch(`${escrow}/v1/deposits/${opts.id}/bundle`);
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(res.body as any), async function* (src: AsyncIterable<Buffer>) {
      for await (const c of src) { hash.update(c); yield c; }
    }, createWriteStream(join(work, 'bundle.lbe')));
    if (hash.digest('hex') !== m.bundle.sha256 || statSync(join(work, 'bundle.lbe')).size !== m.bundle.size) throw new Error('downloaded bundle does not match the manifest');

    say('Decrypting and verifying');
    decryptFile(join(work, 'bundle.lbe'), join(work, 'bundle.lba'), key);
    const files = unpackArchive(join(work, 'bundle.lba'), opts.out, m.contents);
    return { manifest: m, shares_used: used.map((u) => ({ id: u.t.id, name: u.t.name })), files, out: opts.out };
  } finally {
    key.fill(0);
    rmSync(work, { recursive: true, force: true });
  }
}

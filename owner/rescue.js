// The owner's rescue kit.
//
// Anyone can run this once a bundle is released: collect the trustees' shares
// from the escrow, check each one against its public commitment, rebuild the
// key, decrypt the bundle and verify every file against the vendor's manifest.
// Then sign new firmware with the released key and install it.
//
//   node owner/rescue.js recover [depositId]
//   node owner/rescue.js flash http://127.0.0.1:8080

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORTS, url } from '../lib/config.js';
import { decrypt, newSigningKey, sha256, signObject, verifyObject } from '../lib/crypto.js';
import { call } from '../lib/http.js';
import { combine, decodeShare } from '../lib/shamir.js';

export async function recover({ escrowUrl, depositId, outDir }) {
  const deposit = await call(`${escrowUrl}/v1/deposits/${depositId}`);
  if (deposit.state !== 'RELEASED') throw new Error(`Not released yet (state: ${deposit.state})`);
  const { manifest } = deposit;
  const { threshold, trustees } = manifest.custody;

  // 1. Shares: every one must be signed by a named trustee and match the
  //    commitment the vendor published at deposit time.
  const published = await call(`${escrowUrl}/v1/deposits/${depositId}/shares`);
  const accepted = [];
  for (const p of published) {
    const t = trustees.find((x) => x.id === p.trustee);
    const ok = t
      && verifyObject({ deposit: depositId, trustee: p.trustee, share: p.share }, p.signature, t.public_key)
      && sha256(p.share) === t.share_sha256
      && decodeShare(p.share).x === t.share_x;
    if (ok) accepted.push({ trustee: t, share: decodeShare(p.share) });
  }
  if (accepted.length < threshold) throw new Error(`Only ${accepted.length} valid shares, ${threshold} needed`);
  const used = accepted.slice(0, threshold);

  // 2. Rebuild the key and decrypt. AES-GCM authenticates: a wrong key or a
  //    tampered bundle fails loudly instead of producing garbage.
  const key = combine(used.map((u) => u.share));
  const { ciphertext_b64 } = await call(`${escrowUrl}/v1/deposits/${depositId}/bundle`, { timeout: 5000 });
  const ciphertext = Buffer.from(ciphertext_b64, 'base64');
  if (sha256(ciphertext) !== manifest.bundle.sha256) throw new Error('Bundle does not match the deposited hash');
  const bundle = JSON.parse(decrypt(ciphertext, key).toString());
  const keyId = sha256(key).slice(0, 16);
  key.fill(0);

  // 3. Unpack and verify every file against the manifest.
  rmSync(outDir, { recursive: true, force: true });
  const root = resolve(outDir);
  const files = [];
  for (const entry of manifest.contents) {
    const b64 = bundle.files[entry.path];
    if (b64 === undefined) throw new Error(`Bundle is missing ${entry.path}`);
    const data = Buffer.from(b64, 'base64');
    const target = resolve(root, entry.path);
    if (!target.startsWith(root + sep)) throw new Error(`Unsafe path in bundle: ${entry.path}`);
    const verified = sha256(data) === entry.sha256;
    if (!verified) throw new Error(`${entry.path} does not match the manifest`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data, { mode: entry.kind === 'signing-key' ? 0o600 : 0o644 });
    files.push({ path: entry.path, kind: entry.kind, size: data.length, sha256: entry.sha256, verified });
  }

  return {
    deposit: depositId,
    shares_used: used.map((u) => ({ id: u.trustee.id, name: u.trustee.name })),
    key_id: keyId,
    files,
    out_dir: root,
  };
}

/** Sign a firmware update that points the device at a new cloud. */
export function buildFirmware({ rescuedDir, cloudUrl }) {
  const signingKey = readFileSync(join(rescuedDir, 'firmware', 'firmware-signing-key.pem'), 'utf8');
  const shipped = JSON.parse(readFileSync(join(rescuedDir, 'firmware', 'kestrel-one-2.3.1.json'), 'utf8'));
  const manifest = {
    ...shipped.manifest,
    version: '2.3.2-community',
    channel: 'community',
    cloud_url: cloudUrl,
    released: new Date().toISOString().slice(0, 10),
    notes: 'Points the thermostat at an owner-run server. Built from the Lifeboat release.',
  };
  return { manifest, signature: signObject(manifest, signingKey) };
}

/** What anyone could try without the escrow: firmware signed by some other key. */
export function buildUnsignedFirmware({ cloudUrl }) {
  const manifest = { product: 'kestrel-one', version: '2.3.2-community', channel: 'community', cloud_url: cloudUrl };
  return { manifest, signature: signObject(manifest, newSigningKey().privatePem) };
}

export const flash = (deviceUrl, firmware) => call(`${deviceUrl}/firmware`, { method: 'POST', body: firmware, timeout: 3000 });

// ---------------------------------------------------------------------------
// CLI

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const rescuedDir = join(root, 'data', 'rescued');
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'recover') {
      const depositId = arg || JSON.parse(readFileSync(join(root, 'data', 'vendor', 'deposit.json'), 'utf8')).id;
      const r = await recover({ escrowUrl: url(PORTS.escrow), depositId, outDir: rescuedDir });
      console.log(`Recovered with shares from: ${r.shares_used.map((s) => s.name).join(', ')}`);
      for (const f of r.files) console.log(`  ✓ ${f.path}  (${f.size} B, sha256 ${f.sha256.slice(0, 12)}…)`);
      console.log(`\nWritten to ${r.out_dir}`);
      console.log(readdirSync(rescuedDir).join('  '));
    } else if (cmd === 'flash') {
      const r = await flash(url(PORTS.device), buildFirmware({ rescuedDir, cloudUrl: arg || url(PORTS.selfHosted) }));
      console.log(`Device accepted firmware ${r.version}`);
    } else {
      console.log('usage: node owner/rescue.js recover [depositId] | flash [cloudUrl]');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
  }
}

// What a vendor runs once, at product launch (and again on each release):
// pack the rescue bundle, encrypt it, split the key among trustees, and file
// the deposit with its release plan at the escrow.
//
// For the demo it also plays "the factory": it creates the firmware signing
// key and burns its public half into the thermostat.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT, THRESHOLD, TIMING } from '../lib/config.js';
import { encrypt, fingerprint, newSigningKey, randomKey, sha256, signObject } from '../lib/crypto.js';
import { call } from '../lib/http.js';
import { encodeShare, split } from '../lib/shamir.js';

const here = dirname(fileURLToPath(import.meta.url));

const RESCUE_GUIDE = `# Kestrel One rescue kit

Kestrel Labs is gone, but your thermostat doesn't have to be.

This bundle was deposited with Lifeboat while Kestrel was operating and
released to owners when its servers went silent. It contains:

- server/kestrel-cloud.mjs: the exact cloud backend the thermostat talked to.
  Run it on any machine with Node.js 20+:  PORT=8080 node kestrel-cloud.mjs
- firmware/firmware-signing-key.pem: the key Kestrel used to sign firmware.
  The thermostat only installs firmware signed with it.
- firmware/kestrel-one-2.3.1.json: the firmware manifest the devices shipped with.
- docs/API.md: the device <-> cloud protocol.

To move a thermostat to your own server, sign a new firmware manifest whose
cloud_url points at your server, and install it on the device.
`;

const API_DOC = `# Kestrel Cloud API (v1)

POST /api/v1/devices/:serial/sync      device -> cloud, every second
  body:  { temperature, setpoint, firmware }
  reply: { setpoint, schedule, operator, server_time }

POST /api/v1/devices/:serial/setpoint  app -> cloud
  body:  { setpoint }   (5 to 30 °C, 0.5 steps)

GET  /api/v1/devices                    list known devices
GET  /health
`;

const LICENSE = `Kestrel Labs release licence

Effective on the date this bundle is released by Lifeboat, Kestrel Labs grants
every owner of a Kestrel One device, and anyone acting for them, a perpetual,
irrevocable, royalty-free licence to use, modify and redistribute the software
and to use the enclosed keys to maintain Kestrel devices. (MIT terms apply to
the source code.)
`;

export async function createDeposit({ dataDir, escrowUrl, cloudUrl, trustees }) {
  mkdirSync(join(dataDir, 'vendor'), { recursive: true });
  mkdirSync(join(dataDir, 'device'), { recursive: true });

  // 1. Keys. The identity key signs heartbeats and the deposit; it never
  //    leaves the vendor. The firmware key is what owners will need.
  const identity = newSigningKey();
  const firmwareKey = newSigningKey();
  writeFileSync(join(dataDir, 'vendor', 'identity.pem'), identity.privatePem, { mode: 0o600 });

  // 2. The factory image: firmware 2.3.1, pointing at Kestrel's cloud.
  const manifest0 = { product: 'kestrel-one', version: '2.3.1', channel: 'vendor', cloud_url: cloudUrl, released: '2026-03-02' };
  const firmware = { manifest: manifest0, signature: signObject(manifest0, firmwareKey.privatePem) };
  writeFileSync(join(dataDir, 'device', 'factory.json'), JSON.stringify({ trusted_firmware_key: firmwareKey.publicPem, firmware }, null, 2));

  // 3. The rescue bundle.
  const files = {
    'RESCUE.md': { kind: 'guide', data: RESCUE_GUIDE },
    'LICENSE-ON-RELEASE.txt': { kind: 'licence', data: LICENSE },
    'server/kestrel-cloud.mjs': { kind: 'server-code', data: readFileSync(join(here, 'cloud.js'), 'utf8') },
    'firmware/firmware-signing-key.pem': { kind: 'signing-key', data: firmwareKey.privatePem },
    'firmware/kestrel-one-2.3.1.json': { kind: 'firmware', data: JSON.stringify(firmware, null, 2) },
    'docs/API.md': { kind: 'docs', data: API_DOC },
  };
  const packed = Buffer.from(JSON.stringify({
    format: 'lifeboat-bundle/0.1',
    files: Object.fromEntries(Object.entries(files).map(([p, f]) => [p, Buffer.from(f.data).toString('base64')])),
  }));

  // 4. Encrypt, then split the key. The key itself is never stored anywhere.
  const key = randomKey();
  const ciphertext = encrypt(packed, key);
  const shares = split(key, trustees.length, THRESHOLD).map(encodeShare);
  key.fill(0);

  // 5. Fetch each trustee's public identity, so their shares can be attributed.
  const identities = await Promise.all(trustees.map((t) => call(`${t.url}/identity`)));

  const manifest = {
    lifeboat: '0.1',
    product: { vendor: PRODUCT.vendor, name: PRODUCT.name, kind: PRODUCT.kind, models: ['K1'] },
    vendor: { name: PRODUCT.vendor, public_key: identity.publicPem, fingerprint: fingerprint(identity.publicPem) },
    contents: Object.entries(files).map(([path, f]) => ({ path, kind: f.kind, size: Buffer.byteLength(f.data), sha256: sha256(f.data) })),
    bundle: { cipher: 'AES-256-GCM', size: ciphertext.length, sha256: sha256(ciphertext) },
    release_plan: {
      heartbeat_every_seconds: TIMING.heartbeatEveryMs / 1000,
      missed_after_seconds: TIMING.missedAfterSec,
      end_of_life_notice: true,
      countdown_seconds: TIMING.countdownSec,
      release_to: 'public',
      licence: 'LIFEBOAT-RELEASE-1.0 (see LICENSE-ON-RELEASE.txt)',
    },
    custody: {
      scheme: 'shamir-gf256',
      threshold: THRESHOLD,
      trustees: identities.map((t, i) => ({
        id: t.id, name: t.name, kind: t.kind, public_key: t.public_key, share_x: i + 1, share_sha256: sha256(shares[i]),
      })),
    },
    deposited_at: new Date().toISOString(),
  };

  const { id } = await call(`${escrowUrl}/v1/deposits`, {
    method: 'POST',
    body: { manifest, ciphertext_b64: ciphertext.toString('base64'), signature: signObject(manifest, identity.privatePem) },
    timeout: 5000,
  });

  // 6. Hand each trustee its share. After this the vendor forgets them.
  await Promise.all(trustees.map((t, i) => call(`${t.url}/v1/custody`, { method: 'POST', body: { deposit: id, share: shares[i] } })));
  shares.fill(null);

  writeFileSync(join(dataDir, 'vendor', 'deposit.json'), JSON.stringify({ id, deposited_at: manifest.deposited_at }, null, 2));
  return { id, manifest };
}

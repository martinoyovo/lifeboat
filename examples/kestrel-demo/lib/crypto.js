// Small, boring crypto helpers built only on node:crypto.
//   - Ed25519 for signatures (vendor heartbeats, deposits, firmware, trustee notes)
//   - AES-256-GCM for the bundle
//   - SHA-256 for commitments and the transparency log

import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify,
} from 'node:crypto';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Deterministic JSON: object keys sorted, so signatures are stable. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function newSigningKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** Short, human-friendly fingerprint of a public key. */
export function fingerprint(publicPem) {
  const der = createPublicKey(publicPem).export({ type: 'spki', format: 'der' });
  return sha256(der).slice(0, 16).replace(/(.{4})(?!$)/g, '$1:');
}

export function signObject(obj, privatePem) {
  return edSign(null, Buffer.from(canonical(obj)), createPrivateKey(privatePem)).toString('base64');
}

export function verifyObject(obj, signatureB64, publicPem) {
  try {
    return edVerify(null, Buffer.from(canonical(obj)), createPublicKey(publicPem), Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

/** AES-256-GCM. Output layout: 12-byte IV | 16-byte tag | ciphertext. */
export function encrypt(plaintext, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decrypt(blob, key) {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
}

export const randomKey = () => randomBytes(32);

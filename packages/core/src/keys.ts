// Identities.
//
// Every party (vendor, trustee, escrow operator) has two key pairs:
//   - Ed25519 to sign things (deposits, heartbeats, custody receipts, shares)
//   - X25519 to receive things sealed to it (key shares in transit and at rest)
// Public keys travel as base64 of the raw 32-byte key.

import {
  createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync,
  createCipheriv, createDecipheriv, randomBytes, sign as edSign, verify as edVerify, KeyObject,
} from 'node:crypto';
import { b64, canonical, shortFingerprint, unb64 } from './encoding.js';

export interface PublicIdentity {
  /** Ed25519 public key, raw, base64. */
  sign_key: string;
  /** X25519 public key, raw, base64. */
  enc_key: string;
}

export interface Identity extends PublicIdentity {
  /** PKCS#8 PEM. Keep secret. */
  sign_private: string;
  enc_private: string;
}

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

function rawPublic(key: KeyObject): string {
  const der = key.export({ type: 'spki', format: 'der' });
  return b64(der.subarray(der.length - 32));
}

function publicFromRaw(raw: string, prefix: Buffer): KeyObject {
  const bytes = unb64(raw);
  if (bytes.length !== 32) throw new Error('public key must be 32 bytes');
  return createPublicKey({ key: Buffer.concat([prefix, bytes]), format: 'der', type: 'spki' });
}

export function generateIdentity(): Identity {
  const s = generateKeyPairSync('ed25519');
  const e = generateKeyPairSync('x25519');
  return {
    sign_key: rawPublic(s.publicKey),
    enc_key: rawPublic(e.publicKey),
    sign_private: s.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    enc_private: e.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export const publicIdentity = (id: Identity): PublicIdentity => ({ sign_key: id.sign_key, enc_key: id.enc_key });

/** Human-checkable fingerprint of a signing key, e.g. "76f9:fd59:1ea3:cc84". */
export const fingerprint = (signKey: string): string => shortFingerprint(unb64(signKey));

// ── Signatures ─────────────────────────────────────────────────────────────

export function signObject(obj: unknown, id: Pick<Identity, 'sign_private'>): string {
  return b64(edSign(null, Buffer.from(canonical(obj)), createPrivateKey(id.sign_private)));
}

export function verifyObject(obj: unknown, signature: string, signKey: string): boolean {
  try {
    return edVerify(null, Buffer.from(canonical(obj)), publicFromRaw(signKey, SPKI_ED25519), unb64(signature));
  } catch {
    return false;
  }
}

// ── Sealed boxes (X25519 + HKDF-SHA256 + AES-256-GCM) ─────────────────────

export interface Sealed {
  v: 1;
  /** Ephemeral X25519 public key, base64. */
  epk: string;
  iv: string;
  ct: string;
}

const SEAL_INFO = Buffer.from('lifeboat/seal/v1');

function sealKey(shared: Buffer, epk: string, recipient: string): Buffer {
  const salt = Buffer.concat([unb64(epk), unb64(recipient)]);
  return Buffer.from(hkdfSync('sha256', shared, salt, SEAL_INFO, 32));
}

/** Encrypt `plaintext` so that only the holder of `recipientEncKey` can read it. */
export function seal(plaintext: Uint8Array, recipientEncKey: string, aad = ''): Sealed {
  const eph = generateKeyPairSync('x25519');
  const epk = rawPublic(eph.publicKey);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: publicFromRaw(recipientEncKey, SPKI_X25519) });
  const key = sealKey(shared, epk, recipientEncKey);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final(), c.getAuthTag()]);
  key.fill(0);
  return { v: 1, epk, iv: b64(iv), ct: b64(ct) };
}

export function open(sealed: Sealed, id: Pick<Identity, 'enc_private' | 'enc_key'>, aad = ''): Buffer {
  if (sealed.v !== 1) throw new Error('unsupported sealed box version');
  const shared = diffieHellman({ privateKey: createPrivateKey(id.enc_private), publicKey: publicFromRaw(sealed.epk, SPKI_X25519) });
  const key = sealKey(shared, sealed.epk, id.enc_key);
  const raw = unb64(sealed.ct);
  const d = createDecipheriv('aes-256-gcm', key, unb64(sealed.iv));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(raw.subarray(raw.length - 16));
  try {
    return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]);
  } finally {
    key.fill(0);
  }
}

/** A fresh 256-bit bundle key. */
export const randomKey = (): Buffer => randomBytes(32);

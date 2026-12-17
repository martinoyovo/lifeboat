// Shamir's Secret Sharing over GF(2^8).
//
// The secret is split byte by byte. For each byte we pick a random polynomial
// of degree (threshold - 1) whose constant term is that byte, and evaluate it
// at x = 1..n. Any `threshold` shares recover the polynomial at x = 0 by
// Lagrange interpolation; fewer reveal nothing about the secret.
//
// Field: GF(256) with the AES reduction polynomial x^8 + x^4 + x^3 + x + 1.

import { randomBytes } from "node:crypto";

export interface Share { x: number; y: Buffer }

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

(function buildTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    // multiply by the generator 3: x*3 = x*2 xor x
    let x2 = x << 1;
    if (x2 & 0x100) x2 ^= 0x11b;
    x = x2 ^ x;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function mul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function div(a: number, b: number): number {
  if (b === 0) throw new Error('division by zero in GF(256)');
  if (a === 0) return 0;
  return EXP[(LOG[a] + 255 - LOG[b]) % 255];
}

/**
 * Split `secret` (Buffer) into `n` shares, any `k` of which recover it.

 */
export function split(secret: Buffer, n: number, k: number): Share[] {
  if (!Buffer.isBuffer(secret) || secret.length === 0) throw new Error('secret must be a non-empty Buffer');
  if (!(k >= 2 && n >= k && n <= 255)) throw new Error(`invalid parameters: ${k} of ${n}`);

  const shares: Share[] = Array.from({ length: n }, (_, i) => ({ x: i + 1, y: Buffer.alloc(secret.length) }));
  for (let b = 0; b < secret.length; b++) {
    const coeffs = randomBytes(k);
    coeffs[0] = secret[b];
    for (const share of shares) {
      // Horner's method
      let acc = 0;
      for (let c = k - 1; c >= 0; c--) acc = mul(acc, share.x) ^ coeffs[c];
      share.y[b] = acc;
    }
  }
  return shares;
}

/** Recover the secret from shares [{ x, y: Buffer }]. Needs at least the threshold. */
export function combine(shares: Share[]): Buffer {
  if (shares.length < 2) throw new Error('need at least 2 shares');
  const xs = shares.map((s) => s.x);
  if (new Set(xs).size !== xs.length) throw new Error('duplicate share indexes');
  const len = shares[0].y.length;
  if (shares.some((s) => s.y.length !== len)) throw new Error('shares have different lengths');

  const out = Buffer.alloc(len);
  for (let b = 0; b < len; b++) {
    let acc = 0;
    for (let i = 0; i < shares.length; i++) {
      // Lagrange basis polynomial l_i evaluated at 0
      let num = 1;
      let den = 1;
      for (let j = 0; j < shares.length; j++) {
        if (i === j) continue;
        num = mul(num, xs[j]);
        den = mul(den, xs[i] ^ xs[j]);
      }
      acc ^= mul(shares[i].y[b], div(num, den));
    }
    out[b] = acc;
  }
  return out;
}

/** Shares travel as text: "<x>-<hex>". */
export const encodeShare = (s: Share): string => `${s.x}-${s.y.toString('hex')}`;
export function decodeShare(str: string): Share {
  const m = /^(\d{1,3})-([0-9a-f]+)$/.exec(str);
  if (!m) throw new Error('malformed share');
  return { x: Number(m[1]), y: Buffer.from(m[2], 'hex') };
}

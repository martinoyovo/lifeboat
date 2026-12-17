import { createHash } from 'node:crypto';

/** Deterministic JSON: keys sorted, undefined dropped. Everything Lifeboat signs goes through this. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('cannot encode non-finite number');
  return JSON.stringify(value);
}

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

export const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString('base64');
export const unb64 = (s: string): Buffer => Buffer.from(s, 'base64');

/** "a1b2:c3d4:e5f6:0718" style short fingerprint of some bytes. */
export function shortFingerprint(bytes: Uint8Array): string {
  return sha256(bytes).slice(0, 16).replace(/(.{4})(?!$)/g, '$1:');
}

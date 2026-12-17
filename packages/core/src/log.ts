// The transparency log: append-only, every entry commits to the one before it.
// Anyone holding a copy can tell if history was rewritten.

import { canonical, sha256 } from './encoding.js';
import { signObject, verifyObject } from './keys.js';

export type LogType =
  | 'DEPOSITED' | 'CUSTODY_CONFIRMED' | 'PROTECTED'
  | 'COUNTDOWN_STARTED' | 'COUNTDOWN_CANCELLED' | 'RELEASE_AUTHORISED'
  | 'SHARE_PUBLISHED' | 'THRESHOLD_MET' | 'SUPERSEDED' | 'TRUSTEE_REGISTERED';

export interface LogEntry {
  seq: number;
  at: string;
  type: LogType;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}

export const GENESIS = '0'.repeat(64);

export const entryHash = (prev: string, e: Pick<LogEntry, 'seq' | 'at' | 'type' | 'data'>): string =>
  sha256(prev + canonical({ seq: e.seq, at: e.at, type: e.type, data: e.data }));

/** Check a contiguous run of entries. Pass the hash before the first one if it isn't seq 0. */
export function verifyChain(entries: LogEntry[], prev = entries[0]?.seq === 0 ? GENESIS : entries[0]?.prev): boolean {
  let expectSeq = entries[0]?.seq ?? 0;
  for (const e of entries) {
    if (e.seq !== expectSeq || e.prev !== prev || entryHash(prev!, e) !== e.hash) return false;
    prev = e.hash;
    expectSeq++;
  }
  return true;
}

/** A signed statement of the log's size and newest hash, so mirrors can detect forks. */
export interface SignedHead {
  size: number;
  head: string;
  at: string;
  signature: string;
}

export function signHead(size: number, head: string, id: { sign_private: string }): SignedHead {
  const body = { size, head, at: new Date().toISOString() };
  return { ...body, signature: signObject(body, id) };
}

export function verifyHead(h: SignedHead, signKey: string): boolean {
  return verifyObject({ size: h.size, head: h.head, at: h.at }, h.signature, signKey);
}

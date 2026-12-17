// Bundles.
//
// A bundle is two layers, both streamed so multi-gigabyte firmware images and
// model weights never have to fit in memory:
//
//   1. Archive (LBA1): a JSON table of contents, then the files back to back.
//   2. Encryption (LBE1): the archive cut into chunks, each sealed with
//      AES-256-GCM. The nonce carries the chunk counter and a "last chunk"
//      flag, so chunks can't be reordered, dropped or the file truncated.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, writeSync,
} from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';

const CHUNK = 1024 * 1024;
const IO = 1024 * 1024;

export interface BundleFile {
  path: string;
  size: number;
  sha256: string;
  kind: string;
}

export interface IncludeRule {
  /** File or directory, relative to the project root. */
  path: string;
  /** What it is for owners: server-code, firmware, signing-key, model-weights, docs, ... */
  kind: string;
}

// ── helpers ────────────────────────────────────────────────────────────────

function readFully(fd: number, buf: Buffer, length = buf.length): number {
  let got = 0;
  while (got < length) {
    const n = readSync(fd, buf, got, length - got, null);
    if (n === 0) break;
    got += n;
  }
  return got;
}

function writeFully(fd: number, buf: Uint8Array): void {
  let off = 0;
  while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
}

export function hashFile(path: string): { sha256: string; size: number } {
  const fd = openSync(path, 'r');
  const h = createHash('sha256');
  const buf = Buffer.allocUnsafe(IO);
  let size = 0;
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, IO, null);
      if (!n) break;
      h.update(buf.subarray(0, n));
      size += n;
    }
  } finally {
    closeSync(fd);
  }
  return { sha256: h.digest('hex'), size };
}

/** Resolve include rules into a sorted, de-duplicated file list. Symlinks are refused. */
export function collectFiles(root: string, rules: IncludeRule[]): { abs: string; path: string; kind: string }[] {
  const out = new Map<string, { abs: string; path: string; kind: string }>();
  const base = resolve(root);
  const walk = (abs: string, kind: string) => {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) throw new Error(`refusing to include symlink: ${relative(base, abs)}`);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) walk(join(abs, name), kind);
    } else if (st.isFile()) {
      const rel = relative(base, abs).split(sep).join('/');
      if (rel.startsWith('..')) throw new Error(`${abs} is outside the project`);
      out.set(rel, { abs, path: rel, kind });
    }
  };
  for (const rule of rules) {
    const abs = resolve(base, rule.path);
    if (!existsSync(abs)) throw new Error(`include path not found: ${rule.path}`);
    walk(abs, rule.kind);
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// ── Archive ────────────────────────────────────────────────────────────────

const ARCHIVE_MAGIC = Buffer.from('LBA1');

export function packArchive(root: string, rules: IncludeRule[], outPath: string): BundleFile[] {
  const files = collectFiles(root, rules).map((f) => ({ ...f, ...hashFile(f.abs) }));
  const toc: BundleFile[] = files.map(({ path, size, sha256, kind }) => ({ path, size, sha256, kind }));
  const header = Buffer.from(JSON.stringify({ files: toc }));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length);

  const out = openSync(outPath, 'w', 0o600);
  const buf = Buffer.allocUnsafe(IO);
  try {
    writeFully(out, Buffer.concat([ARCHIVE_MAGIC, len, header]));
    for (const f of files) {
      const fd = openSync(f.abs, 'r');
      try {
        let left = f.size;
        while (left > 0) {
          const n = readSync(fd, buf, 0, Math.min(IO, left), null);
          if (!n) throw new Error(`${f.path} changed while packing`);
          writeFully(out, buf.subarray(0, n));
          left -= n;
        }
      } finally {
        closeSync(fd);
      }
    }
  } finally {
    closeSync(out);
  }
  return toc;
}

function safeTarget(root: string, path: string): string {
  if (path.includes('\\') || posix.isAbsolute(path) || path.split('/').includes('..') || path === '') {
    throw new Error(`unsafe path in bundle: ${path}`);
  }
  const target = resolve(root, ...path.split('/'));
  if (!target.startsWith(resolve(root) + sep)) throw new Error(`unsafe path in bundle: ${path}`);
  return target;
}

/** Unpack and verify every file against `expected` (the signed manifest's list). */
export function unpackArchive(archivePath: string, outDir: string, expected: BundleFile[]): BundleFile[] {
  const fd = openSync(archivePath, 'r');
  const buf = Buffer.allocUnsafe(IO);
  try {
    const head = Buffer.alloc(8);
    if (readFully(fd, head) !== 8 || !head.subarray(0, 4).equals(ARCHIVE_MAGIC)) throw new Error('not a Lifeboat archive');
    const hlen = head.readUInt32BE(4);
    const hbuf = Buffer.alloc(hlen);
    if (readFully(fd, hbuf) !== hlen) throw new Error('truncated archive header');
    const toc = JSON.parse(hbuf.toString()).files as BundleFile[];

    const want = new Map(expected.map((f) => [f.path, f]));
    if (toc.length !== expected.length || toc.some((f) => !want.has(f.path))) throw new Error('archive contents differ from the manifest');

    mkdirSync(outDir, { recursive: true });
    for (const f of toc) {
      const exp = want.get(f.path)!;
      const target = safeTarget(outDir, f.path);
      mkdirSync(dirname(target), { recursive: true });
      const out = openSync(target, 'w', exp.kind === 'signing-key' ? 0o600 : 0o644);
      const h = createHash('sha256');
      try {
        let left = exp.size;
        while (left > 0) {
          const n = readFully(fd, buf, Math.min(IO, left));
          if (!n) throw new Error(`truncated archive at ${f.path}`);
          h.update(buf.subarray(0, n));
          writeFully(out, buf.subarray(0, n));
          left -= n;
        }
      } finally {
        closeSync(out);
      }
      if (h.digest('hex') !== exp.sha256) throw new Error(`${f.path} does not match the manifest`);
    }
    if (readSync(fd, buf, 0, 1, null) !== 0) throw new Error('unexpected data after the last file');
    return expected;
  } finally {
    closeSync(fd);
  }
}

// ── Streamed encryption ────────────────────────────────────────────────────

const ENC_MAGIC = Buffer.from('LBE1');

function nonce(prefix: Buffer, counter: number, last: boolean): Buffer {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0, 0, 7);
  n.writeUInt32BE(counter, 7);
  n[11] = last ? 1 : 0;
  return n;
}

/** Encrypt a file with a 32-byte key. Returns the ciphertext's sha256 and size. */
export function encryptFile(inPath: string, outPath: string, key: Buffer, chunkSize = CHUNK): { sha256: string; size: number } {
  if (key.length !== 32) throw new Error('key must be 32 bytes');
  const prefix = randomBytes(7);
  const header = Buffer.alloc(15);
  ENC_MAGIC.copy(header, 0);
  header.writeUInt32BE(chunkSize, 4);
  prefix.copy(header, 8);

  const input = openSync(inPath, 'r');
  const out = openSync(outPath, 'w', 0o600);
  const h = createHash('sha256');
  let size = 0;
  const emit = (b: Buffer) => { h.update(b); size += b.length; writeFully(out, b); };
  try {
    emit(header);
    let cur = Buffer.allocUnsafe(chunkSize);
    let next = Buffer.allocUnsafe(chunkSize);
    let curLen = readFully(input, cur);
    for (let counter = 0; ; counter++) {
      if (counter > 0xffffffff) throw new Error('file too large');
      const nextLen = curLen === chunkSize ? readFully(input, next) : 0;
      const last = nextLen === 0;
      const c = createCipheriv('aes-256-gcm', key, nonce(prefix, counter, last));
      c.setAAD(header);
      emit(Buffer.concat([c.update(cur.subarray(0, curLen)), c.final(), c.getAuthTag()]));
      if (last) break;
      [cur, next] = [next, cur];
      curLen = nextLen;
    }
  } finally {
    closeSync(input);
    closeSync(out);
  }
  return { sha256: h.digest('hex'), size };
}

export function decryptFile(inPath: string, outPath: string, key: Buffer): void {
  const input = openSync(inPath, 'r');
  const out = openSync(outPath, 'w', 0o600);
  try {
    const total = fstatSync(input).size;
    const header = Buffer.alloc(15);
    if (readFully(input, header) !== 15 || !header.subarray(0, 4).equals(ENC_MAGIC)) throw new Error('not a Lifeboat encrypted bundle');
    const chunkSize = header.readUInt32BE(4);
    if (chunkSize < 1024 || chunkSize > 64 * 1024 * 1024) throw new Error('invalid chunk size');
    const prefix = header.subarray(8, 15);
    const block = Buffer.allocUnsafe(chunkSize + 16);
    let pos = 15;
    for (let counter = 0; ; counter++) {
      const n = readFully(input, block);
      if (n < 16) throw new Error('truncated bundle');
      pos += n;
      const last = pos === total;
      const d = createDecipheriv('aes-256-gcm', key, nonce(prefix, counter, last));
      d.setAAD(header);
      d.setAuthTag(block.subarray(n - 16, n));
      writeFully(out, Buffer.concat([d.update(block.subarray(0, n - 16)), d.final()]));
      if (last) break;
      if (n !== chunkSize + 16) throw new Error('corrupt bundle');
    }
  } catch (err) {
    throw new Error(`bundle failed to decrypt: ${(err as Error).message}`);
  } finally {
    closeSync(input);
    closeSync(out);
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, truncateSync, openSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  combine, decodeShare, encodeShare, split,
  generateIdentity, seal, open, signObject, verifyObject,
  packArchive, unpackArchive, encryptFile, decryptFile,
  entryHash, verifyChain, GENESIS, validateManifest, parseDuration,
} from '../dist/index.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'lifeboat-core-'));
const subsets = (arr, k) => (k === 0 ? [[]] : arr.flatMap((x, i) => subsets(arr.slice(i + 1), k - 1).map((s) => [x, ...s])));

test('shamir: every 3-of-5 subset recovers, no pair does', () => {
  const key = randomBytes(32);
  const shares = split(key, 5, 3).map(encodeShare).map(decodeShare);
  for (const s of subsets(shares, 3)) assert.deepEqual(combine(s), key);
  for (const s of subsets(shares, 2)) assert.notDeepEqual(combine(s), key);
});

test('signatures cover canonical JSON regardless of key order', () => {
  const id = generateIdentity();
  const sig = signObject({ b: 1, a: [1, { y: 2, x: 1 }] }, id);
  assert.ok(verifyObject({ a: [1, { x: 1, y: 2 }], b: 1 }, sig, id.sign_key));
  assert.ok(!verifyObject({ a: [1, { x: 1, y: 3 }], b: 1 }, sig, id.sign_key));
  assert.ok(!verifyObject({ b: 1 }, sig, generateIdentity().sign_key));
});

test('sealed boxes open only for the recipient and the right context', () => {
  const alice = generateIdentity();
  const box = seal(Buffer.from('3-abcdef'), alice.enc_key, 'ctx');
  assert.equal(open(box, alice, 'ctx').toString(), '3-abcdef');
  assert.throws(() => open(box, generateIdentity(), 'ctx'));
  assert.throws(() => open(box, alice, 'other'));
});

function project() {
  const dir = tmp();
  mkdirSync(join(dir, 'server/lib'), { recursive: true });
  writeFileSync(join(dir, 'server/main.js'), 'console.log("hi")');
  writeFileSync(join(dir, 'server/lib/util.js'), 'export {}');
  writeFileSync(join(dir, 'firmware.bin'), randomBytes(3 * 1024 * 1024 + 17));
  writeFileSync(join(dir, 'signing.pem'), 'secret');
  return dir;
}

test('archive + streamed encryption round-trip, across chunk boundaries', () => {
  const dir = project();
  const work = tmp();
  const rules = [{ path: 'server', kind: 'server-code' }, { path: 'firmware.bin', kind: 'firmware' }, { path: 'signing.pem', kind: 'signing-key' }];
  const toc = packArchive(dir, rules, join(work, 'a.lba'));
  assert.deepEqual(toc.map((f) => f.path), ['firmware.bin', 'server/lib/util.js', 'server/main.js', 'signing.pem']);

  const key = randomBytes(32);
  for (const chunk of [1024, 1024 * 1024]) {
    const enc = encryptFile(join(work, 'a.lba'), join(work, 'a.lbe'), key, chunk);
    assert.equal(enc.size, statSync(join(work, 'a.lbe')).size);
    decryptFile(join(work, 'a.lbe'), join(work, 'b.lba'), key);
    assert.deepEqual(readFileSync(join(work, 'b.lba')), readFileSync(join(work, 'a.lba')));
  }
  const out = join(work, 'out');
  unpackArchive(join(work, 'b.lba'), out, toc);
  assert.deepEqual(readFileSync(join(out, 'firmware.bin')), readFileSync(join(dir, 'firmware.bin')));
  assert.equal(readFileSync(join(out, 'signing.pem'), 'utf8'), 'secret');
});

test('encryption detects truncation, tampering and wrong keys', () => {
  const work = tmp();
  writeFileSync(join(work, 'p'), randomBytes(5000));
  const key = randomBytes(32);
  encryptFile(join(work, 'p'), join(work, 'c'), key, 1024);
  assert.throws(() => decryptFile(join(work, 'c'), join(work, 'x'), randomBytes(32)));

  // Drop the final chunk exactly at a chunk boundary.
  const full = readFileSync(join(work, 'c'));
  writeFileSync(join(work, 't'), full.subarray(0, 15 + 4 * (1024 + 16)));
  assert.throws(() => decryptFile(join(work, 't'), join(work, 'x'), key), /decrypt/);

  const fd = openSync(join(work, 'c'), 'r+');
  writeSync(fd, Buffer.from([0x42]), 0, 1, 100);
  closeSync(fd);
  assert.throws(() => decryptFile(join(work, 'c'), join(work, 'x'), key));
});

test('unpack refuses files that differ from the manifest', () => {
  const dir = project();
  const work = tmp();
  const toc = packArchive(dir, [{ path: 'server', kind: 'server-code' }], join(work, 'a.lba'));
  const forged = toc.map((f) => (f.path === 'server/main.js' ? { ...f, sha256: '0'.repeat(64) } : f));
  assert.throws(() => unpackArchive(join(work, 'a.lba'), join(work, 'o'), forged), /does not match/);
  assert.throws(() => unpackArchive(join(work, 'a.lba'), join(work, 'o2'), toc.slice(1)), /differ/);
});

test('log chain detects rewritten history', () => {
  const entries = [];
  let prev = GENESIS;
  for (let i = 0; i < 4; i++) {
    const e = { seq: i, at: new Date().toISOString(), type: 'DEPOSITED', data: { i } };
    const hash = entryHash(prev, e);
    entries.push({ ...e, prev, hash });
    prev = hash;
  }
  assert.ok(verifyChain(entries));
  assert.ok(verifyChain(entries.slice(2)));
  const bad = structuredClone(entries);
  bad[1].data.i = 99;
  assert.ok(!verifyChain(bad));
});

test('manifest validation catches common mistakes', () => {
  assert.ok(validateManifest({}).length > 5);
  assert.deepEqual(parseDuration('30d'), 2592000);
  assert.equal(parseDuration('90'), 90);
});

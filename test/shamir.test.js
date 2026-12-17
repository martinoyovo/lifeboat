import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { combine, decodeShare, encodeShare, split } from '../lib/shamir.js';

const subsets = (arr, k) => k === 0 ? [[]] : arr.flatMap((x, i) => subsets(arr.slice(i + 1), k - 1).map((s) => [x, ...s]));

test('every 3-of-5 subset recovers the key', () => {
  const key = randomBytes(32);
  const shares = split(key, 5, 3);
  for (const s of subsets(shares, 3)) assert.deepEqual(combine(s), key);
  for (const s of subsets(shares, 4)) assert.deepEqual(combine(s), key);
  assert.deepEqual(combine(shares), key);
});

test('two shares do not recover the key', () => {
  const key = randomBytes(32);
  const shares = split(key, 5, 3);
  for (const s of subsets(shares, 2)) assert.notDeepEqual(combine(s), key);
});

test('shares survive text encoding', () => {
  const key = randomBytes(32);
  const shares = split(key, 5, 3).map(encodeShare).map(decodeShare);
  assert.deepEqual(combine(shares.slice(1, 4)), key);
});

test('rejects bad parameters and duplicate shares', () => {
  assert.throws(() => split(randomBytes(4), 2, 3));
  const shares = split(randomBytes(4), 3, 2);
  assert.throws(() => combine([shares[0], shares[0]]));
});

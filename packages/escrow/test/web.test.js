// The public pages are served by the escrow itself, with tight headers and no path tricks.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startEscrow } from '../dist/index.js';

const dir = mkdtempSync(join(tmpdir(), 'lifeboat-web-'));
const port = 18300 + Math.floor(Math.random() * 500);
const esc = await startEscrow({ port, dataDir: dir });
const base = `http://127.0.0.1:${port}`;
after(async () => { await esc.close(); rmSync(dir, { recursive: true, force: true }); });

// fetch() normalises "..", so send the raw path ourselves
const raw = (path) => new Promise((resolve, reject) => {
  request({ host: '127.0.0.1', port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
});

test('pages are served with a strict content security policy', async () => {
  for (const path of ['/', '/devices', '/d/0123456789abcdef', '/trustees', '/log']) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(await r.text(), /<header id="top"/);
  }
});

test('assets load, and nothing outside the web folder does', async () => {
  assert.equal((await fetch(`${base}/assets/lifeboat.css`)).status, 200);
  assert.equal((await fetch(`${base}/assets/fonts/Geist.woff2`)).headers.get('content-type'), 'font/woff2');
  assert.equal(await raw('/assets/../../package.json'), 404);
  assert.equal(await raw('/assets/%2e%2e/%2e%2e/package.json'), 404);
  assert.equal((await fetch(`${base}/d/not-a-deposit`)).status, 404);
});

test('the API still answers next to the pages', async () => {
  assert.deepEqual(await (await fetch(`${base}/v1/deposits`)).json(), []);
  assert.equal((await fetch(`${base}/v1/deposits/0123456789abcdef/feed.atom`)).status, 404);
});

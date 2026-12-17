// A tiny HTTP toolkit so the demo has zero dependencies.

import { createServer } from 'node:http';

/**
 * routes: { 'GET /path/:id': async (ctx) => body }
 * Handlers return a JSON-serialisable value, or throw httpError(status, msg).
 */
export function serve(port, routes, { name = 'service', fallback } = {}) {
  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, path] = key.split(' ');
    const names = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    return { method, pattern, names, handler };
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      for (const r of table) {
        if (r.method !== req.method) continue;
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
        const body = ['POST', 'PUT'].includes(req.method) ? await readJson(req) : undefined;
        const result = await r.handler({ params, body, query: url.searchParams, req, res });
        if (res.writableEnded) return;
        return sendJson(res, 200, result ?? { ok: true });
      }
      if (fallback && (await fallback(req, res, url))) return;
      sendJson(res, 404, { error: `not found: ${req.method} ${url.pathname}` });
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error(`[${name}]`, err);
      if (!res.writableEnded) sendJson(res, status, { error: err.message });
    }
  });
  server.keepAliveTimeout = 1000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024 * 1024) { reject(httpError(413, 'body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch { reject(httpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(body);
}

/** fetch + JSON with a hard timeout. Throws on network errors and non-2xx. */
export async function call(url, { method = 'GET', body, timeout = 1500 } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(res.status, data.error || `HTTP ${res.status}`);
  return data;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

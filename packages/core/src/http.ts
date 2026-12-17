// Minimal HTTP server and client, so no package needs a framework.

import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const httpError = (status: number, message: string) => new HttpError(status, message);

export interface Ctx {
  params: Record<string, string>;
  body: any;
  query: URLSearchParams;
  req: IncomingMessage;
  res: ServerResponse;
}
export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

const MAX_JSON = 8 * 1024 * 1024;

export function readJson(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_JSON) { reject(httpError(413, 'body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(httpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

export interface ServeOptions {
  host?: string;
  name?: string;
  /** Called for anything no route matched; return true if handled. */
  fallback?: (req: IncomingMessage, res: ServerResponse, url: URL) => boolean | Promise<boolean>;
}

export function serve(port: number, routes: Record<string, Handler>, opts: ServeOptions = {}): Promise<Server> {
  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, path] = key.split(' ');
    const names: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    return { method, pattern, names, handler };
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      for (const r of table) {
        if (r.method !== req.method) continue;
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
        const isJson = (req.headers['content-type'] ?? '').startsWith('application/json');
        const body = isJson && ['POST', 'PUT', 'PATCH'].includes(req.method!) ? await readJson(req) : undefined;
        const result = await r.handler({ params, body, query: url.searchParams, req, res });
        if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
        return;
      }
      if (opts.fallback && (await opts.fallback(req, res, url))) return;
      sendJson(res, 404, { error: `not found: ${req.method} ${url.pathname}` });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) console.error(`[${opts.name ?? 'http'}]`, err);
      if (!res.headersSent) sendJson(res, status, { error: (err as Error).message });
      else res.destroy();
    }
  });
  server.keepAliveTimeout = 5000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, opts.host ?? '127.0.0.1', () => resolve(server));
  });
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  timeout?: number;
  headers?: Record<string, string>;
}

/** fetch + JSON with a timeout. Throws HttpError on non-2xx. */
export async function call<T = any>(url: string, { method = 'GET', body, timeout = 10_000, headers = {} }: CallOptions = {}): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(res.status, data.error || `HTTP ${res.status}`);
  return data as T;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Parse "30d", "12h", "15m", "45s" or a plain number of seconds. */
export function parseDuration(s: string | number): number {
  if (typeof s === 'number') return s;
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|d|w)?$/.exec(s.trim());
  if (!m) throw new Error(`invalid duration: ${s}`);
  const mult = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[(m[2] ?? 's') as 's'];
  return Math.round(Number(m[1]) * mult);
}

export function formatDuration(sec: number): string {
  if (sec % 604800 === 0) return `${sec / 604800}w`;
  if (sec % 86400 === 0) return `${sec / 86400}d`;
  if (sec % 3600 === 0) return `${sec / 3600}h`;
  if (sec % 60 === 0) return `${sec / 60}m`;
  return `${sec}s`;
}

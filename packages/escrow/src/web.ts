// The public pages: a few static files that read the same JSON API everyone else uses.
// No build step and nothing loaded from other sites, so the pages work offline and leak nothing.

import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Escrow } from './escrow.js';

export const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const PAGES: [RegExp, string][] = [
  [/^\/$/, 'index.html'],
  [/^\/devices\/?$/, 'devices.html'],
  [/^\/d\/[0-9a-f]{16}\/?$/, 'device.html'],
  [/^\/trustees\/?$/, 'trustees.html'],
  [/^\/trustees\/join\/?$/, 'join.html'],
  [/^\/protect\/?$/, 'protect.html'],
  [/^\/log\/?$/, 'log.html'],
];

const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function webFallback(root = WEB_ROOT) {
  return (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    let file = PAGES.find(([re]) => re.test(url.pathname))?.[1];
    if (!file && url.pathname.startsWith('/assets/')) {
      const rel = normalize(decodeURIComponent(url.pathname)).slice(1);
      if (rel.split(sep).includes('..')) return false;
      file = rel;
    }
    if (!file) return false;
    const path = join(root, file);
    if (!path.startsWith(root) || !existsSync(path) || !statSync(path).isFile()) return false;
    const type = TYPES[extname(path)];
    if (!type) return false;
    res.writeHead(200, {
      'content-type': type,
      'content-length': statSync(path).size,
      'cache-control': file.startsWith('assets/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY,
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).pipe(res);
    return true;
  };
}

const x = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

const SAY: Record<string, string> = {
  DEPOSITED: 'Deposited with Lifeboat',
  CUSTODY_CONFIRMED: 'A trustee confirmed it holds its piece',
  PROTECTED: 'Protected, every trustee holds its piece',
  COUNTDOWN_STARTED: 'The public countdown started',
  COUNTDOWN_CANCELLED: 'The countdown stopped, the maker checked in again',
  RELEASE_AUTHORISED: 'The countdown ended, trustees may publish their pieces',
  SHARE_PUBLISHED: 'A trustee published its piece of the key',
  THRESHOLD_MET: 'Enough pieces are public, anyone can rebuild the key',
  SUPERSEDED: 'Replaced by a newer deposit',
};

/** An Atom feed of one deposit's log entries, so owners can follow it in any feed reader */
export function depositFeed(e: Escrow, id: string, res: ServerResponse, origin: string) {
  const d = e.view(id);
  const name = `${d.manifest.product.name} by ${d.manifest.product.vendor}`;
  const entries = e.log(0, 5000).entries.filter((l) => l.data.deposit === id || l.data.by === id).reverse();
  const page = `${origin}/d/${id}`;
  const body = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${x(name)}, Lifeboat</title>
  <id>urn:lifeboat:${x(id)}</id>
  <link rel="alternate" href="${x(page)}"/>
  <updated>${x(entries[0]?.at ?? d.created_at)}</updated>
${entries.map((l) => `  <entry>
    <title>${x(l.type === 'COUNTDOWN_STARTED' && l.data.ends_at ? `${SAY[l.type]}, the key goes public ${String(l.data.ends_at).slice(0, 10)} unless the maker checks in` : SAY[l.type] ?? l.type)}</title>
    <id>urn:lifeboat:log:${l.seq}</id>
    <updated>${x(l.at)}</updated>
    <link rel="alternate" href="${x(page)}"/>
    <content type="text">${x(`${name}: ${SAY[l.type] ?? l.type}, log entry ${l.seq}, hash ${l.hash}`)}</content>
  </entry>`).join('\n')}
</feed>
`;
  res.writeHead(200, { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'no-cache' });
  res.end(body);
}

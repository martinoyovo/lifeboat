import type { IncomingMessage } from 'node:http';
import { serve, httpError, Handler } from '@lifeboat-org/core';
import { Escrow } from './escrow.js';
import { depositFeed, webFallback } from './web.js';

export function routes(e: Escrow): Record<string, Handler> {
  return {
    'GET /health': () => ({ ok: true, service: 'lifeboat-escrow', version: '0.1.0' }),
    'GET /v1/identity': () => ({ sign_key: e.identity.sign_key }),

    'GET /v1/trustees': () => e.trustees(),
    'POST /v1/trustees': ({ body }) => e.registerTrustee(body?.identity, body?.signature),

    'GET /v1/deposits': ({ query }) => e.list({ trustee: query.get('trustee') ?? undefined, vendor: query.get('vendor') ?? undefined }),
    'POST /v1/deposits': ({ body }) => e.createDeposit(body?.manifest, body?.signature, body?.sealed_shares),
    'GET /v1/deposits/:id': ({ params }) => e.view(params.id),
    'PUT /v1/deposits/:id/bundle': ({ params, req }) => e.receiveBundle(params.id, req),
    'GET /v1/deposits/:id/bundle': ({ params, res }) => e.sendBundle(params.id, res),
    'GET /v1/deposits/:id/sealed-shares/:trustee': ({ params }) => e.sealedShare(params.id, params.trustee),
    'POST /v1/deposits/:id/custody': ({ params, body }) => e.confirmCustody(params.id, body),
    'POST /v1/deposits/:id/heartbeat': ({ params, body }) => e.heartbeat(params.id, body?.payload, body?.signature),
    'POST /v1/deposits/:id/end-of-life': ({ params, body }) => e.endOfLife(params.id, body?.payload, body?.signature),
    'POST /v1/deposits/:id/shares': ({ params, body }) => e.publishShare(params.id, body),
    'GET /v1/deposits/:id/shares': ({ params }) => e.shares(params.id),
    'GET /v1/deposits/:id/evidence': ({ params }) => e.evidence(params.id),
    'GET /v1/deposits/:id/feed.atom': ({ params, req, res }) => depositFeed(e, params.id, res, origin(req)),

    'GET /v1/log': ({ query }) => {
      const since = Number(query.get('since') ?? 0);
      const limit = Number(query.get('limit') ?? 1000);
      if (!Number.isInteger(since) || since < 0 || !Number.isInteger(limit) || limit < 1) throw httpError(400, 'bad since/limit');
      return e.log(since, limit);
    },
  };
}

/** Where this escrow is reachable, as the browser sees it */
function origin(req: IncomingMessage): string {
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() || 'http';
  return `${proto === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
}

export async function startEscrow(opts: { port: number; dataDir: string; host?: string; tickMs?: number; web?: boolean }) {
  const escrow = new Escrow(opts.dataDir);
  const server = await serve(opts.port, routes(escrow), { name: 'escrow', host: opts.host, fallback: opts.web === false ? undefined : webFallback() });
  escrow.start(opts.tickMs ?? 1000);
  return {
    escrow,
    server,
    close: () => new Promise<void>((r) => { escrow.stop(); server.close(() => r()); server.closeAllConnections(); }),
  };
}

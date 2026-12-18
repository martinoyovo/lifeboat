#!/usr/bin/env -S node --no-warnings=ExperimentalWarning
// lifeboat-escrow: run a Lifeboat escrow server.
import { parseArgs } from 'node:util';
import { fingerprint } from '@lifeboat-org/core';
import { startEscrow } from './server.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: process.env.PORT ?? '7300' },
    host: { type: 'string', default: process.env.HOST ?? '127.0.0.1' },
    data: { type: 'string', default: process.env.LIFEBOAT_ESCROW_DATA ?? './escrow-data' },
    'tick-ms': { type: 'string', default: process.env.LIFEBOAT_TICK_MS ?? '1000' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log(`lifeboat-escrow [--port 7300] [--host 127.0.0.1] [--data ./escrow-data]

Runs a Lifeboat escrow: stores encrypted deposits, watches heartbeats, runs
countdowns and keeps the public transparency log. State is kept in --data.`);
  process.exit(0);
}

const { escrow, close } = await startEscrow({
  port: Number(values.port), host: values.host, dataDir: values.data!, tickMs: Number(values['tick-ms']),
});
console.log(`lifeboat-escrow listening on http://${values.host}:${values.port}`);
console.log(`  data: ${values.data}   escrow key: ${fingerprint(escrow.identity.sign_key)}`);
const stop = async () => { await close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

#!/usr/bin/env -S node --no-warnings=ExperimentalWarning
// lifeboat-trustee: hold key shares for Lifeboat deposits.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { call, fingerprint } from '@lifeboat-org/core';
import { initTrustee, loadProfile, publicProfile, TrusteeNode } from './node.js';

const HELP = `lifeboat-trustee <command> [options]

Commands
  init --id <id> --name <name> [--contact <email>]   Create this trustee's keys
  serve --escrow <url> [--mode manual|auto]           Hold shares and watch for releases
  status                                              Show the shares this node holds
  approve <deposit>                                   Approve publishing a share (manual mode)
  identity                                            Print the public identity to give vendors

Options
  --data <dir>        Where keys and state live (default ./trustee-data, or LIFEBOAT_TRUSTEE_DATA)
  --admin-port <n>    Local admin port (default 7310)
  --webhook <url>     POST a JSON event here when something needs attention
  --poll <seconds>    How often to check the escrow (default 30)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: 'string', default: process.env.LIFEBOAT_TRUSTEE_DATA ?? './trustee-data' },
    id: { type: 'string' }, name: { type: 'string' }, contact: { type: 'string' },
    escrow: { type: 'string', default: process.env.LIFEBOAT_ESCROW },
    mode: { type: 'string', default: 'manual' },
    webhook: { type: 'string', default: process.env.LIFEBOAT_WEBHOOK },
    poll: { type: 'string', default: '30' },
    'admin-port': { type: 'string', default: process.env.LIFEBOAT_ADMIN_PORT ?? '7310' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [cmd, arg] = positionals;
const data = values.data!;
const admin = `http://127.0.0.1:${values['admin-port']}`;
const token = () => readFileSync(join(data, 'admin-token'), 'utf8').trim();
const fail = (msg: string): never => { console.error(`error: ${msg}`); process.exit(1); };

try {
  switch (cmd) {
    case 'init': {
      if (!values.id || !values.name) fail('--id and --name are required');
      const p = initTrustee(data, { id: values.id!, name: values.name!, contact: values.contact });
      console.log(`Created trustee "${p.name}" (${p.id})`);
      console.log(`  fingerprint: ${fingerprint(p.sign_key)}`);
      console.log(`  keys and state: ${data}  (back this folder up; losing it loses your shares)`);
      break;
    }
    case 'identity': {
      const p = loadProfile(data);
      console.log(JSON.stringify({ ...publicProfile(p), fingerprint: fingerprint(p.sign_key) }, null, 2));
      break;
    }
    case 'serve': {
      if (!values.escrow) fail('--escrow <url> is required');
      if (values.mode !== 'manual' && values.mode !== 'auto') fail('--mode must be manual or auto');
      const node = new TrusteeNode({
        dataDir: data, escrowUrl: values.escrow!, mode: values.mode as 'manual' | 'auto',
        webhook: values.webhook, pollMs: Number(values.poll) * 1000,
      });
      await node.register();
      await node.serveAdmin(Number(values['admin-port']));
      console.log(`Trustee ${node.profile.id} (${fingerprint(node.profile.sign_key)}) serving ${values.escrow} in ${node.mode} mode`);
      const stop = () => { node.stop(); process.exit(0); };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      await node.run();
      break;
    }
    case 'status': {
      const s = await call(`${admin}/status`, { headers: { authorization: `Bearer ${token()}` } });
      console.log(`${s.name} (${s.id}) · ${s.mode} mode · ${s.escrow}`);
      if (!s.custody.length) console.log('  not holding any shares yet');
      for (const c of s.custody) {
        console.log(`  ${c.deposit}  ${c.status.padEnd(17)} ${c.product}`);
        if (c.status === 'refused' || c.status === 'awaiting_approval') for (const k of c.checks) console.log(`      ${k.ok ? '✓' : '✗'} ${k.label}`);
      }
      break;
    }
    case 'approve': {
      if (!arg) fail('usage: lifeboat-trustee approve <deposit>');
      await call(`${admin}/approve/${encodeURIComponent(arg)}`, { method: 'POST', headers: { authorization: `Bearer ${token()}` } });
      console.log(`Approved. The share for ${arg} will be published on the next check, if the evidence still holds.`);
      break;
    }
    default:
      console.log(HELP);
      if (cmd && !values.help) process.exitCode = 1;
  }
} catch (err) {
  fail((err as Error).message);
}

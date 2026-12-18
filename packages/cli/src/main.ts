#!/usr/bin/env -S node --no-warnings=ExperimentalWarning
// lifeboat: the command line for vendors and owners.

import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { call, collectFiles, fingerprint, formatDuration, GENESIS, LogEntry, verifyChain, verifyHead, sleep, parseDuration } from '@lifeboat-org/core';
import { deposit, endOfLife, heartbeat, rescue } from './ops.js';
import { CONFIG, createIdentity, findProject, loadConfig, loadIdentity, loadState, planFrom, saveState, template } from './project.js';
import { ago, bold, dim, green, inTime, kb, ok, red, state, step, yellow } from './ui.js';

const HELP = `${bold('lifeboat')}: keep your product alive after your company is gone.

${bold('Vendors')}
  lifeboat init --vendor <name> --product <name> --escrow <url>
                                 Create lifeboat.json and your vendor key
  lifeboat trustees              List trustees registered at your escrow
  lifeboat pack                  Show exactly what would go in the bundle
  lifeboat deposit               Encrypt, split the key, and file the deposit
  lifeboat heartbeat [--every 1h]
                                 Tell the escrow you're still here (once, or in a loop)
  lifeboat end-of-life --note "..." --yes
                                 Start the public countdown yourself

${bold('Everyone')}
  lifeboat status [deposit] [--escrow <url>]
  lifeboat log [--escrow <url>]  Verify and print the transparency log
  lifeboat rescue <deposit> --escrow <url> [--out <dir>]
                                 Rebuild the key, decrypt and verify a released bundle

Run inside a folder with ${CONFIG} for vendor commands. Docs: https://github.com/martinoyovo/lifeboat`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vendor: { type: 'string' }, product: { type: 'string' },
    escrow: { type: 'string', default: process.env.LIFEBOAT_ESCROW },
    out: { type: 'string' },
    every: { type: 'string' },
    note: { type: 'string' },
    yes: { type: 'boolean' },
    new: { type: 'boolean' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [cmd, arg] = positionals;
const fail = (msg: string): never => { console.error(`${red('error')} ${msg}`); process.exit(1); };

function current(root: string) {
  const s = loadState(root);
  const last = s.deposits.at(-1);
  if (!last) fail('no deposit yet; run "lifeboat deposit" first');
  return { s, last: last! };
}

function escrowFor(): string {
  if (values.escrow) return values.escrow;
  try { return loadConfig(findProject()).escrow; } catch { return fail('pass --escrow <url> (or run inside a project with lifeboat.json)'); }
}

async function main() {
  switch (cmd) {
    case 'init': {
      const root = process.cwd();
      if (existsSync(join(root, CONFIG))) fail(`${CONFIG} already exists here`);
      if (!values.vendor || !values.product || !values.escrow) fail('usage: lifeboat init --vendor <name> --product <name> --escrow <url>');
      writeFileSync(join(root, CONFIG), JSON.stringify(template({ vendor: values.vendor!, product: values.product!, escrow: values.escrow! }), null, 2) + '\n');
      const id = createIdentity(root);
      ok(`Created ${CONFIG}`);
      ok(`${id.created ? 'Created' : 'Kept'} your vendor key: ${id.path}  ${dim(`(${fingerprint(loadIdentity(root).sign_key)})`)}`);
      console.log(`
${bold('Next')}
  1. Edit ${CONFIG}: list what goes in the bundle under "include", and set the release plan.
  2. Pick trustees: ${bold('lifeboat trustees')}, then add their ids under custody.trustees.
  3. Check the bundle: ${bold('lifeboat pack')}
  4. File it: ${bold('lifeboat deposit')}

${yellow('Back up .lifeboat/vendor-key.json.')} It signs your heartbeats. Never commit it.`);
      break;
    }

    case 'trustees': {
      const list = await call<any[]>(`${escrowFor()}/v1/trustees`);
      if (values.json) return console.log(JSON.stringify(list, null, 2));
      if (!list.length) return console.log('No trustees registered at this escrow yet.');
      for (const t of list) console.log(`  ${bold(t.id.padEnd(22))} ${t.name}  ${dim(t.fingerprint)}`);
      break;
    }

    case 'pack': {
      const root = findProject();
      const cfg = loadConfig(root);
      const files = collectFiles(root, cfg.include);
      const { statSync } = await import('node:fs');
      let total = 0;
      for (const f of files) {
        const size = statSync(f.abs).size;
        total += size;
        console.log(`  ${f.kind === 'signing-key' ? yellow(f.kind.padEnd(14)) : dim(f.kind.padEnd(14))} ${f.path}  ${dim(kb(size))}`);
      }
      const plan = planFrom(cfg);
      console.log(`\n${bold(`${files.length} files, ${kb(total)}`)}`);
      console.log(`Heartbeat every ${formatDuration(plan.heartbeat_every_seconds)} · trigger after ${formatDuration(plan.missed_after_seconds)} of silence · ${formatDuration(plan.countdown_seconds)} countdown · ${cfg.custody.threshold} of ${cfg.custody.trustees.length} trustees`);
      if (!files.some((f) => f.kind === 'signing-key')) console.log(yellow('\nNo signing key is included. Without it, owners usually cannot install new firmware.'));
      break;
    }

    case 'deposit': {
      const root = findProject();
      const cfg = loadConfig(root);
      const s = loadState(root);
      const prev = values.new ? undefined : s.deposits.at(-1)?.id;
      const r = await deposit({ root, config: cfg, identity: loadIdentity(root), supersedes: prev, progress: step });
      s.deposits.push({ id: r.id, at: r.manifest.deposited_at, bundle_sha256: r.manifest.bundle.sha256, escrow: cfg.escrow });
      saveState(root, s);
      ok(`Deposited ${bold(r.id)}: ${r.files.length} files, ${kb(r.manifest.bundle.size)} encrypted`);
      if (prev) step(`Replaces ${prev} once every trustee confirms`);
      console.log(`
The key was split ${cfg.custody.threshold} of ${cfg.custody.trustees.length} and sealed to each trustee. You no longer hold it.
Protection starts when every trustee confirms custody: ${bold(`lifeboat status ${r.id}`)}
Then send heartbeats at least every ${cfg.release_plan.heartbeat_every}: ${bold('lifeboat heartbeat')}`);
      break;
    }

    case 'heartbeat': {
      const root = findProject();
      const cfg = loadConfig(root);
      const id = loadIdentity(root);
      const beat = async () => {
        const { s, last } = current(root);
        s.heartbeat_seq = Math.max((s.heartbeat_seq ?? 0) + 1, Date.now());
        saveState(root, s);
        const r = await heartbeat(cfg.escrow, last.id, id, s.heartbeat_seq);
        return { id: last.id, state: r.state };
      };
      if (!values.every) {
        const r = await beat();
        ok(`Heartbeat sent for ${r.id} (${state(r.state)})`);
        break;
      }
      const every = parseDuration(values.every) * 1000;
      console.log(`Sending a heartbeat every ${values.every}. Ctrl+C to stop.`);
      for (;;) {
        try { const r = await beat(); step(`${new Date().toISOString()}  ${r.id}  ${state(r.state)}`); }
        catch (err) { console.error(`${red('✗')} ${new Date().toISOString()}  ${(err as Error).message}`); }
        await sleep(every);
      }
    }

    case 'end-of-life': {
      const root = findProject();
      const cfg = loadConfig(root);
      const { last } = current(root);
      if (!values.note) fail('add --note "why and what owners should know"');
      if (!values.yes) fail(`this starts a public ${cfg.release_plan.countdown} countdown that heartbeats cannot cancel. Re-run with --yes to confirm.`);
      await endOfLife(cfg.escrow, last.id, loadIdentity(root), values.note!);
      ok(`End of life declared for ${last.id}. The public countdown has started.`);
      break;
    }

    case 'status': {
      const escrow = escrowFor();
      let id = arg;
      if (!id) { try { id = current(findProject()).last.id; } catch { fail('usage: lifeboat status <deposit>'); } }
      const d = await call<any>(`${escrow}/v1/deposits/${id}`);
      if (values.json) return console.log(JSON.stringify(d, null, 2));
      const m = d.manifest;
      console.log(`${bold(`${m.product.vendor} ${m.product.name}`)}  ${dim(d.id)}`);
      console.log(`  state        ${state(d.state)}`);
      console.log(`  vendor key   ${m.vendor.fingerprint}`);
      console.log(`  bundle       ${m.contents.length} files, ${kb(m.bundle.size)} encrypted`);
      console.log(`  plan         heartbeat every ${formatDuration(m.release_plan.heartbeat_every_seconds)}, trigger after ${formatDuration(m.release_plan.missed_after_seconds)}, ${formatDuration(m.release_plan.countdown_seconds)} countdown`);
      console.log(`  heartbeats   ${d.heartbeats} (last ${ago(d.last_heartbeat_at)})`);
      if (d.countdown && d.state === 'COUNTDOWN') console.log(`  countdown    ${red(d.countdown.reason.replace(/_/g, ' '))}, release in ${inTime(d.countdown.remaining_seconds)} (${d.countdown.ends_at})`);
      console.log(`  custody      ${m.custody.threshold} of ${m.custody.trustees.length}`);
      for (const t of m.custody.trustees) {
        const c = d.custody.find((x: any) => x.trustee === t.id);
        const pub = d.shares_published.find((x: any) => x.trustee === t.id);
        const mark = pub ? green('share published') : c?.confirmed ? green('holding') : yellow('not confirmed yet');
        console.log(`    ${t.id.padEnd(22)} ${mark}`);
      }
      if (d.state === 'RELEASED') console.log(`\n${d.threshold_met ? green('Ready to rescue:') : yellow('Waiting for shares:')} lifeboat rescue ${d.id} --escrow ${escrow}`);
      break;
    }

    case 'log': {
      const escrow = escrowFor();
      const { entries, head, escrow_key } = await call<{ entries: LogEntry[]; head: any; escrow_key: string }>(`${escrow}/v1/log?since=0&limit=5000`);
      const chain = verifyChain(entries, GENESIS) && (entries.length !== head.size || entries.at(-1)?.hash === head.head || entries.length === 0);
      const signed = verifyHead(head, escrow_key);
      for (const e of entries) console.log(`${dim(`#${String(e.seq).padStart(4)}`)} ${dim(e.at.slice(0, 19).replace('T', ' '))}  ${e.type.padEnd(20)} ${dim(String(e.data.deposit ?? e.data.trustee ?? ''))}`);
      console.log(`\n${chain ? green('✓ chain intact') : red('✗ chain broken')}  ${signed ? green('✓ head signed by escrow') : red('✗ bad head signature')}  ${dim(`${head.size} entries · head ${head.head.slice(0, 16)} · escrow ${fingerprint(escrow_key)}`)}`);
      if (!chain || !signed) process.exitCode = 2;
      break;
    }

    case 'rescue': {
      if (!arg) fail('usage: lifeboat rescue <deposit> --escrow <url> [--out <dir>]');
      const out = resolve(values.out ?? `lifeboat-rescue-${arg}`);
      if (existsSync(out)) fail(`${out} already exists`);
      const r = await rescue({ escrow: escrowFor(), id: arg, out, progress: step });
      ok(`Key rebuilt from ${r.shares_used.map((s) => s.name).join(', ')}`);
      for (const f of r.files) console.log(`  ${green('✓')} ${f.path}  ${dim(`${f.kind}, ${kb(f.size)}`)}`);
      console.log(`\n${bold(`${r.manifest.product.vendor} ${r.manifest.product.name}`)} rescued to ${out}`);
      console.log(dim(`Released under ${r.manifest.release_plan.licence}. Every file matches the vendor's signed manifest.`));
      break;
    }

    default:
      console.log(HELP);
      if (cmd && !values.help) process.exitCode = 1;
  }
}

main().catch((err) => fail(err.message));

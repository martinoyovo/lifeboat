// The vendor's project: lifeboat.json plus local state in .lifeboat/.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_PLAN, formatDuration, generateIdentity, Identity, IncludeRule, parseDuration, ReleasePlan } from '@lifeboat-org/core';

export interface ProjectConfig {
  $schema?: string;
  product: { vendor: string; name: string; kind?: string; models?: string[]; url?: string };
  vendor?: { contact?: string };
  escrow: string;
  include: IncludeRule[];
  release_plan: {
    heartbeat_every: string;
    missed_after: string;
    countdown: string;
    end_of_life_notice: boolean;
    licence: string;
  };
  custody: { threshold: number; trustees: string[] };
}

export interface ProjectState {
  deposits: { id: string; at: string; bundle_sha256: string; escrow: string }[];
  heartbeat_seq?: number;
}

export const CONFIG = 'lifeboat.json';

export function findProject(start = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, CONFIG))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`no ${CONFIG} found here or in any parent folder; run "lifeboat init" first`);
    dir = up;
  }
}

export function loadConfig(root: string): ProjectConfig {
  return JSON.parse(readFileSync(join(root, CONFIG), 'utf8'));
}

export function planFrom(cfg: ProjectConfig): ReleasePlan {
  const p = cfg.release_plan;
  return {
    heartbeat_every_seconds: parseDuration(p.heartbeat_every),
    missed_after_seconds: parseDuration(p.missed_after),
    end_of_life_notice: p.end_of_life_notice,
    countdown_seconds: parseDuration(p.countdown),
    release_to: 'public',
    licence: p.licence,
  };
}

export function template(opts: { vendor: string; product: string; escrow: string }): ProjectConfig {
  return {
    product: { vendor: opts.vendor, name: opts.product, kind: 'Connected device' },
    vendor: { contact: 'security@example.com' },
    escrow: opts.escrow,
    include: [
      { path: 'server', kind: 'server-code' },
      { path: 'firmware', kind: 'firmware' },
      { path: 'keys/firmware-signing-key.pem', kind: 'signing-key' },
      { path: 'docs', kind: 'docs' },
    ],
    release_plan: {
      heartbeat_every: formatDuration(DEFAULT_PLAN.heartbeat_every_seconds),
      missed_after: formatDuration(DEFAULT_PLAN.missed_after_seconds),
      countdown: formatDuration(DEFAULT_PLAN.countdown_seconds),
      end_of_life_notice: true,
      licence: DEFAULT_PLAN.licence,
    },
    custody: { threshold: 3, trustees: [] },
  };
}

const stateDir = (root: string) => join(root, '.lifeboat');

/** The vendor key: LIFEBOAT_VENDOR_KEY (JSON, for CI) or .lifeboat/vendor-key.json. */
export function loadIdentity(root: string): Identity {
  if (process.env.LIFEBOAT_VENDOR_KEY) return JSON.parse(process.env.LIFEBOAT_VENDOR_KEY);
  const path = join(stateDir(root), 'vendor-key.json');
  if (!existsSync(path)) throw new Error(`no vendor key at ${path}; run "lifeboat init" or set LIFEBOAT_VENDOR_KEY`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function createIdentity(root: string): { path: string; created: boolean } {
  mkdirSync(stateDir(root), { recursive: true, mode: 0o700 });
  const path = join(stateDir(root), 'vendor-key.json');
  if (existsSync(path)) return { path, created: false };
  writeFileSync(path, JSON.stringify(generateIdentity(), null, 2), { mode: 0o600 });
  writeFileSync(join(stateDir(root), '.gitignore'), '*\n');
  return { path, created: true };
}

export function loadState(root: string): ProjectState {
  const path = join(stateDir(root), 'state.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { deposits: [] };
}

export function saveState(root: string, s: ProjectState) {
  mkdirSync(stateDir(root), { recursive: true });
  writeFileSync(join(stateDir(root), 'state.json'), JSON.stringify(s, null, 2));
}

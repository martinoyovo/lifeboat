import { deviceArt } from './art.js';
import {
  ago, api, bytes, chrome, clock, copyButtons, date, dateTime, DOCS, esc, every, fail, ic, kindOf, pad, product, span, STATE, statusPill,
} from './ui.js';

chrome('Devices');
const app = document.getElementById('app');
const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop());
let d, entries = [];

const card = (head, body, foot) => `<div class="card">${head}${body}<div class="card-foot">${foot}</div></div>`;
const cardHead = (title, sub, icon, art = '') =>
  `<div class="card-head"><div><span class="chip">${ic(icon, 17, 1.8)}</span><h2>${title}</h2><p>${sub}</p></div>${art}</div>`;
const step = (n, t, m, st) =>
  `<div class="step ${st}"><span class="n">${st === 'done' ? '&#10003;' : n}</span><div><div class="t">${t}</div><div class="m">${m}</div></div></div>`;
const segs = (n, on, cls = 'on') => `<div class="segs" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? cls : ''}"></i>`).join('')}</div>`;

function pie(total, filled) {
  const R = 30, r = 17, gap = total > 1 ? 3 : 0;
  const p = (a, rr) => `${(32 + rr * Math.cos(a)).toFixed(2)} ${(32 + rr * Math.sin(a)).toFixed(2)}`;
  const slices = Array.from({ length: total }, (_, i) => {
    const a0 = ((i * 360) / total - 90 + gap) * Math.PI / 180, a1 = (((i + 1) * 360) / total - 90 - gap) * Math.PI / 180;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `<path d="M${p(a0, R)} A${R} ${R} 0 ${large} 1 ${p(a1, R)} L${p(a1, r)} A${r} ${r} 0 ${large} 0 ${p(a0, r)} Z" fill="${i < filled ? '#0d0d0d' : '#e4e4e7'}"></path>`;
  }).join('');
  return `<svg width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="${filled} of ${total} pieces">${slices}<circle cx="32" cy="32" r="9" fill="#e3f4f4"></circle><path d="M29 33.5h6v4h-6zM30 33.5v-2a2 2 0 0 1 4 0v2" fill="none" stroke="#0b6466" stroke-width="1.4" stroke-linecap="round"></path></svg>`;
}

function copy() {
  const m = d.manifest, v = esc(m.product.vendor), p = esc(product(m)), plan = m.release_plan;
  const thing = m.product.kind ? esc(m.product.kind.toLowerCase()) : 'device';
  const cd = d.countdown;
  switch (d.state) {
    case 'PROTECTED':
      return { art: 'protected', h1: `${p} is protected`, lede: `${v} checks in ${every(plan.heartbeat_every_seconds)}, and if it ever goes quiet for ${span(plan.missed_after_seconds)}, a public countdown starts and the key then goes to everyone who owns one` };
    case 'COUNTDOWN':
      return cd.reason === 'end_of_life_declared'
        ? { art: 'countdown', h1: `${v} is winding down<br>Your ${thing} is covered`, lede: `${v} announced the end of ${p}, so the key goes public on ${esc(date(cd.ends_at))} and you can keep it running without them` }
        : { art: 'countdown', h1: `${v} went quiet<br>Your ${thing} is covered`, lede: `${v} hasn't checked in since ${esc(d.last_heartbeat_at ? date(d.last_heartbeat_at) : date(d.protected_at))}, and if that doesn't change, the key to ${p} goes public on ${esc(date(cd.ends_at))} and you keep it running without them` };
    case 'RELEASED':
      return d.threshold_met
        ? { art: 'released', h1: `${p} is yours now`, lede: `${v} went quiet, the countdown ran out and trustees published their pieces of the key, so anyone can rebuild it and keep ${p} running` }
        : { art: 'released', h1: `The key to ${p} is on its way`, lede: `The countdown ran out with no word from ${v}, and trustees are now publishing their pieces of the key` };
    case 'SUPERSEDED':
      return { art: 'protected', h1: `${p} has a newer deposit`, lede: `${v} replaced this deposit with a fresher one, and that is the one that counts now` };
    default:
      return { art: 'setup', h1: `${p} is almost protected`, lede: `Trustees are confirming they hold their pieces of the key, and protection starts once all ${d.custody.length} have` };
  }
}

function actions() {
  const feed = `/v1/deposits/${encodeURIComponent(d.id)}/feed.atom`;
  if (d.state === 'RELEASED' && d.threshold_met) {
    return `<a href="#rescue" class="pill dark">${ic('Terminal', 17)}Rescue it</a><a href="/v1/deposits/${encodeURIComponent(d.id)}/bundle" class="pill light" download="${esc(d.id)}.lbe">${ic('Download', 17)}Download the bundle</a>`;
  }
  if (d.state === 'SUPERSEDED') return `<a href="/d/${encodeURIComponent(d.superseded_by)}" class="pill dark">See the current deposit${ic('Arrow', 17)}</a>`;
  return `<a href="${feed}" class="pill dark">${ic('Alerts', 17)}Follow updates</a><a href="/#how" class="pill light">How Lifeboat works</a>`;
}

function panel() {
  const m = d.manifest, plan = m.release_plan, v = esc(m.product.vendor);
  if (d.state === 'COUNTDOWN') {
    const cd = d.countdown;
    const total = Date.parse(cd.ends_at) - Date.parse(cd.started_at);
    const days = Math.round(total / 86400000);
    const n = Math.min(30, Math.max(7, days || 14));
    return `<section class="panel" aria-label="Countdown">
      <div class="panel-top"><span>${ic('Released', 16)}Key goes public in</span><span>${cd.reason === 'end_of_life_declared' ? `${ic('Signature', 16)}Announced by ${v}` : `${ic('Heartbeat', 16)}Stops if ${v} checks in`}</span></div>
      <div class="clock" id="clock" role="timer" aria-live="off"></div>
      <div id="segs" data-n="${n}"></div>
      <div class="panel-foot"><span>Started ${esc(date(cd.started_at))}</span><span id="dayof"></span><span>Releases ${esc(dateTime(cd.ends_at))}</span></div>
      ${cd.note ? `<p class="small" style="margin: 22px 0 0; padding-top: 18px; border-top: 1px solid var(--line)">${v} wrote: “${esc(cd.note)}”</p>` : ''}
    </section>`;
  }
  if (d.state === 'PROTECTED') {
    const last = d.last_heartbeat_at ?? d.protected_at;
    const silent = d.silent_for_seconds ?? 0;
    const frac = Math.min(1, silent / plan.missed_after_seconds);
    return `<section class="panel" aria-label="Check-ins">
      <div class="panel-top"><span>${ic('Heartbeat', 16)}${d.last_heartbeat_at ? 'Last check-in' : 'Watching since'}</span><span>${ic('Countdown', 16)}Countdown starts after ${span(plan.missed_after_seconds)} of silence</span></div>
      <div class="big" id="last" data-at="${esc(last)}">${esc(ago(last).replace(/^./, (c) => c.toUpperCase()))}</div>
      ${segs(14, Math.ceil(frac * 14), 'ink')}
      <div class="panel-foot"><span>${d.heartbeats} check-in${d.heartbeats === 1 ? '' : 's'} so far</span><span>Protected since ${esc(date(d.protected_at))}</span><span>Next one expected ${esc(dateTime(new Date(Date.parse(last) + plan.heartbeat_every_seconds * 1000).toISOString()))}</span></div>
    </section>`;
  }
  if (d.state === 'RELEASED') {
    const n = d.shares_published.length, total = m.custody.trustees.length, k = d.threshold;
    const origin = location.origin;
    return `<section class="panel" aria-label="Release">
      <div class="panel-top"><span>${ic('Key share', 16)}Pieces of the key published</span><span>${k} of ${total} are enough</span></div>
      <div class="big">${n} of ${total}${d.threshold_met ? '' : `<span style="font-size: 18px; color: var(--g3); letter-spacing: 0; margin-left: 12px">waiting for ${k - n} more</span>`}</div>
      ${segs(total, n)}
      <div class="panel-foot"><span>Released ${esc(dateTime(d.released_at))}</span><span>${d.threshold_met ? 'Anyone can rebuild the key now' : 'The rescue works as soon as enough are out'}</span></div>
      ${d.threshold_met ? `<div id="rescue" style="margin-top: 28px; padding-top: 24px; border-top: 1px solid var(--line)">
        <div style="font-size: 17px; font-weight: 600; letter-spacing: -.01em">Rescue it yourself</div>
        <p class="small" style="margin: 4px 0 0">Rebuilds the key from the published pieces, decrypts the bundle and checks every file against the maker's signed manifest, get the CLI on <a href="https://github.com/martinoyovo/lifeboat">GitHub</a></p>
        <div class="cmd"><code>lifeboat rescue ${esc(d.id)} --escrow ${esc(origin)}</code><button class="icon-btn" data-copy="lifeboat rescue ${esc(d.id)} --escrow ${esc(origin)}" aria-label="Copy command" title="Copy command">${ic('Copy', 17)}</button></div>
      </div>` : ''}
    </section>`;
  }
  if (d.state === 'SUPERSEDED') return '';
  const ok = d.custody.filter((c) => c.confirmed).length;
  return `<section class="panel" aria-label="Setup">
    <div class="panel-top"><span>${ic('Trustee', 16)}Trustees holding their piece</span><span>${d.state === 'AWAITING_BUNDLE' ? 'Waiting for the bundle upload' : 'Bundle received and checked'}</span></div>
    <div class="big">${ok} of ${d.custody.length}</div>
    ${segs(d.custody.length, ok, 'ink')}
    <div class="panel-foot"><span>Filed ${esc(dateTime(d.created_at))}</span></div>
  </section>`;
}

function contents() {
  const m = d.manifest, open = d.state === 'RELEASED' && d.threshold_met;
  const groups = new Map();
  for (const f of m.contents) {
    const g = groups.get(f.kind) ?? { n: 0, size: 0, files: [] };
    g.n++; g.size += f.size; g.files.push(f.path);
    groups.set(f.kind, g);
  }
  const order = ['firmware', 'signing-key', 'server-code', 'model-weights', 'app', 'docs'];
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
  const rows = [...groups].sort(([a], [b]) => rank(a) - rank(b)).map(([k, g]) => {
    const K = kindOf(k);
    const title = g.files.map((f) => f.split('/').pop()).join(', ');
    return `<div class="row" title="${esc(title)}"><span class="tile t-${K.tone}">${ic(K.icon, 20)}</span><div class="grow"><div class="t">${esc(K.label)}</div><div class="m">${esc(K.note)}</div></div><span class="state">${bytes(g.size)}</span></div>`;
  }).join('');
  const total = m.contents.reduce((a, f) => a + f.size, 0);
  return card(
    cardHead('What you get', open ? 'Open now, every file checked on rescue' : 'Sealed now, yours the moment it opens', 'Box'),
    `<div class="rows">${rows}</div>`,
    `<span>${m.contents.length} file${m.contents.length === 1 ? '' : 's'}, ${bytes(total)}</span><span>Licence ${esc(m.release_plan.licence)}</span>`,
  );
}

function trustees() {
  const m = d.manifest, released = d.state === 'RELEASED';
  const pub = new Set(d.shares_published.map((s) => s.trustee));
  const held = new Set(d.custody.filter((c) => c.confirmed).map((c) => c.trustee));
  const rows = m.custody.trustees.map((t, i) => {
    const on = released ? pub.has(t.id) : held.has(t.id);
    const st = released
      ? (on ? `<span class="state teal">${ic('Released', 16)}Published</span>` : `<span class="state">${ic('Countdown', 16)}Not yet</span>`)
      : (on ? `<span class="state ok">${ic('CheckC', 16)}Holding</span>` : `<span class="state">${ic('Countdown', 16)}Confirming</span>`);
    return `<div class="row"><span class="who${on ? '' : ' off'}">${String.fromCharCode(65 + i)}</span><span class="grow t">${esc(t.name)}</span>${st}</div>`;
  }).join('');
  const n = released ? pub.size : held.size;
  return card(
    cardHead('Who holds the key', `Split ${m.custody.trustees.length} ways, any ${m.custody.threshold} can open it`, 'Key', pie(m.custody.trustees.length, n)),
    `<div class="rows">${rows}</div>`,
    `<span>${n} ${released ? 'published' : 'holding'}, ${m.custody.threshold} needed</span><a href="/trustees">About trustees</a>`,
  );
}

function next() {
  const m = d.manifest, v = esc(m.product.vendor), plan = m.release_plan;
  const eol = d.countdown?.reason === 'end_of_life_declared';
  const S = d.state;
  const at = (k) => ({
    PROTECTED: ['todo', 'todo', 'todo', 'todo'],
    COUNTDOWN: ['done', 'now', 'todo', 'todo'],
    RELEASED: d.threshold_met ? ['done', 'done', 'done', 'now'] : ['done', 'done', 'now', 'todo'],
  }[S] ?? ['todo', 'todo', 'todo', 'todo'])[k];
  const quiet = S === 'COUNTDOWN' || S === 'RELEASED';
  const steps = [
    step(1, eol ? `${v} announced the end` : quiet ? `${v} went quiet` : `If ${v} goes quiet`, eol ? 'A signed end of life notice' : quiet && d.last_heartbeat_at ? `No signed check-in since ${esc(date(d.last_heartbeat_at))}` : `No signed check-in for ${span(plan.missed_after_seconds)}`, at(0)),
    step(2, 'Public countdown', `${span(plan.countdown_seconds)} for ${v} to come back`, at(1)),
    step(3, 'Key goes public', 'Trustees publish their pieces', at(2)),
    step(4, 'You rescue it', 'Rebuild, decrypt, run', at(3)),
  ].join('');
  const mine = entries.length;
  return card(
    cardHead('What happens next', S === 'PROTECTED' || STATE[S]?.key === 'setup' ? `Only if ${v} goes quiet, and all on the record` : 'Public, automatic and on the record', 'Route'),
    `<div class="steps">${steps}</div>`,
    `<span>${mine} log entr${mine === 1 ? 'y' : 'ies'}</span><a href="/log?deposit=${encodeURIComponent(d.id)}">View public log</a>`,
  );
}

function render() {
  const m = d.manifest, c = copy();
  document.title = `${product(m)}, Lifeboat`;
  app.innerHTML = `
    <nav class="crumbs" aria-label="Breadcrumb"><a href="/devices">Devices</a><span aria-hidden="true">/</span><a href="/devices?q=${encodeURIComponent(m.product.vendor)}">${esc(m.product.vendor)}</a><span aria-hidden="true">/</span><span aria-current="page">${esc(product(m))}</span></nav>
    <section class="hero">
      <div class="art">${deviceArt(c.art)}</div>
      <span class="badge${d.state === 'COUNTDOWN' ? ' teal' : ''}">${statusPill(d.state)}${esc(product(m))} by ${esc(m.product.vendor)}</span>
      <h1 class="h1" style="font-size: clamp(38px, 6vw, 68px)">${c.h1}</h1>
      <p class="lede">${c.lede}</p>
      <div class="actions">${actions()}</div>
    </section>
    ${panel()}
    <section class="grid3" style="margin-top: 72px">${contents()}${trustees()}${next()}</section>
    <section class="trust" style="border: 0" id="trust"></section>
    <p class="small" style="text-align: center; margin-top: 18px">Deposit <span class="mono">${esc(d.id)}</span> · maker key <span class="mono">${esc(m.vendor.fingerprint)}</span></p>`;
  chrome('Devices');
  copyButtons(app);
  tick();
}

function tick() {
  if (d?.state === 'COUNTDOWN') {
    const el = document.getElementById('clock');
    if (!el) return;
    const left = (Date.parse(d.countdown.ends_at) - Date.now()) / 1000;
    const c = clock(left);
    el.innerHTML = [[c.d, 'days'], [pad(c.h), 'hrs'], [pad(c.m), 'min'], [pad(c.s), 'sec']].map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
    el.setAttribute('aria-label', `${c.d} days, ${c.h} hours and ${c.m} minutes left`);
    const s = document.getElementById('segs');
    const total = Date.parse(d.countdown.ends_at) - Date.parse(d.countdown.started_at);
    const done = Math.min(1, (Date.now() - Date.parse(d.countdown.started_at)) / total);
    const n = Number(s.dataset.n);
    s.innerHTML = segs(n, Math.max(1, Math.ceil(done * n)));
    const days = total / 86400000;
    document.getElementById('dayof').textContent = days >= 2 ? `Day ${Math.min(Math.round(days), Math.floor(done * days) + 1)} of ${Math.round(days)}` : `${span(Math.max(1, Math.round(left)))} left`;
    if (left <= 0) load();
  }
  const last = document.getElementById('last');
  if (last) last.textContent = ago(last.dataset.at).replace(/^./, (c) => c.toUpperCase());
}

async function load() {
  try {
    const [dep, log] = await Promise.all([api(`/v1/deposits/${encodeURIComponent(id)}`), api('/v1/log?limit=5000').catch(() => ({ entries: [] }))]);
    const stable = (x) => JSON.stringify(x, (k, v) => (k === 'remaining_seconds' || k === 'silent_for_seconds' ? undefined : v));
    const changed = !d || stable(dep) !== stable(d) || entries.length !== log.entries.filter((e) => e.data?.deposit === id || e.data?.by === id).length;
    d = dep;
    entries = log.entries.filter((e) => e.data?.deposit === id || e.data?.by === id);
    if (changed) render();
  } catch (err) { fail(app, err); }
}

await load();
setInterval(tick, 1000);
setInterval(load, 15000);

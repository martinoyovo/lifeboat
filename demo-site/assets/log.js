import { api, chrome, dateTime, esc, ic } from './ui.js';

chrome('Public log');
const out = document.getElementById('log');
const badge = document.getElementById('verify');
const only = new URLSearchParams(location.search).get('deposit');

// Same rules as packages/core: keys sorted, undefined dropped
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v !== null && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function verify(entries, head, escrowKey) {
  let prev = '0'.repeat(64);
  for (const [i, e] of entries.entries()) {
    if (e.seq !== i || e.prev !== prev) return { ok: false, why: `entry ${i} is out of place` };
    if (await sha256(prev + canonical({ seq: e.seq, at: e.at, type: e.type, data: e.data })) !== e.hash) return { ok: false, why: `entry ${i} was changed` };
    prev = e.hash;
  }
  if (head.size !== entries.length || head.head !== prev) return { ok: false, why: 'the signed head does not match the entries' };
  try {
    const key = await crypto.subtle.importKey('raw', unb64(escrowKey), { name: 'Ed25519' }, false, ['verify']);
    const signed = await crypto.subtle.verify('Ed25519', key, unb64(head.signature), new TextEncoder().encode(canonical({ size: head.size, head: head.head, at: head.at })));
    return signed ? { ok: true, signed: true } : { ok: false, why: 'the escrow signature on the head is wrong' };
  } catch {
    return { ok: true, signed: false };
  }
}

const who = (d) => esc(d.trustee_name ?? d.name ?? d.trustee ?? 'A trustee');
function say(e, names) {
  const d = e.data, p = names.get(d.deposit);
  const dev = p ? `<a href="/d/${encodeURIComponent(d.deposit)}">${esc(p)}</a>` : `<span class="mono">${esc(d.deposit)}</span>`;
  switch (e.type) {
    case 'TRUSTEE_REGISTERED': return [`${who(d)} joined as a trustee`, `key ${esc(d.fingerprint)}`];
    case 'DEPOSITED': return [`${dev} was deposited`, `${esc(d.custody)} trustees, bundle ${esc(String(d.bundle_sha256).slice(0, 12))}`];
    case 'CUSTODY_CONFIRMED': return [`${who(d)} is holding its piece of ${dev}`, ''];
    case 'PROTECTED': return [`${dev} is protected`, 'Every trustee holds its piece, check-in watch started'];
    case 'COUNTDOWN_STARTED': return [`Countdown started for ${dev}`, d.reason === 'end_of_life_declared' ? 'The maker announced the end' : 'The maker went quiet'];
    case 'COUNTDOWN_CANCELLED': return [`Countdown stopped for ${dev}`, 'The maker checked in again'];
    case 'RELEASE_AUTHORISED': return [`Release authorised for ${dev}`, 'The countdown ran out with no word from the maker'];
    case 'SHARE_PUBLISHED': return [`${who(d)} published its piece of ${dev}`, ''];
    case 'THRESHOLD_MET': return [`Enough pieces of ${dev} are public`, 'Anyone can rebuild the key now'];
    case 'SUPERSEDED': return [`${dev} was replaced by a newer deposit`, ''];
    default: return [esc(e.type), ''];
  }
}

try {
  const entries = [];
  let head, key;
  for (let since = 0; ; ) {
    const page = await api(`/v1/log?since=${since}&limit=5000`);
    entries.push(...page.entries);
    head = page.head; key = page.escrow_key;
    if (page.entries.length < 5000) break;
    since += page.entries.length;
  }
  const names = new Map(entries.filter((e) => e.type === 'DEPOSITED').map((e) => [e.data.deposit, e.data.product]));
  for (const d of await api('/v1/deposits').catch(() => [])) names.set(d.id, d.manifest.product.name);
  const shown = entries.filter((e) => !only || e.data.deposit === only || e.data.by === only).reverse();
  if (only) document.getElementById('filter').innerHTML = `<div style="display: flex; gap: 10px; align-items: center; margin-bottom: 16px; font-size: 14px; color: var(--g2)">Showing ${esc(names.get(only) ?? only)} only<a class="lnk" href="/log">Show everything</a></div>`;
  out.innerHTML = shown.length
    ? shown.map((e) => { const [t, m] = say(e, names); return `<div class="log-row"><span class="seq">#${e.seq}</span><span><span>${t}</span>${m ? `<br><span class="d">${m}</span>` : ''}</span><span class="at">${esc(dateTime(e.at))}</span></div>`; }).join('')
    : `<div class="empty">${ic('Log', 26)}<div>Nothing on the log yet</div></div>`;
  const v = await verify(entries, head, key);
  badge.className = `verify ${v.ok ? 'ok' : 'bad'}`;
  badge.innerHTML = v.ok
    ? `${ic('Verify', 16)}${entries.length} entries checked in your browser, chain intact${v.signed ? ', signed by the escrow' : ''}`
    : `${ic('Warning', 16)}This log failed its check: ${esc(v.why)}`;
} catch (err) {
  out.innerHTML = `<div class="empty">${ic('Warning', 26)}<div>${esc(err.message)}</div></div>`;
  badge.hidden = true;
}

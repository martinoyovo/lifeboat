import { api, chrome, copyButtons, date, esc, fail, ic } from './ui.js';

const serve = `lifeboat-trustee serve --escrow ${location.origin} --mode manual`;
document.getElementById('serve').textContent = serve;
document.getElementById('serve-copy').dataset.copy = serve;
chrome('Trustees');
copyButtons();

const list = document.getElementById('list');
try {
  const [ts, deps] = await Promise.all([api('/v1/trustees'), api('/v1/deposits')]);
  const live = deps.filter((d) => d.state !== 'SUPERSEDED' && d.state !== 'RELEASED');
  const holds = (id) => live.filter((d) => d.manifest.custody.trustees.some((t) => t.id === id)).length;
  list.innerHTML = ts.length
    ? ts.map((t) => {
      const n = holds(t.id);
      return `<div class="item"><span class="who">${esc(t.name.trim()[0]?.toUpperCase() ?? '?')}</span>
        <span class="grow"><span class="t">${esc(t.name)}</span><br><span class="m">Joined ${esc(date(t.registered_at))} · key <span class="mono">${esc(t.fingerprint)}</span></span></span>
        <span class="state${n ? ' ok' : ''}">${ic(n ? 'Key share' : 'Moon', 16)}${n ? `Holds ${n} piece${n === 1 ? '' : 's'}` : 'No pieces yet'}</span></div>`;
    }).join('')
    : `<div class="empty">${ic('Users', 26)}<div style="font-size: 17px; color: var(--ink); font-weight: 500">No trustees yet</div><div>The first one to register shows up here</div></div>`;
} catch (err) { fail(list, err); }

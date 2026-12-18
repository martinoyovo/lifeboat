import { ART } from './art.js';
import { api, chrome, deviceRow, esc, ic, matches } from './ui.js';

chrome('');
for (const el of document.querySelectorAll('[data-art]')) el.innerHTML = ART[el.dataset.art];

const form = document.getElementById('find');
const out = document.getElementById('results');
const hint = document.getElementById('hint');
let all;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = new FormData(form).get('q').trim();
  if (!q) { location.href = '/devices'; return; }
  try {
    all ??= (await api('/v1/deposits')).filter((d) => d.state !== 'SUPERSEDED');
  } catch (err) {
    out.innerHTML = `<div class="small">${esc(err.message)}</div>`;
    return;
  }
  const found = all.filter((d) => matches(d, q));
  hint.hidden = true;
  out.innerHTML = found.length
    ? `<div class="list">${found.slice(0, 6).map(deviceRow).join('')}</div>${found.length > 6 ? `<a class="lnk" href="/devices?q=${encodeURIComponent(q)}">See all ${found.length} results${ic('Arrow', 16)}</a>` : ''}`
    : `<div class="small">Nothing matches “${esc(q)}” yet. If you own it, ask the maker to protect it with Lifeboat</div>`;
});

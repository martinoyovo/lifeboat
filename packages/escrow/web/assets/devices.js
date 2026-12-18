import { api, chrome, deviceRow, esc, fail, ic, matches } from './ui.js';

chrome('Devices');
const q = document.getElementById('q');
const list = document.getElementById('list');
const filters = document.getElementById('filters');
const F = [['all', 'All'], ['COUNTDOWN', 'Countdown'], ['PROTECTED', 'Protected'], ['RELEASED', 'Released']];
let filter = 'all';
let all = [];

q.value = new URLSearchParams(location.search).get('q') ?? '';

function render() {
  const shown = all.filter((d) => (filter === 'all' || d.state === filter) && (!q.value.trim() || matches(d, q.value)));
  filters.innerHTML = F.map(([k, l]) => {
    const n = k === 'all' ? all.length : all.filter((d) => d.state === k).length;
    return `<button class="pill ${k === filter ? 'dark' : 'light'} sm" data-f="${k}" aria-pressed="${k === filter}">${l} <span style="opacity: .6">${n}</span></button>`;
  }).join('');
  list.innerHTML = shown.length
    ? `<div class="list">${shown.map(deviceRow).join('')}</div>`
    : `<div class="list"><div class="empty">${ic('Search', 26)}<div style="font-size: 17px; color: var(--ink); font-weight: 500">${all.length ? 'No matches' : 'No devices yet'}</div><div>${all.length ? `Nothing matches “${esc(q.value)}” here` : 'Once a maker files a deposit, it shows up here'}</div></div></div>`;
}

filters.addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]');
  if (b) { filter = b.dataset.f; render(); }
});
q.addEventListener('input', render);

try {
  all = (await api('/v1/deposits')).filter((d) => d.state !== 'SUPERSEDED');
  const rank = { COUNTDOWN: 0, RELEASED: 1, PROTECTED: 2 };
  all.sort((a, b) => (rank[a.state] ?? 3) - (rank[b.state] ?? 3));
  render();
} catch (err) { fail(list, err); }

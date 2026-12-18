import { api, chrome, copyButtons, esc } from './ui.js';

const page = document.querySelector('script[data-page]')?.dataset.page;
chrome(page === 'join' ? 'Trustees' : '');

// Commands that name this escrow get its real address
for (const code of document.querySelectorAll('code[data-tpl]')) {
  code.textContent = code.textContent.replace('{ESCROW}', location.origin);
  const btn = code.parentElement.querySelector('[data-copy-tpl]');
  if (btn) btn.dataset.copy = code.textContent;
}
copyButtons();

if (page === 'protect') {
  const list = document.getElementById('trustees');
  try {
    const ts = await api('/v1/trustees');
    if (ts.length) {
      list.innerHTML = ts.map((t) => `<div class="item"><span class="who">${esc(t.name.trim()[0]?.toUpperCase() ?? '?')}</span>
        <span class="grow"><span class="t">${esc(t.name)}</span><br><span class="m">id <span class="mono">${esc(t.id)}</span></span></span></div>`).join('');
      document.getElementById('ids').textContent = ts.slice(0, 5).map((t) => JSON.stringify(t.id)).join(', ');
    } else {
      list.innerHTML = '<div class="item"><span class="grow small">No trustees have registered with this escrow yet</span></div>';
    }
  } catch {
    list.innerHTML = '<div class="item"><span class="grow small">Run <code>lifeboat trustees</code> to see who you can pick</span></div>';
  }
}

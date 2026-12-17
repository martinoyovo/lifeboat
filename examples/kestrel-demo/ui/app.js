// Lifeboat dashboard. Polls the launcher for the state of every party and
// renders it. No framework, no build step.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const host = (u) => (u ? u.replace(/^https?:\/\//, '') : '-');
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const kb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

const ICON = {
  lock: '<svg class="ico" viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="7" rx="1.6" fill="currentColor"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  check: '<svg class="ico" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="currentColor" opacity=".14"/><path d="M4.8 8.3l2.1 2.1 4.3-4.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  key: '<svg viewBox="0 0 16 16"><circle cx="5.5" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8.5 8H14M12 8v2.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  off: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.5 2.5"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="currentColor" opacity=".15"/><path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
};

let S = null;          // latest state
let busyButtons = new Set();

// ── Networking ──────────────────────────────────────────────────────────────

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    S = await api('/api/state');
    render();
  } catch {
    $('narration').innerHTML = '<span class="narration-text">Can’t reach the demo launcher. Is <b>node lifeboat.js</b> still running?</span>';
  } finally {
    polling = false;
  }
}

function action(buttonId, path, body, { ok } = {}) {
  const btn = $(buttonId);
  return async () => {
    if (busyButtons.has(buttonId)) return;
    busyButtons.add(buttonId);
    btn.classList.add('working');
    try {
      const r = await api(path, body);
      if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
    } catch (err) {
      toast(err.message, true);
    } finally {
      busyButtons.delete(buttonId);
      btn.classList.remove('working');
      poll();
    }
  };
}

let toastTimer;
function toast(text, bad = false) {
  const t = $('toast');
  t.textContent = text;
  t.className = `toast show${bad ? ' bad' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 3200);
}

// ── Rendering ───────────────────────────────────────────────────────────────

function setText(id, text) {
  const el = $(id);
  if (el.textContent !== String(text)) el.textContent = text;
}
function setHTML(id, html) {
  const el = $(id);
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}
function pill(id, text, tone, live = false) {
  const el = $(id);
  el.textContent = text;
  el.className = `pill ${tone}${live ? ' live' : ''}`;
}
function cardState(el, cls) {
  el.classList.remove('alert', 'glow', 'good');
  if (cls) el.classList.add(cls);
}

function render() {
  if (!S.ready) {
    setHTML('narration', '<span class="narration-text">Setting up a fresh deposit…</span>');
    return;
  }
  renderStepper();
  renderNarration();
  renderVendor();
  renderDevice();
  renderEscrow();
  renderTrustees();
  renderRescue();
  renderLog();
}

function renderStepper() {
  for (const li of $('stepper').children) {
    const n = Number(li.dataset.step);
    li.className = n < S.phase || (S.phase === 6 && n === 6) ? 'done' : n === S.phase ? 'current' : '';
  }
}

function narrationText() {
  const d = S.deposit;
  const offline = S.trustees.filter((t) => !t.online);
  const published = d.shares_published.length;
  switch (S.phase) {
    case 1:
      return 'Kestrel Labs is in business. Its cloud sends Lifeboat a <b>signed heartbeat</b> every second, and the encrypted rescue bundle sits in escrow, untouched.';
    case 2:
      return 'Kestrel’s servers just went dark. The thermostat is losing its cloud, and Lifeboat has <b>noticed the silence</b>.';
    case 3:
      return d.countdown.reason === 'end_of_life_declared'
        ? 'Kestrel signed an end-of-life notice. The <b>public countdown</b> has started, and the thermostat is already locked.'
        : `<b>Public countdown.</b> Everyone can see the release coming. If Kestrel checks back in, it stops. Meanwhile the thermostat has locked itself and the house is cooling.`;
    case 4:
      if (!d.threshold_met) return 'The countdown ran out. Each trustee <b>checks the evidence on its own</b>, then publishes its share of the key.';
      return `<b>Threshold met.</b> ${published} trustees published their shares, and any ${S.threshold} rebuild the key.${offline.length ? ` ${offline.map((t) => `Trustee ${t.id}`).join(' and ')} ${offline.length > 1 ? 'were' : 'was'} offline, and it didn’t matter.` : ''}`;
    case 5:
      return S.rescue.selfHosted
        ? 'Kestrel’s own server code is running on the owner’s machine. Now the thermostat has to <b>trust it</b>.'
        : 'The bundle decrypted and <b>every file matched Kestrel’s manifest</b>: server code, firmware and the signing key.';
    case 6:
      return '<b>The thermostat is back.</b> Same hardware, Kestrel’s own code, running on the owner’s server. No company required.';
  }
  return '';
}

function renderNarration() {
  const html = `<span class="narration-text">${narrationText()}</span>`;
  setHTML('narration', html);
}

function renderVendor() {
  const running = S.vendor.running && S.vendor.health;
  const d = S.deposit;
  pill('vendor-pill', running ? 'Online' : 'Offline', running ? 'ok' : 'bad', running);
  $('ecg').classList.toggle('dead', !running);
  cardState($('vendor'), running ? null : 'alert');
  setText('hb-count', d.heartbeats.toLocaleString());
  setText('hb-ago', d.state === 'RELEASED' && !running ? 'never again' : `${(d.silent_for_ms / 1000).toFixed(1)} s ago`);
  setText('vendor-fp', d.vendor_fingerprint);

  $('btn-shutdown').hidden = !running;
  $('btn-eol').hidden = !running || d.state !== 'ACTIVE';
  $('btn-restart').hidden = running || d.state === 'RELEASED';
}

// Dial geometry: a 270° arc from 10 °C to 30 °C.
const DIAL = { cx: 110, cy: 110, r: 80, start: 135, sweep: 270, min: 10, max: 30 };
const angleFor = (t) => DIAL.start + (Math.min(DIAL.max, Math.max(DIAL.min, t)) - DIAL.min) / (DIAL.max - DIAL.min) * DIAL.sweep;
const pt = (deg) => {
  const rad = (deg * Math.PI) / 180;
  return [DIAL.cx + DIAL.r * Math.cos(rad), DIAL.cy + DIAL.r * Math.sin(rad)];
};
function arc(from, to) {
  const [x1, y1] = pt(from);
  const [x2, y2] = pt(Math.max(from + 0.01, to));
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${DIAL.r} ${DIAL.r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}
$('dial-track').setAttribute('d', arc(DIAL.start, DIAL.start + DIAL.sweep));

function renderDevice() {
  const dev = S.device;
  if (!dev) { pill('device-pill', 'No power', 'bad'); return; }
  const tone = { online: ['Online', 'ok'], degraded: ['Retrying', 'warn'], locked: ['Locked', 'bad'], rebooting: ['Installing', 'accent'], booting: ['Booting', 'accent'] }[dev.phase] || [dev.phase, ''];
  pill('device-pill', tone[0], tone[1], dev.phase === 'online');
  const revived = dev.phase === 'online' && dev.firmware.channel === 'community';
  cardState($('device'), dev.phase === 'locked' ? 'alert' : revived ? 'good' : null);

  const dial = $('dial');
  dial.classList.toggle('heating', dev.heating);
  dial.classList.toggle('locked', dev.phase === 'locked');
  dial.classList.toggle('rebooting', dev.phase === 'rebooting' || dev.phase === 'booting');
  setText('temp', dev.temperature.toFixed(1));
  setText('dial-mode',
    dev.phase === 'locked' ? 'Heating disabled'
      : dev.phase === 'rebooting' ? 'Installing firmware…'
        : dev.heating ? `Heating to ${dev.setpoint}°` : `Set to ${dev.setpoint}°`);
  $('dial-fill').setAttribute('d', arc(DIAL.start, angleFor(dev.temperature)));
  const [sx, sy] = pt(angleFor(dev.setpoint));
  $('dial-set').setAttribute('cx', sx.toFixed(2));
  $('dial-set').setAttribute('cy', sy.toFixed(2));

  const community = dev.firmware.channel === 'community';
  const reachable = dev.phase === 'online' || dev.phase === 'degraded';
  setHTML('dev-cloud', `${esc(dev.operator && reachable ? dev.operator : host(dev.firmware.cloud_url))}${
    dev.phase === 'locked' ? '<span class="tag bad">unreachable</span>' : community ? '<span class="tag ok">self-hosted</span>' : '<span class="tag">vendor</span>'}`);
  setHTML('dev-fw', `${esc(dev.firmware.version)}<span class="tag${community ? ' ok' : ''}">${esc(dev.firmware.channel)}</span>`);
  setText('dev-key', dev.trusted_key);

  const evKey = dev.events.length + (dev.events[0]?.at || '');
  if ($('dev-events')._key !== evKey) {
    $('dev-events')._key = evKey;
    $('dev-events').innerHTML = dev.events.slice(0, 3).map((e) =>
      `<li class="${e.kind}"><span class="mark"></span><time>${clock(e.at)}</time><span>${esc(e.text)}</span></li>`).join('');
  }
}

function renderEscrow() {
  const d = S.deposit;
  const vendorUp = S.vendor.running && S.vendor.health;
  setText('dep-id', d.id);

  const mon = $('monitor');
  mon.classList.remove('countdown', 'released', 'silent');
  const C = 2 * Math.PI * 52;
  const ring = $('ring-fill');
  ring.style.strokeDasharray = `${C}`;
  let fraction = 1;
  const silentS = d.silent_for_ms / 1000;
  const missed = d.plan.missed_after_seconds;

  if (d.state === 'ACTIVE' && (vendorUp && silentS < 1.6)) {
    pill('escrow-pill', 'Watching', 'ok', true);
    cardState($('escrow'), null);
    setText('ring-big', 'Live');
    setText('ring-small', `beat ${silentS.toFixed(1)} s ago`);
    setText('mon-title', 'Watching heartbeats');
    setText('mon-body', `If Kestrel goes quiet for ${missed} s, or declares end of life, a public countdown begins.`);
    fraction = 1;
  } else if (d.state === 'ACTIVE') {
    mon.classList.add('silent');
    pill('escrow-pill', 'Silence', 'warn', true);
    cardState($('escrow'), null);
    setText('ring-big', `${Math.min(silentS, missed).toFixed(1)}s`);
    setText('ring-small', 'of silence');
    setText('mon-title', 'Kestrel has gone quiet');
    setText('mon-body', `No signed heartbeat for ${silentS.toFixed(0)} s. At ${missed} s the countdown starts.`);
    fraction = Math.max(0, 1 - silentS / missed);
  } else if (d.state === 'COUNTDOWN') {
    mon.classList.add('countdown');
    pill('escrow-pill', 'Countdown', 'accent', true);
    cardState($('escrow'), 'glow');
    const total = d.plan.countdown_seconds * 1000;
    const remaining = Math.max(0, Date.parse(d.countdown.ends_at) - Date.now());
    fraction = remaining / total;
    const s = Math.ceil(remaining / 1000);
    setText('ring-big', `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    setText('ring-small', 'until release');
    const eol = d.countdown.reason === 'end_of_life_declared';
    setText('mon-title', eol ? 'End of life declared' : 'Heartbeats stopped');
    setText('mon-body', eol
      ? `Kestrel signed the notice itself. Release at ${clock(d.countdown.ends_at)}.`
      : `Release at ${clock(d.countdown.ends_at)} unless Kestrel checks back in. In production this is weeks, not seconds.`);
  } else {
    mon.classList.add('released');
    pill('escrow-pill', 'Released', 'ok');
    cardState($('escrow'), 'good');
    const n = d.shares_published.length;
    setText('ring-big', d.threshold_met ? 'Open' : `${n}/${S.threshold}`);
    setText('ring-small', d.threshold_met ? `${n} shares public` : 'shares published');
    setText('mon-title', 'Released to owners');
    setText('mon-body', d.threshold_met
      ? 'Enough trustees published their shares. Anyone can now decrypt the bundle.'
      : 'Waiting for trustees to verify the evidence and publish their shares.');
    fraction = d.threshold_met ? 1 : n / S.threshold;
  }
  ring.style.strokeDashoffset = `${C * (1 - fraction)}`;

  setHTML('plan', `
    <div><dt>Trigger</dt><dd>${missed} s of silence</dd></div>
    <div><dt>Countdown</dt><dd>${d.plan.countdown_seconds} s</dd></div>
    <div><dt>Custody</dt><dd>${S.threshold} of ${S.trustees.length} trustees</dd></div>`);

  const open = !!S.rescue.recovered;
  setText('bundle-meta', `${kb(d.bundle.size)} · ${d.bundle.cipher}`);
  $('bundle-meta').title = `sha256 ${d.bundle.sha256}`;
  $('files').parentElement.classList.toggle('open', open);
  $('files').classList.toggle('open', open);
  setText('bundle-label', open ? 'Decrypted · every file verified' : 'Sealed bundle · in escrow');
  setHTML('files', d.contents.map((f, i) => `
    <li class="${f.kind === 'signing-key' ? 'key' : ''}" style="animation-delay:${open ? i * 70 : 0}ms">
      ${open ? ICON.check : ICON.lock}
      <span class="path">${esc(f.path)}</span>
      <span class="kind">${esc(f.kind.replace('-', ' '))}</span>
      <span class="size">${kb(f.size)}</span>
    </li>`).join(''));
}

function renderTrustees() {
  const d = S.deposit;
  const n = d.shares_published.length;
  setText('thr-label', d.state === 'RELEASED' ? `${n} published · ${S.threshold} needed` : `any ${S.threshold} of ${S.trustees.length} can release`);
  setHTML('meter', Array.from({ length: S.threshold }, (_, i) => `<span class="${i < n ? 'on' : ''}"></span>`).join(''));

  setHTML('trustees', S.trustees.map((t) => {
    const st = t.published ? 'released' : !t.online ? 'offline' : t.custody?.status || 'holding';
    const label = {
      released: `${ICON.check.replace('class="ico"', '')} Share published`,
      offline: `${ICON.off} Offline`,
      verifying: '<span class="spinner"></span> Checking evidence',
      holding: `${ICON.key} Holding share`,
      refused: `${ICON.stop} Refused`,
    }[st];
    return `<li class="trustee ${st}" data-id="${t.id}" title="${t.online ? 'Click to take this trustee offline' : 'Click to bring this trustee back online'}">
      <span class="badge">${t.id}</span>
      <span><div class="name">${esc(t.name)}</div><div class="kind">${esc(t.kind)}</div></span>
      <span class="status">${label}</span>
    </li>`;
  }).join(''));

  const withChecks = S.trustees.find((t) => t.custody?.checks?.length);
  $('checks').hidden = !withChecks;
  if (withChecks) {
    setHTML('check-list', withChecks.custody.checks.map((c) => `<li>${c.ok ? ICON.check : ICON.stop}${esc(c.label)}</li>`).join(''));
  }
}

function renderRescue() {
  const d = S.deposit;
  const r = S.rescue;
  const dev = S.device;
  const revived = dev?.phase === 'online' && dev.firmware.channel === 'community';

  const steps = [
    { id: 'recover', can: d.threshold_met && !r.recovered, done: !!r.recovered },
    { id: 'host', can: !!r.recovered && !r.selfHosted, done: r.selfHosted },
    { id: 'flash', can: r.selfHosted && !r.flashed, done: !!r.flashed },
  ];
  const btnLabel = { recover: 'Recover', host: 'Start', flash: 'Install' };
  for (const s of steps) {
    const li = $(`step-${s.id}`);
    const btn = $(`btn-${s.id}`);
    li.classList.toggle('complete', s.done);
    li.classList.toggle('active', s.can);
    btn.disabled = !s.can;
    btn.classList.toggle('ready', s.can);
    btn.classList.toggle('done', s.done);
    const num = li.querySelector('.step-num');
    const n = String(steps.indexOf(s) + 1);
    if (num.textContent !== (s.done ? '✓' : n)) num.textContent = s.done ? '✓' : n;
    const want = s.done ? 'Done' : btnLabel[s.id];
    if (!btn.classList.contains('working') && btn.textContent !== want) btn.textContent = want;
  }

  setHTML('recover-desc', r.recovered
    ? `Key from trustees <b>${r.recovered.shares_used.map((s) => s.id).sort().join(', ')}</b> · ${r.recovered.files.length} files verified`
    : d.threshold_met ? `<b>${d.shares_published.length} shares</b> are public. Ready.`
      : d.state === 'RELEASED' ? 'Waiting for trustees to publish shares…' : 'Waiting for the release.');
  setHTML('host-desc', r.selfHosted
    ? `Released server code live on <b>${host(S.selfHosted.url)}</b>`
    : 'Uses the server code from the bundle.');
  setHTML('flash-desc', r.flashed
    ? (revived ? `Signed <b>${esc(r.flashed.version)}</b> accepted` : `Installing <b>${esc(r.flashed.version)}</b>…`)
    : 'Signs new firmware with the released key.');

  cardState($('rescue'), revived ? 'good' : d.threshold_met ? 'glow' : null);

  const u = r.unsignedAttempt;
  $('unsigned').hidden = !u || revived;
  if (u) {
    setHTML('unsigned', u.rejected
      ? `${ICON.stop}<span><b>Rejected.</b> Without Kestrel’s signing key, the thermostat won’t install new firmware.</span>`
      : `${ICON.check}<span>The device accepted unsigned firmware.</span>`);
  }
}

const LOG_STYLE = {
  DEPOSITED: ['Bundle deposited', 'var(--ink-2)'],
  COUNTDOWN_STARTED: ['Countdown started', 'var(--accent)'],
  COUNTDOWN_CANCELLED: ['Countdown cancelled', 'var(--ok)'],
  RELEASE_AUTHORISED: ['Release authorised', 'var(--accent)'],
  SHARE_PUBLISHED: ['Key share published', 'var(--ok)'],
  THRESHOLD_MET: ['Threshold met', 'var(--ok)'],
};

function logDetail(e) {
  const x = e.data;
  switch (e.type) {
    case 'DEPOSITED': return `${x.product} · ${x.custody} custody`;
    case 'COUNTDOWN_STARTED': return x.reason === 'heartbeat_missed' ? `No heartbeat for ${x.silent_for_s} s` : 'End of life declared by vendor';
    case 'COUNTDOWN_CANCELLED': return 'Vendor heartbeat resumed';
    case 'RELEASE_AUTHORISED': return 'Countdown ended with no objection';
    case 'SHARE_PUBLISHED': return `Trustee ${x.trustee} · ${x.trustee_name}`;
    case 'THRESHOLD_MET': return `${x.shares} shares: the key can be rebuilt`;
    default: return '';
  }
}

let seenLog = -1;
function renderLog() {
  const log = S.log;
  if (!log) return;
  setText('log-head', log.head ? `head ${log.head.slice(0, 12)}` : '-');
  if (log.size === seenLog) return;
  const firstRender = seenLog === -1;
  const prev = seenLog;
  seenLog = log.size;
  $('log').innerHTML = [...log.entries].reverse().map((e) => {
    const [label, color] = LOG_STYLE[e.type] || [e.type, 'var(--idle)'];
    const fresh = !firstRender && e.seq >= prev;
    return `<li class="${fresh ? 'fresh' : ''}">
      <span class="log-seq">#${e.seq}</span>
      <span><div class="log-type" style="--c:${color}">${label}</div><div class="log-detail">${esc(logDetail(e))}</div></span>
      <span class="log-hash"><time>${clock(e.at)}</time>${e.hash.slice(0, 8)}</span>
    </li>`;
  }).join('') || '<li class="log-empty">No entries yet.</li>';
}

// Smooth countdown between polls.
function frame() {
  if (S?.deposit?.state === 'COUNTDOWN') renderEscrow();
  requestAnimationFrame(frame);
}

// ── Wiring ──────────────────────────────────────────────────────────────────

$('btn-shutdown').onclick = action('btn-shutdown', '/api/vendor/shutdown', {});
$('btn-eol').onclick = action('btn-eol', '/api/vendor/end-of-life', {});
$('btn-restart').onclick = action('btn-restart', '/api/vendor/restart', {}, { ok: 'Kestrel is back. Its next heartbeat cancels the countdown.' });
$('btn-recover').onclick = action('btn-recover', '/api/rescue/recover', {});
$('btn-host').onclick = action('btn-host', '/api/rescue/self-host', {});
$('btn-flash').onclick = action('btn-flash', '/api/rescue/flash', {});
$('btn-unsigned').onclick = action('btn-unsigned', '/api/rescue/try-unsigned', {});
$('reset').onclick = action('reset', '/api/reset', {}, { ok: 'Fresh deposit. Kestrel is back in business.' });
$('reset').addEventListener('click', () => { seenLog = -1; });

function nudge(delta) {
  return async () => {
    if (!S?.device) return;
    try {
      await api('/api/device/setpoint', { setpoint: S.device.setpoint + delta });
      poll();
    } catch (err) {
      toast(err.message, true);
    }
  };
}
$('btn-up').onclick = nudge(0.5);
$('btn-down').onclick = nudge(-0.5);

$('trustees').addEventListener('click', (e) => {
  const li = e.target.closest('.trustee');
  if (!li) return;
  const id = li.dataset.id;
  api(`/api/trustees/${id}/toggle`, {})
    .then((r) => toast(`Trustee ${id} is ${r.online ? 'back online' : 'offline'}`))
    .catch((err) => toast(err.message, true))
    .finally(poll);
});

poll();
setInterval(poll, 400);
requestAnimationFrame(frame);

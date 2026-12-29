const $groups = document.getElementById('groups');
const $filter = document.getElementById('filter');
const $music = document.getElementById('music');

let model = null;
let cols = [];        // [[row]] per visible group, in fixed layout order
let sel = null;       // key of the highlighted row
let armed = null;     // key of the row waiting for a second Delete (docs/09-delete-to-close-plan.md)
let fallbackSel = []; // where the highlight goes if its row disappears (set when a row is closed)
let foreground = 0;   // hwnd that was active when the tray opened ("you are here")
// Hover only takes the highlight after a real mouse move, not when the tray pops up under a still cursor.
let mouseMoved = false;
let lastXY = null;
document.addEventListener('mousemove', (e) => {
  const xy = `${e.screenX},${e.screenY}`;
  if (lastXY && xy !== lastXY) mouseMoved = true;
  lastXY = xy;
});
// Alt+Tab with Alt still down: letting go opens the highlighted row, so only the keyboard moves the
// highlight and the mouse picks by clicking. Follows main's altSession: open, cycle, alt-up and search below.
let altSession = false;
function hoverRow(r) {
  if (altSession || !mouseMoved || sel === r.key) return;
  sel = r.key;
  markSel();
}

// Most recently used first (main's activation history); a window it never saw sorts last.
const rank = (hwnd) => { const i = (model.recent || []).indexOf(hwnd); return i < 0 ? 1e9 : i; };
const latest = (wins) => wins.reduce((a, b) => (rank(b.hwnd) < rank(a.hwnd) ? b : a));

// Split screen (main + src/snap.js): each layout is a row in a "Split screen" column, first, only while
// there are any, and brings all of its windows back. To tell two layouts apart without more words, each
// has a color, and every window of it carries a small map of the layout in that color with its own
// slot filled: blue pair vs orange pair, left vs right. slotOf: hwnd -> { layout, slot }.
const LAYOUT_COLORS = ['#7aa2ff', '#f2b45c', '#6fd3a0', '#e48ad6'];
const SPLIT = { id: 'layouts', name: 'Split screen', apps: [] };
let slotOf = new Map();
function layoutGlyph(l, own) {
  const c = LAYOUT_COLORS[l.color % LAYOUT_COLORS.length];
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 14');
  svg.classList.add('glyph');
  for (const s of l.slots) {
    const r = document.createElementNS(NS, 'rect');
    const at = { x: s.x * 20 + 0.75, y: s.y * 14 + 0.75, width: Math.max(1, s.w * 20 - 1.5), height: Math.max(1, s.h * 14 - 1.5), rx: 1.5 };
    for (const [k, v] of Object.entries(at)) r.setAttribute(k, v);
    r.setAttribute('stroke', c);
    r.setAttribute('fill', !own || s.hwnd === own ? c : 'none');
    if (!own) r.setAttribute('fill-opacity', '0.35');
    svg.append(r);
  }
  return svg;
}

// Rows are the navigable stops. Multi-window apps get a header row plus one row per window.
// The music app isn't a group, but it's the last column for Tab / arrows / search (drawn as the
// music strip). No music provider: no strip, no column.
function buildCols() {
  const byHwnd = new Map(model.groups.flatMap((g) => g.apps).concat(model.music || []).flatMap((app) => app.windows.map((win) => [win.hwnd, { app, win }])));
  slotOf = new Map();
  const split = (model.layouts || []).map((layout) => {
    const parts = layout.slots.filter((s) => byHwnd.has(s.hwnd)).map((slot) => ({ ...byHwnd.get(slot.hwnd), slot }));
    for (const p of parts) slotOf.set(p.win.hwnd, layout);
    return { key: `l:${layout.id}`, kind: 'layout', group: SPLIT, layout, parts };
  }).filter((r) => r.parts.length >= 2);
  // col.group: the group a column belongs to, kept on the array so empty groups still render (drop targets).
  cols = model.groups
    .filter((g) => g.id !== 'other' || g.apps.length)
    .map((g) => Object.assign(g.apps.flatMap((app) => {
      if (!app.running) return [{ key: `app:${app.id}`, app, group: g, kind: 'closed' }];
      if (app.windows.length === 1) return [{ key: `w:${app.windows[0].hwnd}`, app, group: g, kind: 'single', win: app.windows[0] }];
      return [
        { key: `app:${app.id}`, app, group: g, kind: 'multi', win: latest(app.windows) }, // Enter: its most recent window
        ...app.windows.map((win) => ({ key: `w:${win.hwnd}`, app, group: g, kind: 'sub', win })),
      ];
    }), { group: g }));
  if (split.length) cols.unshift(Object.assign(split, { group: SPLIT }));
  const m = model.music;
  if (!m) return;
  const strip = { id: 'music', name: m.name };
  cols.push(Object.assign([m.running
    ? { key: `w:${m.windows[0].hwnd}`, app: m, group: strip, kind: 'single', win: m.windows[0] }
    : { key: `app:${m.id}`, app: m, group: strip, kind: 'closed' }], { group: strip }));
}

const q = () => $filter.value.trim().toLowerCase();
const names = (r) => (r.parts ? r.parts.map((p) => p.app) : [r.app]).flatMap((a) => [a.name, ...(a.aliases || [])]).map((n) => n.toLowerCase()); // aliases: nicknames ("arc" finds Dia)
const titles = (r) => (r.parts ? r.parts.map((p) => p.win.title).join(' ') : r.win?.title || '');
const isMatch = (r) => !q() || `${names(r).join(' ')} ${titles(r)}`.toLowerCase().includes(q());
const allRows = () => cols.flat();
const pos = () => {
  for (let c = 0; c < cols.length; c++) {
    const r = cols[c].findIndex((x) => x.key === sel);
    if (r >= 0) return [c, r];
  }
  return [0, -1];
};

function render() {
  buildCols();
  const has = (k) => allRows().some((r) => r.key === k);
  if (!has(sel)) sel = fallbackSel.find(has) ?? allRows()[0]?.key ?? null;
  if (armed !== sel) armed = null; // its row went away
  $groups.replaceChildren();
  const dnd = model.socialMode === 'dnd';
  for (const col of cols) {
    const g = col.group;
    if (!g || g.id === 'music') continue;
    const box = h('div', 'group');
    if (g === SPLIT) { // not a real group: no count, no renaming, nothing drops into it
      box.classList.add('split');
      box.append(h('h2', null, g.name));
      for (const r of col) box.append(rowEl(r));
      $groups.append(box);
      continue;
    }
    box.dataset.group = g.id;
    if (dnd && g.ping) box.classList.add('social-dnd');
    const head = h('h2', null, g.name);
    const open = g.apps.filter((a) => a.running).length;
    const small = h('small', null, `${open}/${g.apps.length}`);
    if (g.ping) {
      const tag = h('span', 'mode-tag', { dnd: 'DND', ping: 'Ping' }[model.socialMode]);
      small.prepend(tag, ' · ');
    }
    head.append(small);
    box.append(head);
    for (const r of col) box.append(rowEl(r));
    if (!col.length) box.append(h('div', 'empty', 'Drop apps here'));
    decorateGroup(head, g);
    $groups.append(box);
  }
  // The drop zones for a dragged app float over the groups (shown only during a drag): no column
  // of their own, so starting a drag never squeezes the others out from under the cursor.
  document.querySelector('.zones')?.remove();
  document.getElementById('panel').append(zonesEl(!$groups.querySelector('[data-group="other"]')));
  renderMusic();
  renderEvent();
  markMirrors();
  for (const b of document.querySelectorAll('#modes button')) b.classList.toggle('on', b.dataset.mode === model.socialMode);
  document.getElementById('voice').classList.toggle('on', !!model.voice); // voiceHints() is null while voice is off
  const side = Object.entries(SIDE).filter(([k]) => model.panels[k] && (k !== 'music' || model.music)).map(([, name]) => name);
  // A count, not the names: the button keeps its width as panels go on and off, so nothing shifts.
  const $side = document.getElementById('side');
  $side.textContent = side.length ? `${side.length} on` : 'Off';
  $side.title = side.length ? `On the right edge: ${side.join(', ')}` : 'Nothing on the right edge';
  document.querySelector('.row.sel')?.scrollIntoView({ block: 'nearest' });
}

// A layout row: its map, its windows' titles in reading order, and their apps.
function layoutRowEl(r) {
  const el = h('div', 'row layout');
  if (r.key === sel) el.classList.add('sel');
  if (!isMatch(r)) el.classList.add('dim');
  const icon = h('div', 'icon');
  icon.append(layoutGlyph(r.layout));
  const text = h('div', 'text');
  text.append(h('div', 'name', r.parts.map((p) => cleanTitle(p.win.title, p.app.name) || p.app.name).join(' · ')));
  text.append(h('div', 'sub', [...new Set(r.parts.map((p) => p.app.name))].join(' · ')));
  el.append(icon, text);
  el.title = 'Brings back the whole split screen';
  el.onclick = () => { sel = r.key; go(r); };
  el.onmousemove = () => hoverRow(r);
  el.dataset.key = r.key;
  return el;
}

function rowEl(r) {
  if (r.kind === 'layout') return layoutRowEl(r);
  const el = h('div', `row ${r.kind === 'closed' ? 'closed' : ''} ${r.kind === 'sub' ? 'win' : ''}`);
  if (r.win?.minimized && r.kind === 'sub') el.classList.add('min');
  if (r.key === sel) el.classList.add('sel');
  if (!isMatch(r)) el.classList.add('dim');
  const text = h('div', 'text');
  if (r.kind === 'sub') {
    text.append(h('div', 'name', cleanTitle(r.win.title, r.app.name)));
  } else {
    el.append(iconEl(r.app.id, r.app.name, model.icons, model.tints));
    if (r.kind !== 'closed') el.append(h('span', 'live'));
    text.append(h('div', 'name', r.app.name));
    const sub = r.kind === 'closed' ? 'Not open · Enter to launch'
      : r.kind === 'multi' ? `${r.app.windows.length} windows`
      : cleanTitle(r.win.title, r.app.name);
    if (sub && sub !== r.app.name && r.key !== armed) text.append(h('div', 'sub', sub));
  }
  if (r.key === armed) { el.classList.add('armed'); text.append(h('div', 'sub', armText(r))); }
  el.append(text);
  const lay = r.win && r.kind !== 'multi' && slotOf.get(r.win.hwnd);
  if (lay) el.append(layoutGlyph(lay, r.win.hwnd));
  if (r.win && r.win.hwnd === foreground && r.kind !== 'multi') el.append(h('span', 'here', 'here'));
  if (r.kind !== 'sub') {
    if (r.app.unread) el.append(h('span', 'badge', r.app.unread));
    else if (r.app.pinged) el.append(h('span', 'dot'));
  }
  el.onclick = (e) => { if (e.target.closest('input')) return; sel = r.key; go(r); };
  el.onmousemove = () => hoverRow(r);
  el.oncontextmenu = (e) => {
    e.preventDefault();
    cubby.send('context', { ...appInfo(r), hwnd: r.win && r.kind !== 'multi' ? r.win.hwnd : 0 });
  };
  el.dataset.key = r.key;
  el.dataset.app = r.app.id;
  el.onpointerdown = (e) => pressApp(e, r);
  return el;
}

function markSel() {
  if (armed && armed !== sel) disarmRow(); // highlight moved off the armed row
  for (const el of document.querySelectorAll('[data-key]')) el.classList.toggle('sel', el.dataset.key === sel);
  markMirrors();
  document.querySelector('.row.sel')?.scrollIntoView({ block: 'nearest' });
}

// The mirror cursor: a window of a split screen and its layout row light up together, whichever one is
// highlighted, so the link shows without leaning on colors (there are only four).
function markMirrors() {
  const r = allRows().find((x) => x.key === sel);
  const lay = r && (r.kind === 'layout' ? r.layout : r.win && r.kind !== 'multi' && slotOf.get(r.win.hwnd));
  const keys = new Set(!lay ? [] : r.kind === 'layout' ? r.parts.map((p) => `w:${p.win.hwnd}`) : [`l:${lay.id}`]);
  for (const el of document.querySelectorAll('[data-key]')) el.classList.toggle('mirror', keys.has(el.dataset.key));
}

function renderMusic() {
  const m = model.music;
  $music.replaceChildren();
  $music.style.visibility = m ? '' : 'hidden'; // keeps its footer space, so the hints stay right-aligned
  if (!m) return;
  const r = cols.at(-1)[0];
  $music.className = m.running ? '' : 'off';
  $music.dataset.key = r.key;
  $music.onpointerdown = (e) => pressApp(e, r); // can be picked up, but not dropped anywhere
  $music.classList.toggle('sel', r.key === sel);
  $music.classList.toggle('dim', !isMatch(r));
  $music.classList.toggle('armed', r.key === armed);
  $music.onmousemove = () => hoverRow(r);
  $music.append(iconEl(m.id, m.name, model.icons, model.tints));
  const now = h('div', 'now');
  const [artist, ...song] = (m.nowPlaying || '').split(' - ');
  now.append(h('div', 'name', m.nowPlaying ? song.join(' - ') || artist : `${m.name} · ${m.running ? 'paused' : 'not open'}`));
  now.append(h('div', 'sub', r.key === armed ? armText(r) : m.nowPlaying ? artist : m.running ? 'Nothing playing' : 'Click to open'));
  now.onclick = () => (m.running ? cubby.send('activate', m.windows[0].hwnd) : cubby.send('launch', m.id));
  $music.append(now);
  if (m.running) {
    const ctl = h('div', 'ctl');
    const keys = model.keys;
    for (const [k, label, key] of [['prev', '⏮', keys.musicPrev], ['play', '⏯', keys.musicPlay], ['next', '⏭', keys.musicNext]]) {
      const b = h('button', null, label);
      b.title = `${{ prev: 'Previous', play: 'Play / pause', next: 'Next' }[k]}${key ? ` (${key}, works anywhere)` : ''}`;
      b.onclick = () => { cubby.send('media', k); setTimeout(() => $filter.focus(), 0); };
      ctl.append(b);
    }
    $music.append(ctl);
  }
}

// Next calendar event (features/calendar.js), next to the music. Click: the calendar app.
function renderEvent() {
  const e = model.nextEvent;
  const $event = document.getElementById('event');
  $event.hidden = !e;
  if (!e) return;
  const now = Date.now();
  const t = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: model.clock?.hour12 });
  const days = Math.round((new Date(e.start).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  const mins = Math.ceil((e.start - now) / 60000);
  const when = e.start <= now ? `Now · until ${t(e.end)}`
    : mins <= 60 ? `In ${mins} min · ${t(e.start)}`
    : `${days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(e.start).toLocaleDateString(undefined, { weekday: 'short' })} ${t(e.start)}`;
  // The closer it is, the louder it glows: an hour out, 30 minutes, 15 minutes.
  $event.className = e.start <= now ? 'now' : mins <= 15 ? 'urgent' : mins <= 30 ? 'sooner' : mins <= 60 ? 'soon' : '';
  $event.title = [e.title, when, e.location].filter(Boolean).join('\n');
  const text = h('div', 'text');
  text.style.minWidth = '0';
  text.append(h('div', 'name', e.title), h('div', 'sub', [when, e.location].filter(Boolean).join(' · ')));
  $event.replaceChildren(h('span', 'when'), text);
  const app = e.app && model.groups.flatMap((g) => g.apps).find((a) => a.id === e.app);
  $event.onclick = () => { if (app?.running) cubby.send('activate', app.windows[0].hwnd); else if (app) cubby.send('launch', app.id); };
}

function go(r) {
  if (r.kind === 'layout') cubby.send('activate-layout', r.layout.id);
  else if (r.kind === 'closed') cubby.send('launch', r.app.id, r.app.launch);
  else cubby.send('activate', r.win.hwnd);
}

// Tab / hotkey: next OPEN window (closed apps, multi headers and split-screen rows skipped: the layout
// rides along as the mirror cursor, so a split screen of two is two stops), in the board's order, or most
// recent first (Settings: tabOrder 'recent', like Windows).
function cycle(dir) {
  const stops = allRows().filter((r) => (r.kind === 'single' || r.kind === 'sub') && isMatch(r));
  if (model.tabOrder === 'recent') stops.sort((a, b) => rank(a.win.hwnd) - rank(b.win.hwnd));
  if (!stops.length) return;
  const i = stops.findIndex((r) => r.key === sel);
  sel = stops[(i + dir + stops.length) % stops.length].key;
  markSel();
}

function move(dc, dr) {
  let [c, r] = pos();
  if (dr) {
    const col = cols[c];
    for (let i = r + dr; i >= 0 && i < col.length; i += dr) if (isMatch(col[i])) { sel = col[i].key; break; }
  } else {
    for (let n = c + dc; n >= 0 && n < cols.length; n += dc) {
      const options = cols[n].map((x, i) => [x, i]).filter(([x]) => isMatch(x));
      if (!options.length) continue;
      // Land on the row closest to the current height.
      sel = options.reduce((a, b) => (Math.abs(b[1] - r) < Math.abs(a[1] - r) ? b : a))[0].key;
      break;
    }
  }
  markSel();
}

document.addEventListener('keydown', (e) => {
  const k = e.key;
  if (k === 'Escape') { if (armed) disarmRow(); else if (q()) { $filter.value = ''; render(); } else cubby.send('hide'); }
  else if (k === 'Tab') cycle(e.shiftKey ? -1 : 1);
  else if (k === 'ArrowRight') move(1, 0);
  else if (k === 'ArrowLeft') move(-1, 0);
  else if (k === 'ArrowDown') move(0, 1);
  else if (k === 'ArrowUp') move(0, -1);
  else if (k === 'Enter') { if (armed) closeSelected(); else goSelected(); }
  else if (isDeleteKey(e)) closeSelected();
  else return;
  e.preventDefault();
});

function goSelected() {
  const r = allRows().find((x) => x.key === sel);
  if (r) go(r);
}

// ---- Delete closes the highlighted app (docs/09-delete-to-close-plan.md) -------------------
// Only when the search box has nothing to delete that way. mac's "delete" key sends Backspace.
const isMac = /Mac/.test(navigator.platform);
// A held key (autorepeat) or a modified one (Cmd/Option+Backspace edit text) never closes anything.
const isDeleteKey = (e) => !e.repeat && !(e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) && ((e.key === 'Delete' && $filter.selectionStart === $filter.value.length && $filter.selectionEnd === $filter.value.length)
  || (isMac && e.key === 'Backspace' && !$filter.value));
const deleteKey = () => model?.deleteKey || { confirm: true, quit: false };
const armText = (r) => `${deleteKey().quit ? `Quit ${r.app.name}?` : 'Close?'} Delete again or Enter`;
let armTimer;
function closeSelected() {
  const r = allRows().find((x) => x.key === sel);
  if (!r || r.kind === 'closed' || r.kind === 'layout') return;
  clearTimeout(armTimer);
  if (armed === r.key || !deleteKey().confirm) {
    armed = null;
    // When the row goes away, stay where you were (the app's own row, else a neighbour), not the top-left row.
    const col = cols.find((c) => c.includes(r));
    const i = col.indexOf(r);
    fallbackSel = [`app:${r.app.id}`, col[i + 1]?.key, col[i - 1]?.key];
    cubby.send('close-row', { hwnds: r.kind === 'multi' ? r.app.windows.map((w) => w.hwnd) : [r.win.hwnd] });
  } else {
    armed = r.key;
    armTimer = setTimeout(disarmRow, 3000);
  }
  render();
}
function disarmRow() {
  clearTimeout(armTimer);
  if (!armed) return;
  armed = null;
  if (rendersHeld()) pendingRender = true; else render();
}

$filter.addEventListener('input', () => {
  armed = null; // typing disarms
  // App name beats window title (a chat app showing "#announcements" must not win "nt" over an app named nt),
  // then open windows beat closed apps, then layout order (sort is stable).
  const name = (r) => { const n = names(r); return n.some((x) => x.startsWith(q())) ? 0 : n.some((x) => x.includes(q())) ? 1 : 2; };
  const shut = (r) => (r.kind === 'closed' || r.kind === 'multi' || r.kind === 'layout' ? 1 : 0);
  const best = allRows().filter(isMatch).sort((a, b) => name(a) - name(b) || shut(a) - shut(b))[0];
  if (best) sel = best.key;
  render();
});

document.getElementById('backdrop').onclick = () => cubby.send('hide');

document.getElementById('open-all').onclick = () => cubby.send('open-all');
// Close All needs a second click within 3s.
const $close = document.getElementById('close-all');
let closeTimer;
const closeLabel = () => model?.labels?.closeAll || 'Close all';
$close.onclick = () => {
  if ($close.classList.contains('armed')) { disarm(); cubby.send('close-all'); return; }
  const n = model.groups.filter((g) => g.id !== 'other').flatMap((g) => g.apps).concat(model.music || []).filter((a) => a.running).length;
  $close.querySelector('.label').textContent = `${model?.labels?.closeVerb || 'Close'} ${n} apps?`;
  $close.classList.add('armed');
  closeTimer = setTimeout(disarm, 3000);
};
function disarm() { clearTimeout(closeTimer); $close.classList.remove('armed'); $close.querySelector('.label').textContent = closeLabel(); }
for (const b of document.querySelectorAll('#modes button')) {
  b.onclick = () => { cubby.send('social-mode', b.dataset.mode); setTimeout(() => $filter.focus(), 0); };
}
document.getElementById('voice').onclick = () => { cubby.send('voice', !model.voice); setTimeout(() => $filter.focus(), 0); };
document.getElementById('settings').onclick = () => cubby.send('open-setup', 'settings');
// Side panels toggle independently from a dropdown (main's menu, the same list as the tray menu's).
const SIDE = { clock: 'Clock', socials: 'Socials', music: 'Music' };
document.getElementById('side').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  cubby.send('side-menu', { x: Math.round(r.left), y: Math.round(r.bottom + 4) });
};

const $panel = document.getElementById('panel');
cubby.on('open', (m) => {
  disarm();
  clearTimeout(armTimer);
  armed = null;
  fallbackSel = [];
  editsReset();
  model = m;
  foreground = m.foreground;
  $filter.value = '';
  mouseMoved = false;
  lastXY = null;
  altSession = !!m.altSession;
  sel = `w:${foreground}`; // start on "you are here"
  setHints(m.altSession);
  // Held invisible until the window is on screen ('shown'), so the whole animation is seen.
  document.body.classList.toggle('still', m.animate === false);
  opening = true;
  $panel.style.animation = 'none';
  $panel.style.opacity = '0';
  render();
  // Opened with Alt held: pre-select the previous app so a quick Alt+Tab tap goes back, like Windows.
  // More Tabs continue in group order from there. No known previous app -> next open app.
  if (m.altSession) {
    if (allRows().some((r) => r.key === `w:${m.previous}`)) { sel = `w:${m.previous}`; markSel(); }
    else cycle(1);
  }
  $filter.focus();
});
let shownAt = 0, openTimer;
function opened() {
  clearTimeout(openTimer);
  if (!opening) return;
  opening = false;
  releaseRender();
}
$panel.addEventListener('animationend', (e) => { if (e.target === $panel) opened(); });
cubby.on('shown', () => {
  const at = ++shownAt;
  requestAnimationFrame(() => {
    if (at !== shownAt) return;
    $panel.style.opacity = '';
    $panel.style.animation = '';
    clearTimeout(openTimer);
    if (document.body.classList.contains('still')) return opened();
    openTimer = setTimeout(opened, 300); // in case animationend never comes
  });
});
// main is about to hide the window: blank it first, so the next open doesn't flash this frame.
cubby.on('blank', () => {
  ++shownAt;
  opened();
  $panel.style.animation = 'none';
  $panel.style.opacity = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => cubby.send('blanked')));
});
// Alt released during an Alt+Tab session: switch to the highlighted app. The session ends here, as in
// main, so a tray that stays open (nothing to open, or that window is gone) follows the mouse again.
cubby.on('alt-up', () => { altSession = false; goSelected(); });
// Alt+~ (also mid-Alt+Tab): stay open for typing.
cubby.on('search', () => { altSession = false; setHints(false); $filter.focus(); });

// Key labels come from config (model.keys, e.g. switch "Alt+Tab", search "Alt+~").
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const kbd = (s) => `<kbd>${esc(s)}</kbd>`;
const splitKey = (label) => { const p = (label || '').split('+'); const key = p.pop(); return { mods: p.join('+'), key }; };
function setHints(alt) {
  const sw = splitKey(model.keys.switch);
  const search = splitKey(model.keys.search);
  const mod = sw.mods || 'Alt';
  document.getElementById('hints').innerHTML = alt
    ? `${kbd(sw.key || 'Tab')} next ${kbd('Shift')}${kbd(sw.key || 'Tab')} back · let go of ${kbd(mod)} to switch${search.key && search.mods === mod ? ` · ${kbd(search.key)} to search instead` : ''}`
    : `type to search ${kbd('←')}${kbd('→')} groups ${kbd('↑')}${kbd('↓')} apps ${kbd('Enter')} go ${kbd('Del')} ${deleteKey().quit ? 'quit' : 'close'} ${kbd('Esc')} hide`;
  $filter.placeholder = alt ? `Let go of ${mod} to switch` : 'Type to jump…';
  const v = model.voice;
  document.getElementById('open-all').title = `Launch every app in your groups that isn't open${v ? ` (voice: "${v.openAll}")` : ''}`;
  document.getElementById('close-all').title = `Close every app in your groups, click twice${v ? ` (voice: "${v.closeAll}")` : ''}`;
  if (!$close.classList.contains('armed')) $close.querySelector('.label').textContent = closeLabel();
}
cubby.on('model', (m) => { model = { ...m, foreground }; if (rendersHeld()) pendingRender = true; else render(); });
cubby.on('cycle', (d) => { altSession = true; cycle(d); }); // the switch key, so Alt is down

// =====================================================================================
// Editing groups (docs/05-drag-to-group.md): drag apps between groups, keyboard moves, inline
// group naming / renaming, undo + redo. Pointer events, and only clientX/clientY: the tray can sit
// on a monitor with a negative origin and another scale, so screen coordinates mean nothing here.
// Edits are requests to main (move-app, undo, ...). The rows only change when the new model
// comes back, so what you see is always what was saved.
// =====================================================================================

const DRAG_PX = 6;
let drag = null;          // { kind: 'app'|'group', ..., active }
let dragInfo = null;      // from main: { id, category } for the app being dragged
let naming = null;        // { info, zone, input }: the new-group name field
let renaming = null;      // { input }: a group name or app nicknames field is open
let pendingRender = false;
let suppressClick = false;

// opening: no rebuilds during the opening animation. Main pushes a model every second and on focus
// changes (showing the tray is one), and a rebuild mid-animation re-draws the whole panel: a dropped frame.
let opening = false;
const rendersHeld = () => !!(opening || drag?.active || naming || renaming);
function releaseRender() {
  if (rendersHeld() || !pendingRender) return;
  pendingRender = false;
  render();
}
function editsReset() {
  endPointer();
  naming = renaming = null; // the render that follows 'open' rebuilds the zones card
  pendingRender = false;
  clearTimeout(editToastTimer);
  $editToast.hidden = true;
}

// ---- Drag: apps and group headers ----------------------------------------------------

const appInfo = (r) => ({ id: r.app.id, name: r.app.name, exePath: r.app.exePath, bundleId: r.app.bundleId, appId: r.app.appId, title: (r.win || r.app.windows[0])?.title || '', running: r.app.running });

function pressApp(e, r) {
  if (e.button !== 0 || drag || e.target.closest('button, input')) return;
  const denied = r.group.id === 'music'; // the music app lives in the strip
  if (r.kind === 'closed' && r.group.id === 'other') return; // closed apps only drag from a group
  drag = { kind: 'app', r, info: appInfo(r), denied, x0: e.clientX, y0: e.clientY, active: false, pointerId: e.pointerId, srcKey: r.key, grab: grabAt(e) };
  armPointer();
}

function pressGroup(e, g) {
  if (e.button !== 0 || drag || e.target.closest('input')) return;
  drag = { kind: 'group', g, x0: e.clientX, y0: e.clientY, active: false, pointerId: e.pointerId, grab: grabAt(e) };
  armPointer();
}

// Where in the pressed element the pointer grabbed it: the ghost keeps that spot under the cursor.
const grabAt = (e) => { const b = e.currentTarget.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };

function armPointer() {
  suppressClick = false; // a new press is a new gesture
  document.addEventListener('pointermove', onDragMove);
  document.addEventListener('pointerup', onDragUp);
  document.addEventListener('pointercancel', cancelDrag);
}

function endPointer() {
  document.removeEventListener('pointermove', onDragMove);
  document.removeEventListener('pointerup', onDragUp);
  document.removeEventListener('pointercancel', cancelDrag);
  if (drag?.ghost) drag.ghost.remove();
  if (drag?.line) drag.line.remove();
  clearMarks();
  if (!naming) document.querySelector('.zones')?.classList.remove('open');
  document.body.classList.remove('dragging', 'denied');
  for (const el of document.querySelectorAll('.drag-src')) el.classList.remove('drag-src');
  try { if (drag?.active) document.body.releasePointerCapture(drag.pointerId); } catch {}
  drag = null;
  scrollDir = 0;
}

function onDragMove(e) {
  if (!drag) return;
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < DRAG_PX) return;
    startDrag();
  }
  drag.x = e.clientX;
  drag.y = e.clientY;
  drag.ghost.style.transform = `translate(${drag.x - drag.grab.x}px, ${drag.y - drag.grab.y}px)`;
  const bar = $groups.getBoundingClientRect();
  scrollDir = overZones(drag.x, drag.y) ? 0 : drag.x < bar.left + 48 ? -1 : drag.x > bar.right - 48 ? 1 : 0;
  updateTarget();
}

function startDrag() {
  drag.active = true;
  clearTimeout(editToastTimer);
  $editToast.hidden = true;
  try { document.body.setPointerCapture(drag.pointerId); } catch {}
  document.body.classList.add('dragging');
  document.body.classList.toggle('denied', !!drag.denied);
  const ghost = h('div', 'ghost');
  if (drag.kind === 'app') {
    const { app } = drag.r;
    ghost.append(iconEl(app.id, app.name, model.icons, model.tints), h('span', null, app.name));
    for (const el of document.querySelectorAll(`[data-app="${CSS.escape(app.id)}"]`)) el.classList.add('drag-src');
    if (drag.r.group.id === 'music') $music.classList.add('drag-src');
    dragInfo = null;
    cubby.send('drag-start', drag.info);
    if (!drag.denied) addZones();
  } else {
    ghost.append(h('span', null, drag.g.name));
    document.querySelector(`.group[data-group="${CSS.escape(drag.g.id)}"]`)?.classList.add('drag-src');
    cubby.send('drag-start', { id: `group:${drag.g.id}` }); // holds the tray open and the model still
  }
  document.body.append(ghost);
  drag.ghost = ghost;
  // The ghost is smaller than a row: keep the grab point inside it so it never drifts off the cursor.
  const b = ghost.getBoundingClientRect();
  drag.grab = { x: Math.min(drag.grab.x, b.width - 12), y: Math.min(drag.grab.y, b.height / 2) };
  scrollTick();
}

// The extra drop targets for an app: a new group, and Other when there's no such column. A card
// docked to the bottom-right corner of the groups area, over the columns, shown only while an app
// is dragged: it takes no space, so the columns never move. Rendered with the groups (render()).
function zonesEl(withOther) {
  const box = h('div', 'zones');
  const zone = (id, label, sub) => {
    const z = h('div', 'group zone');
    z.dataset.group = id;
    z.append(h('div', 'zone-label', label), h('div', 'zone-sub', sub));
    box.append(z);
  };
  if (withOther) zone('other', 'Other', 'Drop to take it out of its group');
  zone('new', '+ New group', 'Drop to name it');
  return box;
}
function addZones() {
  const zones = document.querySelector('.zones');
  if (!zones) return;
  // Measured from #panel (the card's containing block), clear of the groups' scrollbars.
  const p = document.getElementById('panel').getBoundingClientRect();
  const g = $groups.getBoundingClientRect();
  zones.style.right = `${Math.round(p.right - g.right) + 14}px`;
  zones.style.bottom = `${Math.round(p.bottom - g.bottom) + 14}px`;
  zones.classList.add('open');
}
function overZones(x, y) {
  const zones = document.querySelector('.zones.open');
  const b = zones?.getBoundingClientRect();
  return !!b && x >= b.left && x < b.right && y >= b.top && y < b.bottom;
}

// Auto-scroll when the cursor sits near the left/right edge of the groups row.
let scrollDir = 0;
function scrollTick() {
  if (!drag?.active) return;
  if (scrollDir) {
    $groups.scrollLeft += scrollDir * 14;
    updateTarget();
  }
  requestAnimationFrame(scrollTick);
}

function clearMarks() {
  for (const el of document.querySelectorAll('.drop, .drop-before, .drop-end')) el.classList.remove('drop', 'drop-before', 'drop-end');
  if (drag?.line) drag.line.hidden = true;
}

// Which app the dragged one lands in front of, from the rows' vertical positions. A multi-window
// app is one block (header + its windows). before null = at the end.
function insertionPoint(col, y) {
  const blocks = new Map();
  for (const row of col.querySelectorAll('.row[data-app]')) {
    const b = row.getBoundingClientRect();
    const cur = blocks.get(row.dataset.app);
    blocks.set(row.dataset.app, { top: cur ? cur.top : b.top, bottom: b.bottom });
  }
  let last = null;
  for (const [id, b] of blocks) {
    if (y < (b.top + b.bottom) / 2) return { before: id, y: b.top - 1 };
    last = b;
  }
  return { before: null, y: last ? last.bottom + 1 : (col.querySelector('h2')?.getBoundingClientRect().bottom ?? col.getBoundingClientRect().top) };
}

function updateTarget() {
  clearMarks();
  drag.target = null;
  if (drag.denied) return;
  const col = document.elementFromPoint(drag.x, drag.y)?.closest('.group');
  if (!col || !col.dataset.group) return;
  const to = col.dataset.group;
  if (drag.kind === 'group') {
    if (to === 'other' || to === 'new') return;
    const cols = [...$groups.querySelectorAll('.group[data-group]')].filter((c) => !['other', 'new'].includes(c.dataset.group));
    const i = cols.indexOf(col);
    const rect = col.getBoundingClientRect();
    const beforeEl = drag.x < rect.left + rect.width / 2 ? col : cols[i + 1];
    if (beforeEl) beforeEl.classList.add('drop-before');
    else col.classList.add('drop-end');
    drag.target = { before: beforeEl ? beforeEl.dataset.group : null };
    return;
  }
  col.classList.add('drop');
  drag.target = { to, before: null };
  if (to === 'new' || to === 'other') return;
  const p = insertionPoint(col, drag.y);
  drag.target.before = p.before;
  drag.line = drag.line || h('div', 'drop-line');
  col.append(drag.line);
  drag.line.hidden = false;
  drag.line.style.top = `${p.y - col.getBoundingClientRect().top}px`;
}

function onDragUp() {
  if (!drag) return;
  if (!drag.active) return endPointer(); // a plain click: the row's own click handler runs
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 60);
  const { kind, g, info, target } = drag;
  endPointer();
  setTimeout(releaseRender, 0); // after any name field has opened
  if (kind === 'group') {
    if (target && target.before !== g.id) cubby.send('reorder-group', { id: g.id, before: target.before });
    return cubby.send('drag-end');
  }
  if (!target) return cubby.send('drag-end');
  if (target.to === 'new') return startNaming(info);
  cubby.send('move-app', { app: info, to: target.to, before: target.before });
  cubby.send('drag-end');
  setTimeout(() => $filter.focus(), 0);
}

function cancelDrag() {
  if (!drag) return;
  const was = drag.active;
  endPointer();
  if (was) cubby.send('drag-end');
  releaseRender();
}

document.addEventListener('click', (e) => {
  if (!suppressClick) return;
  suppressClick = false;
  e.stopPropagation();
  e.preventDefault();
}, true);

cubby.on('edits:info', (i) => {
  if (!drag?.active && !naming) return;
  dragInfo = i;
  if (naming && naming.info.id === i.id && !naming.input.dataset.touched && i.category) {
    naming.input.value = i.category;
    naming.input.select();
  }
});

// ---- New group: ask for a name, right on the dashed card ---------------------------------

function startNaming(info) {
  const zones = document.querySelector('.zones');
  const zone = zones?.querySelector('.zone[data-group="new"]');
  if (!zone) return cubby.send('drag-end');
  addZones();
  zones.classList.add('naming'); // the field takes the zones card; the Other zone steps aside
  zone.classList.add('naming');
  zone.replaceChildren();
  const input = h('input', 'name-field');
  input.placeholder = 'Group name';
  input.maxLength = 24;
  input.spellcheck = false;
  input.value = dragInfo && dragInfo.id === info.id ? dragInfo.category : ''; // the catalog's guess for this app
  zone.append(h('h2', null, 'New group'), input, h('div', 'zone-sub', 'Enter to create · Esc to cancel'));
  naming = { info, zone, input };
  const finish = (name) => {
    if (naming?.input !== input) return;
    naming = null;
    if (name) cubby.send('move-app', { app: info, newGroup: name });
    cubby.send('drag-end');
    $filter.focus();
    pendingRender = true; // puts the zones card back as it was (and picks up what arrived meanwhile)
    releaseRender();
  };
  input.oninput = () => { input.dataset.touched = '1'; };
  input.onkeydown = (e) => {
    e.stopPropagation(); // not the tray's own Enter / arrows
    if (e.key === 'Enter') { if (input.value.trim()) finish(input.value.trim()); e.preventDefault(); }
    else if (e.key === 'Escape') { finish(''); e.preventDefault(); }
  };
  input.onblur = () => setTimeout(() => finish(''), 0);
  input.focus();
  input.select();
}

// ---- Group headers: double-click to rename, right-click for the menu ---------------------

function decorateGroup(head, g) {
  if (g.id === 'other') return;
  head.title = 'Drag to reorder · double-click to rename · right-click for more';
  head.onpointerdown = (e) => pressGroup(e, g);
  head.ondblclick = () => startRename(g.id);
  head.oncontextmenu = (e) => { e.preventDefault(); cubby.send('group-context', g.id); };
}

function startRename(id) {
  const head = document.querySelector(`.group[data-group="${CSS.escape(id)}"] h2`);
  const g = model.groups.find((x) => x.id === id);
  if (!head || !g) return;
  inlineField(head.firstChild, 'name-field inline', g.name, 24, (name) => {
    if (name && name !== g.name) cubby.send('rename-group', { id, name });
  });
}

// Right-click an app > Nicknames: names search also matches, comma separated.
function startNicknames(id) {
  const app = model.groups.flatMap((g) => g.apps).find((a) => a.id === id);
  const name = document.querySelector(`.row[data-app="${CSS.escape(id)}"]:not(.win) .name`);
  if (!app || !name) return;
  const input = inlineField(name, 'name-field inline nick', (app.aliases || []).join(', '), 120, (text) => {
    if (text !== (app.aliases || []).join(', ')) cubby.send('set-aliases', { id, text });
  });
  input?.setAttribute('placeholder', `Nicknames for ${app.name}, e.g. arc, browser`);
}

// Swaps el for a text field; Enter or clicking away saves (onSave(trimmed text)), Esc cancels.
function inlineField(el, cls, value, max, onSave) {
  if (renaming) return null;
  const input = h('input', cls);
  input.value = value;
  input.maxLength = max;
  input.spellcheck = false;
  el.replaceWith(input);
  renaming = { input };
  const finish = (save) => {
    if (renaming?.input !== input) return;
    renaming = null;
    if (save) onSave(input.value.trim());
    pendingRender = true;
    releaseRender(); // puts the header text back (and picks up whatever arrived meanwhile)
    $filter.focus();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
  input.focus();
  input.select();
  return input;
}

cubby.on('edits:rename', ({ id }) => startRename(id));
cubby.on('edits:nicknames', ({ id }) => startNicknames(id));

// ---- Keyboard: Ctrl+Z / Ctrl+Y undo and redo, Ctrl+arrows move the selected app -------------
// Capture phase, so it wins over the tray's own arrow-key navigation. Cmd works the same as Ctrl.

function keyMove(key) {
  const r = allRows().find((x) => x.key === sel);
  if (!r || r.group.id === 'music' || !model) return;
  const groups = model.groups.filter((g) => g.id !== 'other');
  const here = groups.findIndex((g) => g.id === r.group.id); // -1: in Other
  const apps = r.group.apps;
  const i = apps.findIndex((a) => a.id === r.app.id);
  let to = r.group.id;
  let before;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const target = key === 'ArrowLeft' ? (here < 0 ? groups.at(-1) : groups[here - 1]) : groups[here + 1];
    if (!target || here < 0 && key === 'ArrowRight') return;
    to = target.id;
    before = target.apps[Math.min(i, target.apps.length)]?.id ?? null; // same height in the next group
  } else {
    if (here < 0) return; // Other isn't ordered
    if (key === 'ArrowUp' && i > 0) before = apps[i - 1].id;
    else if (key === 'ArrowDown' && i < apps.length - 1) before = apps[i + 2]?.id ?? null;
    else return;
  }
  cubby.send('move-app', { app: appInfo(r), to, before });
}

document.addEventListener('keydown', (e) => {
  if (e.target.classList?.contains('name-field')) return; // the field handles its own keys
  if (drag?.active) {
    if (e.key === 'Escape') cancelDrag();
    e.preventDefault();
    return e.stopImmediatePropagation();
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') {
    const a = document.activeElement;
    if (a && a.tagName === 'INPUT' && a.value) return; // undoing typing, not groups
    cubby.send(k === 'y' || e.shiftKey ? 'redo' : 'undo');
  } else if (e.key.startsWith('Arrow') && !e.shiftKey) keyMove(e.key);
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

// ---- Toast: what just changed, with Undo for a few seconds -------------------------------

const $editToast = h('div', 'edit-toast');
$editToast.hidden = true;
document.getElementById('panel').append($editToast);
let editToastTimer;

cubby.on('edits:done', ({ kind, text, note, canUndo }) => {
  $editToast.replaceChildren(h('span', 'msg', note ? `${text} · ${note}` : text));
  $editToast.className = `edit-toast ${kind}`;
  if (kind === 'edit' && canUndo) {
    const b = h('button', null, 'Undo');
    b.onclick = () => { cubby.send('undo'); $filter.focus(); };
    $editToast.append(b);
  }
  $editToast.hidden = false;
  clearTimeout(editToastTimer);
  editToastTimer = setTimeout(() => { $editToast.hidden = true; }, kind === 'edit' ? 5000 : kind === 'error' ? 6000 : 2500);
});

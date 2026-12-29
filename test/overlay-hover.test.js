// The mouse during Alt+Tab: letting go of Alt opens what Tab reached, wherever the pointer is.
// Runs the real src/overlay.js against a stand-in page: just enough DOM for its rows, no layout.
const assert = require('assert');
const { test } = require('node:test');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');

class El {
  constructor(tag) {
    Object.assign(this, { tag, id: '', className: '', children: [], parent: null, dataset: {}, listeners: {}, value: '', hidden: false });
    this.style = { setProperty() {} };
    const list = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: (c) => list().includes(c),
      add: (...cs) => { this.className = [...new Set([...list(), ...cs])].join(' '); },
      remove: (...cs) => { this.className = list().filter((c) => !cs.includes(c)).join(' '); },
      toggle: (c, on = !list().includes(c)) => { this.classList[on ? 'add' : 'remove'](c); return on; },
    };
  }
  append(...els) { for (const e of els) { if (e instanceof El) { e.remove(); e.parent = this; } this.children.push(e); } }
  prepend(...els) { const rest = this.children; this.children = []; this.append(...els); this.children.push(...rest); }
  replaceChildren(...els) { this.children = []; this.append(...els); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  setAttribute() {}
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  focus() {}
  scrollIntoView() {}
  // One compound selector (".row.sel", "[data-key]", "#music"); lists and descendants are split off below.
  is(sel) {
    return sel.match(/[.#]?[\w-]+|\[[^\]]+\]/g).every((p) => {
      if (p[0] === '.') return this.classList.contains(p.slice(1));
      if (p[0] === '#') return this.id === p.slice(1);
      if (p[0] !== '[') return this.tag === p;
      const [, key, value] = p.match(/^\[data-([\w-]+)(?:="(.*)")?\]$/);
      return key in this.dataset && (value === undefined || this.dataset[key] === value);
    });
  }
  within(sel) { for (let e = this; e; e = e.parent) if (e.is(sel)) return e; return null; }
  closest(list) { return list.split(',').map((s) => this.within(s.trim())).find(Boolean) || null; }
  querySelectorAll(list) {
    const all = this.children.filter((c) => c instanceof El).flatMap((c) => [c, ...c.querySelectorAll('*')]);
    if (list === '*') return all;
    return all.filter((e) => list.split(',').some((s) => {
      const parts = s.trim().split(/\s+/);
      return e.is(parts.at(-1)) && parts.slice(0, -1).every((p) => e.parent?.within(p));
    }));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const app = (id, hwnds) => ({ id, name: id, running: true, windows: hwnds.map((hwnd) => ({ hwnd, title: `${id} ${hwnd}` })) });

// Three open apps and the music app, with a split screen of windows 1 and 2. You are in 1, before that 2.
function openTray({ altSession }) {
  const body = new El('body');
  const byId = {};
  const add = (id, parent = body, tag = 'div') => { const e = new El(tag); e.id = id; byId[id] = e; parent.append(e); return e; };
  add('backdrop');
  const panel = add('panel');
  for (const id of ['groups', 'music', 'event', 'hints', 'modes', 'side', 'voice', 'settings', 'open-all']) add(id, panel);
  add('filter', panel, 'input');
  const label = new El('span');
  label.className = 'label';
  add('close-all', panel, 'button').append(label);

  const document = new El('document');
  document.append(body);
  Object.assign(document, { body, activeElement: null, getElementById: (id) => byId[id], createElement: (t) => new El(t), createElementNS: (_, t) => new El(t) });

  const sent = [];
  const handlers = {};
  const later = () => 0; // nothing here waits for a timer or a frame
  vm.runInNewContext(`${src('ui.js')}\n${src('overlay.js')}`, {
    document,
    navigator: { platform: 'Win32' },
    setTimeout: later, clearTimeout: later, requestAnimationFrame: later,
    cubby: { on: (channel, fn) => { handlers[channel] = fn; }, send: (...args) => sent.push(args) },
  });

  handlers.open({
    altSession, foreground: 1, previous: 2, recent: [1, 2, 3, 9],
    groups: [{ id: 'work', name: 'Work', apps: [app('chatter', [1]), app('webby', [2]), app('surfer', [3])] }],
    layouts: [{ id: 7, color: 0, slots: [{ hwnd: 1, x: 0, y: 0, w: 0.5, h: 1 }, { hwnd: 2, x: 0.5, y: 0, w: 0.5, h: 1 }] }],
    music: app('tunes', [9]),
    keys: { switch: 'Alt+Tab', search: 'Alt+~' }, panels: {}, labels: {}, socialMode: 'ping',
  });

  const row = (key) => document.querySelector(`[data-key="${key}"]`);
  let x = 100;
  return {
    main: (channel, ...args) => handlers[channel](...args),
    row,
    selected: () => document.querySelectorAll('.sel').map((e) => e.dataset.key),
    // A real move over a row: the row hears each event before the document does.
    hover(key) {
      for (let i = 0; i < 3; i++) {
        const e = { screenX: x += 5, screenY: 100, target: row(key) };
        row(key).onmousemove?.(e);
        for (const fn of document.listeners.mousemove || []) fn(e);
      }
    },
    click: (key) => row(key).onclick({ target: row(key) }),
    // What the tray asked main to open, by message and window or layout.
    opened: () => sent.filter(([c]) => ['activate', 'activate-layout', 'launch'].includes(c)).map(([c, id]) => [c, id]),
  };
}

test('Alt+Tab: letting go of Alt opens the tabbed window, not the one under the mouse', () => {
  const tray = openTray({ altSession: true });
  tray.main('cycle', 1); // from the previous window (2) to 3
  assert.deepStrictEqual(tray.selected(), ['w:3']);
  tray.hover('w:1');
  assert.deepStrictEqual(tray.selected(), ['w:3'], 'the highlight stays where Tab put it');
  tray.main('alt-up');
  assert.deepStrictEqual(tray.opened(), [['activate', 3]]);
});

test('Alt+Tab: a quick tap still goes back when the mouse moves', () => {
  const tray = openTray({ altSession: true });
  tray.hover('w:3');
  tray.main('alt-up');
  assert.deepStrictEqual(tray.opened(), [['activate', 2]]);
});

test('Alt+Tab: the music strip and split-screen rows do not take the highlight either', () => {
  for (const key of ['w:9', 'l:7']) {
    const tray = openTray({ altSession: true });
    tray.main('cycle', 1);
    tray.hover(key);
    tray.main('alt-up');
    assert.deepStrictEqual(tray.opened(), [['activate', 3]], key);
  }
});

test('Alt+Tab in a tray that was opened to search follows the same rule', () => {
  const tray = openTray({ altSession: false });
  tray.main('cycle', 1); // main starts an Alt session with the first Tab
  tray.hover('w:3');
  tray.main('alt-up');
  assert.deepStrictEqual(tray.opened(), [['activate', 2]]);
});

test('Alt+Tab: a click opens what was clicked', () => {
  for (const [key, message] of [['w:1', ['activate', 1]], ['l:7', ['activate-layout', 7]]]) {
    const tray = openTray({ altSession: true });
    tray.main('cycle', 1);
    tray.hover(key);
    tray.click(key);
    assert.deepStrictEqual(tray.opened(), [message]);
  }
});

test('searching, with no Alt to let go of: hovering still moves the highlight (hover, then Delete)', () => {
  const tray = openTray({ altSession: false });
  tray.hover('w:3');
  assert.deepStrictEqual(tray.selected(), ['w:3']);

  const switched = openTray({ altSession: true });
  switched.main('search'); // Alt+~ mid-Alt+Tab
  switched.hover('w:3');
  assert.deepStrictEqual(switched.selected(), ['w:3']);
});

test('once Alt is let go the session is over: in a tray that stays open, hovering moves the highlight again', () => {
  const tray = openTray({ altSession: true });
  tray.main('alt-up'); // main ends its session here too; the tray stays up when that window is gone
  tray.hover('w:3');
  assert.deepStrictEqual(tray.selected(), ['w:3']);
});

test('hovered and selected look different, for rows and the music strip', () => {
  const css = src('overlay.css');
  const style = (selector) => css.split('\n').find((l) => l.startsWith(`${selector} {`))?.slice(selector.length).trim();
  for (const el of ['.row', '#music']) {
    assert.ok(style(`${el}:hover`), `${el} has a hover style`);
    assert.ok(style(`${el}.sel`), `${el} has a selected style`);
    assert.notStrictEqual(style(`${el}:hover`), style(`${el}.sel`));
    assert.ok(css.indexOf(`${el}:hover {`) < css.indexOf(`${el}.sel {`), `${el}: selected wins over hover`);
  }
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../src/renderer/panes.js', import.meta.url), 'utf8')
  .replace(/^export (?=function)/gm, '') +
  '\n({ setSplit, hasSecondaryChat, isRight, orientation, releaseSecondaryChat, reproportion, dropEdge, dockBounds, dockTarget, useWorkspace, updateRightControls })';

function loadPanes() {
  const window = Object.assign(new EventTarget(), { innerWidth: 1400, innerHeight: 900 });
  const document = new EventTarget();
  const messages = [];
  const opened = [];
  const menuRequests = [];
  const approvals = [];
  const notices = [];
  const timers = new Map();
  let queries = () => [];
  let port;
  class Channel {
    constructor() { port = this; }
    postMessage(message) { messages.push(message); }
    close() {}
  }
  function dataKey(name) {
    return name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  }
  class Element extends EventTarget {
    constructor() {
      super();
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.classes = new Set();
      this.classList = { add: value => this.classes.add(value), remove: value => this.classes.delete(value) };
      this.style = { setProperty(name, value) { this[name] = value; },
        getPropertyValue(name) { return this[name]; },
        removeProperty(name) { delete this[name]; } };
      this.rect = { left: 0, top: 0, width: 200, height: 100, right: 200 };
      this.textContent = '';
    }
    get isConnected() { return this === document.body || !!this.parentElement?.isConnected; }
    get offsetWidth() { return this.rect.width; }
    get firstChild() { return this.children[0] ?? null; }
    setAttribute(name, value) {
      if (name.startsWith('data-')) this.dataset[dataKey(name)] = value;
      else this.attributes.set(name, value);
    }
    getAttribute(name) {
      return (name.startsWith('data-') ? this.dataset[dataKey(name)] : this.attributes.get(name)) ?? null;
    }
    hasAttribute(name) { return this.getAttribute(name) !== null; }
    removeAttribute(name) {
      if (name.startsWith('data-')) delete this.dataset[dataKey(name)];
      else this.attributes.delete(name);
    }
    toggleAttribute(name, set) {
      if (set) this.setAttribute(name, '');
      else this.removeAttribute(name);
    }
    append(...children) {
      for (const node of children) {
        this.children.push(node);
        node.parentElement = this;
      }
    }
    getBoundingClientRect() { return this.rect; }
    getClientRects() { return this.hidden ? [] : [this.rect]; }
    closest() { return null; }
    matches() { return false; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    click() { this.dispatchEvent(new Event('click')); }
    focus() { document.activeElement = this; }
    blur() { document.activeElement = null; }
    setPointerCapture(id) { this.pointerId = id; }
    hasPointerCapture(id) { return this.pointerId === id; }
    releasePointerCapture() { this.pointerId = undefined; }
  }
  document.documentElement = new Element();
  document.body = new Element();
  document.createElement = () => new Element();
  document.getElementById = function find(id, root = this.body) {
    if (root.id === id) return root;
    for (const child of root.children) {
      const element = find.call(this, id, child);
      if (element) return element;
    }
    return null;
  };
  document.querySelectorAll = selector => queries(selector);
  document.querySelector = selector => document.querySelectorAll(selector)[0] ?? null;

  let view;
  window.addEventListener('secondary-chat-view-ready', event => { view = event.detail; });
  window.addEventListener('secondary-chat-open-request', event => opened.push(event.detail));
  window.addEventListener('secondary-chat-open-file', event => menuRequests.push(event.detail));
  window.addEventListener('secondary-chat-release-result', event => approvals.push(event.detail));
  const panes = runInNewContext(script, {
    window, document, BroadcastChannel: Channel, URL, Event, CustomEvent,
    KeyboardEvent: class extends Event { constructor(type, options) { super(type, options); this.key = options.key; } },
    PointerEvent: Event,
    crypto: { randomUUID }, CSS: { escape: value => value },
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  });
  window.addEventListener('secondary-chat-release-declined', () => notices.push('declined'));

  async function runTimer(ms) {
    const entry = [...timers].find(([, timer]) => timer.ms === ms);
    assert.ok(entry, 'missing timer at ' + ms);
    timers.delete(entry[0]);
    entry[1].fn();
    await Promise.resolve();
  }
  function pair(side, peer, id = opened.at(-1)) {
    window.dispatchEvent(new CustomEvent('secondary-chat-paired', { detail: { side, peer, id } }));
  }
  function receive(type, from, rest) {
    port.onmessage({ data: { ...rest, type, from, to: view } });
  }
  return { panes, document, window, Element, messages, opened, menuRequests, approvals, notices,
    pair, receive, view, runTimer, checkNodes: callback => { queries = callback; } };
}

test('an unrelated ready broadcast or a late result cannot claim a renderer', () => {
  const { panes, opened, receive, pair } = loadPanes();
  panes.setSplit('columns');
  receive('ready', 'unrelated');
  assert.equal(panes.hasSecondaryChat(), false);
  panes.setSplit(null);
  panes.setSplit('columns');
  pair('host', 'cancelled', opened[0]);
  assert.equal(panes.hasSecondaryChat(), false);
  pair('host', 'current');
  assert.equal(panes.hasSecondaryChat(), true);
  panes.setSplit(null);
  panes.setSplit('rows');
  assert.equal(opened.length, 2);
  assert.equal(panes.orientation(), 'rows');
});

test('a disconnected peer clears choosing state and returns Escape to the app', () => {
  const { panes, document, opened, receive, pair, window } = loadPanes();
  panes.setSplit('columns');
  pair('host', 'child');
  receive('start-pick', 'child');
  assert.ok(document.documentElement.hasAttribute('data-local-choosing'));
  function escape() {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }
  window.dispatchEvent(new CustomEvent('secondary-chat-pair-ended',
    { detail: { id: opened[0], reason: 'failed' } }));
  assert.equal(panes.hasSecondaryChat(), false);
  assert.equal(document.documentElement.hasAttribute('data-local-choosing'), false);
  assert.equal(escape(), false);
});

test('folding or releasing a pane clears its temporary sidebar mode', () => {
  const host = loadPanes();
  let hostResets = 0;
  host.window.addEventListener('cpn-reset-split-sidebar-mode', () => hostResets++);
  host.panes.setSplit('columns');
  host.pair('host', 'child');
  host.panes.setSplit('rows');
  assert.equal(hostResets, 0);
  host.panes.setSplit(null);
  assert.equal(hostResets, 1);

  const child = loadPanes();
  let childResets = 0;
  child.window.addEventListener('cpn-reset-split-sidebar-mode', () => childResets++);
  child.pair('child', 'host', 'pair-one');
  child.receive('folded', 'host');
  child.receive('revealed', 'host');
  assert.equal(childResets, 1);
  child.window.dispatchEvent(new CustomEvent('secondary-chat-pair-ended', {
    detail: { id: 'pair-one', reason: 'closed' },
  }));
  assert.equal(childResets, 2);
});

test('folding cancels an in-flight sidebar lookup and leaves a new search usable after reveal', async () => {
  const { panes, pair, receive, document, Element, runTimer, messages } = loadPanes();
  pair('child', 'host', 'pair-one');
  assert.ok(panes.isRight());
  const sidebar = new Element();
  sidebar.id = 'app-shell-sidebar';
  document.body.append(sidebar);
  const row = new Element();
  row.matches = () => true;
  let matching = false;
  sidebar.querySelectorAll = selector => matching && selector.includes('chat-1') ? [row] : [];
  let clicks = 0;
  row.addEventListener('click', () => clicks++);
  const choice = { selection: { key: 'chat-1' } };
  receive('choose', 'host', choice);
  await runTimer(150);
  receive('folded', 'host');
  matching = true;
  receive('choose', 'host', choice);
  await runTimer(150);
  assert.equal(clicks, 0);
  assert.ok(document.documentElement.hasAttribute('data-local-pane-folded'));
  assert.equal(document.documentElement.hasAttribute('data-local-pick-chat'), false);
  assert.equal(messages.some(message => message.type === 'not-found'), false);
  receive('revealed', 'host');
  receive('choose', 'host', choice);
  await runTimer(150);
  assert.equal(clicks, 1);
});

test('a legacy title lookup waits for an exact match instead of opening a visible prefix', async () => {
  const { pair, receive, document, Element, runTimer } = loadPanes();
  pair('child', 'host', 'pair-one');
  const sidebar = new Element();
  sidebar.id = 'app-shell-sidebar';
  document.body.append(sidebar);
  const prefix = new Element();
  prefix.textContent = 'Task';
  const exact = new Element();
  exact.textContent = 'Task with notes';
  const clicks = [];
  prefix.addEventListener('click', () => clicks.push('prefix'));
  exact.addEventListener('click', () => clicks.push('exact'));
  sidebar.querySelectorAll = () => [prefix];
  receive('choose', 'host', { selection: { name: exact.textContent } });
  assert.deepEqual(clicks, []);
  sidebar.querySelectorAll = () => [prefix, exact];
  await runTimer(150);
  assert.deepEqual(clicks, ['exact']);
});

test('cross-mode selection uses the switcher menu and selects the matching Codex host', async () => {
  const { pair, receive, document, Element, runTimer, checkNodes } = loadPanes();
  pair('child', 'host', 'pair-one');
  const sidebar = new Element();
  sidebar.id = 'app-shell-sidebar';
  const mode = new Element();
  mode.setAttribute('data-sidebar-mode', 'work');
  const trigger = new Element();
  trigger.setAttribute('aria-label', 'Switch mode');
  trigger.setAttribute('aria-controls', 'product-menu');
  trigger.addEventListener('pointerdown', () => trigger.setAttribute('aria-expanded', 'true'));
  const menu = new Element();
  menu.id = 'product-menu';
  const unrelated = new Element();
  const unrelatedItem = new Element();
  unrelatedItem.textContent = 'Codex settings';
  const codex = new Element();
  codex.textContent = 'Codex';
  const clicks = [];
  unrelatedItem.addEventListener('click', () => clicks.push('unrelated'));
  codex.addEventListener('click', () => {
    clicks.push('mode');
    mode.setAttribute('data-sidebar-mode', 'codex');
  });
  unrelated.querySelectorAll = () => [unrelatedItem];
  menu.querySelectorAll = () => [codex];
  checkNodes(() => [unrelated, menu]);
  document.body.append(sidebar, menu, unrelated);
  const wrong = new Element();
  const exact = new Element();
  wrong.matches = exact.matches = () => true;
  wrong.setAttribute('data-app-action-sidebar-thread-host-id', 'remote');
  exact.setAttribute('data-app-action-sidebar-thread-host-id', 'local');
  wrong.addEventListener('click', () => clicks.push('wrong host'));
  exact.addEventListener('click', () => clicks.push('task'));
  sidebar.querySelector = selector => selector === '[data-sidebar-mode]' ? mode : null;
  let mounted = false;
  sidebar.querySelectorAll = selector => selector.includes('aria-haspopup') ? (mounted ? [trigger] : []) : [wrong, exact];
  receive('choose', 'host', { selection: { mode: 'codex', key: 'task-id', hostId: 'local' } });
  await runTimer(150);
  mounted = true;
  await runTimer(150);
  await runTimer(0);
  await runTimer(60);
  assert.deepEqual(clicks, ['mode']);
  await runTimer(150);
  assert.deepEqual(clicks, ['mode', 'task']);
});

test('inactive pages protect drafts, attachments and streaming, including hidden kept-alive pages', () => {
  const { pair, Element, checkNodes, window, approvals } = loadPanes();
  pair('child', 'host', 'pair-one');
  const dormant = new Element();
  dormant.setAttribute('data-app-shell-active-page', 'false');
  dormant.setAttribute('hidden', '');
  const check = (field, element, page = dormant) => {
    element.closest = selector => selector.includes('data-app-shell-active-page') ?
      (page.hasAttribute('data-app-shell-active-page') ? page : null) : page;
    checkNodes(selector => selector.includes(field) ? [element] : []);
    window.dispatchEvent(new Event('secondary-chat-check-release'));
  };
  check('data-pending-input-initialized', Object.assign(new Element(), { value: 'unfinished' }));
  check('attachments-row', Object.assign(new Element(), { childElementCount: 1 }));
  const stop = new Element();
  stop.setAttribute('aria-label', '停止產生');
  check('button[aria-label]', stop);
  const overlay = new Element();
  overlay.setAttribute('inert', '');
  check('data-pending-input-initialized', Object.assign(new Element(), { value: 'overlay' }), overlay);
  assert.deepEqual(approvals, [false, false, false, true]);
});

test('the host asks the local bridge to release its secondary window', () => {
  const { panes, pair, window, messages } = loadPanes();
  let releases = 0;
  window.addEventListener('secondary-chat-release-request', () => releases++);
  panes.releaseSecondaryChat();
  panes.setSplit('columns');
  pair('host', 'child');
  panes.setSplit(null);
  panes.releaseSecondaryChat();
  assert.equal(releases, 1);
  assert.equal(messages.some(message => message.type === 'release'), false);
});

test('sidebar placement uses a single managed window and delivers the latest conversation to it', () => {
  const { panes, pair, opened, messages, menuRequests } = loadPanes();
  panes.setSplit('columns', { key: 'first' });
  panes.setSplit('rows', { key: 'second' });
  assert.equal(opened.length, 1);
  assert.deepEqual(menuRequests, opened);
  assert.equal(panes.orientation(), 'rows');
  assert.equal(messages.length, 0);
  pair('host', 'child');
  const choice = messages.find(message => message.type === 'choose');
  assert.equal(choice.to, 'child');
  assert.equal(choice.selection.key, 'second');
  panes.setSplit('columns', { key: 'third' });
  assert.equal(messages.at(-1).selection.key, 'third');
  assert.deepEqual(menuRequests, opened);
});

test('a native opening failure clears the provisional pane and permits a retry', () => {
  const { panes, window, opened, menuRequests } = loadPanes();
  panes.setSplit('columns', { key: 'chat-1' });
  window.dispatchEvent(new CustomEvent('secondary-chat-pair-ended',
    { detail: { id: opened[0], reason: 'failed' } }));
  assert.equal(panes.orientation(), null);
  panes.setSplit('rows', { key: 'chat-1' });
  assert.equal(opened.length, 2);
  assert.deepEqual(menuRequests, opened);
});

test('releasing the primary button while another button stays down commits the final coordinates', () => {
  const { panes, document, Element } = loadPanes();
  const container = new Element();
  container.rect = { left: 0, top: 0, width: 1400, height: 900 };
  const header = new Element();
  header.rect = { left: 200, top: 55, width: 1200, height: 40 };
  container.append(header);
  document.body.append(container);
  panes.setSplit('columns');
  panes.reproportion(header, null);
  const slot = document.getElementById('secondary-chat-slot');
  const divider = document.getElementById('secondary-chat-divider');
  const fire = (type, buttons, clientX) => divider.dispatchEvent(Object.assign(
    new Event(type, { cancelable: true }), { buttons, clientX, pointerId: 1, isPrimary: true, button: 0 }));
  assert.equal(slot.style.width, '595px');
  fire('pointerdown', 1, 800);
  fire('pointermove', 3, 820);
  fire('pointermove', 2, 880);
  assert.equal(slot.style.width, '515px');
});

test('mouse resizing uses native pointer coordinates and lays out only on release', () => {
  const { panes, pair, document, Element, window } = loadPanes();
  const container = new Element();
  container.rect = { left: 0, top: 0, width: 1400, height: 900 };
  const header = new Element();
  header.rect = { left: 200, top: 55, width: 1200, height: 40 };
  container.append(header);
  document.body.append(container);
  panes.setSplit('columns');
  pair('host', 'child');
  panes.reproportion(header, null);
  const divider = document.getElementById('secondary-chat-divider');
  const slot = document.getElementById('secondary-chat-slot');
  let request;
  window.addEventListener('secondary-chat-move-start', event => { request = event.detail; });
  divider.dispatchEvent(Object.assign(new Event('pointerdown', { cancelable: true }), {
    pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, clientX: 800, clientY: 400,
  }));
  assert.equal(request.kind, 'resize');
  window.dispatchEvent(new CustomEvent('secondary-chat-move-state', { detail: true }));
  window.dispatchEvent(new CustomEvent('secondary-chat-move-point', {
    detail: { kind: 'resize', dx: -120 / 1400, dy: 0, released: false },
  }));
  assert.equal(slot.style.width, '595px');
  window.dispatchEvent(new CustomEvent('secondary-chat-move-point', {
    detail: { kind: 'resize', dx: 115 / 1400, dy: 0, released: true },
  }));
  assert.equal(slot.style.width, '480px');
});

test('pane targets respect the titlebar, sidebar, centre and all four edges', () => {
  const { panes } = loadPanes();
  for (const [x, y, expected] of [[245, 420, 'left'], [1390, 420, 'right'], [720, 72, 'top'],
    [720, 897, 'bottom'], [720, 420, null], [199, 420, null], [720, 30, null]]) {
    assert.equal(panes.dropEdge(x, y, 200, 48, 1400, 900), expected);
  }
});

test('the dock preview shows the future size and position of the dragged pane', () => {
  const { panes } = loadPanes();
  const workspace = { left: 240, top: 48, width: 1260, height: 880 };
  const sizes = { columns: .6, rows: .5 };
  const box = (direction, child) => JSON.parse(JSON.stringify(panes.dockBounds(direction, child, workspace, sizes)));
  assert.deepEqual(box('left', true), { left: 240, top: 48, width: 751, height: 880 });
  assert.deepEqual(box('right', true), { left: 749, top: 48, width: 751, height: 880 });
  assert.deepEqual(box('left', false), { left: 240, top: 48, width: 499, height: 880 });
  assert.deepEqual(box('right', false), { left: 1001, top: 48, width: 499, height: 880 });
  for (const child of [true, false]) {
    assert.deepEqual(box('top', child), { left: 240, top: 48, width: 1260, height: 435 });
    assert.deepEqual(box('bottom', child), { left: 240, top: 493, width: 1260, height: 435 });
  }
  assert.equal(panes.dockBounds(null, true, workspace, sizes), null);
});

test('the other title strip swaps panes without changing the layout direction', () => {
  const { panes } = loadPanes();
  const workspace = { left: 240, top: 48, width: 1260, height: 880 };
  const tabHeight = 48;
  let geometry = { workspace, tabHeight, leading: false, stacked: false,
    primaryPane: { left: 240, top: 48, width: 625, height: 880 },
    nativePane: { left: 875, top: 48, width: 625, height: 880 } };
  assert.equal(panes.dockTarget(955, 64, false, geometry), 'right');
  assert.equal(panes.dockTarget(405, 64, true, geometry), 'left');
  assert.equal(panes.dockTarget(955, 64, true, geometry), null);
  assert.equal(panes.dockTarget(985, 130, false, geometry), 'top');
  geometry = { workspace, tabHeight, leading: true, stacked: true,
    nativePane: { left: 240, top: 48, width: 1260, height: 435 },
    primaryPane: { left: 240, top: 493, width: 1260, height: 435 } };
  assert.equal(panes.dockTarget(680, 510, true, geometry), 'bottom');
  assert.equal(panes.dockTarget(680, 65, false, geometry), 'top');
  assert.equal(panes.dockTarget(680, 510, false, geometry), null);

  geometry = { workspace: { ...workspace, height: 96 }, tabHeight, leading: false, stacked: true,
    primaryPane: { left: 240, top: 48, width: 1260, height: 43 },
    nativePane: { left: 240, top: 101, width: 1260, height: 43 } };
  assert.equal(panes.dockTarget(680, 148, false, geometry), null);
});

test('picking accepts a Codex task button row and ignores nested row actions', () => {
  const { document, messages, panes, pair, receive } = loadPanes();
  const sidebar = document.createElement('aside');
  sidebar.id = 'app-shell-sidebar';
  const item = document.createElement('div');
  item.setAttribute('role', 'listitem');
  const row = document.createElement('button');
  row.setAttribute('data-sidebar-cycle-item', '');
  row.setAttribute('data-sidebar-archive-thread-id', 'task-id');
  row.setAttribute('data-app-action-sidebar-thread-host-id', 'local');
  row.textContent = '  rob nova\n  ACMMP测试优化  ';
  const menuBtn = document.createElement('button');
  menuBtn.setAttribute('aria-haspopup', 'menu');
  row.append(menuBtn);
  row.closest = selector => {
    if (selector.includes('[data-sidebar-cycle-item]') || selector.includes('[data-sidebar-archive-thread-id]')) return row;
    if (selector === '#app-shell-sidebar') return sidebar;
    if (selector === '[role="listitem"]') return item;
    return null;
  };
  row.contains = node => node === row || node === menuBtn;
  menuBtn.closest = selector => {
    if (selector === '[aria-haspopup="menu"]') return menuBtn;
    if (selector === 'button') return menuBtn;
    if (selector.includes('[data-sidebar-cycle-item]')) return row;
    if (selector === '#app-shell-sidebar') return sidebar;
    if (selector === '[role="listitem"]') return item;
    return null;
  };
  sidebar.append(item);
  item.append(row);
  document.body.append(sidebar);

  panes.setSplit('columns');
  pair('host', 'child');
  receive('start-pick', 'child');
  assert.equal(document.documentElement.hasAttribute('data-local-choosing'), true);

  const nestedClick = Object.assign(new Event('click', { cancelable: true }), { button: 0 });
  Object.defineProperty(nestedClick, 'target', { value: menuBtn });
  document.dispatchEvent(nestedClick);
  assert.equal(nestedClick.defaultPrevented, false);
  assert.equal(document.documentElement.hasAttribute('data-local-choosing'), true);

  const rowClick = Object.assign(new Event('click', { cancelable: true }), { button: 0 });
  Object.defineProperty(rowClick, 'target', { value: row });
  document.dispatchEvent(rowClick);
  assert.equal(rowClick.defaultPrevented, true);
  assert.equal(document.documentElement.hasAttribute('data-local-choosing'), false);
  const chosen = messages.find(message => message.type === 'choose');
  assert.equal(chosen.selection.name, 'rob nova ACMMP测试优化');
  assert.equal(chosen.selection.key, 'task-id');
  assert.equal(chosen.selection.hostId, 'local');
});

test('leading columns keep header aligned after the open sidebar via --pane-start', () => {
  const { document, panes, pair, receive, Element, window } = loadPanes();
  const root = new Element();
  root.rect = { left: 0, top: 0, width: 1400, height: 900, right: 1400 };
  const aside = new Element();
  aside.rect = { left: 0, top: 48, width: 260, height: 852, right: 260 };
  const header = new Element();
  header.rect = { left: 260, top: 48, width: 1140, height: 40, right: 1400 };
  root.append(aside, header);
  root.querySelector = selector => selector === 'aside.app-shell-left-panel' ? aside : null;
  document.body.append(root);

  panes.setSplit('columns');
  pair('host', 'child');
  panes.reproportion(header, null);
  receive('move-pane', 'child', { edge: 'left' });
  panes.reproportion(header, null);

  const space = parseFloat(root.style.getPropertyValue('--pane-space'));
  const start = parseFloat(root.style.getPropertyValue('--pane-start'));
  assert.equal(root.hasAttribute('data-local-pane-leading'), true);
  assert.equal(Math.round(start - space), 260);
  assert.equal(header.style.getPropertyValue('--pane-start'), start + 'px');

  window.innerWidth = 1000;
  aside.rect = { left: 0, top: 48, width: 0, height: 852, right: 0 };
  panes.reproportion(header, null);
  assert.equal(document.documentElement.dataset.chatPaired, 'compact');
  assert.equal(header.style.getPropertyValue('--pane-start'), root.style.getPropertyValue('--pane-space'));
});

test('focus-driven sidebar clicks route directly to the last clicked pane without picking mode', () => {
  const { document, messages, panes, pair, receive, checkNodes } = loadPanes();
  const sidebar = document.createElement('aside');
  sidebar.id = 'app-shell-sidebar';
  const item = document.createElement('div');
  item.setAttribute('role', 'listitem');
  const row = document.createElement('button');
  row.setAttribute('data-sidebar-cycle-item', '');
  row.setAttribute('data-sidebar-archive-thread-id', 'task-id');
  row.textContent = 'Target Task';
  row.closest = selector => {
    if (selector.includes('[data-sidebar-cycle-item]') || selector.includes('[data-sidebar-archive-thread-id]')) return row;
    if (selector.includes('#app-shell-sidebar')) return sidebar;
    if (selector === '[role="listitem"]') return item;
    return null;
  };
  row.contains = node => node === row;
  sidebar.append(item);
  item.append(row);
  const hostMain = document.createElement('main');
  hostMain.closest = () => null;
  document.body.append(sidebar, hostMain);

  panes.setSplit('columns');
  pair('host', 'child');
  // Focus child pane
  receive('focus', 'child');
  assert.equal(document.documentElement.getAttribute('data-cpn-active-pane'), 'false');

  // Pointerdown inside sidebar must NOT steal focus away from child pane
  const sideDown = Object.assign(new Event('pointerdown', { cancelable: true }));
  Object.defineProperty(sideDown, 'target', { value: row });
  document.dispatchEvent(sideDown);

  const menuItem = document.createElement('button');
  menuItem.closest = selector => selector === '[role="menu"]' ? { id: 'mode-menu' } : null;
  checkNodes(selector => selector.includes('[aria-controls="mode-menu"]') ? [sidebar] : []);
  const menuDown = new Event('pointerdown');
  Object.defineProperty(menuDown, 'target', { value: menuItem });
  document.dispatchEvent(menuDown);
  assert.equal(document.documentElement.getAttribute('data-cpn-active-pane'), 'false');

  // Clicking sidebar row routes directly to focused child pane
  const toChild = Object.assign(new Event('click', { cancelable: true }), { button: 0 });
  Object.defineProperty(toChild, 'target', { value: row });
  document.dispatchEvent(toChild);
  assert.equal(toChild.defaultPrevented, true);
  assert.equal(messages.filter(m => m.type === 'choose').length, 1);

  row.removeAttribute('data-sidebar-archive-thread-id');
  const projectClick = Object.assign(new Event('click', { cancelable: true }), { button: 0 });
  Object.defineProperty(projectClick, 'target', { value: row });
  document.dispatchEvent(projectClick);
  assert.equal(projectClick.defaultPrevented, false);
  row.setAttribute('data-sidebar-archive-thread-id', 'task-id');
  const modifiedClick = Object.assign(new Event('click', { cancelable: true }), { button: 0, ctrlKey: true });
  Object.defineProperty(modifiedClick, 'target', { value: row });
  document.dispatchEvent(modifiedClick);
  assert.equal(modifiedClick.defaultPrevented, false);

  // Clicking host main switches focus back to host
  const hostDown = Object.assign(new Event('pointerdown', { cancelable: true }));
  Object.defineProperty(hostDown, 'target', { value: hostMain });
  document.dispatchEvent(hostDown);
  assert.equal(document.documentElement.getAttribute('data-cpn-active-pane'), 'true');

  // Sidebar click now routes natively to host (not intercepted)
  const toHost = Object.assign(new Event('click', { cancelable: true }), { button: 0 });
  Object.defineProperty(toHost, 'target', { value: row });
  document.dispatchEvent(toHost);
  assert.equal(toHost.defaultPrevented, false);
  assert.equal(messages.filter(m => m.type === 'choose').length, 1);

  // Closing split clears active pane attribute
  panes.setSplit(null);
  assert.equal(document.documentElement.hasAttribute('data-cpn-active-pane'), false);
});

test('workspace dividers and window resize grips leave the selected pane focused', () => {
  const { panes, document } = loadPanes();
  let focusChanges = 0;
  panes.useWorkspace({ enabled: true, isSplit: () => true, start() {}, focus() { focusChanges++; } });

  function press(control) {
    const target = { closest: selector => control && selector.includes(control) ? target : null };
    const event = new Event('pointerdown');
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  }
  press('.cpn-workspace-divider');
  press('.cpn-window-grip');
  assert.equal(focusChanges, 0);
  press(null);
  assert.equal(focusChanges, 1);
});

test('clicking the child chooser again can cancel picking without refocusing first', () => {
  const { panes, document, Element } = loadPanes();
  let picking = true;
  panes.useWorkspace({ enabled: true, isEmbedded: () => true, isSplit: () => true,
    start() {}, focus() { picking = false; }, pick() { picking = !picking; } });
  panes.updateRightControls(new Element(), true);
  const button = document.getElementById('secondary-pane-actions').firstChild;
  button.closest = selector => button.matches(selector) ? button : null;
  button.matches = selector => selector === '[data-cpn-choose-conversation]' && button.hasAttribute('data-cpn-choose-conversation');
  const press = new Event('pointerdown');
  Object.defineProperty(press, 'target', { value: button });
  document.dispatchEvent(press);
  button.click();
  assert.equal(picking, false);
});

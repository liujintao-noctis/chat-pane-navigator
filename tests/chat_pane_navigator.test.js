import assert from 'node:assert/strict';
import test from 'node:test';
import { box, fire, installGlobals, makeDocument } from './directory_dom_fixture.js';

let imports = 0;

async function setup(t, { stage: bounds = box(0, 52, 1000, 620), height = 850 } = {}) {
  const document = makeDocument();
  const view = document.defaultView = new EventTarget();
  Object.assign(view, {
    innerWidth: 1000, innerHeight: 730,
    localStorage: { getItem: () => null },
    location: { pathname: '/c/original' },
    navigation: new EventTarget(),
  });

  const frames = new Map();
  const idles = new Map();
  const observers = [];
  let handle = 0;
  let now = 1000;
  const enqueue = queue => callback => {
    queue.set(++handle, callback);
    return handle;
  };
  const drain = queue => {
    for (const [id, callback] of [...queue]) if (queue.delete(id)) callback();
  };
  installGlobals(t, {
    document,
    window: view,
    BroadcastChannel: class { postMessage() {} },
    getComputedStyle: node => node.style,
    performance: { now: () => now },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.targets = new Map();
        observers.push(this);
      }
      observe(node, options) { this.targets.set(node, options); }
      disconnect() { this.targets.clear(); }
    },
    requestAnimationFrame: enqueue(frames),
    cancelAnimationFrame: id => frames.delete(id),
    requestIdleCallback: enqueue(idles),
    cancelIdleCallback: id => idles.delete(id),
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  function add(parent, tag, attrs = {}) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    parent.append(node);
    return node;
  }
  const shell = add(document.body, 'div', { id: 'root' });
  const header = add(shell, 'header', { class: 'shell-header-controls' });
  header.bounds = box(bounds.left, 8, bounds.width, 36);
  const main = add(shell, 'main');
  const stage = add(main, 'div');
  const scroller = add(stage, 'div', { class: 'thread-scroll-container' });
  stage.bounds = scroller.bounds = bounds;
  const content = add(scroller, 'div', { 'data-thread-user-message-navigation-content': '' });
  content.bounds = box(bounds.left, bounds.top, bounds.width, height);
  function trackScroll(node) {
    node.getBoundingClientRect = () => {
      const { left, top, width, height } = node.bounds;
      return box(left, top - scroller.scrollTop, width, height);
    };
  }
  trackScroll(content);

  function turn(id, top, height, label) {
    const block = add(content, 'div', { 'data-virtualized-turn': '' });
    if (id) block.setAttribute('data-turn-key', id);
    block.bounds = box(bounds.left, bounds.top + top, bounds.width, height);
    trackScroll(block);
    const heading = label ? add(block, 'h2') : null;
    if (heading) {
      heading.bounds = box(bounds.left + 15, block.bounds.top + 10, 170, 21);
      trackScroll(heading);
      heading.textContent = label;
    }
    return { block, heading };
  }
  function mutate(target, fields = {}) {
    const record = { target, type: 'childList', addedNodes: [], removedNodes: [], ...fields };
    const node = target.parentElement && target.nodeType === 3 ? target.parentElement : target;
    for (const observer of observers) {
      if ([...observer.targets].some(([root, options]) =>
        (root === target || (options.subtree && root.contains(node))) && options[record.type] &&
        (record.type !== 'attributes' || options.attributeFilter?.includes(record.attributeName)))) {
        observer.callback([record]);
      }
    }
  }
  function update() {
    drain(frames);
    now += 200;
    t.mock.timers.tick(200);
    drain(idles);
    drain(frames);
  }
  function activate() {
    document.getElementById('secondary-chat-tools').firstChild.click();
    update();
  }
  async function finishNavigation() {
    drain(frames);
    for (let i = 0; i < 45; i++) {
      now += 200;
      t.mock.timers.tick(200);
      await Promise.resolve();
    }
    drain(frames);
  }
  const panel = () => document.getElementById('secondary-chat-directory');
  const labels = () => panel().querySelectorAll('.nav-text').map(node => node.textContent);
  const current = () => panel().querySelector('.nav-current')?.querySelector('.nav-text').textContent;
  await import(`../src/renderer/chat-pane-navigator.js?test=${++imports}`);
  return {
    document, view, shell, stage, scroller, content, add, turn, mutate, update, activate, finishNavigation,
    panel, labels, current,
  };
}

test('a route switch recreates the directory for a reused transcript element', async t => {
  const chat = await setup(t);
  const old = chat.turn('old', 8, 80, 'Previous conversation');
  chat.update();
  const directory = chat.panel();
  assert.deepEqual(chat.labels(), ['Previous conversation']);

  old.block.setAttribute('data-turn-key', 'new');
  old.heading.textContent = 'Current conversation';
  chat.view.location.pathname = '/c/current';
  fire(chat.view.navigation, 'currententrychange');
  chat.update();
  assert.notEqual(chat.panel(), directory);
  assert.equal(directory.isConnected, false);
  assert.deepEqual(chat.labels(), ['Current conversation']);
});

test('branch replacement and truncation drop cached headings in the reused transcript', async t => {
  const chat = await setup(t);
  const first = chat.turn('shared', 8, 72, 'Shared');
  const middle = chat.turn('old-middle', 80, 84, 'Old branch');
  const last = chat.turn('last', 390, 92, 'Previously known tail');
  chat.update();
  const directory = chat.panel();
  assert.deepEqual(chat.labels(), ['Shared', 'Old branch', 'Previously known tail']);

  middle.block.remove();
  const replacement = chat.turn('new-middle', 80, 84, 'New branch');
  chat.mutate(chat.content, { addedNodes: [replacement.block], removedNodes: [middle.block] });
  chat.update();
  assert.deepEqual(chat.labels(), ['Shared', 'New branch', 'Previously known tail']);

  replacement.block.remove();
  last.block.remove();
  chat.mutate(chat.content, { removedNodes: [replacement.block, last.block] });
  chat.update();
  assert.equal(chat.panel(), directory);
  assert.deepEqual(chat.labels(), ['Shared']);

  first.block.remove();
  const newRoot = chat.turn('other-root', 8, 80, 'New root');
  chat.mutate(chat.content, { addedNodes: [newRoot.block], removedNodes: [first.block] });
  chat.update();
  assert.deepEqual(chat.labels(), ['New root']);
});

test('virtualized turns remain in the index through gaps and keyed placeholders', async t => {
  const chat = await setup(t);
  chat.turn('start', 9, 70, 'First');
  const middle = chat.turn('middle', 80, 210, 'Virtual middle');
  const tail = chat.turn('end', 300, 60, 'Virtual tail');
  chat.update();

  middle.block.remove();
  tail.block.remove();
  const midPlaceholder = chat.turn(null, 80, 210);
  const tailPlaceholder = chat.turn('end', 300, 60);
  chat.mutate(chat.content, {
    addedNodes: [midPlaceholder.block, tailPlaceholder.block], removedNodes: [middle.block, tail.block],
  });
  chat.update();
  assert.deepEqual(chat.labels(), ['First', 'Virtual middle', 'Virtual tail']);
});

test('inline code edits invalidate the heading cache with identical turn geometry', async t => {
  const chat = await setup(t);
  const { block, heading } = chat.turn('a', 8, 72, 'Run ');
  const code = chat.add(heading, 'code');
  code.textContent = 'build';
  const pre = chat.add(block, 'pre');
  const standalone = chat.add(pre, 'code');
  standalone.textContent = 'example';
  chat.update();
  assert.deepEqual(chat.labels(), ['Run build']);
  const go = chat.panel().querySelector('.nav-go');
  go.focus();

  code.textContent = 'check';
  chat.mutate({ nodeType: 3, parentElement: code }, { type: 'characterData' });
  chat.update();
  assert.deepEqual(chat.labels(), ['Run check']);
  assert.equal(chat.panel().querySelector('.nav-go'), go);
  assert.equal(go.getAttribute('aria-label'), 'Run check');
  assert.equal(chat.document.activeElement, go);

  standalone.textContent = 'other example';
  chat.mutate(standalone, { type: 'childList' });
  chat.update();
  assert.deepEqual(chat.labels(), ['Run check']);
});

test('mounted directory buttons update disclosure state and indentation in place', async t => {
  const chat = await setup(t);
  const { block, heading } = chat.turn('a', 8, 90, 'Parent heading');
  const child = chat.add(block, 'h3');
  child.bounds = box(15, 101, 180, 21);
  child.textContent = 'Nested heading';
  chat.update();
  const row = chat.panel().querySelector('.nav-row');
  const go = row.querySelector('.nav-go');
  const disclosure = row.querySelector('.nav-disclosure');
  assert.equal(row.style.getPropertyValue('--depth'), '1');
  assert.equal(disclosure.getAttribute('aria-expanded'), 'true');
  disclosure.focus();
  disclosure.click();
  assert.deepEqual(chat.labels(), ['Parent heading']);
  assert.equal(row.querySelector('.nav-disclosure'), disclosure);
  assert.equal(disclosure.getAttribute('aria-expanded'), 'false');
  assert.equal(chat.document.activeElement, disclosure);
  disclosure.click();
  assert.deepEqual(chat.labels(), ['Parent heading', 'Nested heading']);

  const renamed = chat.add(block, 'h1');
  renamed.bounds = heading.bounds;
  renamed.textContent = 'Larger heading';
  heading.before(renamed);
  heading.remove();
  go.focus();
  chat.mutate(block, { addedNodes: [renamed], removedNodes: [heading] });
  chat.update();
  assert.equal(chat.panel().querySelector('.nav-row'), row);
  assert.equal(row.querySelector('.nav-go'), go);
  assert.equal(go.getAttribute('aria-label'), 'Larger heading');
  assert.equal(row.style.getPropertyValue('--depth'), '0');
  assert.equal(chat.document.activeElement, go);
});

test('streaming rebuilds preserve the searched result and an empty-query keyboard selection', async t => {
  const chat = await setup(t);
  chat.turn('a', 8, 72, 'Heading one');
  const selected = chat.turn('b', 132, 74, 'Heading two');
  chat.update();
  const panel = chat.panel();
  const search = panel.querySelector('.nav-search input');
  const down = () => fire(panel, 'keydown', { key: 'ArrowDown', target: search });
  search.value = 'heading';
  fire(search, 'input');
  down();
  assert.equal(chat.current(), 'Heading two');

  const extra = chat.turn('c', 216, 70, 'Heading three');
  chat.mutate(chat.content, { addedNodes: [extra.block] });
  chat.update();
  assert.equal(chat.current(), 'Heading two');
  assert.equal(panel.querySelector('.nav-status').textContent, '匹配 2 / 3');

  search.value = '';
  fire(search, 'input');
  down();
  down();
  assert.equal(chat.current(), 'Heading three');
  chat.scroller.scrollTop = 75;
  selected.heading.textContent = 'Heading two, updated';
  chat.mutate(selected.heading);
  chat.update();
  assert.equal(chat.current(), 'Heading three');

  extra.block.remove();
  chat.mutate(chat.content, { removedNodes: [extra.block] });
  chat.update();
  assert.equal(chat.current(), 'Heading two, updated');
});

test('floating navigation stays open for hidden or foreign targets and closes after a live jump', async t => {
  const chat = await setup(t, { stage: box(0, 52, 600, 250) });
  const { block, heading } = chat.turn('jump', 8, 72, 'Jump here');
  chat.update();
  chat.activate();
  const panel = chat.panel();
  assert.equal(panel.hidden, false);
  const go = panel.querySelector('.nav-go');

  heading.hidden = true;
  go.click();
  await chat.finishNavigation();
  assert.equal(panel.hidden, false);
  assert.match(chat.document.getElementById('secondary-chat-toast').textContent, /尚未加载/);

  heading.hidden = false;
  heading.checkVisibility = () => false;
  go.click();
  await chat.finishNavigation();
  assert.equal(panel.hidden, false);

  heading.checkVisibility = () => true;
  chat.shell.append(heading);
  go.click();
  await chat.finishNavigation();
  assert.equal(panel.hidden, false);

  block.append(heading);
  go.click();
  await chat.finishNavigation();
  assert.equal(panel.hidden, true);
});

test('a short loaded thread ignores bottom padding and offers filling for a trailing placeholder', async t => {
  const chat = await setup(t, { height: 900 });
  chat.turn('short', 8, 95, 'Short thread');
  chat.update();
  const fill = chat.panel().querySelector('.nav-fill');
  assert.equal(fill.hidden, true);

  const { block } = chat.turn(null, 118, 200);
  const wrapper = chat.add(block, 'div', { 'data-virtualized-turn-content': '' });
  chat.mutate(chat.content, { addedNodes: [block] });
  chat.update();
  assert.equal(fill.hidden, false);

  const response = chat.add(wrapper, 'p', { 'data-message-id': 'plain' });
  response.textContent = 'A reply with no headings.';
  chat.mutate(wrapper, { addedNodes: [response] });
  chat.update();
  assert.equal(fill.hidden, true);
});

test('a reused sidebar menu positions from its original bounds and matches Traditional Chinese', async t => {
  const chat = await setup(t);
  const sidebar = chat.add(chat.shell, 'aside', { id: 'app-shell-sidebar' });
  const row = chat.add(sidebar, 'button', { class: 'sidebar-item', 'data-sidebar-chatgpt-conversation-key': 'a' });
  const portal = chat.add(chat.document.body, 'div', { 'data-radix-popper-content-wrapper': '' });
  const menu = chat.add(portal, 'div', { role: 'menu', 'data-state': 'open' });
  const native = chat.add(menu, 'div', { role: 'menuitem' });
  let left = 950;
  menu.getBoundingClientRect = () => {
    const [x, y] = (menu.style.translate ?? '').split(/\s+/).map(value => parseFloat(value) || 0);
    return box(left + (x || 0), 30 + (y || 0), 200, 100);
  };
  async function open(label, staleOffset) {
    native.textContent = label;
    fire(chat.document, 'contextmenu', { target: row });
    await Promise.resolve();
    if (staleOffset) menu.style.translate = staleOffset;
    chat.update();
    assert.equal(menu.querySelectorAll('.secondary-chat-command').length, 2);
  }

  await open('在新視窗中開啟');
  assert.equal(menu.style.translate, '-158px 0px');
  await open('在新窗口中打开', '-158px 0px');
  assert.equal(menu.style.translate, '-158px 0px');
  left = 465;
  await open('Open in new window', '-158px 0px');
  assert.equal(menu.style.translate, '');

  left = 950;
  await open('在新視窗中開啟');
  menu.setAttribute('data-state', 'closed');
  chat.mutate(menu, { type: 'attributes', attributeName: 'data-state' });
  assert.equal(menu.style.translate, '');
  menu.setAttribute('data-state', 'open');
  await open('在新視窗中開啟');
  fire(chat.document, 'contextmenu', { target: chat.document.body });
  assert.equal(menu.style.translate, '');
});

test('the directory in a short stacked pane can extend past the composer', async t => {
  const chat = await setup(t, { stage: box(0, 58, 1000, 210) });
  chat.view.innerHeight = 320;
  chat.turn('a', 8, 70, 'Heading');
  const footer = chat.add(chat.scroller, 'div', { class: 'footer-test' });
  footer.bounds = box(0, 90, 1000, 170);
  chat.update();
  chat.activate();
  const panel = chat.panel();
  assert.equal(panel.hidden, false);
  assert.equal(panel.hasAttribute('data-popup'), true);
  const top = parseFloat(panel.style.top);
  const height = parseFloat(panel.style.height);
  assert.ok(height >= 220);
  assert.ok(top + height > footer.bounds.top);
  assert.ok(top + height <= chat.view.innerHeight);
  assert.ok(panel.querySelector('.nav-search input'));
  assert.ok(panel.querySelector('.nav-items .nav-go'));
  panel.querySelector('.nav-head .nav-action[aria-label="收起目录"]').click();
  assert.equal(panel.hidden, true);
});

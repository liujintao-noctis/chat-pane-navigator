import assert from 'node:assert/strict';
import test from 'node:test';
import { DirectoryHeights, DirectoryList } from '../src/renderer/directory-list.js';
import { box, fire, installGlobals, makeDocument } from './directory_dom_fixture.js';

test('directory rows can be located without scanning or mounting all preceding rows', () => {
  const heights = new DirectoryHeights(Float64Array.from([28, 92, 41.5, 31.5]));
  for (const [position, index] of [[-20, 0], [0, 0], [27.9, 0], [28, 1],
    [42, 1], [120, 2], [160, 2], [161.5, 3], [600, 3]]) {
    assert.equal(heights.rowAt(position), index);
  }
  heights.setHeight(1, 60.5);
  heights.setHeight(3, 13);
  assert.equal(heights.offset(1), 28);
  assert.equal(heights.offset(2), 88.5);
  assert.equal(heights.offset(4), 143);
  assert.equal(heights.rowAt(88.5), 2);
  assert.equal(heights.rowAt(129.9), 2);
  assert.equal(heights.rowAt(130), 3);
  assert.equal(new DirectoryHeights([]).rowAt(500), 0);
});

test('a virtual row update preserves its ID anchor, mounted nodes and button focus', t => {
  const document = makeDocument();
  const observed = new Set();
  const scroller = document.createElement('div');
  scroller.clientSize = 128;
  document.body.append(scroller);
  const controller = new AbortController();
  t.after(() => controller.abort());
  installGlobals(t, {
    ResizeObserver: class {
      observe(node) { observed.add(node); }
      unobserve(node) { observed.delete(node); }
      disconnect() { observed.clear(); }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  const list = new DirectoryList(scroller, (item, row = document.createElement('div')) => {
    if (!row.firstChild) row.append(document.createElement('button'));
    row.firstChild.textContent = item.label;
    return row;
  }, controller.signal);
  const items = Array.from({ length: 240 }, (_, i) => ({ id: 'id-' + i, label: 'Heading ' + i, level: 2 }));
  list.setItems(items);
  scroller.scrollTop = 65 * 32 + 12;
  list.paint();
  const row = list.row('id-65');
  const button = row.firstChild;
  const slot = row.parentElement;
  button.focus();
  list.setActive('id-65');

  const added = [{ id: 'a', label: 'New heading', level: 1 }, { id: 'b', label: 'Other heading', level: 2 }];
  const updated = [...added, ...items];
  const [previous] = updated.splice(66, 1);
  updated.splice(67, 0, previous);
  updated[66] = { ...updated[66], label: 'Updated heading', level: 1, disclosed: true };
  list.setItems(updated);

  const position = list.heights.rowAt(scroller.scrollTop);
  assert.equal(updated[position].id, 'id-65');
  assert.equal(scroller.scrollTop, list.heights.offset(position) + 12);
  assert.equal(list.row('id-65'), row);
  assert.equal(row.firstChild, button);
  assert.equal(document.activeElement, button);
  assert.equal(button.textContent, 'Updated heading');
  assert.equal(row.getAttribute('aria-posinset'), String(position + 1));
  assert.equal(row.getAttribute('aria-setsize'), '242');
  assert.equal(row.getAttribute('aria-current'), 'location');
  assert.ok(observed.has(slot));
  assert.ok(list.nodes.size < 40);

  list.setItems([]);
  assert.equal(list.nodes.size, 0);
  assert.equal(scroller.scrollTop, 0);
  assert.deepEqual(scroller.children, [list.track]);
  assert.equal(list.rows.children.length, 0);
  assert.deepEqual(observed, new Set([scroller]));
});

test('a 120-heading outline scrolls without scheduling layout or replacing focused rows', t => {
  const document = makeDocument();
  const scroller = document.createElement('div');
  scroller.clientSize = 250;
  document.body.append(scroller);
  const controller = new AbortController();
  t.after(() => controller.abort());
  let frames = 0;
  installGlobals(t, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => ++frames,
    cancelAnimationFrame: () => {},
  });
  const list = new DirectoryList(scroller, () => document.createElement('button'), controller.signal);
  const items = Array.from({ length: 122 }, (_, i) => ({ id: String(i), label: '分屏会话目录标题 ' + i, level: 2 }));
  list.setItems(items);
  const row = list.row('119');
  assert.ok(row);
  row.focus();
  for (const top of [32, 540, 1820, 3500, 810, 0, 3200]) {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
    assert.equal(scroller.scrollTop, top);
    assert.equal(list.row('119'), row);
    assert.equal(document.activeElement, row);
    assert.equal(list.nodes.size, items.length);
  }
  assert.equal(frames, 0);
});

test('a very large outline crosses buffered row ranges without rewriting rows inside a range', t => {
  const document = makeDocument();
  const scroller = document.createElement('div');
  scroller.clientSize = 200;
  document.body.append(scroller);
  const controller = new AbortController();
  t.after(() => controller.abort());
  let nextFrame;
  installGlobals(t, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: callback => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => {},
  });
  const list = new DirectoryList(scroller, () => document.createElement('button'), controller.signal);
  list.setItems(Array.from({ length: 620 }, (_, i) => ({ id: String(i), label: 'Heading ' + i, level: 2 })));
  const scroll = top => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
    nextFrame();
  };
  scroll(20);
  const children = [...list.rows.children];
  const geometry = [list.track.style.height, list.rows.style.top];
  for (const top of [40, 70, 100]) {
    scroll(top);
    assert.equal(list.rows.children.length, children.length);
    assert.ok(children.every((node, i) => list.rows.children[i] === node));
    assert.deepEqual([list.track.style.height, list.rows.style.top], geometry);
  }
  scroll(12000);
  assert.ok(list.row('375'));
  assert.equal(list.row('0'), undefined);
  assert.ok(list.nodes.size < 45);
  scroll(0);
  assert.ok(list.row('0'));
  assert.equal(list.row('375'), undefined);
});

test('row measurements update distant offsets in place and survive a concurrent width change', t => {
  const document = makeDocument();
  const scroller = document.createElement('div');
  scroller.clientSize = 200;
  document.body.append(scroller);
  const controller = new AbortController();
  t.after(() => controller.abort());
  installGlobals(t, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  const list = new DirectoryList(scroller, () => document.createElement('button'), controller.signal);
  list.setItems(Array.from({ length: 2400 }, (_, i) => ({ id: String(i), label: 'Heading ' + i, level: 2 })));
  const measure = (id, height) => ({ target: list.row(id).parentElement, contentRect: { height } });
  const heights = list.heights;
  list.measure([measure('3', 48), measure('8', 23)]);
  assert.equal(list.heights, heights);
  assert.equal(heights.offset(2399), 2399 * 32 + 7);

  list.measure([measure('3', 58), { target: scroller, contentRect: { width: 150 } }]);
  assert.equal(list.heights.offset(2399), 2399 * 32 + 26);
  assert.equal(list.measured.get('3'), 58);
  assert.equal(list.measured.has('8'), false);
});

test('measuring newly visible rows keeps the native scrollbar range stable during a drag', t => {
  const document = makeDocument();
  document.defaultView = Object.assign(new EventTarget(), { getComputedStyle: node => node.style });
  const scroller = document.createElement('div');
  scroller.bounds = box(0, 0, 200, 200);
  scroller.clientSize = 200;
  scroller.clientWidth = 185;
  scroller.clientLeft = 0;
  let visible = 0;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => scroller.firstChild?.offsetHeight ?? 0 },
    scrollTop: {
      get: () => visible,
      set: value => { visible = Math.min(value, Math.max(0, scroller.scrollHeight - scroller.clientHeight)); },
    },
  });
  document.body.append(scroller);
  const controller = new AbortController();
  t.after(() => controller.abort());
  installGlobals(t, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  });
  const list = new DirectoryList(scroller, () => document.createElement('button'), controller.signal);
  list.setItems(Array.from({ length: 602 }, (_, i) => ({ id: String(i), label: 'Heading ' + i, level: 2 })));
  fire(scroller, 'pointerdown', { button: 0, pointerId: 1, clientX: 194 });
  const trackHeight = list.track.style.height;
  scroller.scrollTop = 2560;
  list.paint();
  list.measure([{ target: list.row('78').parentElement, contentRect: { height: 70 } }]);
  list.paint();
  assert.equal(list.track.style.height, trackHeight);
  assert.equal(scroller.scrollTop, 2560);
  assert.equal(list.heights.rowAt(scroller.scrollTop), 80);

  fire(document, 'pointerup', { pointerId: 1 });
  assert.equal(list.track.style.height, 602 * 32 + 38 + 'px');
  assert.equal(scroller.scrollTop, 2598);
  assert.equal(list.heights.rowAt(scroller.scrollTop), 80);

  fire(scroller, 'pointerdown', { button: 0, pointerId: 2, clientX: 194, clientY: 198 });
  fire(document, 'pointerup', { target: scroller, pointerId: 2, clientY: 198 });
  assert.equal(scroller.scrollTop, 2598);

  fire(scroller, 'pointerdown', { button: 0, pointerId: 3, clientX: 194, clientY: 80 });
  fire(document, 'pointerup', { target: scroller, pointerId: 3, clientY: 198 });
  assert.equal(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight);
  assert.ok(list.row('601'));
});

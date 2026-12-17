import assert from 'node:assert/strict';
import test from 'node:test';
import { DirectoryList, rowAt } from '../src/renderer/directory-list.js';
import { installGlobals, makeDocument } from './directory_dom_fixture.js';

test('directory rows can be located without scanning or mounting all preceding rows', () => {
  const offsets = Float64Array.from([0, 28, 120, 161.5, 193]);
  for (const [position, index] of [[-20, 0], [0, 0], [27.9, 0], [28, 1],
    [42, 1], [120, 2], [160, 2], [161.5, 3], [600, 3]]) {
    assert.equal(rowAt(offsets, position), index);
  }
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
  const items = Array.from({ length: 140 }, (_, i) => ({ id: 'id-' + i, label: 'Heading ' + i, level: 2 }));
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

  const position = rowAt(list.offsets, scroller.scrollTop);
  assert.equal(updated[position].id, 'id-65');
  assert.equal(scroller.scrollTop, list.offsets[position] + 12);
  assert.equal(list.row('id-65'), row);
  assert.equal(row.firstChild, button);
  assert.equal(document.activeElement, button);
  assert.equal(button.textContent, 'Updated heading');
  assert.equal(row.getAttribute('aria-posinset'), String(position + 1));
  assert.equal(row.getAttribute('aria-setsize'), '142');
  assert.equal(row.getAttribute('aria-current'), 'location');
  assert.ok(observed.has(slot));
  assert.ok(list.nodes.size < 30);

  list.setItems([]);
  assert.equal(list.nodes.size, 0);
  assert.equal(scroller.scrollTop, 0);
  assert.deepEqual(scroller.children, [list.top, list.bottom]);
  assert.deepEqual(observed, new Set([scroller]));
});

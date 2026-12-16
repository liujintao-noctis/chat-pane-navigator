import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isScrollbarPress, isScrollKey } from '../src/renderer/scroll-intent.js';

test('manual page scrolling excludes edits, shortcuts and handled keys', () => {
  assert.equal(isScrollKey({ key: 'PageDown' }), true);
  assert.equal(isScrollKey({ key: 'Home', ctrlKey: true }), false);
  assert.equal(isScrollKey({ key: ' ', target: { closest: () => ({}) } }), false);
  assert.equal(isScrollKey({ key: 'ArrowUp', defaultPrevented: true }), false);
});

test('a scrollbar press interrupts automatic positioning without consuming input', () => {
  const scroller = {
    offsetWidth: 200, clientWidth: 187,
    getBoundingClientRect: () => ({ right: 410 }),
  };
  assert.equal(isScrollbarPress({ button: 0, target: scroller, clientX: 406 }, scroller), true);
  assert.equal(isScrollbarPress({ button: 0, target: scroller, clientX: 385 }, scroller), false);
  assert.equal(isScrollbarPress({ button: 2, target: scroller, clientX: 406 }, scroller), false);
});

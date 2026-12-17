import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isScrollbarPress, isScrollKey } from '../src/renderer/scroll-intent.js';

test('manual page scrolling excludes edits, shortcuts and handled keys', () => {
  assert.equal(isScrollKey({ key: 'PageDown' }), true);
  assert.equal(isScrollKey({ key: 'Home', ctrlKey: true }), false);
  assert.equal(isScrollKey({ key: ' ', target: { closest: () => ({}) } }), false);
  assert.equal(isScrollKey({ key: 'ArrowUp', defaultPrevented: true }), false);
});

function scrollbar(zoom, leftScrollbar = false, gutter = 13) {
  const left = 210;
  const scroller = {
    offsetWidth: 200,
    clientWidth: 200 - 2 - 3 - gutter,
    clientLeft: 2 + (leftScrollbar ? gutter : 0),
    getBoundingClientRect: () => ({ left, right: left + 200 * zoom, width: 200 * zoom }),
    ownerDocument: { defaultView: { getComputedStyle: () => ({
      borderLeftWidth: '2px', borderRightWidth: '3px', direction: leftScrollbar ? 'rtl' : 'ltr',
    }) } },
  };
  const press = (x, button = 0, target = scroller) =>
    isScrollbarPress({ button, target, clientX: left + x * zoom }, scroller);
  return press;
}

test('right scrollbar hit testing uses viewport coordinates at 100% and 150% zoom', () => {
  for (const zoom of [1, 1.5]) {
    const press = scrollbar(zoom);
    assert.equal(press(184), true);
    assert.equal(press(196.5), true);
    assert.equal(press(183.5), false);
    assert.equal(press(197), false);
    assert.equal(press(2), false);
    assert.equal(press(190, 2), false);
    assert.equal(press(190, 0, {}), false);
  }
});

test('RTL scrollbar hit testing uses the left gutter and excludes borders', () => {
  for (const zoom of [1, 1.5]) {
    const press = scrollbar(zoom, true);
    assert.equal(press(2), true);
    assert.equal(press(14.5), true);
    assert.equal(press(1.5), false);
    assert.equal(press(15), false);
    assert.equal(press(190), false);
    const overlay = scrollbar(zoom, true, 0);
    assert.equal(overlay(2), false);
    assert.equal(overlay(196.5), false);
  }
});

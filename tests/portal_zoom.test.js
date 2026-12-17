import assert from 'node:assert/strict';
import test from 'node:test';
import { watchPortalZoom } from '../src/renderer/portal-zoom.js';

test('conversation zoom follows mounted popups and stops when they close', () => {
  const observers = [];
  class Observer {
    constructor(callback) {
      this.deliver = callback;
      this.nodes = new Set();
      observers.push(this);
    }
    observe(node) { this.nodes.add(node); }
    disconnect() { this.nodes.clear(); }
  }
  const ownerDocument = { defaultView: { MutationObserver: Observer } };
  const scroller = { parentElement: null };
  const popup = { matches: () => true };
  let visible = null;
  const container = {
    ownerDocument,
    parentElement: scroller,
    closest: () => scroller,
    contains: element => element === visible,
    querySelector: () => visible,
  };
  let reads = 0;
  const stop = watchPortalZoom(container, () => { reads++; });
  const [zoom, content] = observers;
  content.deliver([{ type: 'childList', addedNodes: [{ matches: () => false }] }]);
  assert.equal(reads, 0);
  assert.equal(zoom.nodes.size, 0);

  visible = popup;
  content.deliver([{ type: 'childList', addedNodes: [popup] }]);
  assert.equal(reads, 1);
  assert.deepEqual(zoom.nodes, new Set([container, scroller]));
  zoom.deliver([{ type: 'attributes', target: scroller }]);
  assert.equal(reads, 2);

  visible = null;
  content.deliver([{ type: 'childList', addedNodes: [] }]);
  assert.equal(zoom.nodes.size, 0);
  assert.equal(reads, 2);

  visible = popup;
  content.deliver([{ type: 'attributes', target: popup }]);
  assert.equal(reads, 3);
  stop();
  assert.equal(zoom.nodes.size, 0);
  assert.equal(content.nodes.size, 0);

  const otherSurface = { ...container, closest: () => null };
  assert.equal(watchPortalZoom(otherSurface, () => { reads++; }), undefined);
  assert.equal(observers.length, 2);
});

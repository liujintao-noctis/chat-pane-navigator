import assert from 'node:assert/strict';
import test from 'node:test';
import { watchCarouselEdges } from '../src/renderer/carousel-edges.js';

test('carousel geometry is batched and only replaced slides are observed again', () => {
  const observers = [];
  class Observer {
    constructor(deliver) {
      this.deliver = deliver;
      this.targets = new Map();
      this.additions = [];
      observers.push(this);
    }
    observe(node, options) {
      this.targets.set(node, options);
      this.additions.push(node);
    }
    unobserve(node) { this.targets.delete(node); }
    disconnect() { this.targets.clear(); }
  }

  const frames = new Map();
  const view = new EventTarget();
  let id = 0;
  view.requestAnimationFrame = callback => {
    frames.set(++id, callback);
    return id;
  };
  view.cancelAnimationFrame = handle => frames.delete(handle);
  view.ResizeObserver = view.MutationObserver = Observer;
  const runFrame = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(callback => callback());
  };

  const viewport = new EventTarget();
  const parent = { parentElement: null };
  const first = {};
  const second = {};
  viewport.ownerDocument = { defaultView: view };
  viewport.parentElement = parent;
  viewport.closest = () => parent;
  viewport.children = [first];
  let measurements = 0;
  const stop = watchCarouselEdges(viewport, ['style'], () => { measurements++; });
  const [content, border, changes] = observers;
  assert.deepEqual(content.additions, [viewport, first]);
  assert.equal(border.targets.get(viewport).box, 'border-box');
  assert.deepEqual([...changes.targets.keys()], [viewport, parent]);

  changes.deliver([{ target: first, type: 'childList' }]);
  content.deliver([]);
  viewport.dispatchEvent(new Event('scroll'));
  view.dispatchEvent(new Event('resize'));
  assert.equal(measurements, 0);
  assert.equal(frames.size, 1);
  assert.deepEqual(content.additions, [viewport, first]);
  runFrame();
  assert.equal(measurements, 1);

  viewport.children = [first, second];
  changes.deliver([{ target: viewport, type: 'childList' }]);
  assert.deepEqual(content.additions, [viewport, first, second]);
  viewport.children = [second];
  changes.deliver([{ target: viewport, type: 'childList' }]);
  assert.deepEqual([...content.targets.keys()], [viewport, second]);
  assert.equal(frames.size, 1);
  stop();
  viewport.dispatchEvent(new Event('load'));
  view.dispatchEvent(new Event('resize'));
  assert.equal(frames.size, 0);
  assert.ok(observers.every(observer => observer.targets.size === 0));
  assert.equal(measurements, 1);
});

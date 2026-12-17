import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleReadingAnchor } from '../src/renderer/reading-anchor.js';

test('settled reading anchors are captured once and are cancelled on resume or teardown', () => {
  const frames = new Map();
  const tasks = new Map();
  let handle = 0;
  const enqueue = (queue, callback) => {
    const id = ++handle;
    queue.set(id, callback);
    return id;
  };
  const run = queue => {
    const callbacks = [...queue.values()];
    queue.clear();
    callbacks.forEach(callback => callback());
  };
  const defaultView = {
    requestAnimationFrame: callback => enqueue(frames, callback),
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: callback => enqueue(tasks, callback),
    clearTimeout: id => tasks.delete(id),
  };
  const scroller = new EventTarget();
  scroller.ownerDocument = { defaultView };
  scroller.isConnected = true;
  const controller = new AbortController();
  const locations = [];
  const capture = location => scheduleReadingAnchor(scroller, controller.signal, () => locations.push(location));

  capture(10);
  capture(20);
  run(frames);
  assert.deepEqual(locations, []);
  const nested = new Event('scroll');
  Object.defineProperty(nested, 'target', { value: new EventTarget() });
  scroller.dispatchEvent(nested);
  run(tasks);
  assert.deepEqual(locations, [20]);

  capture(30);
  run(frames);
  scroller.dispatchEvent(new Event('scroll'));
  run(tasks);
  assert.deepEqual(locations, [20]);

  capture(40);
  controller.abort();
  run(frames);
  run(tasks);
  assert.deepEqual(locations, [20]);
});

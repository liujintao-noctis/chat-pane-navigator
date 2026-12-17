import assert from 'node:assert/strict';
import test from 'node:test';
import { createNearViewportChart } from '../src/renderer/chart-visibility.js';
import { watchNearConversation } from '../src/renderer/viewport-work.js';

test('a chart waits offscreen and mounts as its own component when it approaches', () => {
  const root = {};
  let notify;
  let disconnects = 0;
  let ready = false;
  let effect;
  class Observer {
    constructor(callback, options) {
      notify = callback;
      assert.equal(options.root, root);
    }
    observe(element) { assert.equal(element, target); }
    unobserve(element) { assert.equal(element, target); }
    disconnect() { disconnects++; }
  }
  const target = {
    closest: () => root,
    ownerDocument: { defaultView: { IntersectionObserver: Observer } },
    isConnected: true,
  };
  const React = {
    useRef: () => ({ current: target }),
    useState: () => [ready, value => { ready = value; }],
    useLayoutEffect: callback => { effect = callback; },
    createElement: (type, props) => ({ type, props }),
  };
  const Placeholder = () => assert.fail('React must render the placeholder as a child');
  const Chart = () => assert.fail('React must render the chart as a child');
  const render = createNearViewportChart(React, Placeholder, Chart);
  const props = { height: 432 };
  assert.equal(render(props).type, Placeholder);
  const cleanup = effect();
  notify([{ target, isIntersecting: false }]);
  assert.equal(ready, false);
  notify([{ target, isIntersecting: true }]);
  assert.equal(disconnects, 1);
  assert.deepEqual(render(props), { type: Chart, props });
  cleanup();
  assert.equal(disconnects, 1);
});

test('viewport work shares an observer and releases replaced or canceled work', () => {
  const root = {};
  const observed = new Set();
  let notify;
  let disconnects = 0;
  class Observer {
    constructor(callback) {
      assert.equal(notify, undefined);
      notify = callback;
    }
    observe(element) { observed.add(element); }
    unobserve(element) { observed.delete(element); }
    disconnect() { disconnects++; }
    takeRecords() { return []; }
  }
  const element = () => ({
    closest: () => root,
    ownerDocument: { defaultView: { IntersectionObserver: Observer } },
    isConnected: true,
  });
  const first = element();
  const second = element();
  const stale = watchNearConversation(first, () => assert.fail('stale work executed'));
  let draws = 0;
  watchNearConversation(first, () => draws++);
  const cancel = watchNearConversation(second, () => assert.fail('canceled work executed'));
  stale();
  assert.deepEqual(observed, new Set([first, second]));
  cancel();
  notify([{ target: second, isIntersecting: true }, { target: first, isIntersecting: true }]);
  assert.equal(draws, 1);
  assert.equal(observed.size, 0);
  assert.equal(disconnects, 1);
});

test('cancel and re-register discards the queued entry for the old registration', async () => {
  const root = {};
  const waiting = [];
  let deliver;
  class Observer {
    constructor(callback) { deliver = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return waiting.splice(0); }
  }
  const ownerDocument = { defaultView: { IntersectionObserver: Observer } };
  const element = () => ({ ownerDocument, isConnected: true, closest: () => root });
  const target = element();
  const other = element();
  const calls = [];
  const cancel = watchNearConversation(target, () => assert.fail('canceled work executed'));
  watchNearConversation(other, () => calls.push('other'));
  waiting.push(...[target, other].map(target => ({ target, isIntersecting: true })));
  cancel();
  watchNearConversation(target, () => calls.push('new'));
  deliver(waiting.splice(0));
  await Promise.resolve();
  assert.deepEqual(calls, ['other']);
  deliver([{ target, isIntersecting: true }]);
  assert.deepEqual(calls, ['other', 'new']);
});

test('a registration replaced during delivery waits for its own intersection', () => {
  const root = {};
  let deliver;
  class Observer {
    constructor(callback) { deliver = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  const ownerDocument = { defaultView: { IntersectionObserver: Observer } };
  const element = () => ({ ownerDocument, isConnected: true, closest: () => root });
  const first = element();
  const replaced = element();
  const moved = element();
  const detached = element();
  let draws = 0;
  watchNearConversation(first, () => {
    cancel();
    watchNearConversation(replaced, () => draws++);
  });
  const cancel = watchNearConversation(replaced, () => assert.fail('old work executed'));
  watchNearConversation(moved, () => assert.fail('work in a different conversation executed'));
  watchNearConversation(detached, () => assert.fail('work on a detached node executed'));
  moved.closest = () => ({});
  detached.isConnected = false;

  deliver([first, replaced, moved, detached].map(target => ({ target, isIntersecting: true })));
  assert.equal(draws, 0);
  deliver([{ target: replaced, isIntersecting: true }]);
  assert.equal(draws, 1);
});

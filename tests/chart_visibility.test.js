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
  }
  const element = () => ({
    closest: () => root,
    ownerDocument: { defaultView: { IntersectionObserver: Observer } },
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

import assert from 'node:assert/strict';
import test from 'node:test';
import { createNearViewportChart } from '../src/renderer/chart-visibility.js';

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
  notify([{ isIntersecting: false }]);
  assert.equal(ready, false);
  notify([{ isIntersecting: true }]);
  assert.equal(disconnects, 1);
  assert.deepEqual(render(props), { type: Chart, props });
  cleanup();
  assert.equal(disconnects, 2);
});

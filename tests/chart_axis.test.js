import assert from 'node:assert/strict';
import test from 'node:test';
import { measureChartAxis } from '../src/renderer/chart-axis.js';

test('auto axis width uses observed tick and label bounds after a replacement', () => {
  let deliver;
  const targets = new Set();
  class Observer {
    constructor(callback) { deliver = callback; }
    observe(target) { targets.add(target); }
    disconnect() { targets.clear(); }
    takeRecords() { return []; }
  }
  const ownerDocument = { defaultView: { IntersectionObserver: Observer } };
  const element = () => ({ ownerDocument, isConnected: true, closest: () => ({}) });
  const firstTick = element();
  const secondTick = element();
  const label = element();
  let tick = firstTick;
  const axis = {
    getMeasurementElements: () => [tick, label],
    getCalculatedWidth: read => Math.round(read(tick) + read(label) + 16),
  };
  const widths = [];
  const stop = measureChartAxis(() => axis, width => widths.push(width));
  assert.deepEqual(targets, new Set([firstTick, label]));
  const entry = (target, width) => ({ target, boundingClientRect: { width } });

  deliver([entry(firstTick, 12.75)]);
  assert.deepEqual(widths, []);
  tick = secondTick;
  deliver([entry(label, 14.25)]);
  assert.deepEqual(widths, []);
  assert.deepEqual(targets, new Set([secondTick, label]));
  deliver([entry(secondTick, 30.5), entry(label, 14.25)]);
  assert.deepEqual(widths, [61]);
  assert.equal(targets.size, 0);
  stop();
  deliver([entry(secondTick, 99)]);
  assert.deepEqual(widths, [61]);

  const cancel = measureChartAxis(() => axis, width => widths.push(width));
  cancel();
  deliver([entry(secondTick, 99), entry(label, 7)]);
  assert.deepEqual(widths, [61]);
  assert.equal(targets.size, 0);
});

test('axes outside the conversation retain their immediate native sizing', () => {
  const axis = {
    getMeasurementElements: () => [{ closest: () => null }],
    getCalculatedWidth: () => 74,
  };
  const widths = [];
  assert.equal(measureChartAxis(() => axis, width => widths.push(width)), undefined);
  assert.deepEqual(widths, [74]);
});

test('auto axis width skips detached or adopted ticks and labels', () => {
  let deliver;
  const observed = new Set();
  class Observer {
    constructor(callback) { deliver = callback; }
    observe(target) { observed.add(target); }
    disconnect() { observed.clear(); }
    takeRecords() { return []; }
  }
  const ownerDocument = { defaultView: { IntersectionObserver: Observer } };
  const element = () => ({ ownerDocument, isConnected: true, closest: () => ({}) });
  for (const kind of ['detached tick', 'adopted label', 'detached replacement']) {
    const tick = element();
    const label = element();
    let targets = [tick, label];
    const axis = {
      getMeasurementElements: () => targets,
      getCalculatedWidth: () => assert.fail('width was calculated with ' + kind),
    };
    measureChartAxis(() => axis, () => assert.fail('stale width was applied'));
    deliver([{ target: tick, boundingClientRect: { width: 28 } }]);
    if (kind === 'detached tick') tick.isConnected = false;
    else if (kind === 'adopted label') label.ownerDocument = {};
    else targets = [tick, { ...element(), isConnected: false }];
    deliver([{ target: label, boundingClientRect: { width: 0 } }]);
    assert.equal(observed.size, 0);
  }
});

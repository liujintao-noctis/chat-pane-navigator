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

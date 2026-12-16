import assert from 'node:assert/strict';
import test from 'node:test';
import { rowAt } from '../src/renderer/directory-list.js';

test('directory rows can be located without scanning or mounting all preceding rows', () => {
  const offsets = Float64Array.from([0, 28, 120, 161.5, 193]);
  for (const [position, index] of [[-20, 0], [0, 0], [27.9, 0], [28, 1],
    [42, 1], [120, 2], [160, 2], [161.5, 3], [600, 3]]) {
    assert.equal(rowAt(offsets, position), index);
  }
});

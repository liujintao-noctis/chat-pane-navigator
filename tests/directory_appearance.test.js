import assert from 'node:assert/strict';
import test from 'node:test';
import { readAppearance } from '../src/renderer/directory-appearance.js';

test('directory appearance restores valid settings and replaces malformed values', () => {
  const defaults = { size: '', color: 'theme', custom: '#6b90c8', spacing: 'normal' };
  for (const raw of [null, '{', '42', '{}']) {
    assert.deepEqual(readAppearance(raw), defaults);
  }
  const saved = { size: '18', color: 'custom', custom: '#12aB34', spacing: 'loose' };
  assert.deepEqual(readAppearance(JSON.stringify(saved)), saved);
  assert.deepEqual(readAppearance('{"size":"999","color":["blue"],"custom":"url(bad)","spacing":{"toString":1}}'),
    defaults);
});

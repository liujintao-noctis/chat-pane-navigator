import assert from 'node:assert/strict';
import test from 'node:test';
import { directoryAppearance, readAppearance } from '../src/renderer/directory-appearance.js';
import { fire, makeDocument } from './directory_dom_fixture.js';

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

test('only local storage events reread the current directory appearance', () => {
  const key = 'chat-pane-navigator.directory-appearance';
  let current = '{"size":"18","color":"teal"}';
  let reads = 0;
  const document = makeDocument();
  const panel = document.createElement('aside');
  const view = document.defaultView = new EventTarget();
  const local = view.localStorage = { getItem(name) {
    assert.equal(name, key);
    reads++;
    return current;
  } };
  const session = view.sessionStorage = {};
  const controller = new AbortController();
  const metrics = [];
  directoryAppearance(panel, controller.signal, scale => metrics.push(scale));
  const size = () => panel.style.getPropertyValue('--nav-entry-size');
  assert.equal(size(), '18px');

  current = '{"size":"22","color":"custom","custom":"#123456"}';
  fire(view, 'storage', { key: null, storageArea: session, newValue: null });
  fire(view, 'storage', { key: 'unrelated', storageArea: local, newValue: 'null' });
  assert.equal(reads, 1);
  assert.equal(size(), '18px');

  fire(view, 'storage', { key, storageArea: local, newValue: current });
  fire(view, 'storage', { key, storageArea: local, newValue: '{"size":"14"}' });
  assert.equal(size(), '22px');
  assert.equal(panel.style.getPropertyValue('--nav-entry-color'), '#123456');
  assert.equal(metrics.length, 2);

  current = null;
  fire(view, 'storage', { key: null, storageArea: local, newValue: '{"size":"20"}' });
  assert.equal(size(), '');
  controller.abort();
  fire(view, 'storage', { key, storageArea: local });
  assert.equal(reads, 4);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshEditorFonts } from '../src/renderer/editor-fonts.js';

test('editors share one font readiness read per frame and skip destroyed views', async (t) => {
  const frames = [];
  let reads = 0;
  let settleFonts;
  const pending = new Promise(resolve => { settleFonts = resolve; });
  globalThis.document = {
    fonts: { get ready() { reads++; return pending; } },
  };
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  t.after(() => {
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
  });

  const refreshed = [];
  const editor = () => ({
    destroyed: false,
    viewState: {},
    requestMeasure() { refreshed.push(this); },
  });
  const first = editor();
  const second = editor();
  const removed = editor();

  refreshEditorFonts(first);
  refreshEditorFonts(second);
  refreshEditorFonts(removed);
  removed.destroyed = true;
  assert.equal(reads, 0);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(reads, 1);
  assert.deepEqual(refreshed, []);

  settleFonts();
  await pending;
  assert.deepEqual(refreshed, [first, second]);
  assert.equal(first.viewState.mustMeasureContent, 'refresh');
  assert.equal(second.viewState.mustMeasureContent, 'refresh');

  const later = editor();
  refreshEditorFonts(later);
  frames.shift()();
  await pending;
  assert.equal(reads, 2);
  assert.deepEqual(refreshed, [first, second, later]);
});

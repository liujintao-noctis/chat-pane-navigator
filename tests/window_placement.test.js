import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import placement from '../src/electron/window-placement.cjs';

const { restoreBounds, rememberPrimary } = placement;
const area = { x: 20, y: 30, width: 1400, height: 950 };

test('restore keeps the main window on the connected display', () => {
  assert.deepEqual(restoreBounds({ x: 1600, y: -100, width: 1000, height: 800 }, area),
    { x: 420, y: 30, width: 1000, height: 800 });
  assert.deepEqual(restoreBounds({ x: 0, y: 0, width: 2300, height: 1250 }, area), area);
  assert.equal(restoreBounds({ x: 0, y: 0, width: 40, height: 800 }, area), null);
});

test('only the tracked primary geometry is restored and saved', t => {
  const data = mkdtempSync(join(tmpdir(), 'cpn-placement-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const file = join(data, 'navigator-primary-window.json');
  writeFileSync(file, JSON.stringify({ bounds: area, maximized: true }));
  const app = new EventEmitter();
  const screen = { getDisplayMatching: () => ({ workArea: area }) };
  const manager = rememberPrimary(app, screen, data);
  const primary = new EventEmitter();
  const calls = [];
  primary.isVisible = () => false;
  primary.isDestroyed = () => false;
  primary.isMaximized = () => false;
  primary.getNormalBounds = () => ({ x: 21, y: 43, width: 1250, height: 920 });
  primary.setBounds = bounds => calls.push(bounds);
  primary.maximize = () => calls.push('maximized');
  assert.equal(manager.hasPrimary(), false);
  manager.track(primary);
  assert.equal(manager.hasPrimary(), true);
  assert.deepEqual(calls, []);
  primary.emit('show');
  assert.deepEqual(calls, [area, 'maximized']);
  app.emit('before-quit');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')),
    { bounds: primary.getNormalBounds(), maximized: false });

  primary.emit('closed');
  assert.equal(manager.hasPrimary(), false);
  const replacement = new EventEmitter();
  Object.assign(replacement, {
    isDestroyed: () => false,
    isMaximized: () => false,
    getNormalBounds: () => ({ ...area, width: 1000 }),
  });
  manager.track(replacement);
  replacement.emit('close'); // The app may cancel this close.
  replacement.getNormalBounds = () => ({ ...area, width: 1200 });
  replacement.emit('close');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')),
    { bounds: replacement.getNormalBounds(), maximized: false });
});

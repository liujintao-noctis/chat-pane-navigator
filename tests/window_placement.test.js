import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import placement from '../src/electron/window-placement.cjs';

const { restoreBounds, rememberPrimary, showAccountReplacement } = placement;
const area = { x: 20, y: 30, width: 1400, height: 950 };

test('changing accounts retires the previous window before mapping its replacement', () => {
  for (const [state, after] of [
    [{ focused: true }, ['show', 'focus']],
    [{ fullscreen: true }, ['showInactive', 'fullscreen']],
    [{ minimized: true }, ['minimize']],
    [{ visible: false }, []],
  ]) {
    const events = [];
    const record = type => () => events.push(type);
    const previous = {
      isVisible: () => state.visible ?? true,
      isFocused: () => state.focused ?? false,
      isMinimized: () => state.minimized ?? false,
      isFullScreen: () => state.fullscreen ?? false,
      hide: record('hide old'),
      destroy: record('destroy old'),
    };
    const replacement = {
      show: record('show'),
      focus: record('focus'),
      showInactive: record('showInactive'),
      minimize: record('minimize'),
      setFullScreen: record('fullscreen'),
    };
    showAccountReplacement(previous, replacement);
    assert.deepEqual(events, ['hide old', 'destroy old', ...after]);
  }
});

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

function eligibleWindow(width) {
  const win = new EventEmitter();
  Object.assign(win, {
    isVisible: () => true,
    isDestroyed: () => false,
    isMaximized: () => false,
    getNormalBounds: () => ({ ...area, width }),
  });
  return win;
}

test('closing a second split host resumes saving another live eligible main window', t => {
  const data = mkdtempSync(join(tmpdir(), 'cpn-placement-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const app = new EventEmitter();
  const manager = rememberPrimary(app, {}, data);
  const first = eligibleWindow(1000);
  const second = eligibleWindow(1100);
  const child = eligibleWindow(1250);
  manager.track(first, false);
  manager.track(second, false);
  manager.track(child, false);
  manager.untrack(child);
  manager.track(second);
  second.emit('close');
  second.emit('closed');
  const file = join(data, 'navigator-primary-window.json');
  assert.equal(JSON.parse(readFileSync(file)).bounds.width, 1100);
  assert.equal(manager.hasPrimary(), true);
  first.getNormalBounds = () => ({ ...area, width: 1180 });
  app.emit('before-quit');
  assert.equal(JSON.parse(readFileSync(file)).bounds.width, 1180);
});

test('a failed atomic rename cleans its temporary file and a later save succeeds', t => {
  const data = mkdtempSync(join(tmpdir(), 'cpn-placement-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const file = join(data, 'navigator-primary-window.json');
  mkdirSync(file);
  const manager = rememberPrimary(new EventEmitter(), {}, data);
  const win = eligibleWindow(1050);
  manager.track(win);
  win.emit('close');
  assert.deepEqual(readdirSync(data), ['navigator-primary-window.json']);
  rmSync(file, { recursive: true });
  const oldTemp = file + '.' + process.pid + '.tmp';
  writeFileSync(oldTemp, 'stale temp file');
  win.emit('close');
  assert.equal(JSON.parse(readFileSync(file)).bounds.width, 1050);
  assert.equal(readFileSync(oldTemp, 'utf8'), 'stale temp file');
});

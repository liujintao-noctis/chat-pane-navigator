import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const bridge = readFileSync(new URL('../src/electron/main.cjs', import.meta.url), 'utf8');
const preload = readFileSync(new URL('../src/electron/preload.cjs', import.meta.url), 'utf8');
const channel = 'chat-pane-navigator-geometry-v1';
const pairId = '01234567-89ab-cdef-0123-456789abcdef';
const childViewId = 'fedcba98-7654-3210-fedc-ba9876543210';
const source = '/worktrees/chat-pane-navigator/src';
const profile = '/local-data/chatgpt-app-secondary';

function loadBridge(overrides = {}) {
  const app = new EventEmitter();
  const sessions = [];
  const requests = [];
  const timers = new Map();
  const session = { registerPreloadScript: spec => sessions.push(spec) };
  const environment = {
    DISPLAY: ':1',
    CHAT_PANE_NAVIGATOR_PROFILE: profile,
    CHAT_PANE_NAVIGATOR_SOURCE: source,
    CODEX_ELECTRON_USER_DATA_PATH: profile + '/desktop',
    CODEX_HOME: profile + '/codex',
    ...overrides,
  };
  const modules = {
    './.vite/build/early-bootstrap.js': {},
    electron: { app },
    './chat-pane-navigator-window-placement.cjs': {
      rememberPrimary: () => ({ track() {}, hasPrimary: () => false }),
    },
    'node:path': {
      join: (...parts) => parts.join('/'),
      isAbsolute: value => value.startsWith('/'),
    },
    'node:child_process': {
      spawn(program, args) {
        const worker = new EventEmitter();
        worker.stdin = new EventEmitter();
        worker.stdin.writable = true;
        const request = { program, args: Array.from(args), messages: [], ended: false, worker };
        worker.stdin.write = data => request.messages.push(JSON.parse(data));
        worker.stdin.end = () => { request.ended = true; };
        requests.push(request);
        return worker;
      },
    },
  };
  runInNewContext(bridge, {
    require(name) {
      assert.ok(name in modules, name);
      return modules[name];
    },
    __dirname: '/installed/app.asar',
    process: { platform: 'linux', env: environment },
    setTimeout(callback, delay) {
      const id = { unref() {} };
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: id => timers.delete(id),
  });

  function window(id, url = 'app://-/index.html?mode=chat') {
    const win = new EventEmitter();
    const wc = new EventEmitter();
    wc.session = session;
    wc.mainFrame = {};
    wc.ipc = new EventEmitter();
    wc.getURL = () => url;
    win.notifications = [];
    wc.send = (...args) => win.notifications.push(args);
    win.webContents = wc;
    win.isDestroyed = () => false;
    win.visible = true;
    win.minimized = false;
    win.isVisible = () => win.visible;
    win.isMinimized = () => win.minimized;
    win.throttlingChanges = [];
    let throttling = true;
    wc.getBackgroundThrottling = () => throttling;
    wc.setBackgroundThrottling = enabled => {
      throttling = enabled;
      win.throttlingChanges.push(enabled);
    };
    win.getNativeWindowHandle = () => ({ readUInt32LE: () => id });
    win.closeRequests = 0;
    win.close = () => { win.closeRequests++; };
    app.emit('browser-window-created', {}, win);
    win.send = (side, shape, frame = wc.mainFrame) =>
      wc.ipc.emit(channel, { sender: wc, senderFrame: frame }, pairId, side, shape);
    return win;
  }
  return { sessions, requests, window, timers };
}

test('paired windows use the migrated helper path and one namespaced preload', () => {
  const { sessions, requests, window } = loadBridge();
  const host = window(12);
  const child = window(34, 'app://-/detached-window.html#chat');
  const shape = [0.5, 0.9, 0.1, 0, 1];
  host.send('host', shape);
  assert.equal(requests.length, 0);
  child.send('child', childViewId);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].filePath, '/installed/app.asar/chat-pane-navigator-preload.cjs');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].program, '/usr/bin/python3');
  assert.deepEqual(requests[0].args, ['-EsB', source + '/split.py', '12', '34']);
  assert.deepEqual(requests[0].messages, [shape]);
  child.emit('closed');
  assert.equal(requests[0].ended, true);
});

test('other origins, frames and malformed window sizes do not start the helper', () => {
  const { requests, window } = loadBridge();
  window(12, 'https://example.invalid/index.html').send('host', [0.5, 0.9, 0.1, 0, 1]);
  window(13).send('host', [0.5, 0.9, 0.1, 0, 1], {});
  window(14).send('host', [1.5, 0.9, 0.1, 0, 1]);
  window(34).send('child', childViewId);
  assert.deepEqual(requests, []);
});

test('only the paired child may request its native close and cleanup waits for completion', () => {
  const { requests, window } = loadBridge();
  const host = window(12);
  const child = window(34, 'app://-/detached-window.html#chat');
  const other = window(56);
  host.send('host', [0.5, 0.9, 0.1, 0, 0]);
  child.send('child', childViewId);
  host.send('release');
  other.send('release');
  child.send('release', undefined, {});
  assert.equal(child.closeRequests, 0);
  child.send('release');
  assert.equal(child.closeRequests, 1);
  assert.equal(requests[0].ended, false);
  assert.deepEqual(host.notifications, []);
  child.emit('closed');
  assert.equal(requests[0].ended, true);
  assert.deepEqual(host.notifications, [['chat-pane-navigator-peer-closed-v1', pairId, childViewId, 'closed']]);
});

test('child navigation preserves same-document state and releases a replaced document', () => {
  const { requests, window } = loadBridge();
  const host = window(12);
  const child = window(34);
  host.send('host', [0.5, 0.9, 0.1, 0, 1]);
  child.send('child', childViewId);
  child.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  child.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  assert.equal(requests[0].ended, false);
  child.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(requests[0].ended, true);
  assert.deepEqual(host.notifications, [['chat-pane-navigator-peer-closed-v1', pairId, childViewId, 'closed']]);
});

test('a failed helper or child renderer frees the pane and lets the host pair again', () => {
  const { requests, window } = loadBridge();
  const host = window(12);
  const child = window(34);
  const update = visible => host.send('host', [0.5, 0.9, 0.1, 0, visible]);
  update(1);
  child.send('child', childViewId);
  host.emit('resize');
  requests[0].worker.stdin.emit('error', new Error('broken pipe'));
  requests[0].worker.emit('exit', 1);
  assert.deepEqual(child.throttlingChanges, [false, true]);
  assert.equal(host.notifications.length, 1);
  assert.equal(host.notifications[0].at(-1), 'failed');

  update(0);
  update(1);
  const replacement = window(56);
  replacement.send('child', childViewId);
  child.emit('closed');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].ended, false);
  replacement.webContents.emit('render-process-gone');
  assert.equal(requests[1].ended, true);
  assert.equal(host.notifications.length, 2);
  assert.equal(host.notifications[1].at(-1), 'failed');
});

test('a host resize temporarily keeps the open pane visible through its pending size updates', () => {
  const { window, timers } = loadBridge();
  const host = window(12);
  const child = window(34);
  host.send('host', [0.5, 0.9, 0.1, 0, 1]);
  child.send('child', childViewId);

  child.emit('resize');
  assert.deepEqual(child.throttlingChanges, []);
  host.emit('resize');
  assert.deepEqual(child.throttlingChanges, [false]);
  const firstTimer = timers.keys().next().value;
  child.emit('resize');
  assert.equal(timers.has(firstTimer), false);
  assert.equal(timers.size, 1);
  const settled = timers.values().next().value;
  assert.equal(settled.delay, 320);
  settled.callback();
  assert.deepEqual(child.throttlingChanges, [false, true]);
  assert.equal(timers.size, 0);
});

test('folding, minimizing and leaving a paired view restore throttling immediately', () => {
  const { window, timers } = loadBridge();
  const host = window(12);
  const child = window(34);
  const shape = [0.5, 0.9, 0.1, 0, 1];
  host.send('host', shape);
  child.send('child', childViewId);

  host.emit('resize');
  host.send('host', [0.5, 0.9, 0.1, 0, 0]);
  host.emit('resize');
  assert.deepEqual(child.throttlingChanges, [false, true]);
  assert.equal(timers.size, 0);

  host.send('host', shape);
  host.emit('resize');
  host.minimized = true;
  host.emit('minimize');
  host.emit('resize');
  assert.deepEqual(child.throttlingChanges, [false, true, false, true]);
  assert.equal(timers.size, 0);

  host.minimized = false;
  host.emit('resize');
  host.emit('closed');
  assert.deepEqual(child.throttlingChanges, [false, true, false, true, false, true]);
  assert.equal(timers.size, 0);
});

test('a resize leaves an already unthrottled pane alone', () => {
  const { window, timers } = loadBridge();
  const host = window(12);
  const child = window(34);
  child.webContents.setBackgroundThrottling(false);
  host.send('host', [0.5, 0.9, 0.1, 0, 1]);
  child.send('child', childViewId);
  host.emit('resize');
  host.emit('hide');
  assert.deepEqual(child.throttlingChanges, [false]);
  assert.equal(timers.size, 0);
});

test('the window hooks are scoped to the independent profile', () => {
  const { sessions, window } = loadBridge({ CODEX_HOME: '/other-profile' });
  window(12);
  assert.deepEqual(sessions, []);
});

test('preload sends each changed geometry once from the main app frame', () => {
  const slot = {
    dataset: { pair: pairId, rw: '0.5', rh: '0.9', inset: '0.1', selected: '0' },
    hasAttribute: () => false,
  };
  const listeners = new Map();
  const sends = [];
  runInNewContext(preload, {
    process: { isMainFrame: true },
    location: { protocol: 'app:', host: '-', pathname: '/index.html' },
    document: { documentElement: { dataset: {} }, getElementById: () => slot },
    window: { addEventListener: (event, fn) => listeners.set(event, fn) },
    require: () => ({ ipcRenderer: { on() {}, send: (...values) => sends.push(JSON.stringify(values)) } }),
  });
  const update = listeners.get('secondary-chat-layout');
  update();
  update();
  slot.dataset.selected = '1';
  update();
  assert.deepEqual(sends.map(JSON.parse), [
    [channel, pairId, 'host', [0.5, 0.9, 0.1, 0, 1]],
    [channel, pairId, 'host', [0.5, 0.9, 0.1, 1, 1]],
  ]);
});

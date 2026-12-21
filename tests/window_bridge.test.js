import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import editing from '../src/electron/edit-access.cjs';

const bridge = readFileSync(new URL('../src/electron/main.cjs', import.meta.url), 'utf8');
const preload = readFileSync(new URL('../src/electron/preload.cjs', import.meta.url), 'utf8');
const channel = 'chat-pane-navigator-geometry-v1';
const pairChannel = 'chat-pane-navigator-pair-v1';
const source = '/worktrees/chat-pane-navigator/src';
const profile = '/local-data/chatgpt-app-secondary';
const mainPage = 'app://-/index.html';
const pairId = '01234567-89ab-cdef-0123-456789abcdef';
const secondId = '01234567-89ab-cdef-0123-456789abcdee';
const shape = [0.5, 0.9, 0.1, 0, 1, 0.5, 0.1];

function legacyURL(id, page = mainPage) {
  return page + '?' + new URLSearchParams({ initialRoute: '/c/example?chat-pane-request=' + id });
}

function loadBridge({ env = {}, spawnMode = '', nativeItem = { id: 'newWindow' }, handoff, quota } = {}) {
  const app = new EventEmitter();
  app.whenReady = async () => {};
  const sessions = [];
  const placement = [];
  const splitChildren = new WeakMap();
  const helpers = [];
  const native = [];
  const timers = new Map();
  const session = { registerPreloadScript: spec => sessions.push(spec) };
  const environment = {
    DISPLAY: ':1',
    CHAT_PANE_NAVIGATOR_PROFILE: profile,
    CHAT_PANE_NAVIGATOR_SOURCE: source,
    CODEX_ELECTRON_USER_DATA_PATH: profile + '/desktop',
    CODEX_HOME: profile + '/codex',
    ...env,
  };
  let now = 10;
  const item = {
    enabled: true, visible: true,
    click(_event, host) {
      const scoped = AsyncLocalStorage.snapshot();
      const request = { host, create: args => scoped(() => { request.child = window(...args); }) };
      native.push(request);
    },
    ...nativeItem,
  };
  const modules = {
    './.vite/build/early-bootstrap.js': {},
    './chat-pane-navigator-native-handoff.cjs': handoff,
    './chat-pane-navigator-quota-source.cjs': quota && { openEditBridge: async () => null, ...quota },
    './edit-access.cjs': { editAccess: editing.createEditAccess() },
    electron: { app, Menu: { getApplicationMenu: () => ({
      getMenuItemById: id => id === 'file-menu' && { submenu: { items: [item] } },
    }) } },
    './chat-pane-navigator-window-placement.cjs': {
      splitChildren,
      rememberPrimary: () => ({
        track: (win, prefer = true) => placement.push(['track', win.id, prefer]),
        untrack: win => placement.push(['untrack', win.id]),
      }),
    },
    'node:path': path,
    'node:readline': { createInterface },
    'node:async_hooks': { AsyncLocalStorage },
    'node:crypto': { randomUUID },
    'node:child_process': {
      spawn(program, args) {
        if (spawnMode === 'throw') throw new Error('spawn failed');
        const worker = new EventEmitter();
        const helper = { program, args: Array.from(args), messages: [], signals: [], ended: false, worker };
        worker.kill = signal => helper.signals.push(signal);
        if (spawnMode !== 'no stdin') {
          worker.stdout = new PassThrough();
          worker.stdin = new EventEmitter();
          worker.stdin.writable = true;
          worker.stdin.write = data => {
            helper.messages.push(JSON.parse(data));
            return spawnMode !== 'blocked' || helper.messages.length > 1;
          };
          worker.stdin.end = () => { helper.ended = true; };
        }
        helpers.push(helper);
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
    URL, queueMicrotask, Date: { now: () => now },
    setTimeout(callback, delay) {
      const id = { unref() {} };
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: id => timers.delete(id),
  });

  function window(id, initialURL = mainPage + '?mode=chat') {
    const win = new EventEmitter();
    const wc = new EventEmitter();
    win.id = id;
    win.viewId = randomUUID();
    win.webContents = wc;
    wc.session = session;
    wc.mainFrame = {};
    wc.ipc = new EventEmitter();
    wc.ipcHandlers = new Map();
    wc.ipc.handle = (channel, callback) => wc.ipcHandlers.set(channel, callback);
    let url = '';
    let destroyed = false;
    wc.getURL = () => url;
    wc.isDestroyed = win.isDestroyed = () => destroyed;
    wc.isLoadingMainFrame = () => false;
    win.notifications = [];
    wc.send = (...args) => win.notifications.push(args);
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
    win.getNativeWindowHandle = () => Buffer.from([id, 0, 0, 0]);
    win.closeRequests = 0;
    win.getNormalBounds = () => ({ x: 10, y: 20, width: 900, height: 800 });
    win.getContentBounds = win.getNormalBounds;
    win.isMaximized = () => false;
    win.setBounds = bounds => { win.promotedBounds = bounds; };
    win.show = () => { win.visible = true; };
    win.focus = () => { win.promotedFocus = true; };
    win.close = () => { win.closeRequests++; };
    win.destroy = () => { destroyed = true; win.emit('closed'); };
    win.commit = next => {
      url = next;
      wc.mainFrame.url = next;
      wc.emit('did-navigate', {}, url);
      wc.emit('did-finish-load');
    };
    win.start = next => wc.emit('did-start-navigation',
      { isMainFrame: true, isSameDocument: false, url: next });
    win.send = (action, value, id = pairId, frame = wc.mainFrame) => {
      const answers = [];
      const event = { sender: wc, senderFrame: frame, set returnValue(reply) { answers.push(reply); } };
      wc.ipc.emit(channel, event, id, action, value);
      assert.ok(answers.length <= 1, 'Electron sends only the first synchronous reply');
      return answers[0];
    };
    win.openPeer = (peerId, id = pairId) => {
      win.send('open-file', undefined, id);
      const request = native.at(-1);
      assert.equal(request.host, win);
      request.create([peerId, 'app://-/detached-window.html']);
      return request.child;
    };
    app.emit('browser-window-created', {}, win);
    if (initialURL) {
      win.start(initialURL);
      win.commit(initialURL);
      win.send('ready', undefined, win.viewId);
    }
    return win;
  }

  function runTimer(delay) {
    const entry = [...timers].find(([, timer]) => timer.delay === delay);
    assert.ok(entry, 'missing timer at ' + delay);
    timers.delete(entry[0]);
    entry[1].callback();
  }
  return { sessions, placement, helpers, native, window, timers, runTimer, splitChildren,
    advance: ms => { now += ms; } };
}

function requestPair(host, id = pairId) {
  assert.equal(host.send('open', host.viewId, id), true);
}

function confirmPair(host, child, id = pairId) {
  assert.deepEqual(child.notifications.at(-1), [pairChannel, 'child', id, host.viewId]);
  child.send('child-accepted', undefined, id);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'host', id, child.viewId]);
  host.send('host-accepted', undefined, id);
}

function paired(bridge, host = bridge.window(12), id = pairId, childId = 34) {
  requestPair(host, id);
  const child = host.openPeer(childId, id);
  confirmPair(host, child, id);
  host.send('host', shape, id);
  bridge.helpers.at(-1)?.worker.stdout?.write('"embedded"\n');
  return { host, child };
}

test('retiring a split for an account change stops the helper without showing the child', async () => {
  const bridge = loadBridge();
  const { child } = paired(bridge);
  const helper = bridge.helpers[0];
  const retired = bridge.splitChildren.get(child)();
  assert.deepEqual(helper.signals, ['SIGUSR1']);
  assert.equal(helper.ended, false);
  assert.equal(child.isDestroyed(), false);
  helper.worker.emit('close');
  assert.equal(await retired, null);
  assert.equal(child.isDestroyed(), true);
});

test('quota label actions only accept its native main frame, visible conversation and matching source', async () => {
  const calls = [];
  const handoff = {
    updateVisibleTopics() {},
    windowShowsTopic: (id, thread, host) => id === 51 && thread === pairId && host === 'local',
  };
  const quota = {
    CLI_HOST: 'cpn-cli-quota',
    bindQuotaDialog() {},
    openQuotaMenu: async (win, params) => calls.push([win.id, params.threadId, params.hostId]),
    readQuotaAccount: async host => ({ plan: host }),
  };
  const fixture = loadBridge({ env: { CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME: '/fixture/cli' }, handoff, quota });
  const wc = fixture.window(51).webContents;
  const sender = { sender: wc, senderFrame: wc.mainFrame };
  const open = wc.ipcHandlers.get('cpn-open-quota-menu');
  const read = wc.ipcHandlers.get('cpn-read-quota-account');
  await open({ ...sender, senderFrame: { url: wc.mainFrame.url } }, pairId, 'local', 'zh-CN');
  await open(sender, secondId, 'local', 'zh-CN');
  await open(sender, pairId, 'cpn-cli-quota', 'zh-CN');
  await open(sender, pairId, 'arbitrary-host', 'zh-CN');
  assert.deepEqual(calls, []);
  assert.equal(await read(sender, pairId, 'cpn-cli-quota'), null);
  assert.equal(await read(sender, secondId, 'local'), null);
  assert.deepEqual(await read(sender, pairId, 'local'), { plan: 'local' });
  await open(sender, pairId, 'local', 'zh-CN');
  assert.deepEqual(calls, [[51, pairId, 'local']]);
});

test('writer checks cover only the visible native topic and discard a result after navigation', async () => {
  const calls = [];
  let visible = true;
  const handoff = {
    updateVisibleTopics() {},
    windowShowsTopic: (id, thread, host) => visible && id === 51 && thread === pairId && host === 'local',
    async writerReleased(thread) { calls.push(thread); visible = false; return true; },
  };
  const quota = { CLI_HOST: 'cpn-cli-quota', bindQuotaDialog() {} };
  const fixture = loadBridge({ env: { CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME: '/fixture/cli' }, handoff, quota });
  const wc = fixture.window(51).webContents;
  const sender = { sender: wc, senderFrame: wc.mainFrame };
  const released = wc.ipcHandlers.get('cpn-writer-released');
  assert.equal(await released({ ...sender, senderFrame: { url: wc.mainFrame.url } }, pairId, 'local'), false);
  assert.equal(await released(sender, secondId, 'local'), false);
  assert.equal(await released(sender, pairId, 'cpn-cli-quota'), false);
  assert.deepEqual(calls, []);
  assert.equal(await released(sender, pairId, 'local'), false);
  assert.deepEqual(calls, [pairId]);
});

test('retiring a split between helper exit and close waits for close and forwards SIGUSR1 if stopping', async () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  const helper = bridge.helpers[0];
  helper.worker.emit('exit');
  const retired = bridge.splitChildren.get(child)();
  assert.equal(child.isDestroyed(), false);
  helper.worker.emit('close');
  assert.equal(await retired, null);
  assert.equal(child.isDestroyed(), true);

  const second = paired(bridge, bridge.window(56), secondId, 78);
  const secondHelper = bridge.helpers[1];
  second.host.send('release-request', 'current', secondId);
  const token = second.host.notifications.at(-1)[3];
  second.host.send('release-result', { token, allowed: true }, secondId);
  assert.equal(secondHelper.ended, true);
  assert.deepEqual(secondHelper.signals, []);
  const secondRetired = bridge.splitChildren.get(second.child)();
  assert.deepEqual(secondHelper.signals, ['SIGUSR1']);
  secondHelper.worker.emit('close');
  assert.equal(await secondRetired, null);
  assert.equal(second.child.isDestroyed(), true);
});

test('the native helper starts only after both windows confirm the same request', () => {
  const { sessions, helpers, window, splitChildren } = loadBridge();
  const host = window(12);
  requestPair(host);
  const child = host.openPeer(34);
  assert.equal(splitChildren.has(host), false);
  assert.equal(splitChildren.has(child), true);
  assert.deepEqual(host.notifications, []);
  host.send('host', shape);
  child.send('child-accepted');
  host.send('host', shape);
  assert.equal(helpers.length, 0);
  host.send('host-accepted');
  host.send('host', shape);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].filePath, '/installed/app.asar/chat-pane-navigator-preload.cjs');
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0].program, '/usr/bin/python3');
  assert.deepEqual(helpers[0].args, ['-EsB', source + '/split.py', '12', '34']);
  assert.deepEqual(helpers[0].messages, [shape]);
  child.destroy();
  assert.equal(splitChildren.has(child), false);
  assert.equal(helpers[0].ended, true);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'closed']);
});

test('two native File requests bind only their own windows when creation finishes in reverse order', async () => {
  const { helpers, native, window, placement } = loadBridge({ nativeItem: { label: '新增視窗' } });
  const a = window(12);
  const b = window(13);
  requestPair(a);
  requestPair(b, secondId);
  a.send('open-file');
  b.send('open-file', undefined, secondId);
  assert.deepEqual(native.map(entry => entry.host.id), [12, 13]);
  const unrelated = window(55);
  unrelated.send('child-accepted');
  assert.deepEqual(unrelated.notifications, []);
  native[1].create([61]);
  await Promise.resolve();
  const childB = native[1].child;
  assert.deepEqual(childB.notifications, [[pairChannel, 'child', secondId, b.viewId]]);
  childB.send('child-accepted');
  assert.deepEqual(a.notifications, []);
  assert.deepEqual(b.notifications, []);
  confirmPair(b, childB, secondId);
  b.send('host', shape, secondId);
  native[0].create([62]);
  await Promise.resolve();
  confirmPair(a, native[0].child);
  a.send('host', shape);
  assert.deepEqual(helpers.map(helper => helper.args.slice(-2)), [['13', '61'], ['12', '62']]);
  assert.ok(placement.some(change => change[0] === 'track' && change[1] === 55 && change[2] === false));
  assert.equal(placement.some(change => change[0] === 'track' && [61, 62].includes(change[1])), false);
});

test('cancelled requests and later navigations of unrelated windows cannot claim children', async () => {
  const { helpers, native, window } = loadBridge();
  const host = window(12);
  requestPair(host);
  host.send('open-file');
  host.send('cancel-open');
  requestPair(host, secondId);
  native[0].create([34]);
  await Promise.resolve();
  const old = native[0].child;
  assert.deepEqual(old.notifications, []);
  assert.equal(old.closeRequests, 1);
  native[0].create([58]);
  assert.equal(native[0].child.closeRequests, 0);
  const unrelated = window(56, legacyURL(secondId));
  assert.deepEqual(unrelated.notifications, []);
  assert.equal(unrelated.closeRequests, 0);
  const child = host.openPeer(57, secondId);
  confirmPair(host, child, secondId);
  host.send('host', shape, secondId);
  assert.deepEqual(helpers.map(helper => helper.args.slice(-2)), [['12', '57']]);
});

test('a confirmed split that never embeds expires and closes its unused window', () => {
  const bridge = loadBridge();
  const host = bridge.window(12);
  requestPair(host);
  const child = host.openPeer(34);
  confirmPair(host, child);
  host.send('host', shape);
  bridge.runTimer(20000);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'failed']);
  assert.equal(child.closeRequests, 1);
  assert.equal(bridge.helpers[0].ended, true);
  requestPair(host, secondId);
});

test('the opening deadline stops when the native helper confirms embedding', () => {
  const bridge = loadBridge();
  const host = bridge.window(12);
  requestPair(host);
  const child = host.openPeer(34);
  confirmPair(host, child);
  host.send('host', shape);
  assert.ok([...bridge.timers.values()].some(timer => timer.delay === 20000));
  bridge.helpers[0].worker.stdout.write('"embedded"\n');
  assert.equal([...bridge.timers.values()].some(timer => timer.delay === 20000), false);
  assert.equal(child.closeRequests, 0);
  assert.equal(host.notifications.at(-1)[1], 'host');
});

test('helper exit waits for the embedding acknowledgement before choosing window cleanup', () => {
  const bridge = loadBridge();
  const host = bridge.window(12);
  requestPair(host);
  const child = host.openPeer(34);
  confirmPair(host, child);
  host.send('host', shape);
  const { worker } = bridge.helpers[0];
  worker.emit('exit');
  worker.stdout.end('"embedded"\n');
  worker.emit('close');
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'failed']);
  assert.equal(child.closeRequests, 0);
});

test('host close between helper exit and close waits for detachment confirmation', () => {
  const bridge = loadBridge();
  const { host } = paired(bridge);
  const { worker } = bridge.helpers[0];
  worker.emit('exit');
  host.send('release-request', 'current');
  const token = host.notifications.at(-1)[3];
  host.send('release-result', { token, allowed: true });
  assert.equal(host.closeRequests, 0);
  assert.notEqual(host.notifications.at(-1)?.[1], 'ended');
  worker.emit('close');
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'failed']);
  assert.equal(host.closeRequests, 0);
});

test('a close check that expired does not disable dragging', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  const helper = bridge.helpers[0];
  host.send('release-request', 'companion');
  const token = child.notifications.at(-1)[3];
  bridge.advance(5001);
  child.send('release-result', { token, allowed: true });
  assert.equal(child.closeRequests, 0);
  host.send('move-start', { kind: 'resize', point: [.5, .5] });
  assert.ok(helper.messages.at(-1)[7], 'an expired check must not block the next drag');
});

test('cancelling after the child replies clears its offer before the host can confirm', () => {
  const { helpers, window } = loadBridge();
  const host = window(12);
  requestPair(host);
  const child = host.openPeer(34);
  child.send('child-accepted');
  host.send('cancel-open');
  host.send('host-accepted');
  host.send('host', shape);
  assert.deepEqual(child.notifications.at(-1).slice(0, 3), [pairChannel, 'ended', pairId]);
  assert.deepEqual(helpers, []);
  requestPair(host, secondId);
});

test('other origins or frames cannot open a pair and sparse or nonfinite geometry is ignored', () => {
  const { helpers, window } = loadBridge();
  const stranger = window(11, 'https://example.invalid/index.html');
  assert.equal(stranger.send('open', stranger.viewId), false);
  const host = window(12);
  assert.equal(host.send('open', host.viewId, pairId, {}), false);
  requestPair(host);
  const child = host.openPeer(34);
  confirmPair(host, child);
  for (const value of [[0.5, , 0.1, 0, 1], [0.5, 0.9, Infinity, 0, 1], [1.5, 0.9, 0.1, 0, 1],
    [0.5, 0.9, NaN, 0, 1], [0.5, 0.9, 0.1, 0], [0.5, 0.9, 0.1, 0, 1, 0]]) {
    host.send('host', value);
  }
  host.send('host', shape, pairId, {});
  child.send('host', shape);
  assert.deepEqual(helpers, []);
  host.send('host', shape);
  assert.deepEqual(helpers[0].messages, [shape]);
});

test('a release needs a fresh host challenge and waits for the native close to finish', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  const other = bridge.window(56);
  const answer = (token, allowed = true) => ({ token, allowed });
  child.send('release-result', answer(randomUUID()));
  child.send('release-request');
  other.send('release-request');
  assert.equal(child.closeRequests, 0);

  host.send('release-request', 'companion');
  const first = child.notifications.at(-1).at(-1);
  child.send('release-result', answer(first, false));
  assert.deepEqual(host.notifications.at(-1).slice(0, 3), [pairChannel, 'release-declined', pairId]);
  child.send('release-result', answer(first));
  host.send('release-request', 'companion');
  const second = child.notifications.at(-1).at(-1);
  bridge.advance(5001);
  child.send('release-result', answer(second));
  assert.equal(child.closeRequests, 0);

  host.send('release-request', 'companion');
  const latest = child.notifications.at(-1).at(-1);
  child.send('release-result', answer(second));
  host.send('release-result', answer(latest));
  child.send('release-result', answer(latest), pairId, {});
  assert.equal(child.closeRequests, 0);
  child.send('release-result', answer(latest));
  child.send('release-result', answer(latest));
  assert.equal(child.closeRequests, 1);
  assert.equal(bridge.helpers[0].ended, false);
  child.destroy();
  assert.equal(bridge.helpers[0].ended, true);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'closed']);
});

test('closing the host verifies its draft and releases the native clip before promotion', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  host.send('host', shape);
  host.send('release-request', 'current');
  const [, challenge, , token] = host.notifications.at(-1);
  assert.equal(challenge, 'release-check');
  child.send('release-result', { token, allowed: true });
  assert.equal(bridge.helpers[0].ended, false);
  host.send('release-result', { token, allowed: true });
  assert.equal(bridge.helpers[0].ended, true);
  assert.equal(host.closeRequests, 0);
  bridge.helpers[0].worker.emit('exit');
  assert.equal(host.closeRequests, 0);
  bridge.helpers[0].worker.stdout.end('"detached"\n');
  bridge.helpers[0].worker.emit('close');
  assert.equal(host.closeRequests, 1);
  assert.equal(child.closeRequests, 0);
  assert.deepEqual(child.promotedBounds, host.getNormalBounds());
  assert.equal(child.promotedFocus, true);
});

test('the host cannot close when native detachment could not be verified', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  host.send('host', shape);
  host.send('release-request', 'current');
  const token = host.notifications.at(-1)[3];
  host.send('release-result', { token, allowed: true });
  bridge.helpers[0].worker.stdout.end();
  bridge.helpers[0].worker.emit('close');
  assert.equal(host.closeRequests, 0);
  assert.equal(child.closeRequests, 0);
  assert.equal(host.notifications.at(-1)[3], 'failed');
});

test('native pane moves start beyond the pressed point and ignore canceled samples', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  host.send('host', shape);
  const helper = bridge.helpers[0];
  child.send('move-start', { point: [.5, .01], title: 'Companion title' });
  assert.deepEqual(child.notifications.at(-1), [pairChannel, 'move-state', pairId, true]);
  const token = helper.messages.at(-1)[7];
  assert.ok(token);
  helper.worker.stdout.write(JSON.stringify([token, .75, .109, false]) + '\n');
  assert.equal(host.notifications.at(-1)[1], 'move-state');
  helper.worker.stdout.write(JSON.stringify([token, .15, .9, false]) + '\n');
  assert.equal(host.notifications.at(-1)[1], 'move-point');
  assert.equal(host.notifications.at(-1)[3].child, true);
  assert.equal(host.notifications.at(-1)[3].title, 'Companion title');
  host.send('move-cancel');
  assert.deepEqual(helper.messages.at(-1), shape);
  helper.worker.stdout.write(JSON.stringify([token, .15, .9, true]) + '\n');
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'move-state', pairId, false]);
  helper.worker.stdout.end();
});

test('a stationary title click stays a click and a quick release carries the landing position', () => {
  const bridge = loadBridge();
  const { host } = paired(bridge);
  host.send('host', shape);
  const helper = bridge.helpers[0];
  host.send('move-start', { point: [.22, .13], title: 'Title' });
  helper.worker.stdout.write(JSON.stringify([helper.messages.at(-1)[7], .221, .13, true]) + '\n');
  assert.equal(host.notifications.some(([, action]) => action === 'move-point'), false);
  host.send('move-start', { point: [.22, .13], title: 'Title' });
  helper.worker.stdout.write(JSON.stringify([helper.messages.at(-1)[7], .78, .95, true]) + '\n');
  const [, action, , detail] = host.notifications.at(-2);
  assert.equal(action, 'move-point');
  assert.equal(detail.released, true);
  assert.equal(detail.child, false);
  assert.equal(detail.y, .95);
  helper.worker.stdout.end();
});

test('divider resize previews reach both windows and restore the pane throttling after the final frame', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  host.send('host', shape);
  const helper = bridge.helpers[0];
  const detail = { kind: 'resize', point: [.5, .6] };
  child.send('move-start', detail);
  assert.deepEqual(helper.messages.at(-1), shape);
  host.send('move-start', detail);
  const token = helper.messages.at(-1)[7];
  assert.deepEqual(child.throttlingChanges, [false]);
  helper.worker.stdout.write(JSON.stringify([token, .504, .6, false]) + '\n');
  for (const window of [host, child]) {
    const [, action, , point] = window.notifications.at(-1);
    assert.equal(action, 'move-point');
    assert.equal(point.kind, 'resize');
    assert.equal(point.x, .504);
  }
  helper.worker.stdout.write(JSON.stringify([token, .6, .6, true]) + '\n');
  assert.equal(host.notifications.at(-2)[3].released, true);
  assert.deepEqual(child.throttlingChanges, [false]);
  bridge.runTimer(320);
  assert.deepEqual(child.throttlingChanges, [false, true]);
  helper.worker.stdout.end();
});

test('same-document, subframe and cancelled navigation preserve a pair until a main-frame commit', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  const wc = child.webContents;
  const next = mainPage + '?next';
  wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  child.start(next);
  child.send('child-accepted');
  assert.equal(bridge.helpers[0].ended, false);
  wc.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', next, true);
  host.send('release-request', 'companion');
  assert.equal(child.notifications.at(-1)[1], 'release-check');
  child.start(next);
  child.send('ready', undefined, child.viewId);
  child.send('child-accepted');
  child.commit(next);
  child.send('child-accepted');
  host.send('host', shape);
  assert.equal(bridge.helpers[0].ended, true);
  assert.equal(bridge.helpers.length, 1);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'closed']);
});

test('new registrations wait for provisional navigation to cancel or commit', async () => {
  const { helpers, window } = loadBridge();
  const host = window(12);
  const earlier = mainPage + '?first';
  const next = mainPage + '?second';
  host.start(earlier);
  host.start(next);
  host.webContents.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', earlier, true);
  assert.equal(host.send('open', host.viewId), false);
  const stale = window(34, legacyURL(pairId));
  assert.deepEqual(stale.notifications, []);
  host.webContents.emit('will-navigate', { defaultPrevented: true });
  await Promise.resolve();
  requestPair(host);
  host.start(next);
  assert.equal(host.send('open', host.viewId, secondId), false);
  host.commit(next);
  assert.equal(host.send('open', host.viewId), false);
  host.viewId = randomUUID();
  host.send('ready', undefined, host.viewId);
  requestPair(host, secondId);
  const child = host.openPeer(35, secondId);
  confirmPair(host, child, secondId);
  host.send('host', shape, secondId);
  assert.deepEqual(helpers.map(helper => helper.args.slice(-2)), [['12', '35']]);
});

test('spawn exceptions and missing helper pipes leave both windows unpaired', () => {
  for (const spawnMode of ['throw', 'no stdin']) {
    const bridge = loadBridge({ spawnMode });
    const { host, child } = paired(bridge);
    const ended = [pairChannel, 'ended', pairId, 'failed'];
    assert.deepEqual(host.notifications.at(-1), ended);
    assert.deepEqual(child.notifications.at(-1), ended);
    assert.equal(child.closeRequests, 1);
    requestPair(host, secondId);
    if (bridge.helpers.length) {
      bridge.helpers[0].worker.emit('error', new Error('cannot spawn'));
      bridge.helpers[0].worker.emit('close');
      assert.equal(bridge.timers.size, 0);
    }
  }
});

test('backpressure sends only the latest queued geometry and discards it on cleanup', () => {
  const bridge = loadBridge({ spawnMode: 'blocked' });
  const { host, child } = paired(bridge);
  const helper = bridge.helpers[0];
  const latest = [0.52, 0.9, 0.1, 1, 1, 0.48, 0.1];
  host.send('host', [0.51, 0.9, 0.1, 1, 1, 0.49, 0.1]);
  host.send('host', latest);
  assert.deepEqual(helper.messages, [shape]);
  helper.worker.stdin.emit('drain');
  assert.deepEqual(helper.messages, [shape, latest]);
  child.destroy();
  host.send('host', shape);
  helper.worker.stdin.emit('drain');
  assert.deepEqual(helper.messages, [shape, latest]);
  assert.equal(helper.ended, true);
});

test('a stalled helper receives bounded SIGTERM and SIGKILL, while prompt exit clears the deadline', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  const first = bridge.helpers[0];
  child.destroy();
  assert.equal(first.ended, true);
  assert.deepEqual(first.signals, []);
  bridge.runTimer(1000);
  assert.deepEqual(first.signals, ['SIGTERM']);
  bridge.runTimer(1000);
  assert.deepEqual(first.signals, ['SIGTERM', 'SIGKILL']);
  const replacement = paired(bridge, host, secondId, 56);
  replacement.child.destroy();
  bridge.helpers[1].worker.emit('exit', 0);
  assert.deepEqual(bridge.helpers[1].signals, []);
  assert.equal(bridge.timers.size, 0);
});

test('broken pipes and renderer crashes restore throttling and allow a new split', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  host.emit('resize');
  bridge.helpers[0].worker.stdin.emit('error', new Error('broken pipe'));
  bridge.helpers[0].worker.emit('exit', 1);
  assert.deepEqual(child.throttlingChanges, [false, true]);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', pairId, 'failed']);
  const replacement = paired(bridge, host, secondId, 56);
  child.destroy();
  assert.equal(bridge.helpers[1].ended, false);
  replacement.child.webContents.emit('render-process-gone');
  assert.equal(bridge.helpers[1].ended, true);
  assert.deepEqual(host.notifications.at(-1), [pairChannel, 'ended', secondId, 'failed']);
});

test('host resizing, folding and minimizing restore the correct child throttling', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  child.emit('resize');
  assert.deepEqual(child.throttlingChanges, []);
  host.emit('resize');
  assert.deepEqual(child.throttlingChanges, [false]);
  const firstTimer = bridge.timers.keys().next().value;
  child.emit('resize');
  assert.equal(bridge.timers.has(firstTimer), false);
  bridge.runTimer(320);
  assert.deepEqual(child.throttlingChanges, [false, true]);

  host.emit('resize');
  host.send('host', [0.5, 0.9, 0.1, 0, 0, 0.5, 0.1]);
  host.emit('resize');
  assert.deepEqual(child.throttlingChanges, [false, true, false, true]);
  assert.equal(bridge.timers.size, 0);

  host.send('host', shape);
  host.emit('resize');
  host.minimized = true;
  host.emit('minimize');
  host.emit('resize');
  assert.deepEqual(child.throttlingChanges, [false, true, false, true, false, true]);
  assert.equal(bridge.timers.size, 0);
});

test('an already unthrottled child stays unthrottled', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  child.webContents.setBackgroundThrottling(false);
  host.emit('resize');
  host.emit('hide');
  assert.deepEqual(child.throttlingChanges, [false]);
  assert.equal(bridge.timers.size, 0);
});

test('window hooks work with the normal desktop and CLI profile settings', () => {
  const { sessions, window } = loadBridge({ env: { CODEX_HOME: '/other-profile' } });
  window(12);
  assert.equal(sessions.length, 1);
});

function loadPreload(quotaPreferences = null) {
  const slot = { dataset: { pair: pairId, rw: '0.5', rh: '0.9', inset: '0.1', selected: '0', rx: '0.5', ry: '0.1' },
    folded: false, hasAttribute: name => name === 'data-folded' && slot.folded };
  const window = new EventTarget();
  const ipc = new EventEmitter();
  const sends = [];
  const surfaces = [];
  let observer;
  let flushFrame;
  const resize = { observe() {}, disconnect() {} };
  Object.assign(window, {
    innerWidth: 1000, innerHeight: 800,
    requestAnimationFrame(callback) { flushFrame = callback; return 1; },
    cancelAnimationFrame() { flushFrame = undefined; },
  });
  class MutationObserver {
    constructor(callback) { observer = this; this.callback = callback; }
    observe() { this.observing = true; }
    disconnect() { this.observing = false; }
  }
  ipc.send = (...values) => sends.push(JSON.parse(JSON.stringify(values)));
  ipc.sendSync = (...values) => {
    if (values[0] === 'cpn-read-quota-preferences') return quotaPreferences;
    ipc.send(...values);
    return true;
  };
  const exposed = {};
  ipc.invoke = async (...values) => values;
  runInNewContext(preload, {
    process: { isMainFrame: true },
    location: { protocol: 'app:', host: '-', pathname: '/index.html' },
    document: { body: {}, querySelector: () => null, getElementById: () => slot, querySelectorAll: () => surfaces,
      addEventListener() {}, removeEventListener() {}, documentElement: { removeAttribute() {} } },
    getComputedStyle: () => ({ visibility: 'visible' }),
    window, CustomEvent, Event, MutationObserver, ResizeObserver: function () { return resize; },
    require: () => ({ ipcRenderer: ipc, contextBridge: {
      exposeInMainWorld(name, value) { exposed[name] = value; },
    } }),
  });
  window.addEventListener('secondary-chat-paired', event => window.dispatchEvent(
    new CustomEvent('secondary-chat-accept-pair', { detail: event.detail.id })));
  return { ipc, sends, slot, window, surfaces, exposed, get observer() { return observer; },
    flush() { flushFrame?.(); } };
}

test('the isolated renderer exposes scoped quota preferences, usage and display actions', async () => {
  const { ipc, exposed } = loadPreload([[pairId, 'cpn-cli-quota']]);
  assert.equal(exposed.cpnQuotaSource.hostFor(pairId), 'cpn-cli-quota');
  assert.equal(exposed.cpnQuotaSource.hostFor(secondId), null);
  assert.deepEqual(await exposed.cpnQuotaSource.readCliUsage(pairId), ['cpn-read-cli-usage', pairId]);
  assert.deepEqual(await exposed.cpnQuotaSource.readAccount(pairId, 'cpn-cli-quota'),
    ['cpn-read-quota-account', pairId, 'cpn-cli-quota']);
  assert.deepEqual(await exposed.cpnQuotaSource.openMenu(pairId, 'cpn-cli-quota', 'zh-CN'),
    ['cpn-open-quota-menu', pairId, 'cpn-cli-quota', 'zh-CN']);
  ipc.emit('cpn-quota-preferences', {}, [[pairId, 'local'], [secondId, 'cpn-cli-quota']]);
  assert.equal(exposed.cpnQuotaSource.hostFor(pairId), 'local');
  assert.equal(exposed.cpnQuotaSource.hostFor(secondId), 'cpn-cli-quota');
  ipc.emit('cpn-quota-preferences', {}, null);
  assert.equal(exposed.cpnQuotaSource.hostFor(secondId), 'cpn-cli-quota');
  assert.equal(loadPreload().exposed.cpnQuotaSource, undefined);
});

test('preload measures only a main-confirmed host and sends changed geometry once', () => {
  const { ipc, window, sends, slot } = loadPreload();
  const update = () => window.dispatchEvent(new Event('secondary-chat-layout'));
  update();
  assert.deepEqual(sends, []);
  ipc.emit(pairChannel, {}, 'host', pairId, randomUUID());
  update();
  update();
  slot.dataset.selected = '1';
  update();
  ipc.emit(pairChannel, {}, 'ended', pairId, 'closed');
  slot.dataset.selected = '0';
  update();
  assert.deepEqual(sends, [
    [channel, pairId, 'host-accepted'],
    [channel, pairId, 'host', shape],
    [channel, pairId, 'host', [0.5, 0.9, 0.1, 1, 1, 0.5, 0.1]],
  ]);
});

test('host popups expose only their bounds and a modal keeps the peer visible with input blocked', () => {
  const bridge = loadPreload();
  const { ipc, window, sends, slot, surfaces } = bridge;
  const update = () => window.dispatchEvent(new Event('secondary-chat-layout'));
  ipc.emit(pairChannel, {}, 'host', pairId, randomUUID());
  slot.dataset.selected = '1';
  update();
  const surface = {
    nodeType: 1, closed: false, modal: false,
    matches(selector) { return selector.startsWith('dialog:modal') ? this.modal : !selector.startsWith('dialog:not'); },
    closest(selector) { return this.closed && selector.startsWith('[hidden]') ? this : null; },
    getBoundingClientRect: () => ({ left: 425, top: 360, right: 575, bottom: 440 }),
  };
  surfaces.push(surface);
  const scrollArea = { closest: selector => selector.includes('.thread-scroll-container') ? scrollArea : null };
  bridge.observer.callback([{ type: 'childList', target: scrollArea, addedNodes: [surface], removedNodes: [] }]);
  bridge.flush();
  surface.modal = true;
  bridge.observer.callback([{ type: 'attributes', target: surface, attributeName: 'aria-modal' }]);
  bridge.flush();
  update();
  const rectangle = [[.425, .45, .575, .55]];
  assert.deepEqual(sends.slice(1), [
    [channel, pairId, 'host', [0.5, 0.9, 0.1, 1, 1, 0.5, 0.1]],
    [channel, pairId, 'host', [0.5, 0.9, 0.1, 1, 1, 0.5, 0.1, [false, rectangle]]],
    [channel, pairId, 'host', [0.5, 0.9, 0.1, 0, 1, 0.5, 0.1, [true, rectangle]]],
  ]);
  assert.equal(slot.folded, false);

  slot.folded = true;
  surface.closed = true;
  bridge.observer.callback([{ type: 'attributes', target: surface, attributeName: 'data-state' }]);
  bridge.flush();
  assert.deepEqual(sends.at(-1), [channel, pairId, 'host', [0.5, 0.9, 0.1, 0, 0, 0.5, 0.1]]);
  slot.folded = false;
  update();
  assert.deepEqual(sends.at(-1), [channel, pairId, 'host', [0.5, 0.9, 0.1, 1, 1, 0.5, 0.1]]);
  ipc.emit(pairChannel, {}, 'ended', pairId, 'closed');
  assert.equal(bridge.observer.observing, false);
});

test('preload skips degenerate cutouts and keeps modal cutouts ahead of other popups', () => {
  const bridge = loadPreload();
  const { ipc, window, sends, slot, surfaces } = bridge;
  const update = () => window.dispatchEvent(new Event('secondary-chat-layout'));
  const makeSurface = (rect, modal = false) => ({
    nodeType: 1,
    matches(selector) { return selector.startsWith('dialog:modal') ? modal : !selector.startsWith('dialog:not'); },
    closest() { return null; },
    getBoundingClientRect: () => rect,
  });
  ipc.emit(pairChannel, {}, 'host', pairId, randomUUID());
  slot.dataset.selected = '1';
  slot.dataset.rx = '0';
  slot.dataset.ry = '0';
  slot.dataset.rw = '1';
  slot.dataset.rh = '1';
  surfaces.push(makeSurface({ left: -50, top: 20, right: 0.0004, bottom: 120 }));
  update();
  assert.deepEqual(sends.at(-1), [channel, pairId, 'host', [1, 1, 0.1, 1, 1, 0, 0]]);

  window.innerWidth = 0;
  surfaces.splice(0, surfaces.length, makeSurface({ left: 10, top: 10, right: 100, bottom: 100 }));
  update();
  assert.deepEqual(sends.at(-1), [channel, pairId, 'host', [1, 1, 0.1, 1, 1, 0, 0]]);

  window.innerWidth = 1000;
  surfaces.splice(0);
  for (let i = 0; i < 8; i++) {
    surfaces.push(makeSurface({ left: 10 + i * 20, top: 10, right: 25 + i * 20, bottom: 60 }, false));
  }
  surfaces.push(makeSurface({ left: 400, top: 300, right: 600, bottom: 500 }, true));
  update();
  const lastShape = sends.at(-1)[3];
  assert.equal(lastShape[7][0], true);
  assert.equal(lastShape[7][1].length, 8);
  assert.deepEqual(lastShape[7][1][0], [0.4, 0.375, 0.6, 0.625]);
});

test('the bridge forwards valid host cutouts and clears modal state in the peer', () => {
  const bridge = loadBridge();
  const { host, child } = paired(bridge);
  const popup = [true, [[.4, .2, .6, .5]]];
  child.send('host', [...shape, popup]);
  host.send('host', [...shape, [true, [[.6, .2, .4, .5]]]]);
  assert.deepEqual(bridge.helpers[0].messages, [shape]);
  host.send('host', [...shape, popup]);
  assert.deepEqual(bridge.helpers[0].messages.at(-1), [...shape, null, popup]);
  assert.deepEqual(child.notifications.at(-1), [pairChannel, 'host-modal', pairId, true]);
  host.send('host', shape);
  assert.deepEqual(bridge.helpers[0].messages.at(-1), shape);
  assert.deepEqual(child.notifications.at(-1), [pairChannel, 'host-modal', pairId, false]);
});

test('preload forwards approval only while handling the paired child challenge', () => {
  const { ipc, window, sends } = loadPreload();
  const respond = () => window.dispatchEvent(new CustomEvent('secondary-chat-release-result', { detail: true }));
  ipc.emit(pairChannel, {}, 'child', pairId, randomUUID());
  respond();
  window.dispatchEvent(new Event('secondary-chat-release'));
  window.addEventListener('secondary-chat-check-release', () => { respond(); respond(); });
  ipc.emit(pairChannel, {}, 'release-check', secondId, 'unrelated');
  ipc.emit(pairChannel, {}, 'release-check', pairId, 'issued-one-shot');
  respond();
  assert.deepEqual(sends, [
    [channel, pairId, 'child-accepted'],
    [channel, pairId, 'release-result', { token: 'issued-one-shot', allowed: true }],
  ]);
});

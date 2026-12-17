'use strict';

// Private entry for the secondary profile. Load the packaged application intact.
require('./.vite/build/early-bootstrap.js');

const { app, Menu, screen } = require('electron');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const profile = process.env.CHAT_PANE_NAVIGATOR_PROFILE;
const source = process.env.CHAT_PANE_NAVIGATOR_SOURCE;
const channel = 'chat-pane-navigator-geometry-v1';
const pairChannel = 'chat-pane-navigator-pair-v1';
const mainPage = 'app://-/index.html';
const appPages = new Set([mainPage, 'app://-/detached-window.html']);
const resizeVisibilityGraceMs = 320;
const helperExitGraceMs = 1000;
const releaseRequestMs = 5000;
const { rememberPrimary } = require('./chat-pane-navigator-window-placement.cjs');
const isViewId = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const appPage = url => url.split(/[?#]/, 1)[0];

function validShape(shape) {
  return Array.isArray(shape) && shape.length === 5 && [0, 1, 2, 3, 4].every(i =>
    Object.hasOwn(shape, i) && Number.isFinite(shape[i]) && shape[i] >= 0 && shape[i] <= 1);
}

function directOpenRequest(url) {
  try {
    const route = new URL(url).searchParams.get('initialRoute');
    return route?.startsWith('/') ? new URL('app://-' + route).searchParams.get('chat-pane-request') : null;
  } catch {
    return null;
  }
}

function fileNewWindowItem() {
  const items = Menu.getApplicationMenu()?.getMenuItemById('file-menu')?.submenu?.items ?? [];
  return items.find(item => ['newWindow', 'new-window'].includes(item.id)) ??
    items.find(item => /^(New Window|新建窗口|新增視窗|新建視窗)$/i.test(
      item.label?.split('\t', 1)[0].replace(/\(&[a-z]\)|&/gi, '').trim()));
}

function restorePaneThrottling(pair) {
  if (!pair.resizeTimer) return;
  clearTimeout(pair.resizeTimer);
  pair.resizeTimer = null;
  if (!pair.child.win.isDestroyed()) pair.child.wc.setBackgroundThrottling(true);
}

function holdPaneVisibilityDuringResize(pair, window) {
  const host = pair.host.win;
  if (!pair.worker || !pair.shape[4] || !host.isVisible() || host.isMinimized() ||
      pair.child.win.isDestroyed()) {
    restorePaneThrottling(pair);
    return;
  }
  // X11 can briefly report a reparented window as hidden during a host
  // resize. Keep an on-screen pane visible until its last configure settles.
  if (pair.resizeTimer) {
    clearTimeout(pair.resizeTimer);
  } else {
    const child = pair.child.wc;
    if (window !== host || !child.getBackgroundThrottling()) return;
    child.setBackgroundThrottling(false);
  }
  pair.resizeTimer = setTimeout(() => restorePaneThrottling(pair), resizeVisibilityGraceMs);
  pair.resizeTimer.unref();
}

function stopWorker(worker) {
  if (!worker || worker.exited || worker.stopping) return;
  worker.stopping = true;
  worker.pending = null;
  // A stream error can also surface when the pipe is ended.
  try { worker.process.stdin?.end(); } catch {}
  if (worker.exited) return;
  worker.deadline = setTimeout(() => {
    worker.process.kill('SIGTERM');
    if (worker.exited) return;
    worker.deadline = setTimeout(() => worker.process.kill('SIGKILL'), helperExitGraceMs);
    worker.deadline.unref();
  }, helperExitGraceMs);
  worker.deadline.unref();
}

function wireWindows() {
  const sessions = new WeakSet();
  const pairs = new Map();
  const openingFile = new AsyncLocalStorage();
  const placement = rememberPrimary(app, screen, profile);

  function available(state) {
    return !state.win.isDestroyed() && !state.navigation && appPages.has(appPage(state.wc.getURL()));
  }

  function send(state, action, pair, value) {
    if (!state.win.isDestroyed() && !state.wc.isDestroyed()) state.wc.send(pairChannel, action, pair.id, value);
  }

  function trackMain(state) {
    if (state.loaded && available(state) && appPage(state.wc.getURL()) === mainPage &&
        state.pair?.child !== state) placement.track(state.win, false);
  }

  function finishPair(pair, reason, departing) {
    const { id, host, child } = pair;
    if (pairs.get(id) !== pair) return;
    pairs.delete(id);
    host.pair = null;
    if (child) child.pair = null;
    restorePaneThrottling(pair);
    stopWorker(pair.worker);
    if (host !== departing && reason) send(host, 'ended', pair, reason);
    if (child && child !== departing) {
      if (pair.offered) send(child, 'ended', pair, reason);
      trackMain(child);
    }
  }

  function reserveChild(pair, child) {
    if (!pair || pairs.get(pair.id) !== pair || pair.child || child.pair ||
        pair.host === child || !available(pair.host) ||
        pair.host.wc.session !== child.wc.session) return;
    pair.child = child;
    child.pair = pair;
    placement.untrack(child.win);
  }

  function offerPair(child) {
    const pair = child.pair;
    if (pair?.child !== child || pair.offered || !available(child) || !available(pair.host)) return;
    pair.offered = true;
    send(child, 'child', pair, pair.host.viewId);
  }

  function registerOpen(host, id, viewId) {
    if (!available(host) || !host.viewId || host.viewId !== viewId || host.pair || pairs.has(id)) return false;
    host.pair = { id, host };
    pairs.set(id, host.pair);
    return true;
  }

  function writeShape(pair) {
    const worker = pair.worker;
    if (worker.blocked || worker.stopping || !worker.pending) return;
    const shape = worker.pending;
    worker.pending = null;
    try {
      if (!worker.process.stdin.writable) throw new Error('Geometry pipe is closed');
      worker.blocked = !worker.process.stdin.write(JSON.stringify(shape) + '\n');
    } catch {
      finishPair(pair, 'failed');
    }
  }

  function resizePair(pair) {
    if (!pair.confirmed || !pair.shape) return;
    if (!pair.worker) {
      if (!available(pair.host) || !available(pair.child)) return;
      let subprocess;
      try {
        const xid = state => String(state.win.getNativeWindowHandle().readUInt32LE(0));
        subprocess = spawn('/usr/bin/python3', ['-EsB', path.join(source, 'split.py'),
          xid(pair.host), xid(pair.child)], { stdio: ['pipe', 'ignore', 'inherit'] });
      } catch {
        finishPair(pair, 'failed');
        return;
      }
      const worker = pair.worker = { process: subprocess };
      const failed = () => finishPair(pair, 'failed');
      const exited = () => {
        worker.exited = true;
        clearTimeout(worker.deadline);
        failed();
      };
      subprocess.once('exit', exited);
      subprocess.once('close', exited);
      subprocess.on('error', failed);
      if (!subprocess.stdin) {
        failed();
        return;
      }
      subprocess.stdin.on('error', failed);
      subprocess.stdin.on('drain', () => {
        worker.blocked = false;
        writeShape(pair);
      });
    }
    pair.worker.pending = pair.shape;
    writeShape(pair);
  }

  app.on('browser-window-created', (_event, win) => {
    const wc = win.webContents;
    const session = wc.session;
    const state = { win, wc };
    reserveChild(openingFile.getStore(), state);
    if (!sessions.has(session)) {
      session.registerPreloadScript({
        type: 'frame',
        filePath: path.join(__dirname, 'chat-pane-navigator-preload.cjs'),
        id: 'chat-pane-navigator',
      });
      sessions.add(session);
    }

    function leave(reason) {
      if (state.pair) finishPair(state.pair, reason, state);
      state.viewId = null;
    }
    win.once('closed', () => leave('closed'));
    win.on('resize', () => {
      if (state.pair?.confirmed) holdPaneVisibilityDuringResize(state.pair, win);
    });
    for (const event of ['hide', 'minimize']) {
      win.on(event, () => {
        if (state.pair?.host === state) restorePaneThrottling(state.pair);
      });
    }
    wc.on('did-start-navigation', (details, url, sameDocument, mainFrame) => {
      if (!(details.isMainFrame ?? mainFrame) || (details.isSameDocument ?? sameDocument)) return;
      state.navigation = { url: details.url ?? url };
      const pair = state.pair;
      if (!pair) return;
      pair.release = null;
      if (!pair.confirmed && state.viewId) finishPair(pair, 'closed');
    });
    wc.on('did-redirect-navigation', (details, url, _sameDocument, mainFrame) => {
      if ((details.isMainFrame ?? mainFrame) && state.navigation) state.navigation.url = details.url ?? url;
    });
    wc.on('did-navigate', (_event, url) => {
      const initial = !state.committed && !state.viewId;
      state.committed = true;
      state.loaded = false;
      state.navigation = null;
      if (!initial || !appPages.has(appPage(url))) leave('closed');
      else if (!state.pair) {
        const request = pairs.get(directOpenRequest(url));
        if (request && !request.fileStarted) reserveChild(request, state);
      }
      if (appPage(url) !== mainPage) placement.untrack(win);
    });
    wc.on('did-finish-load', () => {
      state.loaded = true;
      trackMain(state);
    });
    function resumeNavigation(navigation) {
      if (!navigation || state.navigation !== navigation) return;
      state.navigation = null;
      if (state.pair) resizePair(state.pair);
    }
    function failedNavigation(_event, _code, _description, url, mainFrame) {
      if (mainFrame && state.navigation?.url === url) resumeNavigation(state.navigation);
    }
    wc.on('did-fail-provisional-load', failedNavigation);
    wc.on('did-fail-load', failedNavigation);
    for (const name of ['will-frame-navigate', 'will-navigate', 'will-redirect']) {
      wc.on(name, event => {
        if (event.isMainFrame === false) return;
        const navigation = state.navigation;
        queueMicrotask(() => {
          if (event.defaultPrevented) resumeNavigation(navigation);
        });
      });
    }
    wc.on('will-prevent-unload', event => {
      const navigation = state.navigation;
      queueMicrotask(() => {
        if (!event.defaultPrevented) resumeNavigation(navigation);
      });
    });
    wc.on('did-stop-loading', () => {
      if (!wc.isLoadingMainFrame()) resumeNavigation(state.navigation);
    });
    wc.on('render-process-gone', () => leave('failed'));
    wc.ipc.on(channel, (event, id, action, value) => {
      const trusted = event.sender === wc && event.senderFrame && event.senderFrame === wc.mainFrame &&
        isViewId(id) && appPages.has(appPage(wc.getURL()));
      if (action === 'open') {
        event.returnValue = !!trusted && registerOpen(state, id, value);
        return;
      }
      if (!trusted) return;
      const pair = state.pair;
      // Geometry can continue during a provisional navigation for an
      // established pair. A new document must register its own open request.
      if (action === 'host' && pair?.id === id && pair.confirmed && pair.host === state &&
          validShape(value)) {
        pair.shape = value;
        if (!value[4]) restorePaneThrottling(pair);
        resizePair(pair);
        return;
      }
      if (!available(state)) return;
      if (action === 'ready') {
        if (state.viewId && state.viewId !== id && pair) return;
        state.viewId = id;
        offerPair(state);
      } else if (pair?.id !== id) {
        return;
      } else if (action === 'open-file' && pair.host === state && !pair.child && !pair.fileStarted) {
        pair.fileStarted = true;
        const item = fileNewWindowItem();
        if (!item?.enabled || !item.visible) {
          finishPair(pair, 'failed');
          return;
        }
        try {
          Promise.resolve(openingFile.run(pair, () =>
            item.click({ triggeredByAccelerator: false }, win, wc))).catch(() => finishPair(pair, 'failed'));
        } catch {
          finishPair(pair, 'failed');
        }
      } else if (action === 'cancel-open' && pair.host === state && !pair.confirmed) {
        finishPair(pair, '', state);
      } else if (action === 'child-accepted' && pair.child === state && pair.offered &&
          !pair.childAccepted && available(pair.host)) {
        pair.childAccepted = true;
        send(pair.host, 'host', pair, state.viewId);
      } else if (action === 'host-accepted' && pair.host === state && pair.childAccepted &&
          !pair.confirmed && available(pair.child)) {
        pair.confirmed = true;
        placement.track(win);
      } else if (action === 'release-request' && pair.confirmed && pair.host === state &&
          available(pair.child)) {
        const token = randomUUID();
        pair.release = { token, expires: Date.now() + releaseRequestMs };
        send(pair.child, 'release-check', pair, token);
      } else if (action === 'release-result' && pair.confirmed && pair.child === state &&
          available(pair.host) && pair.release && pair.release.token === value?.token &&
          pair.release.expires >= Date.now() && typeof value.allowed === 'boolean') {
        pair.release = null;
        // Use BrowserWindow.close() so the app's native beforeunload can veto.
        if (value.allowed) win.close();
        else send(pair.host, 'release-declined', pair);
      }
    });
  });
}

if (process.platform === 'linux' && process.env.DISPLAY && profile && source &&
    path.isAbsolute(profile) && path.isAbsolute(source) &&
    process.env.CODEX_ELECTRON_USER_DATA_PATH === path.join(profile, 'desktop') &&
    process.env.CODEX_HOME === path.join(profile, 'codex')) {
  wireWindows();
}

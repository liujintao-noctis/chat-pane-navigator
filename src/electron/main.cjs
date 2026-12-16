'use strict';

// Private entry for the secondary profile. Load the packaged application intact.
require('./.vite/build/early-bootstrap.js');

const { app, screen } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');
const profile = process.env.CHAT_PANE_NAVIGATOR_PROFILE;
const source = process.env.CHAT_PANE_NAVIGATOR_SOURCE;
const channel = 'chat-pane-navigator-geometry-v1';
const peerClosedChannel = 'chat-pane-navigator-peer-closed-v1';
const appPages = new Set(['app://-/index.html', 'app://-/detached-window.html']);
const { rememberPrimary } = require('./chat-pane-navigator-window-placement.cjs');
const isViewId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);

function wireWindows() {
  const sessions = new WeakSet();
  const pairs = new Map();
  const placement = rememberPrimary(app, screen, profile);
  app.on('browser-window-created', (_event, win) => {
    const wc = win.webContents;
    const session = wc.session;
    wc.once('did-finish-load', () => {
      if (!placement.hasPrimary() && /^app:\/\/-\/index\.html(?:[?#]|$)/.test(wc.getURL())) {
        placement.track(win);
      }
    });
    if (!sessions.has(session)) {
      session.registerPreloadScript({
        type: 'frame',
        filePath: path.join(__dirname, 'chat-pane-navigator-preload.cjs'),
        id: 'chat-pane-navigator',
      });
      sessions.add(session);
    }

    // Only two local window frames may pair. The renderer supplies no XIDs,
    // file paths, command strings or content.
    let membership;
    function leave(closed = false) {
      if (!membership) return;
      const { id, pair } = membership;
      membership = undefined;
      if (pairs.get(id) !== pair) return;
      pairs.delete(id);
      pair.worker?.stdin.end();
      if (closed && pair.child === win && pair.host && !pair.host.isDestroyed()) {
        pair.host.webContents.send(peerClosedChannel, id, pair.childViewId);
      }
    }
    win.once('closed', () => leave(true));
    wc.on('did-start-navigation', (_event, _url, sameDocument, mainFrame) => {
      if (mainFrame && !sameDocument) leave();
    });
    wc.ipc.on(channel, (event, id, side, shape) => {
      if (event.sender !== wc || !event.senderFrame || event.senderFrame !== wc.mainFrame ||
          !isViewId(id)) return;
      const url = wc.getURL().split(/[?#]/, 1)[0];
      if (!appPages.has(url)) return;
      if (side === 'release') {
        const pair = pairs.get(id);
        // Only the paired secondary window can ask to close itself. Use the
        // native close path so any existing beforeunload handler still runs.
        if (pair?.child === win && !win.isDestroyed()) win.close();
        return;
      }
      if (!['host', 'child'].includes(side)) return;
      if (side === 'host' && (!Array.isArray(shape) || shape.length !== 5 ||
          !shape.every(x => Number.isFinite(x) && x >= 0 && x <= 1))) return;
      if (side === 'child' && !isViewId(shape)) return;
      if (membership && membership.id !== id) leave();
      const pair = pairs.get(id) || {};
      if (pair[side] && pair[side] !== win) return;
      if (pair[side === 'host' ? 'child' : 'host'] === win) return;
      pairs.set(id, pair);
      membership = { id, pair };
      pair[side] = win;
      if (side === 'host') {
        placement.track(win);
        pair.shape = shape;
      } else pair.childViewId = shape;
      if (!pair.host || !pair.child || !pair.shape || pair.host.isDestroyed() || pair.child.isDestroyed()) return;

      if (!pair.worker) {
        const xid = w => String(w.getNativeWindowHandle().readUInt32LE(0));
        const worker = spawn('/usr/bin/python3', ['-EsB', path.join(source, 'split.py'),
          xid(pair.host), xid(pair.child)], { stdio: ['pipe', 'ignore', 'inherit'] });
        pair.worker = worker;
        const done = () => { if (pair.worker === worker) pair.worker = null; };
        worker.once('exit', done);
        worker.once('error', done);
        worker.stdin.on('error', done);
      }
      if (pair.worker?.stdin.writable) pair.worker.stdin.write(JSON.stringify(pair.shape) + '\n');
    });
  });
}

if (process.platform === 'linux' && process.env.DISPLAY && profile && source &&
    path.isAbsolute(profile) && path.isAbsolute(source) &&
    process.env.CODEX_ELECTRON_USER_DATA_PATH === path.join(profile, 'desktop') &&
    process.env.CODEX_HOME === path.join(profile, 'codex')) {
  wireWindows();
}

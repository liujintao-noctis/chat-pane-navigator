'use strict';

// Load the packaged application before registering integration for its windows.
require('./.vite/build/early-bootstrap.js');

const { app, dialog, Menu, nativeTheme, screen } = require('electron');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const profile = process.env.CHAT_PANE_NAVIGATOR_PROFILE;
const source = process.env.CHAT_PANE_NAVIGATOR_SOURCE;
const manager = process.env.CHAT_PANE_NAVIGATOR_MANAGER;
const version = process.env.CHAT_PANE_NAVIGATOR_VERSION;
const handoff = process.env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME
  ? require('./chat-pane-navigator-native-handoff.cjs') : null;
const quota = handoff ? require('./chat-pane-navigator-quota-source.cjs') : null;
const editor = handoff ? require('./edit-access.cjs').editAccess : null;
if (quota) {
  let editBridge;
  app.whenReady().then(() => quota.openEditBridge()).then(bridge => { editBridge = bridge; }).catch(error => {
    console.warn('Chat Pane Navigator: CLI 编辑接力入口不可用。', error.message);
  });
  app.once('will-quit', () => editBridge?.close());
}
const channel = 'chat-pane-navigator-geometry-v1';
const pairChannel = 'chat-pane-navigator-pair-v1';
const mainPage = 'app://-/index.html';
const appPages = new Set([mainPage, 'app://-/detached-window.html']);
const resizeVisibilityGraceMs = 320;
const helperExitGraceMs = 1000;
const openingRequestMs = 20000;
const releaseRequestMs = 5000;
const { rememberPrimary, restoreBounds, splitChildren } = require('./chat-pane-navigator-window-placement.cjs');
const isViewId = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const appPage = url => url?.split(/[?#]/, 1)[0];

const fractions = (values, count) => Array.isArray(values) && values.length === count &&
  Array.from(values).every(value => Number.isFinite(value) && value >= 0 && value <= 1);

function validShape(shape) {
  if (!Array.isArray(shape) || ![7, 8].includes(shape.length) || !fractions(shape.slice(0, 7), 7) ||
      shape[0] + shape[5] > 1.000001 || shape[1] + shape[6] > 1.000001) return false;
  if (shape.length === 7) return true;
  const overlay = shape[7];
  return Array.isArray(overlay) && overlay.length === 2 && typeof overlay[0] === 'boolean' &&
    Array.isArray(overlay[1]) && overlay[1].length <= 8 && Array.from(overlay[1]).every(rect =>
      fractions(rect, 4) && rect[0] < rect[2] && rect[1] < rect[3]);
}

function fileNewWindowItem() {
  const items = Menu.getApplicationMenu()?.getMenuItemById('file-menu')?.submenu?.items ?? [];
  return items.find(item => ['newWindow', 'new-window'].includes(item.id)) ??
    items.find(item => /^(New Window|新建窗口|新增視窗|新建視窗)$/i.test(
      item.label?.split('\t', 1)[0].replace(/\(&[a-z]\)|&/gi, '').trim()));
}

function restorePaneThrottling(pair) {
  clearTimeout(pair.resizeTimer);
  pair.resizeTimer = null;
  if (pair.move || !pair.restoreThrottling) return;
  pair.restoreThrottling = false;
  if (!pair.child.win.isDestroyed()) pair.child.wc.setBackgroundThrottling(true);
}

function keepPaneVisible(pair) {
  const child = pair.child.wc;
  if (child.getBackgroundThrottling()) {
    child.setBackgroundThrottling(false);
    pair.restoreThrottling = true;
  }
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
    if (window !== host) return;
    keepPaneVisible(pair);
    if (!pair.restoreThrottling) return;
  }
  pair.resizeTimer = setTimeout(() => restorePaneThrottling(pair), resizeVisibilityGraceMs);
  pair.resizeTimer.unref();
}

function stopWorker(worker, keepPeerHidden = false) {
  if (!worker || worker.exited) return;
  if (worker.stopping) {
    if (keepPeerHidden) {
      try { worker.process.kill('SIGUSR1'); } catch {}
    }
    return;
  }
  worker.stopping = true;
  worker.pending = null;
  // A stream error can also surface when the pipe is ended.
  try {
    if (keepPeerHidden) worker.process.kill('SIGUSR1');
    else worker.process.stdin?.end();
  } catch {}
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
  const windowStates = new WeakMap();
  const pairs = new Map();
  const workspaceLinks = new Set();
  const openingFile = new AsyncLocalStorage();
  const placement = rememberPrimary(app, screen, profile);
  let managing = false;
  let workspaces;
  let quitting = false;
  app.once('before-quit', () => { quitting = true; });
  quota?.bindQuotaDialog((win, options) => {
    const state = windowStates.get(win);
    const show = owner => dialog.showMessageBox(owner, options);
    if (state?.workspace) return workspaces.showModal(state, show);
    const host = state?.pair?.host.win;
    return show(host && !host.isDestroyed() ? host : win);
  });

  function available(state) {
    return !state.win.isDestroyed() && !state.navigation && appPages.has(appPage(state.wc.getURL()));
  }

  function send(state, action, pair, value) {
    if (!state.win.isDestroyed() && !state.wc.isDestroyed()) state.wc.send(pairChannel, action, pair.id, value);
  }

  function trackMain(state) {
    if (state.loaded && available(state) && appPage(state.wc.getURL()) === mainPage &&
        state.pair?.child !== state && !state.workspaceRequest &&
        (!state.workspace || state.workspace.group?.host === state.workspace)) placement.track(state.win, false);
  }

  function finishPair(pair, reason, departing) {
    const { id, host, child } = pair;
    if (pairs.get(id) !== pair) return;
    pairs.delete(id);
    clearTimeout(pair.openDeadline);
    clearTimeout(pair.move?.deadline);
    pair.move = null;
    host.pair = null;
    if (child) {
      child.pair = null;
      splitChildren.delete(child.win);
    }
    restorePaneThrottling(pair);
    stopWorker(pair.worker);
    if (host !== departing && reason) send(host, 'ended', pair, reason);
    if (child && child !== departing) {
      if (pair.offered) send(child, 'ended', pair, reason);
      if (!pair.promoting && !pair.worker?.embedded && !child.win.isDestroyed()) child.win.close();
      else trackMain(child);
    }
  }

  function reserveChild(pair, child) {
    if (!pair || pairs.get(pair.id) !== pair || pair.child || child.pair ||
        pair.host === child || !available(pair.host) ||
        pair.host.wc.session !== child.wc.session) return;
    pair.child = child;
    child.pair = pair;
    splitChildren.set(child.win, () => retireSplitChild(pair, child));
    placement.untrack(child.win);
  }

  async function retireSplitChild(pair, child) {
    const worker = pair.worker;
    if (worker && !worker.closed) {
      await new Promise(resolve => {
        worker.process.once('close', resolve);
        stopWorker(worker, true);
      });
    }
    if (!child.win.isDestroyed()) child.win.destroy();
    return null;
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

  function failPair(pair) {
    if (pair.workspace) {
      queueMicrotask(() => {
        if (workspaceLinks.has(pair) && !pair.promoting) pair.failed();
      });
    } else finishPair(pair, 'failed');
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
      failPair(pair);
    }
  }

  function resizePair(pair) {
    if (!pair.confirmed || !pair.shape || pair.promoting) return;
    if (!pair.worker) {
      if (!available(pair.host) || !available(pair.child)) return;
      let subprocess;
      try {
        const xid = state => String(state.win.getNativeWindowHandle().readUInt32LE(0));
        const args = ['-EsB', path.join(source, 'split.py'), xid(pair.host), xid(pair.child)];
        if (pair.workspace) args.push('--workspace');
        subprocess = spawn('/usr/bin/python3', args, { stdio: ['pipe', 'pipe', 'inherit'] });
      } catch {
        failPair(pair);
        return;
      }
      const worker = pair.worker = { process: subprocess };
      if (pair.workspace) {
        pair.openDeadline = setTimeout(() => failPair(pair), openingRequestMs);
        pair.openDeadline.unref();
      }
      const failed = () => {
        if (!pair.promoting) failPair(pair);
      };
      const exited = () => {
        worker.exited = true;
        clearTimeout(worker.deadline);
      };
      subprocess.once('exit', exited);
      // The embedding acknowledgement can still be in stdout when 'exit' arrives.
      subprocess.once('close', () => {
        worker.closed = true;
        exited();
        failed();
      });
      subprocess.on('error', failed);
      if (subprocess.stdout) {
        createInterface({ input: subprocess.stdout }).on('line', line => receiveHelper(pair, worker, line));
      }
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
    const overlay = pair.shape[7];
    if (pair.workspace) {
      const clips = [...workspaceLinks].filter(link => link.host === pair.host && link.clip).map(link => link.clip);
      pair.worker.pending = [...pair.shape.slice(0, 7), null, overlay ?? [false, []], clips];
      if (pair.focusRequest) pair.worker.pending.push(pair.placement ?? null, pair.focusRequest);
      else if (pair.placement) pair.worker.pending.push(pair.placement);
    } else if (overlay) pair.worker.pending = [...pair.shape.slice(0, 7), pair.move?.token ?? null, overlay];
    else pair.worker.pending = pair.move ? [...pair.shape, pair.move.token] : pair.shape;
    writeShape(pair);
  }

  function stopMove(pair, released = false) {
    if (!pair.move) return;
    const keepVisible = released && pair.move.kind === 'resize' && pair.move.dragging;
    clearTimeout(pair.move.deadline);
    pair.move = null;
    if (keepVisible) holdPaneVisibilityDuringResize(pair, pair.host.win);
    else if (!pair.resizeTimer) restorePaneThrottling(pair);
    for (const state of [pair.host, pair.child]) send(state, 'move-state', pair, false);
    resizePair(pair);
  }

  function receiveHelper(pair, worker, line) {
    if (pair.worker !== worker || (pair.workspace ? !workspaceLinks.has(pair) : pairs.get(pair.id) !== pair)) return;
    let sample;
    try { sample = JSON.parse(line); } catch { return; }
    if (sample === 'detached') {
      worker.detached = true;
      return;
    }
    if (sample === 'embedded') {
      worker.embedded = true;
      clearTimeout(pair.openDeadline);
      pair.openDeadline = null;
      if (pair.workspace) {
        workspaces.frameChanged(pair.host);
        workspaces.nativePlaced(pair.host);
      }
      return;
    }
    if (pair.workspace && Array.isArray(sample) && sample[0] === 'placed' && sample[1] === pair.placement) {
      pair.placed = sample[1];
      workspaces.nativePlaced(pair.host);
      return;
    }
    if (pair.workspace && Array.isArray(sample) && sample[0] === 'clip' &&
        Number.isSafeInteger(sample[1]) && sample[1] > 0 && sample[1] <= 0xffffffff) {
      pair.clip = sample[1];
      for (const link of workspaceLinks) if (link.host === pair.host) resizePair(link);
      return;
    }
    if (!pair.move) return;
    if (!Array.isArray(sample) || sample.length !== 4 || sample[0] !== pair.move.token ||
        typeof sample[3] !== 'boolean') return;
    const [, x, y, released] = sample;
    const move = pair.move;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const { origin, width, height, child, kind, title } = move;
      const dx = x - origin[0];
      const dy = y - origin[1];
      move.dragging ||= Math.hypot(dx * width, dy * height) >= (kind === 'resize' ? 2 : 6);
      if (move.dragging) {
        const point = { x, y, dx, dy, released, child, kind, title };
        send(pair.host, 'move-point', pair, point);
        if (!released) send(pair.child, 'move-point', pair, point);
      }
    }
    if (released) stopMove(pair, true);
  }

  function startMove(pair, state, value) {
    const point = value?.point;
    if (!Array.isArray(point) || point.length !== 2 ||
        ![point[0], point[1]].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return;
    const child = pair.child === state;
    const kind = value.kind === 'resize' ? 'resize' : 'dock';
    if (kind === 'resize' && child) return;
    const [w, h, , , , left, top] = pair.shape;
    const origin = child ? [left + point[0] * w, top + point[1] * h] : point;
    const { width, height } = pair.host.win.getContentBounds();
    const title = typeof value.title === 'string' ? value.title.slice(0, 160) : '';
    const deadline = setTimeout(() => stopMove(pair), 30000);
    deadline.unref();
    pair.move = { token: randomUUID(), child, kind, origin, width, height, title, deadline };
    keepPaneVisible(pair);
    for (const member of [pair.host, pair.child]) send(member, 'move-state', pair, true);
    resizePair(pair);
  }

  function releaseHost(pair) {
    const { host, child, worker } = pair;
    const bounds = host.win.getNormalBounds();
    const maximized = host.win.isMaximized();
    pair.promoting = true;
    const promote = () => {
      if (pairs.get(pair.id) !== pair) return;
      if (!available(host) || !available(child)) {
        finishPair(pair, 'failed');
        return;
      }
      finishPair(pair, 'closed');
      child.win.setBounds(bounds);
      if (maximized) child.win.maximize();
      child.win.show();
      child.win.focus();
      placement.track(child.win);
      // Native beforeunload may still keep the former host as a normal window.
      host.win.close();
    };
    if (worker && !worker.closed) {
      worker.process.once('close', () => {
        if (worker.detached) promote();
        else finishPair(pair, 'failed');
      });
      stopWorker(worker);
    } else promote();
  }

  function managePlugin(win) {
    if (managing) return;
    if (!manager || !path.isAbsolute(manager)) {
      dialog.showMessageBox(win, { title: 'Chat Pane Navigator', message: 'Chat Pane Navigator' +
        (version ? ' v' + version : ''), detail: '通过发布包安装后可管理更新和卸载。' });
      return;
    }
    managing = true;
    const args = ['-EsB', manager, 'gui'];
    if (version) args.push('--running-version', version);
    const child = spawn('/usr/bin/python3', args, { stdio: 'ignore' });
    child.once('close', () => { managing = false; });
    child.once('error', () => {
      if (!win.isDestroyed()) dialog.showMessageBox(win, { title: 'Chat Pane Navigator', message: '无法打开插件管理。' });
    });
  }

  function createWorkspaceController() {
    const { createWorkspaces } = require('./chat-pane-navigator-workspace.cjs');
    function stopLink(link, hide = false) {
      workspaceLinks.delete(link);
      link.promoting = true;
      clearTimeout(link.openDeadline);
      restorePaneThrottling(link);
      const worker = link.worker;
      if (!worker || worker.closed) return Promise.resolve();
      return new Promise(resolve => {
        worker.process.once('close', resolve);
        stopWorker(worker, hide);
      });
    }
    let pointerWorker;
    let pointerGesture = 0;
    app.once('before-quit', () => {
      try { pointerWorker?.worker.stdin?.end(); } catch {}
    });

    function startPointerWorker() {
      let worker;
      try {
        worker = spawn('/usr/bin/python3', ['-EsB', path.join(source, 'pane_drag.py')],
          { stdio: ['pipe', 'pipe', 'inherit'] });
      } catch {
        return null;
      }
      if (!worker?.stdin || !worker?.stdout) {
        try { worker?.kill(); } catch {}
        return null;
      }
      const connection = { worker, active: null, blocked: false, pending: null };
      const end = () => {
        if (pointerWorker !== connection) return;
        pointerWorker = null;
        connection.active?.onEnd();
      };
      connection.send = message => {
        if (pointerWorker !== connection || !worker.stdin.writable) return;
        try { connection.blocked = !worker.stdin.write(JSON.stringify(message) + '\n'); }
        catch { end(); }
      };
      worker.once('error', end);
      worker.once('close', end);
      worker.stdin.on('error', end);
      worker.stdin.on('drain', () => {
        connection.blocked = false;
        if (connection.pending) {
          const frame = connection.pending;
          connection.pending = null;
          connection.send(frame);
        }
      });
      createInterface({ input: worker.stdout }).on('line', line => {
        const [id, x, y, released] = line.split(' ').map(Number);
        const active = connection.active;
        if (pointerWorker === connection && active?.id === id &&
            Number.isFinite(x) && Number.isFinite(y) && (released === 0 || released === 1)) {
          active.onSample(released === 1, { x, y });
        }
      });
      return connection;
    }

    function watchPointer(onSample, onEnd) {
      const connection = pointerWorker ??= startPointerWorker();
      if (!connection) {
        queueMicrotask(onEnd);
        return { stop() {}, finish() {}, preview() {} };
      }
      const id = ++pointerGesture;
      connection.active = { id, onSample, onEnd };
      connection.pending = null;
      connection.send({ action: 'start', id });
      function finish(action) {
        if (connection.active?.id !== id) return;
        if (action === 'finish' && connection.pending) connection.send(connection.pending);
        connection.pending = null;
        connection.active = null;
        connection.send({ action, id });
      }
      return {
        stop() { finish('stop'); },
        finish() { finish('finish'); },
        preview(frame) {
          if (connection.active?.id !== id) return;
          const message = { action: 'preview', id, frame };
          if (connection.blocked) connection.pending = message;
          else connection.send(message);
        },
      };
    }


    const treeModel = require('./chat-pane-navigator-pane-tree.cjs');
    let library;
    if (handoff && process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT) {
      const { createLibrary, referenceOf, readingOf } = require('./chat-pane-navigator-workspace-library.cjs');
      library = {
        store: createLibrary(profile), referenceOf, readingOf, newId: randomUUID,
        async scope() {
          const account = await handoff.workspacePrincipal();
          return account ? createHash('sha256').update(JSON.stringify([
            account.accountId, account.userId, process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT,
          ])).digest('hex') : null;
        },
        navigate: (state, ref, valid) => quota.openWorkspaceReference(state.wc, ref, valid),
        visible: ref => ref.kind === 'codex' && handoff.countViews(ref.id) > 0,
      };
    }
    const controller = createWorkspaces({ screen, available, treeModel, watchPointer,
      darkTheme: () => nativeTheme?.shouldUseDarkColors ?? true,
      library, fitBounds: bounds => restoreBounds(bounds, screen.getDisplayMatching(bounds).workArea),
      activatePane(host, pane, raiseHost = false) {
        if (host.win.isMinimized() || !host.win.isVisible() || pane.wc.isDestroyed()) return;
        const link = [...workspaceLinks].find(link => link.host === host && link.child === pane && link.ready);
        if (link) {
          // Chromium can report WebContents focus while X11 still delivers IME keys to the host.
          const requestFocus = () => {
            if (!workspaceLinks.has(link) || !link.ready || !link.shape[3]) return;
            link.focusRequest = (link.focusRequest ?? 0) + 1;
            resizePair(link);
          };
          if (raiseHost && !host.win.isFocused()) {
            if (!link.pendingFocus) {
              const focused = () => {
                clearTimeout(deadline);
                link.pendingFocus = null;
                requestFocus();
              };
              const deadline = setTimeout(() => {
                link.pendingFocus = null;
                if (!host.win.isDestroyed()) host.win.removeListener('focus', focused);
              }, 1000);
              deadline.unref();
              link.pendingFocus = { focused, deadline };
              host.win.once('focus', focused);
            }
            host.win.focus();
          } else requestFocus();
          return;
        }
        if (pane.wc.isFocused() && !raiseHost) return;
        if (!host.win.isFocused()) host.win.focus();
        if (!pane.wc.isDestroyed() && !pane.wc.isFocused()) pane.wc.focus();
      },
      track(state) {
        splitChildren.delete(state.win);
        trackMain(state);
      },
      preventRestore(state) {
        placement.untrack(state.win);
        splitChildren.set(state.win, async () => {
          await Promise.all([...workspaceLinks].filter(link => link.child === state).map(link => stopLink(link, true)));
          if (!state.win.isDestroyed()) state.win.destroy();
        });
      },
      attach(host, child, link, shape, overlay, failed, placement) {
        if (host.session !== child.session) return null;
        if (!link) {
          link = { host, child, workspace: true, confirmed: true, failed };
          Object.defineProperty(link, 'ready', { get: () => !!link.worker?.embedded && !link.worker.exited });
          workspaceLinks.add(link);
        }
        link.shape = overlay ? [...shape, overlay] : shape;
        if (link.placement !== placement) link.placed = null;
        link.placement = placement;
        resizePair(link);
        return link;
      },
      detach: stopLink,
      openWindow(host, workspace, failed) {
        const item = fileNewWindowItem();
        if (!item?.enabled || !item.visible) return failed();
        const request = { host, workspace, failed };
        request.deadline = setTimeout(() => {
          failed();
          if (request.child && !request.child.win.isDestroyed()) request.child.win.close();
          request.expired = true;
        }, openingRequestMs);
        request.deadline.unref();
        const abort = () => {
          clearTimeout(request.deadline);
          request.expired = true;
          if (request.child && !request.child.win.isDestroyed()) request.child.win.close();
          failed();
        };
        try {
          Promise.resolve(openingFile.run(request, () =>
            item.click({ triggeredByAccelerator: false }, host.win, host.wc))).catch(abort);
        } catch { abort(); }
      },
    });
    screen.on?.('display-removed', () => controller.displaysChanged(true));
    screen.on?.('display-added', () => controller.displaysChanged());
    screen.on?.('display-metrics-changed', () => controller.displaysChanged());
    return controller;
  }

  app.on('browser-window-created', (_event, win) => {
    const wc = win.webContents;
    const session = wc.session;
    const state = { win, wc, session };
    windowStates.set(win, state);
    const request = openingFile.getStore();
    if (request?.workspace && request.host.session === session && !request.child) {
      request.child = state;
      state.workspaceRequest = request;
    }
    const fromNativePage = event => event.sender === wc && event.senderFrame != null &&
      event.senderFrame === wc.mainFrame && appPages.has(appPage(event.senderFrame.url));
    wc.ipc.on('cpn-read-quota-preferences', event => {
      event.returnValue = quota && fromNativePage(event) ? quota.preferences() : null;
    });
    if (handoff) {
      const windowId = win.id;
      const visibleQuotaTopic = (event, threadId, hostId) => fromNativePage(event) && isViewId(threadId) &&
        (hostId === 'local' || hostId === quota.CLI_HOST) && handoff.windowShowsTopic(windowId, threadId, hostId);
      let editTopics = new Set();
      const stopEditUpdates = editor.onChange(threadId => {
        if (!wc.isDestroyed() && appPages.has(appPage(wc.getURL())) && editTopics.has(threadId)) {
          wc.send('cpn-edit-state', threadId, editor.status(threadId));
        }
      });
      wc.ipc.handle('cpn-read-edit-state', async (event, threadId, hostId) => {
        if (!visibleQuotaTopic(event, threadId, hostId)) return null;
        try {
          await quota.refreshEditStatus(threadId, hostId);
        } catch {}
        return visibleQuotaTopic(event, threadId, hostId) ? editor.status(threadId) : null;
      });
      wc.ipc.handle('cpn-writer-released', async (event, threadId, hostId) => {
        if (!visibleQuotaTopic(event, threadId, hostId) || !await handoff.writerReleased(threadId)) return false;
        return !wc.isDestroyed() && visibleQuotaTopic(event, threadId, hostId);
      });
      wc.ipc.handle('cpn-edit-intent', (event, threadId, hostId, action) => {
        if (!visibleQuotaTopic(event, threadId, hostId)) return false;
        if (action === 'edit' || action === 'take') return editor.claim(threadId, 'desktop', action === 'take');
        if (action === 'release') return editor.release(threadId);
        return false;
      });
      const updateEditTopics = topics => {
        const previous = editTopics;
        editTopics = new Set(topics.map(id => id.replace(/^cpn-cli-quota:/, '')));
        for (const id of previous) {
          if (!editTopics.has(id) && handoff.countViews(id) === 0) editor.release(id);
        }
      };
      wc.ipc.handle('cpn-open-quota-menu', async (event, threadId, hostId, locale) => {
        if (!visibleQuotaTopic(event, threadId, hostId)) return;
        await quota.openQuotaMenu(win, { threadId, hostId, locale: typeof locale === 'string' ? locale : '' }, handoff);
      });
      wc.ipc.handle('cpn-read-quota-account', async (event, threadId, hostId) => {
        if (!visibleQuotaTopic(event, threadId, hostId)) return null;
        try {
          const account = await quota.readQuotaAccount(hostId);
          return visibleQuotaTopic(event, threadId, hostId) ? account : null;
        } catch {
          return null;
        }
      });
      wc.ipc.handle('cpn-read-cli-usage', async (event, threadId) => {
        if (!visibleQuotaTopic(event, threadId, quota.CLI_HOST)) return null;
        try {
          return await quota.readCliUsage(threadId);
        } catch {
          return null;
        }
      });
      wc.ipc.on('chat-pane-navigator-visible-topics', (event, topics) => {
        if (!fromNativePage(event) ||
            !Array.isArray(topics) || topics.length > 12 || !topics.every(topic =>
              typeof topic === 'string' && isViewId(topic.replace(/^cpn-cli-quota:/, '')))) return;
        handoff.updateVisibleTopics(windowId, topics);
        updateEditTopics(topics);
        const prefix = quota.CLI_HOST + ':';
        const cliTopics = topics.filter(topic => topic.startsWith(prefix)).map(topic => topic.slice(prefix.length));
        if (cliTopics.length) {
          quota.rememberVisibleCliTopics(cliTopics,
            id => handoff.windowShowsTopic(windowId, id, quota.CLI_HOST)).catch(() => {});
        }
      });
      const clearTopics = () => {
        handoff.updateVisibleTopics(windowId, []);
        updateEditTopics([]);
      };
      wc.on('did-navigate', clearTopics);
      wc.on('render-process-gone', clearTopics);
      win.once('closed', clearTopics);
      win.once('closed', stopEditUpdates);
    }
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
      if (state.workspace) workspaces.forget(state);
      if (state.workspaceRequest) {
        clearTimeout(state.workspaceRequest.deadline);
        state.workspaceRequest.failed();
        state.workspaceRequest = null;
      }
      state.viewId = null;
    }
    win.on('close', event => {
      if (state.workspace && state.workspace.group.host === state.workspace) {
        state.workspace.group.lastBounds = win.getNormalBounds();
        state.workspace.group.wasMaximized = win.isMaximized();
      }
      if (!quitting && workspaces?.prepareClose(state, () => win.close())) event.preventDefault();
    });
    win.on('focus', () => workspaces?.activated(state));
    wc.on('before-input-event', (event, input) => {
      // X11 may hand keyboard focus to an embedded pane during a drag.
      if (input.type === 'keyDown' && input.key === 'Escape' && workspaces?.cancelFromKeyboard(state)) {
        event.preventDefault();
      }
    });
    for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
      win.on(event, () => workspaces?.frameChanged(state));
    }
    win.on('move', () => workspaces?.nativeMove(state));
    win.once('closed', () => leave('closed'));
    win.on('resize', () => {
      if (state.pair?.confirmed) holdPaneVisibilityDuringResize(state.pair, win);
      if (state.workspace) for (const link of workspaceLinks) {
        if (link.host === state || link.child === state) holdPaneVisibilityDuringResize(link, win);
      }
    });
    for (const event of ['hide', 'minimize']) {
      win.on(event, () => {
        if (state.pair?.host === state) {
          stopMove(state.pair);
          restorePaneThrottling(state.pair);
        }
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
      state.loaded = false;
      state.navigation = null;
      if (state.viewId || !appPages.has(appPage(url))) leave('closed');
      else if (request && !request.workspace && !request.child && request.host.session === session) {
        if (pairs.get(request.id) === request) reserveChild(request, state);
        else {
          request.child = state;
          win.close();
        }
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
    wc.ipc.on('cpn-workspace-command', (event, action, value) => {
      if (!fromNativePage(event) || !available(state)) return;
      if (action === 'ready' && isViewId(value) && !state.pair) {
        const opening = state.workspaceRequest;
        if (opening?.expired) return win.close();
        if (opening) clearTimeout(opening.deadline);
        state.workspaceRequest = null;
        workspaces ??= createWorkspaceController();
        workspaces.ready(state, value, opening?.workspace);
      } else if (state.workspace && (action !== 'overlay' || value === null || validShape([0, 0, 0, 0, 0, 0, 0, value]))) {
        workspaces.command(state, action, value);
      }
    });
    wc.ipc.on(channel, (event, id, action, value) => {
      const trusted = event.sender === wc && event.senderFrame && event.senderFrame === wc.mainFrame &&
        isViewId(id) && appPages.has(appPage(wc.getURL()));
      if (action === 'open') {
        event.returnValue = !!trusted && registerOpen(state, id, value);
        return;
      }
      if (!trusted) return;
      const pair = state.pair;
      if (pair?.release && pair.release.expires < Date.now()) pair.release = null;
      // Geometry can continue during a provisional navigation for an
      // established pair. A new document must register its own open request.
      if (action === 'host' && pair?.id === id && pair.confirmed && pair.host === state &&
          validShape(value)) {
        const modal = value[7]?.[0] === true;
        if (modal !== (pair.shape?.[7]?.[0] === true)) send(pair.child, 'host-modal', pair, modal);
        pair.shape = value;
        if (!value[4] || modal) {
          restorePaneThrottling(pair);
          if (pair.move) return stopMove(pair);
        }
        resizePair(pair);
        return;
      }
      if (!available(state)) return;
      if (action === 'ready') {
        if (state.viewId && state.viewId !== id && pair) return;
        state.viewId = id;
        offerPair(state);
      } else if (action === 'manage' && id === state.viewId) {
        managePlugin(win);
      } else if (pair?.id !== id) {
        return;
      } else if (action === 'open-file' && pair.host === state && !pair.child && !pair.fileStarted) {
        pair.fileStarted = true;
        const item = fileNewWindowItem();
        if (!item?.enabled || !item.visible) {
          finishPair(pair, 'failed');
          return;
        }
        pair.openDeadline = setTimeout(() => finishPair(pair, 'failed'), openingRequestMs);
        pair.openDeadline.unref();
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
      } else if (action === 'move-start' && pair.confirmed && pair.worker && pair.shape?.[4] && !pair.shape[7]?.[0] &&
          !pair.move && !pair.release && !pair.promoting) {
        startMove(pair, state, value);
      } else if (action === 'move-cancel') {
        stopMove(pair);
      } else if (action === 'release-request' && pair.confirmed && !pair.promoting &&
          (value === 'current' || (state === pair.host && value === 'companion'))) {
        const target = value === 'current' ? state : pair.child;
        const other = target === pair.host ? pair.child : pair.host;
        if (!available(target) || !available(other)) return;
        stopMove(pair);
        const token = randomUUID();
        pair.release = { token, target, requester: state, expires: Date.now() + releaseRequestMs };
        send(target, 'release-check', pair, token);
      } else if (action === 'release-result' && pair.confirmed && pair.release?.target === state &&
          pair.release.token === value?.token &&
          pair.release.expires >= Date.now() && typeof value.allowed === 'boolean') {
        const { requester } = pair.release;
        pair.release = null;
        if (!value.allowed) send(requester, 'release-declined', pair);
        else if (state === pair.host) releaseHost(pair);
        else win.close();
      }
    });
  });
}

if (process.platform === 'linux' && process.env.DISPLAY && profile && source &&
    path.isAbsolute(profile) && path.isAbsolute(source)) {
  wireWindows();
}

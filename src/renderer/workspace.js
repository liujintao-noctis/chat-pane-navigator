import { createLibraryUi } from './workspace-library-ui.js';

const headerSelector = 'header.shell-header-controls';
const controls = 'button, a, input, select, textarea, [role="button"], [role="menu"], [contenteditable]';
const edgeKeys = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };
const nativeHistoryChanged = 'cpn-native-history-changed';
const focusedHistoryChanged = 'cpn-focused-history-changed';
const paneHistoryRequest = 'cpn-pane-history-request';
const paneHistoryNavigate = 'cpn-pane-history-navigate';
const nativeDestinationChanged = 'cpn-native-destination-changed';
const focusedDestinationChanged = 'cpn-focused-destination-changed';
const sidebarPageRequest = 'cpn-sidebar-page-request';
const sidebarPageNavigate = 'cpn-sidebar-page-navigate';
const historyFlags = /^[01]{2}$/;

// The desktop bundle calls these hooks with its own router handlers and state.
export function requestPaneHistory(direction, navigate) {
  if (window.dispatchEvent(new CustomEvent(paneHistoryRequest, { detail: direction, cancelable: true }))) navigate();
}

export function requestSidebarPage(to, options) {
  return window.dispatchEvent(new CustomEvent(sidebarPageRequest, { detail: { to, options }, cancelable: true }));
}

export function usePaneSidebarNavigate(react, nativeNavigate) {
  return react.useCallback((to, options) => {
    if (requestSidebarPage(to, options)) return nativeNavigate(to, options);
  }, [nativeNavigate]);
}

export function usePaneNavigationHandler(react, goBack, goForward, navigate) {
  react.useLayoutEffect(() => {
    const history = ({ detail }) => {
      if (detail === 'back') goBack();
      else if (detail === 'forward') goForward();
    };
    const page = ({ detail }) => navigate(detail.to, detail.options);
    window.addEventListener(paneHistoryNavigate, history);
    window.addEventListener(sidebarPageNavigate, page);
    return () => {
      window.removeEventListener(paneHistoryNavigate, history);
      window.removeEventListener(sidebarPageNavigate, page);
    };
  }, [goBack, goForward, navigate]);
}

export function usePaneHistoryControls(react, canGoBack, canGoForward) {
  const root = document.documentElement;
  const flags = (canGoBack ? '1' : '0') + (canGoForward ? '1' : '0');
  const [focused, setFocused] = react.useState(() => root.dataset.cpnFocusedHistory);
  react.useLayoutEffect(() => {
    if (root.dataset.cpnNativeHistory === flags) return;
    root.dataset.cpnNativeHistory = flags;
    window.dispatchEvent(new Event(nativeHistoryChanged));
  }, [root, flags]);
  react.useLayoutEffect(() => {
    const sync = () => setFocused(root.dataset.cpnFocusedHistory);
    window.addEventListener(focusedHistoryChanged, sync);
    sync();
    return () => window.removeEventListener(focusedHistoryChanged, sync);
  }, [root]);
  return focused ? [focused[0] === '1', focused[1] === '1'] : [canGoBack, canGoForward];
}

export function usePaneSidebarDestinations(react, destinations) {
  const root = document.documentElement;
  const selected = destinations.find(entry => entry.isCurrentDestination)?.id ?? '';
  const [focused, setFocused] = react.useState(() => root.dataset.cpnFocusedDestination);
  react.useLayoutEffect(() => {
    if (root.dataset.cpnNativeDestination === selected) return;
    root.dataset.cpnNativeDestination = selected;
    window.dispatchEvent(new Event(nativeDestinationChanged));
  }, [root, selected]);
  react.useLayoutEffect(() => {
    const sync = () => setFocused(root.dataset.cpnFocusedDestination);
    window.addEventListener(focusedDestinationChanged, sync);
    sync();
    return () => window.removeEventListener(focusedDestinationChanged, sync);
  }, [root]);
  return focused === undefined ? destinations : destinations.map(entry =>
    ({ ...entry, isCurrentDestination: entry.id === focused }));
}

export function conversationReference(view) {
  const kind = view?.getAttribute('data-cpn-route-kind');
  const id = view?.getAttribute('data-cpn-conversation-id');
  if (!id || !['chatgpt-thread', 'local-thread'].includes(kind)) return null;
  return { kind: kind === 'chatgpt-thread' ? 'chat' : 'codex', id };
}

function command(action, value) {
  window.dispatchEvent(new CustomEvent('cpn-workspace-command', { detail: { action, value } }));
}

function pixels(node, name, size) {
  const value = `${Math.round(size)}px`;
  if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
}

function place(node, box, scale = 1) {
  pixels(node, '--cpn-workspace-x', box.left / scale);
  pixels(node, '--cpn-workspace-y', box.top / scale);
  pixels(node, '--cpn-workspace-width', box.width / scale);
  pixels(node, '--cpn-workspace-height', box.height / scale);
}

function unplace(node) {
  if (!node) return;
  node.removeAttribute('data-cpn-workspace-primary');
  for (const property of ['x', 'y', 'width', 'height', 'leading-width']) {
    node.style.removeProperty(`--cpn-workspace-${property}`);
  }
}

function gestureAppearance() {
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  return { dark: scheme === 'dark' || (scheme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches),
    reduceMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches };
}

export function createWorkspace() {
  let id;
  let callbacks;
  let state;
  let reportedMode;
  let reportedHistory;
  let reportedDestination;
  let sidebarChoice;
  let header;
  let main;
  let leadingSidebar;
  let heading;
  let metrics = '';
  let chrome = '';
  let pointer;
  let localPress;
  let dragFrame;
  let resizedDivider;
  let resizePointer;
  let frameGrips;
  let lastFontWheel = -Infinity;
  let suppressClick = false;
  let resizeObserver;
  let sidebar;
  let lastReference;
  let referenceValue;
  let referenceTimer;
  let referenceAttempts = 0;
  let waitingPanel;
  let reportedPlacement;
  const dividers = new Map();
  const placeholders = new Map();
  const libraryUi = createLibraryUi(command, mark => callbacks.jumpToBookmark?.(mark), message => callbacks.notice(message));

  function referenceKey(value) { return value ? value.kind + ':' + value.id.toLowerCase() : ''; }

  function publishReference() {
    clearTimeout(referenceTimer);
    command('reference', referenceValue ?? null);
    // The desktop can ignore IPC during navigation. Retry until it confirms
    // the active view instead of keeping an unregistered conversation key.
    if (referenceAttempts++ < 16) referenceTimer = setTimeout(publishReference, 200);
  }

  function isHost() { return state?.host === id; }
  function isEmbedded() { return !!state && !isHost(); }
  function isSplit() { return !!state && state.count > 1 && !state.folded; }

  function syncSidebarMode() {
    if (!isHost() || !isSplit() || !state.activeMode) return;
    const root = document.documentElement;
    const shown = document.querySelector('#app-shell-sidebar [data-sidebar-mode]')?.getAttribute('data-sidebar-mode');
    if (!sidebarChoice && root.dataset.cpnFocusedMode === state.activeMode && shown === state.activeMode) return;
    sidebarChoice = null;
    root.dataset.cpnFocusedMode = state.activeMode;
    window.dispatchEvent(new Event('cpn-focus-sidebar-mode'));
  }

  function reportNativeHistory() {
    const flags = document.documentElement.dataset.cpnNativeHistory;
    if (!state || !historyFlags.test(flags) || reportedHistory === flags) return;
    reportedHistory = flags;
    command('history-state', flags);
  }

  function showFocusedHistory(flags) {
    const root = document.documentElement;
    const next = historyFlags.test(flags) ? flags : undefined;
    if (root.dataset.cpnFocusedHistory === next) return;
    if (next) root.dataset.cpnFocusedHistory = next;
    else delete root.dataset.cpnFocusedHistory;
    window.dispatchEvent(new Event(focusedHistoryChanged));
  }

  function reportNativeDestination() {
    const destination = document.documentElement.dataset.cpnNativeDestination;
    if (!state || destination === undefined || reportedDestination === destination) return;
    reportedDestination = destination;
    command('sidebar-destination', destination);
  }

  function showFocusedDestination(destination) {
    const root = document.documentElement;
    const next = destination ?? undefined;
    if (root.dataset.cpnFocusedDestination === next) return;
    if (next !== undefined) root.dataset.cpnFocusedDestination = next;
    else delete root.dataset.cpnFocusedDestination;
    window.dispatchEvent(new Event(focusedDestinationChanged));
  }

  function applyFont(font) {
    const root = document.documentElement;
    root.dataset.cpnPaneFont = String(font);
    root.style.setProperty('--cpn-pane-font-size', `${font}%`);
    root.style.setProperty('--cpn-pane-font-factor', String(font / 100));
    root.toggleAttribute('data-cpn-compact-composer', font < 100);
  }

  function setState(next) {
    const wasSplit = isSplit();
    const before = state;
    state = next;
    const root = document.documentElement;
    showFocusedHistory(next.focusedHistory);
    showFocusedDestination(next.focusedDestination);
    reportNativeHistory();
    reportNativeDestination();
    root.setAttribute('data-cpn-workspace', '');
    root.toggleAttribute('data-cpn-workspace-pending', next.pending === true);
    if (!before || before.font !== next.font) applyFont(next.font);
    renderFrameGrips(next.resizable);
    root.toggleAttribute('data-local-pane-folded', Boolean(isEmbedded() && (next.hidden ?? next.folded)));
    root.toggleAttribute('data-cpn-hide-primary', next.hidePrimary === true);
    root.toggleAttribute('data-cpn-slot-waiting', !!next.waiting);
    main?.toggleAttribute('data-cpn-slot-inert', !!next.waiting);
    if (isEmbedded()) root.dataset.localChatChild = next.host;
    else root.removeAttribute('data-local-chat-child');
    if (isSplit()) root.dataset.cpnActivePane = String(state.active === id);
    else root.removeAttribute('data-cpn-active-pane');
    if (wasSplit && (!isSplit() || before?.host === id && !isHost())) {
      sidebarChoice = null;
      delete root.dataset.cpnFocusedMode;
      window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
    }
    if (!wasSplit || before?.host !== next.host || before?.active !== next.active || before?.activeMode !== next.activeMode) {
      syncSidebarMode();
    }
    if (before?.host !== next.host) {
      restore();
      heading = null;
      metrics = '';
      chrome = '';
    }
    if (before?.picker !== next.picker || before?.host !== next.host) {
      callbacks.picker?.(isHost() && !!next.picker, isEmbedded() && next.picker === id);
    }
    if (isEmbedded() && next.folded) callbacks.fold?.();
    if (!next.primary) restore();
    updatePlaceholders(next.slots ?? []);
    updateWaiting();
    callbacks.layout();
  }

  function updatePlaceholders(items) {
    const keep = new Set(items.map(item => item.id));
    for (const [key, control] of placeholders) {
      if (!keep.has(key)) {
        control.remove();
        placeholders.delete(key);
      }
    }
    for (const item of items) {
      let control = placeholders.get(item.id);
      if (!control) {
        control = document.createElement('button');
        control.type = 'button';
        control.className = 'cpn-restored-slot local-chat-ui';
        control.addEventListener('click', () => command(control.cpnSlot.empty ? 'remove-empty-slot' : 'load-slot', control.cpnSlot.id));
        document.body.append(control);
        placeholders.set(item.id, control);
      }
      control.cpnSlot = item;
      control.textContent = item.empty ? '移除此空窗格' : state.paused ? '继续恢复会话' : '加载会话';
      control.disabled = !!state.pending || !!state.opening;
      place(control, item);
    }
  }

  function updateWaiting() {
    if (!state.waiting) {
      waitingPanel?.remove();
      waitingPanel = null;
      return;
    }
    if (!waitingPanel) {
      waitingPanel = document.createElement('section');
      waitingPanel.className = 'cpn-waiting-slot local-chat-ui';
      waitingPanel.setAttribute('role', 'status');
      document.body.append(waitingPanel);
    }
    const text = state.waiting === 'loading' ? '正在恢复会话' : state.waiting;
    const label = state.duplicate ? '定位已有窗格' : '重试';
    if (waitingPanel.dataset.state !== text || waitingPanel.dataset.action !== label) {
      waitingPanel.dataset.state = text;
      waitingPanel.dataset.action = label;
      const message = document.createElement('span');
      message.textContent = text;
      waitingPanel.replaceChildren(message);
      if (state.waiting !== 'loading' && state.waiting !== '未保存会话，请从侧栏选择') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = label;
        retry.addEventListener('click', () => command(state.duplicate ? 'locate-existing' : 'retry-slot'));
        waitingPanel.append(retry);
      }
    }
    if (state.primary) place(waitingPanel, state.primary);
    else {
      pixels(waitingPanel, '--cpn-workspace-x', 0);
      pixels(waitingPanel, '--cpn-workspace-y', state.inset);
      pixels(waitingPanel, '--cpn-workspace-width', window.innerWidth);
    }
  }

  function restore() {
    unplace(header);
    unplace(main);
    unplace(leadingSidebar);
    for (const divider of dividers.values()) divider.remove();
    dividers.clear();
    if (resizedDivider) clearResize();
  }

  function update(nextHeader, stage) {
    if (!state || !nextHeader) return;
    const nextMain = stage?.closest('main') ?? nextHeader.parentElement?.querySelector('main');
    const nextLeading = nextMain?.closest('[data-app-shell-workspace-row]')
      ?.querySelector(':scope > [data-app-shell-leading-sidebar]');
    if (header !== nextHeader || main !== nextMain || leadingSidebar !== nextLeading) {
      restore();
      if (header) resizeObserver?.unobserve(header);
      header = nextHeader;
      main?.removeAttribute('data-cpn-slot-inert');
      main = nextMain;
      leadingSidebar = nextLeading;
      resizeObserver?.observe(header);
      heading = null;
    }
    main?.toggleAttribute('data-cpn-slot-inert', !!state.waiting);
    const unplaced = !header.hasAttribute('data-cpn-workspace-primary');
    if (unplaced || !heading) heading = { top: Math.max(0, header.getBoundingClientRect().top) };
    const scaleFactor = window.devicePixelRatio || 1;
    // Report the pane's own chrome in physical pixels, including its display scale.
    if (unplaced) {
      const key = `${Math.round(heading.top * 10)}/${scaleFactor}`;
      if (key !== chrome) {
        chrome = key;
        command('pane-chrome', { top: heading.top, scale: scaleFactor });
      }
    }
    if (!isHost() || !heading) return;
    const nextSidebar = header.closest('#root')?.querySelector('aside.app-shell-left-panel');
    if (nextSidebar !== sidebar && resizeObserver) {
      if (sidebar) resizeObserver.unobserve(sidebar);
      sidebar = nextSidebar;
      if (sidebar) resizeObserver.observe(sidebar);
    }
    const bounds = nextSidebar?.getBoundingClientRect();
    const { innerWidth: width, innerHeight: height } = window;
    const left = Math.min(width - 1, Math.max(0, bounds?.width ? bounds.right : 0));
    const top = Math.min(height - 1, Math.max(0, heading.top));
    const key = `${width}/${height}/${Math.round(left * 10)}/${Math.round(top * 10)}/${scaleFactor}`;
    if (key !== metrics) {
      metrics = key;
      command('measure', { width, height, left, top, scale: scaleFactor });
    }
    const box = state.primary;
    if (isSplit() && box && main) {
      const scale = Number(header.currentCSSZoom) || 1;
      place(header, box, scale);
      let leadingWidth = 0;
      if (leadingSidebar) {
        const sidebarScale = Number(leadingSidebar.currentCSSZoom) || 1;
        const nativeWidth = leadingSidebar.style.width.endsWith('px') ? parseFloat(leadingSidebar.style.width)
          : leadingSidebar.offsetWidth;
        leadingWidth = Math.min(box.width * .55, nativeWidth * sidebarScale);
        place(leadingSidebar, { ...box, width: leadingWidth }, sidebarScale);
        leadingSidebar.setAttribute('data-cpn-workspace-primary', '');
      }
      pixels(header, '--cpn-workspace-leading-width', leadingWidth / scale);
      place(main, { ...box, left: box.left + leadingWidth, width: box.width - leadingWidth }, scale);
      header.setAttribute('data-cpn-workspace-primary', '');
      main.setAttribute('data-cpn-workspace-primary', '');
      renderDividers(state.dividers);
    } else if (isSplit()) return;
    const ticket = state.placement;
    if (ticket && reportedPlacement !== ticket) {
      reportedPlacement = ticket;
      requestAnimationFrame(() => {
        if (isHost() && state?.placement === ticket) command('layout-applied', ticket);
      });
    }
  }

  function commitDivider(info, position) {
    if (info.available > 0) command('resize', { path: info.path, ratio: position / info.available });
  }

  function clearResize() {
    resizedDivider?.classList.remove('dragging');
    resizedDivider = null;
    resizePointer = null;
    if (!pointer?.moving) document.documentElement.removeAttribute('data-cpn-moving');
  }

  function startResize(event, node, value) {
    if (event.button !== 0 || !event.isPrimary || resizePointer) return;
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    resizePointer = { id: event.pointerId, node };
    node.addEventListener('lostpointercapture', () => {
      if (resizePointer?.node === node && !resizedDivider) clearResize();
    }, { once: true });
    if (value.kind === 'divider') {
      resizedDivider = node;
      node.classList.add('dragging');
    }
    document.documentElement.setAttribute('data-cpn-moving', '');
    command('resize-start', { ...value, ...gestureAppearance() });
  }

  function renderFrameGrips(visible) {
    if (visible && !frameGrips) {
      frameGrips = document.createElement('div');
      frameGrips.className = 'local-chat-ui cpn-window-grips';
      frameGrips.setAttribute('aria-hidden', 'true');
      for (const edge of ['top', 'bottom', 'left', 'right', 'topleft', 'topright', 'bottomleft', 'bottomright']) {
        const handle = document.createElement('div');
        handle.className = 'cpn-window-grip';
        handle.dataset.edge = edge;
        handle.addEventListener('pointerdown', event => startResize(event, handle, { kind: 'frame', edge }));
        frameGrips.append(handle);
      }
      document.body.append(frameGrips);
    }
    if (frameGrips) frameGrips.hidden = !visible;
  }

  function renderDividers(items) {
    const keep = new Set(items.map(info => info.path));
    for (const [path, node] of dividers) {
      if (keep.has(path)) continue;
      node.remove();
      dividers.delete(path);
    }
    for (const info of items) {
      let node = dividers.get(info.path);
      if (!node) {
        node = document.createElement('div');
        node.className = 'local-chat-ui cpn-workspace-divider';
        node.tabIndex = 0;
        node.setAttribute('role', 'separator');
        node.addEventListener('pointerenter', event => {
          if (event.pointerType !== 'mouse' || resizePointer) return;
          node.setAttribute('data-cpn-hovered', '');
          command('divider-hover', node.cpnDivider.path);
        });
        node.addEventListener('pointerleave', () => {
          node.removeAttribute('data-cpn-hovered');
          command('divider-hover', null);
        });
        node.addEventListener('pointerdown', event =>
          startResize(event, node, { kind: 'divider', path: node.cpnDivider.path }));
        node.addEventListener('dblclick', () => commitDivider(node.cpnDivider, node.cpnDivider.available / 2));
        node.addEventListener('keydown', event => {
          const divider = node.cpnDivider;
          const edge = edgeKeys[event.key];
          const back = divider.axis === 'columns' ? 'left' : 'top';
          const forward = divider.axis === 'columns' ? 'right' : 'bottom';
          if (edge !== back && edge !== forward) return;
          event.preventDefault();
          commitDivider(divider, divider.position + (edge === back ? -24 : 24));
        });
        document.body.append(node);
        dividers.set(info.path, node);
      }
      node.cpnDivider = info;
      const vertical = info.axis === 'columns';
      node.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
      node.setAttribute('aria-label', vertical ? '调整窗格宽度' : '调整窗格高度');
      node.setAttribute('aria-valuenow', String(Math.round(100 * info.position / Math.max(1, info.available))));
      place(node, info);
    }
  }

  function stopDrag(action) {
    const previous = pointer;
    pointer = null;
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    if (!previous?.moving && !previous?.armed) return;
    document.documentElement.removeAttribute('data-cpn-moving');
    if (action === 'commit') command('drag', 'end');
    else if (action === 'cancel') command('cancel-drag');
  }

  function listen() {
    let wheelTime = -Infinity;
    window.addEventListener('wheel', event => {
      if (!event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const now = performance.now();
      if (now - wheelTime < 48) return;
      wheelTime = now;
      command('focus');
      command('font-wheel', event.deltaY < 0 ? 1 : -1);
    }, { capture: true, passive: false });
    document.addEventListener('pointerdown', event => {
      if (!state || event.button !== 0 || !event.isPrimary || event.pointerType !== 'mouse') return;
      localPress = event.pointerId;
      suppressClick = false;
      const target = event.target;
      if (target.closest?.('[role="separator"]')) return;
      const bar = target.closest?.(headerSelector);
      const handle = target.closest?.('.cpn-pane-move');
      const button = target.closest?.('button');
      if (button?.hasAttribute('data-cpn-quota-label')) return;
      const title = bar && button && (button.closest('[data-local-chat-caption], [data-cpn-pane-title]') ||
        (button.textContent.trim() && button.getBoundingClientRect().left < bar.getBoundingClientRect().left + 110));
      if (!handle && (!bar || (target.closest(controls) && !title))) return;
      const capture = handle ?? (title ? button : bar);
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false, armed: !!handle };
      capture.setPointerCapture(event.pointerId);
      // X11 keeps tracking the physical gesture when Chromium loses capture.
      const captured = pointer;
      capture.addEventListener('lostpointercapture', () => {
        if (pointer === captured) stopDrag();
      }, { once: true });
      if (handle) command('arm-drag', { x: event.screenX, y: event.screenY, ...gestureAppearance() });
    }, true);
    window.addEventListener('pointermove', event => {
      if (resizePointer?.id === event.pointerId) {
        command('resize-update', 'move');
        return;
      }
      if (!(event.buttons & 1)) {
        if (localPress === event.pointerId) localPress = null;
        return;
      }
      // On X11 a newly detached window can receive a held mouse move on
      // its handle after the window manager consumed the activation press.
      if (!pointer && localPress !== event.pointerId && event.isTrusted && event.isPrimary &&
          event.pointerType === 'mouse' && event.target.closest?.('.cpn-pane-move')) {
        pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false, armed: true };
        command('arm-drag', { x: event.screenX, y: event.screenY, ...gestureAppearance() });
        return;
      }
      if (pointer?.id !== event.pointerId) return;
      if (!pointer.moving) {
        if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 7) return;
        pointer.moving = suppressClick = true;
        document.documentElement.setAttribute('data-cpn-moving', '');
        command('drag', { phase: 'move', ...gestureAppearance() });
        return;
      }
      if (!dragFrame) dragFrame = requestAnimationFrame(() => {
        dragFrame = 0;
        command('drag', 'move');
      });
    }, true);
    window.addEventListener('pointerup', event => {
      if (localPress === event.pointerId) localPress = null;
      if (resizePointer?.id === event.pointerId) {
        command('resize-update', 'end');
        clearResize();
      }
      if (pointer?.id === event.pointerId) stopDrag('commit');
    }, true);
    window.addEventListener('pointercancel', event => {
      if (localPress === event.pointerId) localPress = null;
      if (pointer?.id === event.pointerId) stopDrag();
    }, true);
    window.addEventListener('click', event => {
      if (event.detail && suppressClick) {
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('secondary-chat-cancel', () => {
      if (resizePointer || resizedDivider) {
        command('cancel-drag');
        clearResize();
      }
      stopDrag('cancel');
    });
    window.addEventListener('resize', () => callbacks.layout());
  }

  return {
    start(viewId, handlers) {
      id = viewId;
      callbacks = handlers;
      window.addEventListener(nativeHistoryChanged, reportNativeHistory);
      window.addEventListener(nativeDestinationChanged, reportNativeDestination);
      window.addEventListener(sidebarPageRequest, event => {
        if (!isHost() || !isSplit() || state.active === id) return;
        event.preventDefault();
        command('navigate-sidebar', event.detail);
      });
      window.addEventListener(paneHistoryRequest, event => {
        if (!isHost() || !isSplit()) return;
        const index = event.detail === 'back' ? 0 : event.detail === 'forward' ? 1 : -1;
        const embeddedActive = state.active !== id;
        const { cpnNativeHistory, cpnFocusedHistory } = document.documentElement.dataset;
        const flags = embeddedActive ? cpnFocusedHistory : cpnNativeHistory;
        // History returns the sidebar to the selected pane after a manual mode choice.
        if (sidebarChoice && flags?.[index] === '1') syncSidebarMode();
        if (!embeddedActive) return;
        event.preventDefault();
        command('navigate-history', event.detail);
      });
      window.addEventListener('cpn-sidebar-mode-selected', event => {
        if (isHost() && isSplit() && (event.detail === 'work' || event.detail === 'codex')) {
          sidebarChoice = event.detail;
        }
      });
      window.addEventListener('cpn-workspace-event', event => {
        const { action, value } = event.detail;
        if (action === 'layout') {
          if (!state) {
            resizeObserver = new ResizeObserver(() => callbacks.layout());
            listen();
          }
          setState(value);
        } else if (action === 'choose') callbacks.choose(value);
        else if (action === 'check-close') command('close-answer', callbacks.canClose());
        else if (action === 'drag-finished') {
          clearResize();
          stopDrag();
        } else if (action === 'divider-hover-ended') {
          dividers.get(value)?.removeAttribute('data-cpn-hovered');
        } else if (action === 'font' && state) {
          state.font = value;
          applyFont(value);
          callbacks.layout();
        }
        else if (action === 'notice') callbacks.notice(value);
        else if (action === 'focus-sidebar' && state?.activeMode === value) syncSidebarMode();
        else if (action === 'library') libraryUi.receive(value);
        else if (action === 'new-chat') window.dispatchEvent(new CustomEvent('cpn-pane-new-chat', { detail: value }));
        else if (action === 'navigate-history') window.dispatchEvent(new CustomEvent(paneHistoryNavigate, { detail: value }));
        else if (action === 'navigate-sidebar') window.dispatchEvent(new CustomEvent(sidebarPageNavigate, { detail: value }));
        else if (action === 'focused-history') showFocusedHistory(value);
        else if (action === 'focused-destination') showFocusedDestination(value);
        else if (action === 'reading') window.dispatchEvent(new CustomEvent('cpn-reading-restore', { detail: value }));
        else if (action === 'reference-ready' && referenceKey(value) === lastReference) clearTimeout(referenceTimer);
      });
      command('ready', id);
    },
    get enabled() { return !!state; },
    isEmbedded, isSplit, update,
    get hasPanes() { return state?.count > 1; },
    get axis() { return isSplit() ? state.axis : null; },
    get inset() { return state?.inset ?? 0; },
    get font() { return state?.font ?? 100; },
    get library() { return !!state?.library; },
    get solo() { return !!state?.solo; },
    get restoring() { return !!state?.restoring; },
    reportMode(value) {
      if (!state || reportedMode === value) return;
      reportedMode = value;
      command('pane-mode', value);
    },
    newChat() {
      if (!isHost() || !isSplit()) return false;
      if (!sidebarChoice) syncSidebarMode();
      command('new-chat', sidebarChoice);
      return true;
    },
    openLibrary(kind) {
      publishReference();
      libraryUi.show(kind);
    },
    reportReference(value) {
      const signature = referenceKey(value);
      if (signature !== lastReference && state?.library) {
        lastReference = signature;
        referenceValue = value;
        referenceAttempts = 0;
        libraryUi.closeBookmarks();
        publishReference();
        window.dispatchEvent(new Event('cpn-reading-reference'));
      }
    },
    bookmark(mark) {
      publishReference();
      libraryUi.editBookmark({ ...mark, bookmarkId: crypto.randomUUID() });
    },
    layoutAction(action, value) { command(action, value); },
    setFont(value) { command('font', value); },
    get isPicking() { return !!state?.picker; },
    get otherSelected() { return isHost() && state.active !== id; },
    split(direction, selection) {
      if (!direction) command('fold');
      else command('split', { edge: direction === 'columns' ? 'right' : 'bottom', selection });
    },
    close(value) { command('close', value); },
    detach() { command('detach'); },
    pick() { command('pick'); },
    cancelPick() { command('cancel-pick'); },
    focus() { command('focus'); },
    choose(selection) { command('choose', selection); },
    keyMove(edge) { command('place-edge', edge); },
  };
}

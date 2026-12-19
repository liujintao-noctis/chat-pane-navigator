const headerSelector = 'header.shell-header-controls';
const controls = 'button, a, input, select, textarea, [role="button"], [role="menu"], [contenteditable]';
const edgeKeys = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };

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
  for (const property of ['x', 'y', 'width', 'height']) node.style.removeProperty(`--cpn-workspace-${property}`);
}

export function createWorkspace() {
  let id;
  let callbacks;
  let state;
  let header;
  let main;
  let heading;
  let metrics = '';
  let pointer;
  let dragFrame;
  let resizedDivider;
  let suppressClick = false;
  let resizeObserver;
  let sidebar;
  let preview;
  const dividers = new Map();

  function isHost() { return state?.host === id; }
  function isEmbedded() { return !!state && !isHost(); }
  function isSplit() { return !!state && state.count > 1 && !state.folded; }

  function setState(next) {
    const wasSplit = isSplit();
    const before = state;
    state = next;
    const root = document.documentElement;
    root.setAttribute('data-cpn-workspace', '');
    root.toggleAttribute('data-local-pane-folded', isEmbedded() && next.folded);
    if (isEmbedded()) root.dataset.localChatChild = next.host;
    else root.removeAttribute('data-local-chat-child');
    if (isSplit()) root.dataset.cpnActivePane = String(state.active === id);
    else root.removeAttribute('data-cpn-active-pane');
    if (wasSplit && !isSplit()) window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
    if (before?.host !== next.host) metrics = '';
    if (before?.picker !== next.picker || before?.host !== next.host) {
      callbacks.picker?.(isHost() && !!next.picker, isEmbedded() && next.picker === id);
    }
    if (isEmbedded() && next.folded) callbacks.fold?.();
    if (!next.primary) restore();
    callbacks.layout();
  }

  function restore() {
    unplace(header);
    unplace(main);
    for (const divider of dividers.values()) divider.remove();
    dividers.clear();
    resizedDivider = null;
  }

  function update(nextHeader, stage) {
    if (!state || !nextHeader) return;
    const nextMain = stage?.closest('main') ?? nextHeader.parentElement?.querySelector('main');
    if (header !== nextHeader || main !== nextMain) {
      restore();
      header = nextHeader;
      main = nextMain;
      const head = header.getBoundingClientRect();
      heading = { top: head.top };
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
    const key = `${width}/${height}/${Math.round(left * 10)}/${Math.round(top * 10)}`;
    if (key !== metrics) {
      metrics = key;
      command('measure', { width, height, left, top });
    }
    const box = state.primary;
    if (!isSplit() || !box || !main) return;
    const scale = Number(header.currentCSSZoom) || 1;
    place(header, box, scale);
    place(main, box, scale);
    header.setAttribute('data-cpn-workspace-primary', '');
    main.setAttribute('data-cpn-workspace-primary', '');
    renderDividers(state.dividers);
  }

  function commitDivider(info, position) {
    if (info.available > 0) command('resize', { path: info.path, ratio: position / info.available });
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
        let start;
        let position;
        const coordinates = event => node.cpnDivider.axis === 'columns' ? event.clientX : event.clientY;
        const cleanup = () => {
          start = null;
          resizedDivider = null;
          node.classList.remove('dragging');
          node.style.removeProperty('translate');
        };
        node.addEventListener('pointerdown', event => {
          if (event.button !== 0 || start) return;
          event.preventDefault();
          start = { id: event.pointerId, point: coordinates(event), info: node.cpnDivider };
          position = start.info.position;
          node.setPointerCapture(event.pointerId);
          node.classList.add('dragging');
          resizedDivider = cleanup;
        });
        node.addEventListener('pointermove', event => {
          if (start?.id !== event.pointerId) return;
          const { info, point } = start;
          position = Math.min(info.high, Math.max(info.low, info.position + coordinates(event) - point));
          const delta = position - info.position;
          node.style.translate = info.axis === 'columns' ? `${delta}px 0` : `0 ${delta}px`;
        });
        node.addEventListener('pointerup', event => {
          if (start?.id !== event.pointerId) return;
          commitDivider(start.info, position);
          cleanup();
        });
        node.addEventListener('lostpointercapture', cleanup);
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

  function paintPreview(model) {
    if (!model) {
      if (preview) preview.hidden = true;
      return;
    }
    const { box, pane, inset } = model;
    if (!preview) {
      preview = document.createElement('div');
      preview.className = 'local-chat-ui cpn-workspace-preview';
      preview.setAttribute('aria-hidden', 'true');
      document.body.append(preview);
    }
    const x = pane?.left ?? 0;
    const y = pane ? pane.top - inset : 0;
    const left = Math.max(pane?.left ?? 0, box.left) - x;
    const top = Math.max(pane?.top ?? 0, box.top) - y;
    const right = Math.min(pane ? pane.left + pane.width : window.innerWidth, box.left + box.width) - x;
    const bottom = Math.min(pane ? pane.top + pane.height : window.innerHeight, box.top + box.height) - y;
    preview.hidden = right <= left || bottom <= top;
    if (!preview.hidden) place(preview, { left, top, width: right - left, height: bottom - top });
  }

  function stopDrag(commit) {
    const previous = pointer;
    pointer = null;
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    if (!previous?.moving) return;
    document.documentElement.removeAttribute('data-cpn-moving');
    command(commit ? 'drag' : 'cancel-drag', commit ? 'end' : null);
  }

  function listen() {
    document.addEventListener('pointerdown', event => {
      if (!state || event.button !== 0 || !event.isPrimary || event.pointerType !== 'mouse') return;
      suppressClick = false;
      const target = event.target;
      const bar = target.closest?.(headerSelector);
      const handle = target.closest?.('.cpn-pane-move');
      const button = target.closest?.('button');
      const title = bar && button && (button.closest('[data-local-chat-caption]') ||
        (button.textContent.trim() && button.getBoundingClientRect().left < bar.getBoundingClientRect().left + 110));
      if (!handle && (!bar || (target.closest(controls) && !title))) return;
      const capture = handle ?? (title ? button : bar);
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
      capture.setPointerCapture(event.pointerId);
      capture.addEventListener('lostpointercapture', () => stopDrag(false), { once: true });
    }, true);
    window.addEventListener('pointermove', event => {
      if (pointer?.id !== event.pointerId || !(event.buttons & 1)) return;
      if (!pointer.moving) {
        if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 7) return;
        pointer.moving = suppressClick = true;
        document.documentElement.setAttribute('data-cpn-moving', '');
      }
      if (!dragFrame) dragFrame = requestAnimationFrame(() => {
        dragFrame = 0;
        command('drag', 'move');
      });
    }, true);
    window.addEventListener('pointerup', event => {
      if (pointer?.id === event.pointerId) stopDrag(true);
    }, true);
    window.addEventListener('pointercancel', event => {
      if (pointer?.id === event.pointerId) stopDrag(false);
    }, true);
    window.addEventListener('click', event => {
      if (event.detail && suppressClick) {
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('secondary-chat-cancel', () => {
      resizedDivider?.();
      stopDrag(false);
    });
    window.addEventListener('keydown', event => {
      if (!resizedDivider || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      resizedDivider();
    }, true);
    window.addEventListener('resize', () => callbacks.layout());
  }

  return {
    start(viewId, handlers) {
      id = viewId;
      callbacks = handlers;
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
        else if (action === 'preview') paintPreview(value);
        else if (action === 'notice') callbacks.notice(value);
      });
      command('ready', id);
    },
    get enabled() { return !!state; },
    isEmbedded, isSplit, update,
    get hasPanes() { return state?.count > 1; },
    get axis() { return isSplit() ? state.axis : null; },
    get inset() { return state?.inset ?? 0; },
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

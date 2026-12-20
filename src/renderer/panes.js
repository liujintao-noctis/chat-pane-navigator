// Layout-only coordination between two views of the same local app profile.
// The paired views share layout controls, drag previews and sidebar selections.
const channel = new BroadcastChannel('chat-pane-navigator-layout');
const viewId = crypto.randomUUID();
let parentId = '';
let childId = '';
let childPair = '';
let opening = '';
let open = false;
let axis = 'columns';
let leading = false;
const ratios = { columns: .5, rows: .5 };
let root;
let controls;
let hadThread = false;
let tipTimer = 0;
let selectedChat = null;
let choosing = false;
let selectionSerial = 0;
let locatingSelection = null;
let onChange = () => {};
let announce = () => {};
let workspace;
const slot = document.createElement('div');
slot.id = 'secondary-chat-slot';
slot.className = 'local-chat-ui';
slot.setAttribute('role', 'region');
slot.setAttribute('aria-label', '第二聊天区');
slot.hidden = true;
const separator = document.createElement('div');
separator.className = 'local-chat-ui';
separator.id = 'secondary-chat-divider';
separator.setAttribute('role', 'separator');
separator.setAttribute('aria-label', '调整两个聊天区宽度');
separator.setAttribute('aria-orientation', 'vertical');
separator.tabIndex = 0;
separator.setAttribute('aria-description', '拖动调整比例，双击恢复均分，按 Esc 取消');
const grip = 10;
let dimensions;
let companionLayout;
let companionHeader;
let localResize;
let childHeader = 0;
let panePublishFrame = null;
let moving = false;
let latestPoint;
let titlePress;
let suppressTitleClick = false;
const dockPreview = document.createElement('div');
const draggedTab = document.createElement('div');
dockPreview.id = 'cpn-dock-preview';
draggedTab.id = 'cpn-dragged-tab';
for (const node of [dockPreview, draggedTab]) {
  node.className = 'local-chat-ui';
  node.setAttribute('aria-hidden', 'true');
  node.hidden = true;
}

// Never derive the next width from the previous rounded width. Native CSS
// zoom is invariant under reflow, unlike a fractional rect / integer offset.
export function boxZoom(box, rect) {
  const measured = rect.width / Math.max(1, box.offsetWidth);
  const zoom = Number(box.currentCSSZoom);
  if (zoom > 0 && Math.abs(zoom - measured) < .015) return zoom;
  return Math.round(measured * 100) / 100 || 1;
}

const guide = document.createElement('div');
guide.className = 'local-chat-ui';
guide.id = 'secondary-chat-guide';
guide.setAttribute('aria-hidden', 'true');
guide.hidden = true;
separator.hidden = true;

function send(type, target) {
  channel.postMessage({ type, from: viewId, to: target });
}

export function isRight() {
  return workspace?.enabled ? workspace.isEmbedded() : !!parentId;
}

export function isSplit() {
  return workspace?.enabled ? workspace.isSplit() : open || isRight();
}

export function hostTopInset() {
  return workspace?.enabled ? workspace.inset : companionLayout?.workspace?.top ?? 0;
}

export function usePanes(callback, notify) {
  onChange = callback;
  announce = notify;
}

export function useWorkspace(controller) {
  workspace = controller;
  workspace.start(viewId, {
    layout: () => onChange(),
    canClose: canReleaseChat,
    choose: chooseConversation,
    notice: message => announce(message),
    jumpToBookmark: mark => window.dispatchEvent(new CustomEvent('cpn-bookmark-jump', { detail: mark })),
    picker(host, child) {
      if (host && !document.getElementById('app-shell-sidebar')?.getBoundingClientRect().width) sidebarToggle(true);
      chooseButton(child);
    },
    fold() {
      ++selectionSerial;
      showRightList(false);
    },
  });
}

export function usesWorkspace() {
  return !!workspace?.enabled;
}

export function workspaceFeatures() { return workspace; }

export function detachCurrentPane() {
  if (workspace?.enabled) workspace.detach();
}

export function paneFontSize() {
  return workspace?.font ?? 100;
}

export function setPaneFontSize(value) {
  if (workspace?.enabled) workspace.setFont(value);
}

function notifyWindow() {
  window.dispatchEvent(new Event('secondary-chat-layout'));
}

function requestWindow(action, detail) {
  window.dispatchEvent(new CustomEvent('secondary-chat-' + action, { detail }));
}

function syncActivePaneAttr(activePane) {
  if (!open && !isRight()) {
    document.documentElement.removeAttribute('data-cpn-active-pane');
    return;
  }
  const active = isRight() ? activePane === 'child' : activePane !== 'child';
  document.documentElement.setAttribute('data-cpn-active-pane', active ? 'true' : 'false');
}

function updateFocus(right) {
  const label = right ? '第二聊天区已选中' : '第二聊天区';
  if (!open) {
    syncActivePaneAttr('host');
    return;
  }
  const changed = slot.getAttribute('aria-label') !== label;
  slot.setAttribute('aria-label', label);
  slot.dataset.selected = right ? '1' : '0';
  syncActivePaneAttr(right ? 'child' : 'host');
  if (changed) {
    if (childId) channel.postMessage({ type: 'focus-state', from: viewId, to: childId, active: !!right });
    notifyWindow();
  }
}

function removeSpace() {
  cancelPanePublish();
  if (!root) return;
  root.removeAttribute('data-local-split-main');
  root.removeAttribute('data-local-pane-leading');
  root.style.removeProperty('--pane-space');
  root.style.removeProperty('--pane-start');
  dimensions?.header.style.removeProperty('--pane-space');
  dimensions?.header.style.removeProperty('--pane-start');
  dimensions?.body?.style.removeProperty('--pane-space');
  dimensions?.body?.style.removeProperty('--pane-start');
  releaseUpper(dimensions?.stage);
  root = dimensions = null;
}

function cancelPanePublish() {
  if (panePublishFrame !== null) cancelAnimationFrame(panePublishFrame);
  panePublishFrame = null;
}

function close() {
  if (opening) requestWindow('cancel-open', opening);
  opening = '';
  clearMove();
  if (controls && !parentId) controls.hidden = true;
  if (choosing) setPicking(false);
  open = false;
  selectedChat = null;
  // Keep the native child alive when folded, including its draft and reading position.
  if (childId) send('folded', childId);
  else delete slot.dataset.pair;
  slot.setAttribute('data-folded', '');
  slot.setAttribute('aria-label', '分屏已收起');
  slot.dataset.selected = '0';
  syncActivePaneAttr('host');
  notifyWindow();
  separator.hidden = true;
  removeSpace();
  document.documentElement.removeAttribute('data-chat-paired');
  window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
  onChange();
}

export function orientation() {
  if (workspace?.enabled) return workspace.axis;
  return open ? axis : null;
}

export function hasSecondaryChat() {
  if (workspace?.enabled) return workspace.hasPanes;
  return !!childId;
}

export function closeCurrentPane() {
  if (workspace?.enabled) return workspace.close('current');
  if (parentId || (open && childId)) requestWindow('release-request', 'current');
}

export function releaseSecondaryChat() {
  if (workspace?.enabled) return workspace.close('other');
  if (childId) requestWindow('release-request');
}

window.addEventListener('secondary-chat-paired', event => {
  const { id, side, peer } = event.detail;
  if (side === 'child' && !parentId && !open) {
    childPair = id;
    parentId = peer;
    document.documentElement.dataset.localChatChild = parentId;
    requestWindow('accept-pair', id);
    showRightList(false);
  } else if (side === 'host' && opening === id && open && !childId) {
    childId = peer;
    opening = '';
    slot.textContent = '';
    requestWindow('accept-pair', id);
    channel.postMessage({ type: 'focus-state', from: viewId, to: childId, active: slot.dataset.selected === '1' });
    notifyWindow();
    publishPreviewLayout();
    onChange();
    deliverSelection();
  }
});
window.addEventListener('secondary-chat-pair-ended', event => {
  const { id, reason } = event.detail;
  if (childPair === id) {
    childPair = parentId = '';
    companionHeader = companionLayout = null;
    ++selectionSerial;
    clearMove();
    guide.hidden = true;
    chooseButton(false);
    if (controls) controls.hidden = true;
    for (const attr of ['data-local-chat-child', 'data-local-pane-folded', 'data-local-pick-chat', 'data-cpn-active-pane']) {
      document.documentElement.removeAttribute(attr);
    }
    window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
    onChange();
  } else if (slot.dataset.pair === id) {
    childId = '';
    close();
    if (reason === 'failed') announce('第二个聊天区已断开，可重新打开分屏');
  }
});
window.addEventListener('secondary-chat-check-release', () => {
  if (isSplit()) requestWindow('release-result', canReleaseChat());
});
window.addEventListener('secondary-chat-release-declined', () => {
  announce('此窗格仍有草稿、附件或正在生成的回复，已保留');
});

function canReleaseChat() {
  const inChat = node => node.closest('[data-app-shell-active-page="false"]') ||
    !node.closest('[hidden], [inert]');
  const composer = ':is([data-pip-obstacle="thread-footer"], [data-composer-input])';
  const editors = document.querySelectorAll(
    `${composer} :is([contenteditable="true"], textarea:not([readonly])), ` +
    `[data-composer-input]:is([contenteditable="true"], textarea:not([readonly])), ` +
    'textarea[data-pending-input-initialized]');
  if (Array.from(editors).some(editor => inChat(editor) &&
      (editor.value ?? editor.textContent).trim())) return false;
  const attachments = document.querySelectorAll('[data-composer-attachments-row]');
  if (Array.from(attachments).some(row => inChat(row) && row.childElementCount)) return false;
  const buttons = document.querySelectorAll(`${composer} button[aria-label]`);
  return !Array.from(buttons).some(button => inChat(button) &&
    /^(停止(生成|產生|回复|回覆|回答|响应|響應|听写|聽寫|录音|錄音)?|Stop( generating| generation| response| streaming| dictation| recording)?)$/i.test(button.getAttribute('aria-label')));
}

export function setSplit(direction, chat = null) {
  if (workspace?.enabled) return workspace.split(direction, chat);
  if (isRight()) {
    return;
  }
  if (!direction) {
    close();
    return;
  }
  if (choosing) setPicking(false);
  if (axis !== direction) cancelPanePublish();
  axis = direction;
  if (chat) {
    leading = false;
    selectedChat = chat;
  }
  if (open) {
    if (chat) updateFocus(true);
    onChange();
    deliverSelection();
    return;
  }
  open = true;
  if (!slot.isConnected) document.body.append(slot, separator);
  slot.removeAttribute('data-folded');
  slot.setAttribute('aria-label', '第二聊天区');
  slot.textContent = childId ? '' : '正在打开第二个聊天区…';
  slot.hidden = separator.hidden = false;
  updateFocus(!!chat);
  if (!childId) {
    const id = opening = crypto.randomUUID();
    slot.dataset.pair = id;
    if (!window.dispatchEvent(new CustomEvent('secondary-chat-open-request', { detail: id, cancelable: true }))) {
      close();
      announce('第二个聊天区未能打开，请重试');
      return;
    }
    requestWindow('open-file', id);
  } else {
    send('revealed', childId);
    deliverSelection();
  }
  onChange();
}

function releaseUpper(stage) {
  if (!stage) return;
  stage.removeAttribute('data-local-upper');
  stage.style.removeProperty('--upper-height');
}

// The desktop may retain inactive pages, so the first main in the DOM is
// not necessarily the active transcript. Bound the live editor/scroll box
// directly even when it has a viewport-sized parent.
function fitUpper(stage, bottom) {
  if (!stage) return;
  const area = stage.getBoundingClientRect();
  if (area.width < 1 || stage.offsetWidth < 1) return;
  const zoom = boxZoom(stage, area);
  const limit = Math.max(1, Math.round((bottom - area.top) / zoom)) + 'px';
  stage.toggleAttribute('data-local-upper', true);
  if (stage.style.getPropertyValue('--upper-height') !== limit) stage.style.setProperty('--upper-height', limit);
}

export function reproportion(header, stage) {
  if (workspace?.enabled) return workspace.update(header, stage);
  if (!open) return;
  let container = header?.parentElement;
  while (container && container.getBoundingClientRect().width < 1) container = container.parentElement;
  if (!container) return;
  if (root !== container) {
    removeSpace();
    root = container;
    dimensions = null;
  }
  const total = window.innerWidth;
  const stacked = axis === 'rows';
  const narrow = !stacked && total < 1110;
  const state = narrow ? 'compact' : 'normal';
  if (document.documentElement.dataset.chatPaired !== state) {
    document.documentElement.dataset.chatPaired = state;
  }
  const bar = header.getBoundingClientRect();
  const oldOffset = dimensions?.leading && dimensions.header === header ? dimensions.offset : 0;
  const top = Math.max(0, bar.top - (dimensions?.stacked ? oldOffset : 0));
  const height = window.innerHeight - top;
  if (bar.width < 1 || height < 1) return;
  const leftPanel = !stacked ? container.querySelector('aside.app-shell-left-panel') : null;
  const panelRect = leftPanel?.getBoundingClientRect();
  const side = !stacked && (leftPanel || dimensions?.leftPanel)
    ? clamp(Math.round(panelRect?.width > 1 ? panelRect.right : 0), 0, total - 1)
    : Math.max(0, bar.left - (dimensions?.stacked ? 0 : oldOffset));
  const workArea = { left: side, top, width: total - side, height };
  const { available, low, high, size } = paneSize(workArea, stacked, ratios[axis]);
  // CSS zoom can differ between the shell and the fixed split controls.
  const scale = boxZoom(root, root.getBoundingClientRect());
  const reserve = Math.round((size + grip) / scale);
  const start = Math.round((side + size + grip) / scale);
  const fingerprint = [axis, leading, total, side, top, height, size, reserve].join('/');
  const upper = stacked ? stage : null;
  const body = stage?.closest('main') || root.querySelector('main');
  if (dimensions?.fingerprint === fingerprint && dimensions.header === header &&
      dimensions.body === body && dimensions.stage === upper) {
    if (upper) fitUpper(upper, leading ? window.innerHeight : window.innerHeight - size - grip);
    return;
  }
  const resize = dimensions && dimensions.stacked === stacked &&
    (dimensions.total !== total || dimensions.side !== side || dimensions.top !== top || dimensions.height !== height);
  if (dimensions?.stage && dimensions.stage !== upper) releaseUpper(dimensions.stage);
  if (dimensions && dimensions.header !== header) {
    dimensions.header.style.removeProperty('--pane-space');
    dimensions.header.style.removeProperty('--pane-start');
  }
  if (dimensions?.body && dimensions.body !== body) {
    dimensions.body.style.removeProperty('--pane-space');
    dimensions.body.style.removeProperty('--pane-start');
  }
  const [nativePane, primaryPane] = paneBoxes(workArea, stacked, leading, size);
  dimensions = { fingerprint, size, low, high, available, side, top, height, header, body, stage: upper,
    workspace: workArea, nativePane, primaryPane, tabHeight: bar.height,
    leading, offset: reserve * scale, leftPanel,
    total, stacked, ratio: (size + grip / 2) / available };
  publishPreviewLayout();
  const { left: paneLeft, top: paneTop, width: paneWidth, height: paneHeight } = nativePane;
  root.dataset.localSplitMain = axis;
  Object.assign(slot.style, {
    left: paneLeft + 'px', top: paneTop + 'px', width: paneWidth + 'px', height: paneHeight + 'px',
  });
  Object.assign(separator.style, {
    top: (stacked ? paneTop + (leading ? size : -grip) : top) + 'px',
    left: (stacked ? side : paneLeft + (leading ? size : -grip)) + 'px',
    width: (stacked ? paneWidth : grip) + 'px',
    height: (stacked ? grip : height) + 'px',
  });
  const widthFraction = paneWidth / total;
  const heightFraction = (stacked ? size : height) / (top + height);
  const retreats = stacked ? heightFraction < Number(slot.dataset.rh) : widthFraction < Number(slot.dataset.rw);
  const publish = () => {
    panePublishFrame = null;
    slot.dataset.rw = String(widthFraction);
    slot.dataset.rh = String(heightFraction);
    slot.dataset.inset = String(top / (top + height));
    slot.dataset.rx = String(paneLeft / total);
    slot.dataset.ry = String(paneTop / (top + height));
    notifyWindow();
  };
  cancelPanePublish();
  // Let the primary paint its expanded area before withdrawing the native
  // pane. Motion toward the primary can still be sent before the reflow.
  if (resize && childId && retreats) panePublishFrame = requestAnimationFrame(publish);
  else publish();
  // Non-inheriting CSS properties keep this change local to the shell boxes.
  for (const box of [root, header, body]) {
    if (box) {
      box.style.setProperty('--pane-space', reserve + 'px');
      box.style.setProperty('--pane-start', start + 'px');
    }
  }
  root.toggleAttribute('data-local-pane-leading', leading);
  if (upper) fitUpper(upper, leading ? window.innerHeight : paneTop - grip);
  separator.setAttribute('aria-label', stacked ? '调整两个聊天区高度' : '调整两个聊天区宽度');
  separator.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
  separator.setAttribute('aria-valuemin', String(Math.round(100 * (low + grip / 2) / available)));
  separator.setAttribute('aria-valuemax', String(Math.round(100 * (high + grip / 2) / available)));
  separator.setAttribute('aria-valuenow', String(Math.round(100 * (leading ? dimensions.ratio : 1 - dimensions.ratio))));
}

function publishPreviewLayout() {
  if (!childId || !dimensions) return;
  const { workspace, nativePane, primaryPane, tabHeight, leading, stacked, size, low, high, available } = dimensions;
  channel.postMessage({ type: 'preview-layout', from: viewId, to: childId,
    layout: { workspace, nativePane, primaryPane, tabHeight, leading, stacked, size, low, high, available, ratios } });
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function paneSize(workspace, stacked, ratio) {
  const available = Math.max(grip, stacked ? workspace.height : workspace.width);
  const low = Math.min((available - grip) / 2,
    Math.max(stacked ? 230 : 390, available * .22 - grip / 2));
  const high = available - grip - low;
  const size = Math.round(clamp(available * ratio - grip / 2, low, high));
  return { available, low, high, size };
}

function paneBoxes(workspace, stacked, childFirst, size) {
  const position = stacked ? 'top' : 'left';
  const extent = stacked ? 'height' : 'width';
  const remaining = Math.max(0, workspace[extent] - size - grip);
  return [
    { ...workspace, [position]: workspace[position] + (childFirst ? 0 : remaining + grip), [extent]: size },
    { ...workspace, [position]: workspace[position] + (childFirst ? size + grip : 0), [extent]: remaining },
  ];
}

function changeRatio(value) {
  ratios[axis] = clamp(value, .22, .78);
  onChange();
}

// The embedded chat is a separate native drawing surface. A single DOM
// overlay cannot cross it. Draw the same narrow guide on both surfaces,
// using CSS transforms only. Reflow the two long threads once on release.
function displayGuide(stacked, pos, start, length) {
  if (!guide.isConnected) document.body.append(guide);
  const shape = [stacked, start, length].join('/');
  if (guide.dataset.shape !== shape) {
    guide.dataset.shape = shape;
    guide.dataset.axis = stacked ? 'rows' : 'columns';
    Object.assign(guide.style, {
      left: (stacked ? start : 0) + 'px', top: (stacked ? 0 : start) + 'px',
      width: (stacked ? length : 2) + 'px', height: (stacked ? 2 : length) + 'px',
    });
  }
  const transform = stacked ? 'translate3d(0,' + (pos - 1) + 'px,0)' :
    'translate3d(' + (pos - 1) + 'px,0,0)';
  if (guide.style.transform !== transform) guide.style.transform = transform;
  if (guide.hidden) guide.hidden = false;
}

function resizeSize(layout, point) {
  const { workspace, stacked, leading, size, low, high } = layout;
  const dx = point.dx * (workspace.left + workspace.width);
  const dy = point.dy * (workspace.top + workspace.height);
  const delta = stacked ? dy : dx;
  return Math.round(clamp(size + (leading ? delta : -delta), low, high));
}

function paintResize(layout, size) {
  const { workspace, nativePane, stacked, leading } = layout;
  const { left, top, width, height } = workspace;
  const start = stacked ? top : left;
  const length = stacked ? height : width;
  const position = leading ? start + size + grip / 2 : start + length - size - grip / 2;
  if (!isRight()) {
    displayGuide(stacked, position, stacked ? left : top, stacked ? width : height);
    return;
  }
  const edge = stacked ? nativePane.top : nativePane.left;
  const extent = stacked ? nativePane.height : nativePane.width;
  const offset = (position - edge) / Math.max(1, extent);
  if (offset < 0 || offset > 1) {
    guide.hidden = true;
    return;
  }
  const visibleHeight = window.innerHeight - childHeader;
  if (stacked) displayGuide(true, childHeader + offset * visibleHeight, 0, window.innerWidth);
  else displayGuide(false, offset * window.innerWidth, childHeader, visibleHeight);
}

function commitResize(size) {
  if (size === dimensions.size) return;
  const { available, header, stage } = dimensions;
  changeRatio((size + grip / 2) / available);
  if (header.isConnected) reproportion(header, stage);
}

function startPointerMove(event, kind, title) {
  const inset = parentId ? childHeader : 0;
  const point = [event.clientX / window.innerWidth, (event.clientY - inset) / (window.innerHeight - inset)];
  requestWindow('move-start', { kind, title, point });
}

separator.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || moving || !dimensions || !open) return;
  event.preventDefault();
  separator.focus({ preventScroll: true });
  if (event.pointerType === 'mouse' && childId) {
    startPointerMove(event, 'resize');
    return;
  }
  separator.setPointerCapture(event.pointerId);
  localResize = { id: event.pointerId, x: event.clientX, y: event.clientY };
  moving = true;
});
function localPoint(event) {
  return { kind: 'resize', dx: (event.clientX - localResize.x) / window.innerWidth,
    dy: (event.clientY - localResize.y) / window.innerHeight };
}
function endLocalResize(event, commit) {
  if (event.pointerId !== localResize?.id) return;
  const point = localPoint(event);
  clearMove();
  if (commit && dimensions) commitResize(resizeSize(dimensions, point));
}
separator.addEventListener('pointermove', event => {
  if (event.pointerId !== localResize?.id) return;
  if (event.pointerType !== 'touch' && !(event.buttons & 1)) endLocalResize(event, true);
  else paintPreview(localPoint(event));
});
separator.addEventListener('pointerup', event => endLocalResize(event, true));
separator.addEventListener('pointercancel', event => endLocalResize(event, false));
separator.addEventListener('lostpointercapture', event => endLocalResize(event, false));
function cancelPreview() {
  if (localResize) clearMove();
  else if (moving) requestWindow('move-cancel');
}
window.addEventListener('secondary-chat-cancel', cancelPreview);
window.addEventListener('resize', () => {
  if (!isRight()) cancelPreview();
});
window.addEventListener('keydown', event => {
  if (!moving || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  cancelPreview();
}, true);
separator.addEventListener('dblclick', () => changeRatio(.5));
separator.addEventListener('keydown', event => {
  if (!dimensions || moving) return;
  const arrows = axis === 'rows' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
  if (arrows.includes(event.key)) {
    changeRatio(dimensions.ratio + (event.key === arrows[0] ? .04 : -.04) * (leading ? -1 : 1));
    event.preventDefault();
  }
});

const edges = new Set(['left', 'right', 'top', 'bottom']);

export function dropEdge(x, y, left, top, right, bottom) {
  const horizontal = (x - left) / (right - left);
  const vertical = (y - top) / (bottom - top);
  if (!(horizontal >= 0 && horizontal <= 1 && vertical >= 0 && vertical <= 1)) return null;
  const nearest = Math.min(horizontal, 1 - horizontal, vertical, 1 - vertical);
  if (nearest > .28) return null;
  if (nearest === horizontal) return 'left';
  if (nearest === 1 - horizontal) return 'right';
  return nearest === vertical ? 'top' : 'bottom';
}

function clearMove() {
  moving = false;
  latestPoint = null;
  const pointerId = localResize?.id;
  localResize = null;
  if (pointerId !== undefined) {
    if (separator.hasPointerCapture(pointerId)) separator.releasePointerCapture(pointerId);
    if (childId) send('local-resize-end', childId);
  }
  separator.classList.remove('dragging');
  dockPreview.hidden = draggedTab.hidden = guide.hidden = true;
  document.documentElement.removeAttribute('data-cpn-moving');
}

function dockLayout(edge, child) {
  const axis = edge === 'left' || edge === 'right' ? 'columns' : 'rows';
  return { axis, childFirst: (edge === 'left' || edge === 'top') === child };
}

export function dockTarget(x, y, child, geometry) {
  const { workspace, nativePane, primaryPane, tabHeight, leading, stacked } = geometry;
  const inTabStrip = pane => x >= pane.left && x < pane.left + pane.width &&
    y >= pane.top && y < pane.top + Math.min(tabHeight, pane.height);
  if (inTabStrip(child ? nativePane : primaryPane)) return null;
  if (inTabStrip(child ? primaryPane : nativePane)) {
    const first = child ? !leading : leading;
    return stacked ? (first ? 'top' : 'bottom') : (first ? 'left' : 'right');
  }
  const { left, top, width, height } = workspace;
  return dropEdge(x, y, left, top, left + width, top + height);
}

export function dockBounds(edge, child, workspace, sizes) {
  if (!edges.has(edge)) return null;
  const { axis, childFirst } = dockLayout(edge, child);
  const stacked = axis === 'rows';
  const { size } = paneSize(workspace, stacked, sizes[axis]);
  return paneBoxes(workspace, stacked, childFirst, size)[child ? 0 : 1];
}

function movePane(edge, movingChild) {
  if (!open || !childId || !edges.has(edge)) return;
  const layout = dockLayout(edge, movingChild);
  if (axis === layout.axis && leading === layout.childFirst) return;
  leading = layout.childFirst;
  setSplit(layout.axis);
}

function placeOverlay(node, x, y, width, height) {
  if (!node.isConnected) document.body.append(node);
  const w = Math.round(width) + 'px';
  const h = height === undefined ? '' : Math.round(height) + 'px';
  const transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
  if (node.style.width !== w) node.style.width = w;
  if (h && node.style.height !== h) node.style.height = h;
  if (node.style.transform !== transform) node.style.transform = transform;
  if (node.hidden) node.hidden = false;
}

function paintDock(bounds, pointer, pane, child = false) {
  // The X11 companion surface obscures the host overlay. Paint the same
  // rectangle in the companion's coordinate space and let X11 clip it.
  const sx = child ? window.innerWidth / Math.max(1, pane.width) : 1;
  const sy = child ? (window.innerHeight - childHeader) / Math.max(1, pane.height) : 1;
  const x = value => child ? (value - pane.left) * sx : value;
  const y = value => child ? (value - pane.top) * sy + childHeader : value;
  if (titlePress) suppressTitleClick = true;
  if (bounds) placeOverlay(dockPreview, x(bounds.left), y(bounds.top), bounds.width * sx, bounds.height * sy);
  else dockPreview.hidden = true;
  if (!pointer) {
    draggedTab.hidden = true;
    return;
  }
  const width = Math.max(1, Math.min(222, pane.width * sx - 16));
  const left = clamp(x(pointer.x) + 14, x(pane.left) + 8, x(pane.left + pane.width) - width - 8);
  const top = clamp(y(pointer.y) + 16, y(pane.top) + 4, y(pane.top + pane.height) - 32);
  const title = pointer.title || '对话';
  if (draggedTab.textContent !== title) draggedTab.textContent = title;
  placeOverlay(draggedTab, left, top, width);
}

window.addEventListener('secondary-chat-move-state', event => {
  if (!event.detail) clearMove();
  else if (isSplit()) {
    moving = true;
    document.documentElement.setAttribute('data-cpn-moving', '');
  }
});

function paintPreview(point) {
  latestPoint = point;
  const layout = isRight() ? companionLayout : dimensions;
  if (!layout) return;
  if (point.kind === 'resize') {
    if (!isRight()) separator.classList.add('dragging');
    paintResize(layout, resizeSize(layout, point));
    if (localResize && childId) channel.postMessage({ type: 'local-resize', from: viewId, to: childId, point });
  } else paintMove(layout, point);
}

function dockPointer(layout, sample) {
  const { left, top, width, height } = layout.workspace;
  return { x: sample.x * (left + width), y: sample.y * (top + height), title: sample.title };
}

function paintMove(layout, sample) {
  const child = isRight();
  const pane = child ? layout.nativePane : layout.primaryPane;
  const pointer = dockPointer(layout, sample);
  const edge = dockTarget(pointer.x, pointer.y, sample.child, layout);
  const bounds = dockBounds(edge, sample.child, layout.workspace, child ? layout.ratios : ratios);
  const inside = pointer.x >= pane.left && pointer.x < pane.left + pane.width &&
    pointer.y >= pane.top && pointer.y < pane.top + pane.height;
  const overlaps = bounds && (!child || (
    bounds.left < pane.left + pane.width && bounds.left + bounds.width > pane.left &&
    bounds.top < pane.top + pane.height && bounds.top + bounds.height > pane.top
  ));
  paintDock(overlaps ? bounds : null, inside ? pointer : null, pane, child);
}

window.addEventListener('secondary-chat-move-point', event => {
  if (!moving) return;
  const sample = event.detail;
  if (!sample.released) paintPreview(sample);
  else if (open && dimensions) {
    if (sample.kind === 'resize') commitResize(resizeSize(dimensions, sample));
    else {
      const pointer = dockPointer(dimensions, sample);
      movePane(dockTarget(pointer.x, pointer.y, sample.child, dimensions), sample.child);
    }
  }
});

const paneHeaderSelector = 'header.shell-header-controls';
const headerControl = 'button, a, input, select, textarea, [role="button"], [role="menu"], [role="menuitem"], [contenteditable]';

document.addEventListener('pointerdown', event => {
  suppressTitleClick = false;
  titlePress = null;
  if (!event.isPrimary || event.button !== 0 || event.pointerType !== 'mouse' || moving ||
      !(parentId || (open && childId))) return;
  const target = event.target;
  const header = parentId ? companionHeader : dimensions?.header;
  const title = header?.querySelector('[data-local-chat-caption]');
  const onTitle = title?.contains(target);
  const onHandle = target.closest?.('.cpn-pane-move');
  const onHeader = header && target.closest?.(paneHeaderSelector) === header && !target.closest?.(headerControl);
  if (!(onTitle || onHandle || onHeader)) return;
  if (onTitle) {
    titlePress = { control: title, x: event.clientX, y: event.clientY };
  } else event.preventDefault();
  startPointerMove(event, 'dock', title?.textContent?.trim().slice(0, 160));
}, true);
window.addEventListener('pointermove', event => {
  if (titlePress && (event.buttons & 1) &&
      Math.hypot(event.clientX - titlePress.x, event.clientY - titlePress.y) >= 6) suppressTitleClick = true;
}, true);
window.addEventListener('click', event => {
  if (event.detail && suppressTitleClick && titlePress?.control.contains(event.target)) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);

export function paneMoveButton(button) {
  button.classList.add('cpn-pane-move');
  button.setAttribute('aria-label', '拖动窗格到左、右、上或下，也可使用方向键');
  button.title = button.getAttribute('aria-label');
  button.addEventListener('keydown', event => {
    const edge = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }[event.key];
    if (!edge) return;
    event.preventDefault();
    if (workspace?.enabled) workspace.keyMove(edge);
    else if (parentId) channel.postMessage({ type: 'move-pane', from: viewId, to: parentId, edge });
    else movePane(edge, false);
  });
  return button;
}

// The user always chooses from the main sidebar. The child can still resolve
// a conversation key against its own local list while that list stays offscreen.
function sidebarToggle(visible) {
  const action = visible ?
    /^(显示|打开|展开)(侧边栏|侧栏|边栏)|^(Show|Open|Expand) sidebar/i :
    /^(隐藏|收起|关闭)(侧边栏|侧栏|边栏)|^(Hide|Close|Collapse) sidebar/i;
  const buttons = [...document.querySelectorAll('#root button[aria-label]')];
  const toggle = buttons.find(b => !b.closest('main') && action.test(b.getAttribute('aria-label')));
  if (toggle) toggle.click();
  return !!toggle;
}

function showRightList(visible) {
  if (!isRight()) return;
  document.documentElement.toggleAttribute('data-local-pick-chat', visible);
  if (!visible || !document.getElementById('app-shell-sidebar')) sidebarToggle(visible);
  onChange();
}

function setPicking(enabled) {
  if (enabled && (isRight() || !open || !childId)) return;
  choosing = enabled;
  if (enabled) {
    const sidebar = document.getElementById('app-shell-sidebar');
    if (!sidebar || sidebar.getBoundingClientRect().width < 90 || sidebar.getBoundingClientRect().right < 80) {
      sidebarToggle(true);
    }
  }
  document.documentElement.toggleAttribute('data-local-choosing', enabled);
  if (childId) send(enabled ? 'pick-on' : 'pick-off', childId);
  if (enabled) announce('在左侧列表选择对话，按 Esc 取消');
}

function chooseButton(enabled) {
  choosing = enabled;
  if (!controls) return;
  const button = controls.firstChild;
  const text = enabled ? '取消选择' : '选择对话';
  if (button.textContent !== text) button.textContent = text;
  button.setAttribute('aria-label', enabled ? text : '选择第二个对话');
  button.setAttribute('aria-pressed', String(enabled));
  button.title = enabled ? '取消选择' : '从左侧列表选择对话';
}

window.addEventListener('keydown', event => {
  if (!(choosing || workspace?.isPicking) || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  if (workspace?.enabled) workspace.cancelPick();
  else if (isRight()) send('stop-pick', parentId);
  else setPicking(false);
}, true);

// The second view is clipped just above its conversation header. Its native
// tooltip engine still thinks the extra window titlebar is available above it.
function fitHeaderTips(header) {
  if (!header?.isConnected || !isRight()) return;
  const bar = header.getBoundingClientRect();
  const candidates = document.querySelectorAll(
    '[role="tooltip"], [class*="Tooltip-"][data-side], [data-side][style*="--radix-tooltip"], [data-local-tip]'
  );
  const wrappers = new Set();
  for (const tip of candidates) {
    const wrapper = tip.closest('[data-radix-popper-content-wrapper]') ||
      tip.closest('[data-side]') || tip;
    if (wrappers.has(wrapper) || wrapper.closest('.local-chat-ui')) continue;
    wrappers.add(wrapper);
    const bounds = wrapper.getBoundingClientRect();
    if (bounds.width < 6 || bounds.height < 6) continue;
    const scale = bounds.height / Math.max(1, wrapper.offsetHeight);
    const previous = Number(wrapper.dataset.localTip || 0);
    const naturalTop = bounds.top - previous * scale;
    const naturalBottom = naturalTop + bounds.height;
    const clipped = naturalTop < bar.top - 1 && naturalBottom <= bar.bottom + 2 &&
      naturalBottom > 0 && bounds.height < 160;
    if (clipped) {
      const shift = Math.ceil((bar.bottom + 3 - naturalTop) / scale);
      if (Math.abs(previous - shift) > 1) {
        wrapper.dataset.localTip = String(shift);
        wrapper.style.setProperty('--local-tip-y', shift + 'px');
      }
    } else if (previous) {
      wrapper.removeAttribute('data-local-tip');
      wrapper.style.removeProperty('--local-tip-y');
    }
  }
}

function checkHeaderTips(header) {
  if (!header?.matches(':hover, :focus-within') && !document.querySelector('[data-local-tip]')) return;
  fitHeaderTips(header);
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => fitHeaderTips(header), 95);
}

document.addEventListener('pointerover', event => {
  if (!isRight()) return;
  const header = event.target.closest?.('header.shell-header-controls');
  if (header) {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => fitHeaderTips(header), 620);
  }
}, true);

export function updateRightControls(header, hasThread, headerBounds) {
  const child = isRight();
  if (child) companionHeader = header;
  if (!child && (hasThread || !open || !childId)) {
    if (controls) controls.hidden = true;
    return;
  }
  const bounds = headerBounds ?? header?.getBoundingClientRect();
  if (child && bounds) childHeader = bounds.top;
  if (child) checkHeaderTips(header);
  if (!controls) {
    controls = document.createElement('div');
    controls.id = 'secondary-pane-actions';
    controls.className = 'local-chat-ui';
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.textContent = '选择对话';
    choose.setAttribute('aria-label', '选择第二个对话');
    choose.setAttribute('data-cpn-choose-conversation', '');
    choose.addEventListener('click', () => {
      if (workspace?.enabled) workspace.pick();
      else send(choosing ? 'stop-pick' : 'start-pick', parentId);
    });
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.title = '关闭此窗格';
    dismiss.setAttribute('aria-label', dismiss.title);
    dismiss.textContent = '×';
    dismiss.addEventListener('click', closeCurrentPane);
    const move = document.createElement('button');
    move.type = 'button';
    move.textContent = '⠿';
    controls.append(choose, paneMoveButton(move), dismiss);
    document.body.append(controls);
    chooseButton(choosing);
  }
  controls.firstChild.hidden = !child;
  if (controls.hidden) controls.hidden = false;
  const hasTitle = !hasThread && header && [...header.querySelectorAll('button')].some(button => {
    const { width, left } = button.getBoundingClientRect();
    return width > 64 && left < bounds.left + 60;
  });
  controls.toggleAttribute('data-empty', !hasThread && !hasTitle);
  if (!hasThread) {
    const minTop = child ? (companionLayout?.workspace?.top ?? 0) + 6 : 0;
    const baseTop = bounds ? bounds.top + 5 : 47;
    const top = Math.max(baseTop, minTop) + 'px';
    if (controls.style.top !== top) controls.style.top = top;
    if (bounds) {
      controls.style.removeProperty('left');
      controls.style.right = Math.max(8, window.innerWidth - bounds.right + (child ? 12 : 96)) + 'px';
    }
  }
  if (child && hasThread && !hadThread && locatingSelection !== selectionSerial) {
    showRightList(false);
  }
  hadThread = hasThread;

}

const legacyRowSelector = '.sidebar-item[role="button"], button.sidebar-item, a.sidebar-item';
const chatRowKeys = ['data-sidebar-chatgpt-conversation-key', 'data-sidebar-archive-chatgpt-id'];
const codexRowKey = 'data-sidebar-archive-thread-id';
const rowKeySelector = [...chatRowKeys, codexRowKey].map(key => `[${key}]`).join(', ');
const rowSelector = legacyRowSelector +
  ', [data-sidebar-cycle-item], a[data-interactive-row-link], button[data-interactive-row-button], ' +
  `:is(button, a, [role="button"]):is(${rowKeySelector})`;

function normalizeRowName(text) {
  return (text || '').trim().replace(/\s+/g, ' ');
}

function reference(row) {
  const keyed = row.closest(rowKeySelector);
  const chatKey = chatRowKeys.map(attr => keyed?.getAttribute(attr)).find(Boolean);
  const taskKey = keyed?.getAttribute(codexRowKey);
  const key = chatKey || taskKey || null;
  const name = normalizeRowName(row.getAttribute('aria-label') || row.textContent);
  const mode = chatKey ? 'work' : taskKey ? 'codex' :
    (row.closest('#app-shell-sidebar')?.querySelector('[data-sidebar-mode]')?.getAttribute('data-sidebar-mode') || '');
  const hostId = taskKey ? keyed.getAttribute('data-app-action-sidebar-thread-host-id') : null;
  return { key, name, mode, ...(hostId ? { hostId } : {}) };
}

function conversationTarget(target) {
  if (!target.closest?.('#app-shell-sidebar')) return null;
  const row = target.closest(rowSelector);
  if (!row || isNestedRowAction(target, row)) return null;
  const result = reference(row);
  if (!result.key && (!row.matches(legacyRowSelector) || !row.closest('[role="listitem"]') || !result.name)) return null;
  return result;
}

export function sidebarTarget(target) {
  return isRight() ? null : conversationTarget(target);
}

function isNestedRowAction(target, row) {
  if (target.closest?.('[aria-haspopup="menu"]')) return true;
  const actionButton = target.closest?.('button');
  return !!(actionButton && actionButton !== row && row?.contains(actionButton));
}

function deliverSelection() {
  if (!selectedChat || !childId) return;
  channel.postMessage({ type: 'choose', from: viewId, to: childId, selection: selectedChat });
  selectedChat = null;
}

const menuSelector = '[role="menu"]';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function switchChildProductMode(sidebar, targetMode, serial) {
  const scope = sidebar?.closest?.('aside.app-shell-left-panel') || sidebar || document;
  const trigger = [...scope.querySelectorAll('button[aria-haspopup="menu"]')].find(button => {
    const label = button.getAttribute('aria-label') || '';
    const text = normalizeRowName(button.textContent);
    return /switch mode|切换模式/i.test(label) || /^(ChatGPT|Codex)( Work)?$/i.test(text);
  });
  if (!trigger) return false;
  const targetLabel = targetMode === 'codex' ? /^Codex$/i : /^ChatGPT(\s+Work)?$/i;
  const marker = 'data-cpn-mode-switching';
  const root = document.documentElement;
  const existingMenus = new Set(document.querySelectorAll(menuSelector));
  root.setAttribute(marker, String(serial));
  try {
    if (trigger.getAttribute('aria-expanded') !== 'true') {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
      await wait(0);
      if (serial !== selectionSerial) return false;
      if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
    }
    for (let i = 0; i < 12; i++) {
      await wait(60);
      if (serial !== selectionSerial) return false;
      const menuId = trigger.getAttribute('aria-controls');
      const opened = [...document.querySelectorAll(menuSelector)].filter(menu => !existingMenus.has(menu));
      const menu = menuId ? document.getElementById(menuId) : (opened.length === 1 ? opened[0] : null);
      const items = [...(menu?.querySelectorAll('[role="menuitem"], [role="menuitemradio"]') ?? [])];
      const item = items.find(node => targetLabel.test(normalizeRowName(node.firstElementChild?.firstElementChild?.textContent || node.textContent)) ||
        (targetMode === 'codex' ? /^\s*Codex\b/i.test(node.textContent || '') : /^\s*ChatGPT\b/i.test(node.textContent || '')));
      if (item) {
        item.click();
        return true;
      }
    }
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return false;
  } finally {
    if (root.getAttribute(marker) === String(serial)) root.removeAttribute(marker);
  }
}

async function chooseConversation(selected) {
  const serial = ++selectionSerial;
  locatingSelection = serial;
  try {
    const found = await locateConversation(selected, serial);
    if (serial !== selectionSerial) return;
    showRightList(false);
    if (!found) {
      if (workspace?.enabled) announce('暂未加载该会话，可从侧栏重新选择');
      else send('not-found', parentId);
    }
  } finally {
    if (locatingSelection === serial) locatingSelection = null;
  }
}

async function locateConversation(selected, serial) {
  const desiredMode = selected.key?.startsWith('chatgpt:') ? 'work' : (selected.mode || '');
  let switchedMode = false;
  let scrollArea;
  // A cold client can show the shell before any history rows are available.
  // Count search attempts only after the sidebar has rendered real conversations.
  let searches = 0;
  const deadline = Date.now() + 36000;
  for (let i = 0; i < 240 && searches < 56 && serial === selectionSerial && Date.now() < deadline; i++) {
    const sidebar = document.getElementById('app-shell-sidebar');
    if (!sidebar || !document.documentElement.hasAttribute('data-local-pick-chat')) {
      if (i % 7 === 0) showRightList(true);
    } else {
      const currentMode = sidebar.querySelector('[data-sidebar-mode]')?.getAttribute('data-sidebar-mode') ||
        document.documentElement.dataset.cpnSidebarMode ||
        document.documentElement.dataset.cpnProductMode || '';
      if (desiredMode && currentMode !== desiredMode) {
        if (currentMode && !switchedMode) {
          switchedMode = await switchChildProductMode(sidebar, desiredMode, serial);
          if (serial !== selectionSerial) return false;
          if (switchedMode) {
            scrollArea = null;
            searches = 0;
          }
        }
        await wait(150);
        continue;
      }
      if (sidebar.querySelector(rowKeySelector) || sidebar.querySelector('[role="listitem"]')) searches++;
      let match;
      if (selected.key) {
        const key = CSS.escape(selected.key);
        const keys = desiredMode === 'codex' ? [codexRowKey] : desiredMode === 'work' ? chatRowKeys : [...chatRowKeys, codexRowKey];
        const keyed = [...sidebar.querySelectorAll(keys.map(attr => `[${attr}="${key}"]`).join(', '))];
        const row = keyed.find(node => !selected.hostId ||
          node.getAttribute('data-app-action-sidebar-thread-host-id') === selected.hostId);
        match = row?.matches(rowSelector) ? row : row?.querySelector(rowSelector);
      } else {
        const targetName = normalizeRowName(selected.name);
        const rows = [...sidebar.querySelectorAll(legacyRowSelector)];
        const same = rows.filter(row => reference(row).name === targetName);
        if (targetName && same.length === 1) match = same[0];
      }
      if (match) {
        match.click();
        return true;
      }
      if (searches > 5) {
        if (!scrollArea || !sidebar.contains(scrollArea)) {
          scrollArea = [sidebar, ...sidebar.querySelectorAll('div,nav')].find(node =>
            node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 20 &&
            ['auto', 'scroll'].includes(getComputedStyle(node).overflowY));
        }
        if (scrollArea && i % 2 === 0) {
          const end = scrollArea.scrollHeight - scrollArea.clientHeight;
          scrollArea.scrollTop = scrollArea.scrollTop >= end - 1 ? 0 :
            Math.min(end, scrollArea.scrollTop + scrollArea.clientHeight * .82);
        }
      }
    }
    await wait(150);
  }
  return false;
}

channel.onmessage = event => {
  const { from, to, type, selection } = event.data || {};
  if (!from || from === viewId || to !== viewId) return;
  if (type === 'focus-state' && parentId && from === parentId) {
    syncActivePaneAttr(event.data.active ? 'child' : 'host');
  } else if ((type === 'pick-on' || type === 'pick-off') && parentId && from === parentId) {
    chooseButton(type === 'pick-on');
  } else if ((type === 'folded' || type === 'revealed') && parentId && from === parentId) {
    const folded = type === 'folded';
    if (folded) syncActivePaneAttr('host');
    document.documentElement.toggleAttribute('data-local-pane-folded', folded);
    if (folded) {
      window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
      clearMove();
      ++selectionSerial;
      guide.hidden = true;
      chooseButton(false);
      showRightList(false);
    } else onChange();
  } else if (type === 'preview-layout' && parentId && from === parentId) {
    const prevInset = companionLayout?.workspace?.top ?? 0;
    companionLayout = event.data.layout;
    if (moving && latestPoint) paintPreview(latestPoint);
    else if ((companionLayout?.workspace?.top ?? 0) !== prevInset) onChange();
  } else if (type === 'local-resize' && parentId && from === parentId) {
    paintPreview(event.data.point);
  } else if (type === 'local-resize-end' && parentId && from === parentId) {
    clearMove();
  } else if (type === 'choose' && parentId && from === parentId && selection &&
      !document.documentElement.hasAttribute('data-local-pane-folded')) {
    chooseConversation(selection);
  } else if (from === childId) {
    if (type === 'start-pick') setPicking(true);
    if (type === 'stop-pick') setPicking(false);
    if (type === 'focus') updateFocus(true);
    if (type === 'move-pane') movePane(event.data.edge, true);
    if (type === 'not-found') announce('第二栏暂未加载该会话，可在“选择对话”中打开');
  }
};
function isSidebarInput(target) {
  const sidebar = '#app-shell-sidebar, aside.app-shell-left-panel, [data-testid="app-shell-floating-left-panel"]';
  if (target.closest?.(sidebar)) return true;
  // Native sidebar menus are mounted in a portal outside the sidebar.
  const menuId = target.closest?.('[role="menu"]')?.id;
  return !!menuId && !!document.querySelector(`:is(${sidebar}) [aria-controls="${CSS.escape(menuId)}"]`);
}

window.addEventListener('cpn-sidebar-new-chat', event => {
  if (workspace?.newChat()) event.preventDefault();
});

document.addEventListener('pointerdown', event => {
  if (workspace?.enabled) {
    // Focusing first clears the picker before its click can toggle it off.
    const historyControl = event.target.closest?.('[data-app-shell-sidebar-history]') &&
      document.documentElement.hasAttribute('data-cpn-native-history');
    const resizeControl = event.target.closest?.('.cpn-workspace-divider, .cpn-window-grip');
    if (isSplit() && !historyControl && !resizeControl && !event.target.closest?.('[data-cpn-choose-conversation]') &&
        !isSidebarInput(event.target)) workspace.focus();
    return;
  }
  if (open && !isSidebarInput(event.target)) {
    updateFocus(false);
    if (choosing) setPicking(false);
  }
  if (!isRight()) return;
  send('focus', parentId);
  if (choosing && !event.target.closest?.('#secondary-pane-actions')) send('stop-pick', parentId);
  if (document.documentElement.hasAttribute('data-local-pick-chat') &&
      !event.target.closest?.('#secondary-pane-actions, #app-shell-sidebar') &&
             document.querySelector('main .thread-scroll-container')) {
    showRightList(false);
  }
}, true);
document.addEventListener('click', event => {
  if (workspace?.enabled && workspace.otherSelected && event.button === 0 &&
      !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    const picked = sidebarTarget(event.target);
    if (picked) {
      event.preventDefault();
      event.stopImmediatePropagation();
      workspace.choose(picked);
      return;
    }
  }
  if (open && childId && (choosing || slot.dataset.selected === '1') && event.button === 0 &&
      !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    const picked = sidebarTarget(event.target);
    if (picked) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (choosing) setPicking(false);
      selectedChat = picked;
      updateFocus(true);
      deliverSelection();
      return;
    }
  }
  if (isRight() && event.isTrusted && conversationTarget(event.target)) {
    const serial = ++selectionSerial;
    setTimeout(() => {
      if (serial === selectionSerial) showRightList(false);
    }, 120);
  }
}, true);
window.addEventListener('pagehide', () => channel.close());
requestWindow('view-ready', viewId);

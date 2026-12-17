// Layout-only coordination between two views of the same local app profile.
// Only view controls and a sidebar selection travel between the two local views.
const channel = new BroadcastChannel('chat-pane-navigator-layout');
const viewId = crypto.randomUUID();
let parentId = '';
let childId = '';
let childPair = '';
let opening = '';
let directlyOpenedChat = null;
let open = false;
let axis = 'columns';
let leading = false;
const ratios = { columns: .5, rows: .5 };
let root;
let timeout;
let controls;
let hadThread = false;
let tipTimer = 0;
let selectedChat = null;
let choosing = false;
let selectionSerial = 0;
let onChange = () => {};
let announce = () => {};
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
let drag;
let childHeader = 0;
let panePublishFrame = null;
let moving = false;
let previewEdge = null;
const dropLabel = document.createElement('div');
dropLabel.id = 'cpn-pane-drop';
dropLabel.className = 'local-chat-ui';
dropLabel.setAttribute('aria-hidden', 'true');
dropLabel.hidden = true;

// Never derive the next width from the previous rounded width. Native CSS
// zoom is invariant under reflow, unlike a fractional rect / integer offset.
export function boxZoom(box, rect) {
  const measured = rect.width / Math.max(1, box.offsetWidth);
  const zoom = Number(box.currentCSSZoom);
  if (zoom > 0 && Math.abs(zoom - measured) < .015) return zoom;
  return Math.round(measured * 100) / 100 || 1;
}

let previewFrame = 0;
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
  return !!parentId;
}

export function isSplit() {
  return open || isRight();
}

export function usePanes(callback, notify) {
  onChange = callback;
  announce = notify;
}

function notifyWindow() {
  window.dispatchEvent(new Event('secondary-chat-layout'));
}

function requestWindow(action, detail) {
  window.dispatchEvent(new CustomEvent('secondary-chat-' + action, { detail }));
}

function updateFocus(right) {
  const label = right ? '第二聊天区已选中' : '第二聊天区';
  if (open && slot.getAttribute('aria-label') !== label) {
    slot.setAttribute('aria-label', label);
    slot.dataset.selected = right ? '1' : '0';
    notifyWindow();
  }
}

function removeSpace() {
  cancelPanePublish();
  if (!root) return;
  root.removeAttribute('data-local-split-main');
  root.removeAttribute('data-local-pane-leading');
  root.style.removeProperty('--pane-space');
  dimensions?.header.style.removeProperty('--pane-space');
  dimensions?.body?.style.removeProperty('--pane-space');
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
  endDrag(false);
  if (choosing) setPicking(false);
  open = false;
  directlyOpenedChat = null;
  selectedChat = null;
  clearTimeout(timeout);
  // Keep the native child alive when folded, including its draft and reading position.
  if (childId) send('folded', childId);
  else delete slot.dataset.pair;
  slot.setAttribute('data-folded', '');
  slot.setAttribute('aria-label', '分屏已收起');
  slot.dataset.selected = '0';
  notifyWindow();
  separator.hidden = true;
  removeSpace();
  document.documentElement.removeAttribute('data-chat-paired');
  onChange();
}

export function orientation() {
  return open ? axis : null;
}

export function hasSecondaryChat() {
  return !!childId;
}

export function closeCurrentPane() {
  if (parentId || (open && childId)) requestWindow('release-request', 'current');
}

export function releaseSecondaryChat() {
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
    clearTimeout(timeout);
    slot.textContent = '';
    requestWindow('accept-pair', id);
    notifyWindow();
    onChange();
    // A newer selection can arrive while the first window is loading.
    if (selectedChat === directlyOpenedChat) selectedChat = null;
    directlyOpenedChat = null;
    deliverSelection();
  }
});
window.addEventListener('secondary-chat-pair-ended', event => {
  const { id, reason } = event.detail;
  if (childPair === id) {
    childPair = parentId = '';
    ++selectionSerial;
    clearMove();
    guide.hidden = true;
    chooseButton(false);
    if (controls) controls.hidden = true;
    for (const attr of ['data-local-chat-child', 'data-local-pane-folded', 'data-local-pick-chat']) {
      document.documentElement.removeAttribute(attr);
    }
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

function openDirectly(openConversation, id) {
  if (!openConversation) return false;
  // The desktop AppView RPC carries the initial route through to the new
  // window. Tag only the native open call issued by this conversation action.
  const port = MessagePort.prototype;
  const post = port.postMessage;
  let tagged = false;
  port.postMessage = function (message, ...args) {
    const call = Array.isArray(message) && message[0] === 'push' && message[1];
    const params = call?.[3]?.[0];
    const path = params?.[0]?.path;
    if (!tagged && call?.[0] === 'pipeline' && call[2]?.at(-1) === 'openInNewWindow' &&
        typeof path === 'string' && /^\/(?!\/)/.test(path)) {
      const route = new URL('app://-' + path);
      route.searchParams.set('chat-pane-request', id);
      const options = { ...params[0], path: route.pathname + route.search + route.hash };
      message = ['push', [...call.slice(0, 3), [[options]]]];
      tagged = true;
    }
    return post.call(this, message, ...args);
  };
  try {
    return openConversation() === true && tagged;
  } finally {
    port.postMessage = post;
  }
}

// Activate the desktop's own File > New Window command. Restrict the lookup
// to native menu items, never links or buttons inside the conversation.
async function openSecondWindow(id) {
  const current = () => open && opening === id;
  while (current()) {
    const trigger = document.getElementById('application-menu-trigger-file-menu');
    if (document.hasFocus() && trigger) {
      trigger.click();
      for (let i = 0; i < 20 && current(); i++) {
        await new Promise(resolve => setTimeout(resolve, 35));
        if (!current()) return;
        const items = [...document.querySelectorAll('#application-menu-content [role="menuitem"], #application-menu-content button')]
          .filter(item => !item.closest('main, #app-shell-sidebar, .local-chat-ui') &&
            item.getClientRects().length && !item.hasAttribute('data-disabled') &&
            item.getAttribute('aria-disabled') !== 'true');
        const action = items.find(item => item.matches(
          '#application-menu-item-new-window, [data-command-id="newWindow"], [data-command-id="new-window"]')) ??
          items.find(item => /^(新建窗口|新增視窗|新建視窗|New Window)(?:\s|Ctrl|⌘|$)/i.test(
            (item.getAttribute('aria-label') || item.innerText || '').trim()));
        if (action) {
          action.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape',
            bubbles: true, cancelable: true }));
          requestWindow('open-file', id);
          return;
        }
        if (i === 4 && trigger.getAttribute('aria-expanded') !== 'true') {
          trigger.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true,
          }));
        }
      }
      if (current()) {
        close();
        announce('找不到“文件”中的新建窗口，请重新打开分屏');
      }
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

export function setSplit(direction, chat = null, openConversation = null) {
  if (isRight()) {
    send('collapse', parentId);
    return false;
  }
  if (!direction) {
    close();
    return false;
  }
  endDrag(false);
  if (choosing) setPicking(false);
  if (axis !== direction) cancelPanePublish();
  axis = direction;
  if (chat) {
    leading = false;
    selectedChat = chat;
  }
  if (open) {
    onChange();
    deliverSelection();
    return false;
  }
  open = true;
  if (!slot.isConnected) document.body.append(slot, separator);
  slot.removeAttribute('data-folded');
  slot.setAttribute('aria-label', '第二聊天区');
  slot.textContent = childId ? '' : '正在打开第二个聊天区…';
  slot.hidden = separator.hidden = false;
  let openedDirectly = false;
  if (!childId) {
    const id = opening = crypto.randomUUID();
    slot.dataset.pair = id;
    if (!window.dispatchEvent(new CustomEvent('secondary-chat-open-request', { detail: id, cancelable: true }))) {
      close();
      announce('第二个聊天区未能打开，请重试');
      return false;
    }
    // The native context menu can open the chosen conversation directly.
    // This avoids loading a blank page and searching its sidebar on startup.
    openedDirectly = openDirectly(openConversation, id);
    directlyOpenedChat = openedDirectly ? chat : null;
    if (!openedDirectly) openSecondWindow(id);
    // The native File menu can only service a request while its owner has
    // focus. Switching applications briefly must not discard the selection.
    let foregroundTicks = 0;
    const checkOpening = () => {
      if (!open || opening !== id) return;
      if (document.hasFocus()) foregroundTicks++;
      if (foregroundTicks >= 20) {
        close();
        announce('第二个聊天区未能打开，请重试');
      } else {
        timeout = setTimeout(checkOpening, 1000);
      }
    };
    timeout = setTimeout(checkOpening, 1000);
  } else {
    send('revealed', childId);
    deliverSelection();
  }
  onChange();
  return openedDirectly;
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
  if (!open) return;
  let container = header?.parentElement;
  while (container && container.getBoundingClientRect().width < 1) container = container.parentElement;
  if (!container) return;
  if (root !== container) {
    endDrag(false);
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
  const side = Math.max(0, bar.left - (dimensions?.stacked ? 0 : oldOffset));
  const available = Math.max(grip, stacked ? height : total - side);
  const low = Math.min((available - grip) / 2,
    Math.max(stacked ? 230 : 390, available * .22 - grip / 2));
  const high = available - grip - low;
  const size = Math.round(clamp(available * ratios[axis] - grip / 2, low, high));
  // CSS zoom can differ between the shell and the fixed split controls.
  const scale = boxZoom(root, root.getBoundingClientRect());
  const reserve = Math.round((size + grip) / scale);
  const fingerprint = [axis, leading, total, side, top, height, size, reserve].join('/');
  const upper = stacked ? stage : null;
  const body = stacked ? upper?.closest('main') || root.querySelector('main') : null;
  if (dimensions?.fingerprint === fingerprint && dimensions.header === header &&
      dimensions.body === body && dimensions.stage === upper) {
    if (upper) fitUpper(upper, leading ? window.innerHeight : window.innerHeight - size - grip);
    return;
  }
  const resize = dimensions && dimensions.stacked === stacked &&
    (dimensions.total !== total || dimensions.side !== side || dimensions.top !== top || dimensions.height !== height);
  if (dimensions?.stage && dimensions.stage !== upper) releaseUpper(dimensions.stage);
  if (drag) endDrag(false);
  if (dimensions && dimensions.header !== header) dimensions.header.style.removeProperty('--pane-space');
  if (dimensions?.body && dimensions.body !== body) dimensions.body.style.removeProperty('--pane-space');
  dimensions = { fingerprint, size, low, high, available, side, top, height, header, body, stage: upper,
    leading, offset: reserve * scale,
    total, stacked, ratio: (size + grip / 2) / available };
  const paneTop = stacked && !leading ? window.innerHeight - size : top;
  const paneLeft = stacked || leading ? side : total - size;
  const paneWidth = stacked ? total - side : size;
  const paneHeight = stacked ? size : height;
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
    if (box) box.style.setProperty('--pane-space', reserve + 'px');
  }
  root.toggleAttribute('data-local-pane-leading', leading);
  if (upper) fitUpper(upper, leading ? window.innerHeight : paneTop - grip);
  separator.setAttribute('aria-label', stacked ? '调整两个聊天区高度' : '调整两个聊天区宽度');
  separator.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
  separator.setAttribute('aria-valuemin', String(Math.round(100 * (low + grip / 2) / available)));
  separator.setAttribute('aria-valuemax', String(Math.round(100 * (high + grip / 2) / available)));
  separator.setAttribute('aria-valuenow', String(Math.round(100 * (leading ? dimensions.ratio : 1 - dimensions.ratio))));
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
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
  guide.style.transform = stacked ? 'translate3d(0,' + (pos - 1) + 'px,0)' :
    'translate3d(' + (pos - 1) + 'px,0,0)';
  if (guide.hidden) guide.hidden = false;
}

function childPreview(coordinate, stacked) {
  if (!Number.isFinite(coordinate)) {
    guide.hidden = true;
    return;
  }
  const h = window.innerHeight - childHeader;
  const width = window.innerWidth;
  displayGuide(stacked, stacked ? childHeader + coordinate * h : coordinate * width,
    stacked ? 0 : childHeader, stacked ? width : h);
}

function renderDrag() {
  previewFrame = 0;
  if (!drag || !drag.moved) return;
  const { stacked, size, top, side, total, height } = dimensions;
  const delta = size - drag.next;
  const origin = stacked ? top : side;
  const end = stacked ? top + height : total;
  displayGuide(stacked, leading ? origin + drag.next + grip / 2 : end - drag.next - grip / 2,
    stacked ? side : top, stacked ? total - side : height);
  if (!childId) return;
  const inside = delta - grip / 2 >= -4;
  if (inside || drag.inChild) {
    channel.postMessage({ type: 'guide', from: viewId, to: childId, stacked,
      fraction: inside ? (leading ? 1 - (delta - grip / 2) / size : (delta - grip / 2) / size) : null });
    drag.inChild = inside;
  }
}

function track(event) {
  const delta = (dimensions.stacked ? event.clientY : event.clientX) - drag.origin;
  if (!drag.moved && Math.abs(delta) < 2) return;
  drag.moved = true;
  drag.next = Math.round(clamp(dimensions.size + (leading ? delta : -delta), dimensions.low, dimensions.high));
}

function endDrag(apply, event) {
  if (!drag || (event && drag.id !== event.pointerId)) return;
  if (apply && event) track(event);
  const last = drag;
  drag = null;
  cancelAnimationFrame(previewFrame);
  previewFrame = 0;
  guide.hidden = true;
  if (last.inChild && childId) send('guide', childId);
  separator.classList.remove('dragging');
  if (document.activeElement === separator) separator.blur();
  if (separator.hasPointerCapture(last.id)) separator.releasePointerCapture(last.id);
  if (apply && last.moved && last.next !== dimensions.size) {
    changeRatio((last.next + grip / 2) / dimensions.available);
    if (dimensions.header.isConnected) reproportion(dimensions.header, dimensions.stage);
  }
}

separator.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || drag || !dimensions || !open) return;
  event.preventDefault();
  separator.focus({ preventScroll: true });
  separator.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, origin: dimensions.stacked ? event.clientY : event.clientX,
    next: dimensions.size, moved: false, inChild: false };
  separator.classList.add('dragging');
});
separator.addEventListener('pointermove', event => {
  if (event.pointerId !== drag?.id) return;
  if (!(event.buttons & 1)) return endDrag(true, event);
  track(event);
  if (drag.moved && !previewFrame) previewFrame = requestAnimationFrame(renderDrag);
});
separator.addEventListener('pointerup', event => endDrag(true, event));
separator.addEventListener('pointercancel', event => endDrag(false, event));
separator.addEventListener('lostpointercapture', event => endDrag(false, event));
window.addEventListener('blur', () => endDrag(false));
// X11 can deliver Escape to the descendant beneath the pointer, even with
// the parent focused. Return only a cancellation signal, never a key event.
function cancelPreview() {
  if (moving) requestWindow('move-cancel');
  if (isRight() && !guide.hidden) {
    guide.hidden = true;
    send('cancel-drag', parentId);
  } else endDrag(false);
}
window.addEventListener('secondary-chat-cancel', cancelPreview);
window.addEventListener('resize', () => endDrag(false));
window.addEventListener('keydown', event => {
  if ((!drag && guide.hidden && !moving) || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  cancelPreview();
}, true);
separator.addEventListener('dblclick', () => changeRatio(.5));
separator.addEventListener('keydown', event => {
  if (!dimensions || drag) return;
  const arrows = axis === 'rows' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
  if (arrows.includes(event.key)) {
    changeRatio(dimensions.ratio + (event.key === arrows[0] ? .04 : -.04) * (leading ? -1 : 1));
    event.preventDefault();
  }
});

const edges = { left: '左侧', right: '右侧', top: '上方', bottom: '下方' };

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

function showDrop(edge) {
  if (edge && !dropLabel.isConnected) document.body.append(dropLabel);
  if (edge) {
    dropLabel.dataset.edge = edge;
    dropLabel.textContent = '移到' + edges[edge];
  }
  dropLabel.hidden = !edge;
}

function clearMove() {
  moving = false;
  previewEdge = null;
  showDrop(null);
  document.documentElement.removeAttribute('data-cpn-moving');
}

function movePane(edge, movingChild) {
  if (!open || !childId || !Object.hasOwn(edges, edge)) return;
  const childFirst = (edge === 'left' || edge === 'top') === movingChild;
  leading = childFirst;
  setSplit(edge === 'left' || edge === 'right' ? 'columns' : 'rows');
}

window.addEventListener('secondary-chat-move-state', event => {
  if (!event.detail) clearMove();
  else if (isSplit()) {
    moving = true;
    document.documentElement.setAttribute('data-cpn-moving', '');
  }
});

window.addEventListener('secondary-chat-move-point', event => {
  if (!moving || !open || !dimensions) return;
  const { x, y, released, child } = event.detail;
  const { side, top, total, height } = dimensions;
  const bottom = top + height;
  const edge = dropEdge(x * total, y * bottom, side, top, total, bottom);
  if (released) movePane(edge, child);
  else if (edge !== previewEdge) {
    previewEdge = edge;
    showDrop(edge);
    channel.postMessage({ type: 'move-preview', from: viewId, to: childId, edge });
  }
});

export function paneMoveButton(button) {
  button.classList.add('cpn-pane-move');
  button.setAttribute('aria-label', '拖动窗格到左、右、上或下，也可使用方向键');
  button.title = button.getAttribute('aria-label');
  button.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || event.pointerType !== 'mouse' ||
        moving || !(childId || parentId)) return;
    event.preventDefault();
    requestWindow('move-start');
  });
  button.addEventListener('keydown', event => {
    const edge = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }[event.key];
    if (!edge) return;
    event.preventDefault();
    if (parentId) channel.postMessage({ type: 'move-pane', from: viewId, to: parentId, edge });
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
  if (!choosing || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  if (isRight()) send('stop-pick', parentId);
  else setPicking(false);
}, true);

// The second view is clipped just above its conversation header. Its native
// tooltip engine still thinks the extra window titlebar is available above it.
function fitHeaderTips(header) {
  if (!header?.isConnected || !parentId) return;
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
    choose.addEventListener('click', () => {
      send(choosing ? 'stop-pick' : 'start-pick', parentId);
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
    const top = (bounds ? bounds.top + 5 : 47) + 'px';
    if (controls.style.top !== top) controls.style.top = top;
    if (!child && bounds) controls.style.right = Math.max(8, window.innerWidth - bounds.right + 96) + 'px';
  }
  if (child && hasThread && !hadThread) {
    showRightList(false);
  }
  hadThread = hasThread;

}

const rowSelector = '.sidebar-item[role="button"], button.sidebar-item, a.sidebar-item';
const rowKeySelector = '[data-sidebar-chatgpt-conversation-key]';

function reference(row) {
  const key = row.closest(rowKeySelector)?.getAttribute('data-sidebar-chatgpt-conversation-key') ||
    row.closest('[data-sidebar-archive-chatgpt-id]')?.getAttribute('data-sidebar-archive-chatgpt-id');
  const name = (row.getAttribute('aria-label') || row.textContent || '').trim();
  return { key, name };
}

export function sidebarTarget(target) {
  if (isRight() || !target.closest?.('#app-shell-sidebar')) return null;
  const row = target.closest(rowSelector);
  if (!row) return null;
  const result = reference(row);
  if (!result.key && !row.closest('[role="listitem"]')) return null;
  return result;
}

function deliverSelection() {
  if (!selectedChat || !childId) return;
  channel.postMessage({ type: 'choose', from: viewId, to: childId, selection: selectedChat });
  selectedChat = null;
}

async function chooseConversation(selected) {
  const serial = ++selectionSerial;
  let scrollArea;
  // A cold client can show the shell before any history rows are available.
  // Count search attempts only after the sidebar has rendered real conversations.
  let searches = 0;
  for (let i = 0; i < 240 && searches < 56 && serial === selectionSerial; i++) {
    const sidebar = document.getElementById('app-shell-sidebar');
    if (!sidebar || !document.documentElement.hasAttribute('data-local-pick-chat')) {
      if (i % 7 === 0) showRightList(true);
    } else {
      if (sidebar.querySelector(rowKeySelector) || sidebar.querySelector('[role="listitem"]')) searches++;
      let match;
      if (selected.key) {
        const key = CSS.escape(selected.key);
        const keyed = sidebar.querySelector(
          `[data-sidebar-chatgpt-conversation-key="${key}"], [data-sidebar-archive-chatgpt-id="${key}"]`);
        match = keyed?.matches(rowSelector) ? keyed : keyed?.querySelector(rowSelector);
      } else {
        const same = [...sidebar.querySelectorAll(rowSelector)].filter(row => reference(row).name === selected.name);
        if (same.length === 1) match = same[0];
      }
      if (match) {
        match.click();
        showRightList(false);
        return;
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
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  if (serial === selectionSerial) {
    showRightList(false);
    send('not-found', parentId);
  }
}

channel.onmessage = event => {
  const { from, to, type, selection } = event.data || {};
  if (!from || from === viewId || to !== viewId) return;
  if ((type === 'pick-on' || type === 'pick-off') && parentId && from === parentId) {
    chooseButton(type === 'pick-on');
  } else if ((type === 'folded' || type === 'revealed') && parentId && from === parentId) {
    const folded = type === 'folded';
    document.documentElement.toggleAttribute('data-local-pane-folded', folded);
    if (folded) {
      clearMove();
      ++selectionSerial;
      guide.hidden = true;
      chooseButton(false);
      showRightList(false);
    } else onChange();
  } else if (type === 'move-preview' && moving && parentId && from === parentId) {
    showDrop(Object.hasOwn(edges, event.data.edge) ? event.data.edge : null);
  } else if (type === 'guide' && parentId && from === parentId) {
    childPreview(event.data.fraction, !!event.data.stacked);
  } else if (type === 'choose' && parentId && from === parentId && selection &&
      !document.documentElement.hasAttribute('data-local-pane-folded')) {
    chooseConversation(selection);
  } else if (from === childId) {
    if (type === 'start-pick') setPicking(true);
    if (type === 'stop-pick') setPicking(false);
    if (type === 'cancel-drag') endDrag(false);
    if (type === 'focus') updateFocus(true);
    if (type === 'move-pane') movePane(event.data.edge, true);
    if (type === 'not-found') announce('第二栏暂未加载该会话，可在“选择对话”中打开');
  }
};
document.addEventListener('pointerdown', event => {
  if (open) {
    updateFocus(false);
    if (choosing && !event.target.closest?.('#app-shell-sidebar')) setPicking(false);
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
  if (open && choosing && event.button === 0 &&
      !event.target.closest?.('[aria-haspopup="menu"], .sidebar-item button')) {
    const picked = sidebarTarget(event.target);
    if (picked) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setPicking(false);
      selectedChat = picked;
      deliverSelection();
      return;
    }
  }
  if (isRight() && event.target.closest?.('#app-shell-sidebar .sidebar-item') &&
      !event.target.closest('[aria-haspopup="menu"]')) {
    ++selectionSerial;
    setTimeout(() => showRightList(false), 120);
  }
}, true);
window.addEventListener('pagehide', () => channel.close());
requestWindow('view-ready', viewId);

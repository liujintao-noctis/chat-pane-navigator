// Local chat display controls. Read only the rendered conversation and keep its index in memory.
import { boxZoom, closeCurrentPane, detachCurrentPane, hasSecondaryChat, hostTopInset, isRight, isSplit, orientation,
  paneFontSize, paneMoveButton, releaseSecondaryChat, reproportion, setPaneFontSize, setSplit, sidebarTarget,
  updateRightControls, usePanes, useWorkspace, usesWorkspace, workspaceFeatures } from './panes.js';
import { conversationReference, createWorkspace } from './workspace.js';
import { DirectoryList } from './directory-list.js';
import { directoryAppearance } from './directory-appearance.js';
import { isScrollbarPress, isScrollKey } from './scroll-intent.js';
import { createReading } from './conversation-reading.js';
import { enableQuotaLabel } from './quota-label.js';
import { installEditControl } from './edit-control.js';
const contentSelector = '[data-thread-user-message-navigation-content], [class*="transcriptContent-"]';
const promptSelector = '.bg-user-message, [data-message-author-role="user"]';
const headings = 'h1, h2, h3, h4, h5, h6';
const indexEntries = promptSelector + ', ' + headings;
const turnBlocks = '[data-virtualized-turn], [data-turn-key]';
const turnContent = '[data-virtualized-turn-content], [data-message-id]';
const turnGap = 145;
const menuSelector = '[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';
const preferences = { docked: true, wide: true, codexWide: true };
const reading = createReading({
  changed: value => {
    workspaceFeatures()?.layoutAction('reading', value);
    scheduleInspection();
  },
  notice: message => (directory ?? codexSplitBar)?.notice(message),
  indexedScrollTop: (container, attribute, key) => {
    if (directory?.scroller !== container || attribute === 'data-chatgpt-conversation-turn-id') return;
    const turn = directory.turns.find(turn => turn.id === key);
    if (turn) return container.scrollTop + (turn.top + rect(directory.content).top - rect(container).top) / boxZoom(container, rect(container));
  },
});
const wideFor = codex => reading.preferences.width ?
  reading.preferences.width === 'wide' : codex ? preferences.codexWide : preferences.wide;
const svgPaths = {
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.3M3 12h.3M3 18h.3',
  expand: 'M3 6v12M21 6v12M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
  split: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M12 4v16',
  stacked: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M3 12h18',
  single: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2',
  locate: 'M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  fold: 'm14 5-7 7 7 7', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15.5 15.5 21 21',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  down: 'm6 9 6 6 6-6', up: 'm6 15 6-6 6 6',
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function symbol(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({
    class: 'nav-symbol', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true,
  })) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', svgPaths[name]);
  svg.append(path);
  return svg;
}

function button(name, action, icon, caption, className = 'nav-action') {
  const node = element('button', className);
  node.type = 'button';
  node.title = name;
  node.setAttribute('aria-label', name);
  if (icon) node.append(symbol(icon));
  if (caption) node.append(element('span', 'nav-caption', caption));
  node.addEventListener('click', action);
  return node;
}

function pressed(node, state) {
  if (node.getAttribute('aria-pressed') !== String(state)) {
    node.setAttribute('aria-pressed', String(state));
  }
}

function pixels(node, name, value) {
  const css = Math.round(value) + 'px';
  if (node.style.getPropertyValue(name) !== css) node.style.setProperty(name, css);
}

const splitMenu = element('div', 'local-chat-ui');
splitMenu.id = 'secondary-split-menu';
splitMenu.setAttribute('role', 'menu');
splitMenu.setAttribute('aria-label', '分屏方向');
splitMenu.hidden = true;
let menuOwner;
let hoverOpen;
let hoverClose;
let hoverMenu = false;
let menuToolbar;

function closeMenu() {
  clearTimeout(hoverOpen);
  clearTimeout(hoverClose);
  splitMenu.hidden = true;
  menuOwner?.setAttribute('aria-expanded', 'false');
  menuOwner = undefined;
  menuToolbar = undefined;
  hoverMenu = false;
  hideQuotaTooltip?.();
}

function menuSection(label) {
  const section = element('div', 'cpn-menu-section');
  section.setAttribute('role', 'group');
  section.setAttribute('aria-label', label);
  const heading = element('div', 'cpn-menu-heading', label);
  heading.setAttribute('aria-hidden', 'true');
  section.append(heading);
  return section;
}

function addMenuAction(section, label, handler, { icon, checked } = {}) {
  const item = button(label, () => {
    const focus = item === document.activeElement ? menuOwner : null;
    closeMenu();
    focus?.focus({ preventScroll: true });
    handler();
  }, icon, label);
  item.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
  if (checked !== undefined) item.setAttribute('aria-checked', checked);
  section.append(item);
  return item;
}

function addGroupedTools(owner, layout, read) {
  const context = element('div', 'cpn-menu-context');
  if (owner.titleText) {
    const title = element('div', 'cpn-menu-title', owner.titleText);
    title.title = owner.titleText;
    context.append(title);
  }
  if (owner.conversationBadge) {
    const kind = element('div', 'cpn-menu-kind', owner.conversationBadge.textContent);
    kind.setAttribute('data-cpn-conversation-type', owner.conversationBadge.getAttribute('data-cpn-conversation-type'));
    context.append(kind);
  }
  const quota = owner.quotaLabel;
  if (quota?.isConnected) {
    const source = quota.getAttribute('data-cpn-quota-label');
    const thread = quota.getAttribute('data-cpn-quota-thread');
    if (quota.tagName === 'BUTTON' && thread) {
      const entry = button(quota.textContent, () => {}, null, quota.textContent);
      entry.setAttribute('role', 'menuitem');
      entry.setAttribute('aria-haspopup', 'dialog');
      entry.setAttribute('data-cpn-quota-label', source);
      entry.setAttribute('data-cpn-quota-thread', thread);
      context.append(entry);
    } else {
      const label = element('div', 'cpn-menu-kind', quota.textContent);
      label.setAttribute('data-cpn-quota-label', source);
      context.append(label);
    }
  }
  if (context.children.length) splitMenu.append(context);
  for (const [section, control, label, icon] of [
    [read, owner.openButton, '对话目录', 'list'],
    [read, owner.widthButton, '全宽显示', 'expand'],
    [layout, owner.chooser?.firstElementChild, '选择对话', null],
  ]) {
    if (!control || control.hidden || control.parentElement?.hidden) continue;
    const item = addMenuAction(section, label, () => control.click(), {
      icon, checked: control.getAttribute('aria-pressed') ?? undefined,
    });
    if (control.hasAttribute('data-cpn-choose-conversation')) item.setAttribute('data-cpn-choose-conversation', '');
  }
  if (!owner.moveButton.hidden) {
    const move = paneMoveButton(button('拖动窗格', () => {}, null, '拖动窗格'));
    move.setAttribute('role', 'menuitem');
    // Keep the drag handle mounted while it has pointer capture.
    move.addEventListener('pointerdown', () => { hoverMenu = false; });
    layout.append(move);
  }
}

function positionMenu() {
  if (splitMenu.hidden || !menuOwner) return;
  const anchor = rect(menuOwner);
  const area = menuToolbar?.menuArea ?? { left: 0, top: 0, right: window.innerWidth };
  const main = candidate('main');
  const mainBottom = main ? rect(main).bottom : window.innerHeight;
  const bottom = mainBottom > anchor.bottom ? Math.min(window.innerHeight, mainBottom) : window.innerHeight;
  const availableBelow = bottom - anchor.bottom - 12;
  const availableAbove = anchor.top - area.top - 12;
  const above = availableBelow < 210 && availableAbove > availableBelow;
  pixels(splitMenu, 'max-width', Math.max(1, area.right - area.left - 16));
  pixels(splitMenu, 'left', Math.max(area.left + 8, Math.min(anchor.right, area.right - 8) - splitMenu.offsetWidth));
  pixels(splitMenu, 'max-height', Math.max(0, above ? availableAbove : availableBelow));
  if (above) {
    splitMenu.style.removeProperty('top');
    pixels(splitMenu, 'bottom', window.innerHeight - anchor.top + 5);
  } else {
    splitMenu.style.removeProperty('bottom');
    pixels(splitMenu, 'top', anchor.bottom + 5);
  }
}

function showMenu(buttonNode, owner, grouped = false, hover = false) {
  if (menuOwner === buttonNode) {
    if (!hover && hoverMenu) {
      clearTimeout(hoverClose);
      hoverMenu = false;
      return;
    }
    closeMenu();
    return;
  }
  closeMenu();
  menuOwner = buttonNode;
  menuToolbar = owner;
  hoverMenu = hover;
  menuOwner.setAttribute('aria-expanded', 'true');
  splitMenu.setAttribute('aria-label', grouped ? '窗格工具' : '分屏方向');
  const current = orientation();
  const workspace = usesWorkspace();
  const choices = workspace
    ? [['columns', '向右拆分', 'split'], ['rows', '向下拆分', 'stacked']]
    : [['columns', '左右分屏', 'split'], ['rows', '上下分屏', 'stacked']];
  if (workspace ? hasSecondaryChat() && !isRight() : current) {
    choices.push([null, current ? '收起分屏' : '恢复分屏', 'single']);
  }
  splitMenu.replaceChildren();
  splitMenu.scrollTop = 0;
  const layout = menuSection('布局');
  const read = menuSection('阅读');
  const settings = menuSection('设置');
  for (const [direction, label, icon] of choices) {
    const item = addMenuAction(layout, label, () => setSplit(direction), { icon });
    item.setAttribute('role', direction && !workspace ? 'menuitemradio' : 'menuitem');
    if (direction && !workspace) item.setAttribute('aria-checked', String(direction === current));
  }
  if (grouped) addGroupedTools(owner, layout, read);
  if (hasSecondaryChat()) {
    if (workspace && current) {
      addMenuAction(layout, '移到独立窗口', detachCurrentPane, { icon: 'single' });
    }
  }
  if (workspace) {
    const features = workspaceFeatures();
    if (hasSecondaryChat()) {
      addMenuAction(layout, features.solo ? '恢复原分屏' : '专注当前窗格', () => features.layoutAction('solo'));
    }
    addMenuAction(layout, '撤销布局操作', () => features.layoutAction('undo'));
    if (features.library) {
      addMenuAction(layout, '工作区', () => features.openLibrary('workspaces'));
      if (features.restoring) addMenuAction(layout, '暂停恢复剩余会话', () => features.layoutAction('pause-restore'));
    }
    if (paneConversationType) {
      addMenuAction(read, reading.preferences.wrap ? '代码横向滚动' : '代码换行', () =>
        reading.apply({ ...reading.preferences, wrap: !reading.preferences.wrap }));
      addMenuAction(read, '展开当前内容', () => reading.expand());
      addMenuAction(read, '查找正文', () => reading.find(), { icon: 'search' });
      if (paneConversationType === 'codex') {
        addMenuAction(read, reading.preferences.reply ? '完整显示工具输出' : '回复优先', () =>
          reading.apply({ ...reading.preferences, reply: !reading.preferences.reply }));
      }
      if (features.library) {
        addMenuAction(read, '会话书签', () => features.openLibrary('bookmarks'));
        addMenuAction(read, '为当前阅读位置加书签', () => {
          const mark = reading.anchor();
          if (mark) features.bookmark(mark);
          else (directory ?? codexSplitBar)?.notice('当前没有已加载的阅读位置');
        });
      }
    }
    const sizes = element('div', 'cpn-pane-font-options');
    sizes.setAttribute('role', 'group');
    sizes.setAttribute('aria-label', '窗口字号');
    sizes.append(element('span', 'cpn-pane-font-label', `窗口字号 ${paneFontSize()}%`));
    const choices = element('div', 'cpn-pane-font-buttons');
    for (const size of [85, 100, 115, 130, 150]) {
      const label = `${size}%`;
      const item = button(`窗口字号 ${label}`, () => {
        closeMenu();
        setPaneFontSize(size);
      }, null, label, 'cpn-pane-font-choice');
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(paneFontSize() === size));
      choices.append(item);
    }
    sizes.append(choices);
    settings.append(sizes);
  }
  if (grouped && !owner.closeButton.hidden) addMenuAction(layout, '关闭此窗格', closeCurrentPane).classList.add('nav-leave');
  if (hasSecondaryChat()) addMenuAction(layout, '关闭另一栏并释放内存', releaseSecondaryChat).classList.add('nav-leave');
  addMenuAction(settings, '插件管理', () => window.dispatchEvent(new Event('cpn-manage')));
  for (const section of [layout, read, settings]) {
    if (section.children.length > 1) splitMenu.append(section);
  }
  if (!splitMenu.isConnected) document.body.append(splitMenu);
  splitMenu.hidden = false;
  positionMenu();
}

function splitToggle(owner) {
  const control = button('分屏', event => activateMenu(event, control, owner), 'split', '分屏');
  control.id = 'secondary-chat-split';
  control.setAttribute('aria-haspopup', 'menu');
  control.setAttribute('aria-controls', splitMenu.id);
  control.setAttribute('aria-expanded', 'false');
  control.append(symbol('down'));
  return control;
}

function activateMenu(event, control, owner, grouped = false) {
  showMenu(control, owner, grouped);
  if (event.detail === 0 && menuOwner === control) splitMenu.querySelector('button:not(:disabled)')?.focus();
}

function closeHoveredMenu(event) {
  clearTimeout(hoverOpen);
  if (!hoverMenu || menuOwner?.contains(event.relatedTarget) || splitMenu.contains(event.relatedTarget)) return;
  clearTimeout(hoverClose);
  hoverClose = setTimeout(closeMenu, 220);
}

function buildGroupedTools(owner) {
  const bar = element('div', 'local-chat-ui cpn-grouped-tools');
  bar.hidden = true;
  const trigger = button('窗格工具', event => activateMenu(event, trigger, owner, true), 'more');
  trigger.removeAttribute('title');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-controls', splitMenu.id);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('pointerenter', event => {
    clearTimeout(hoverClose);
    if (event.pointerType === 'touch' || menuOwner === trigger) return;
    hoverOpen = setTimeout(() => { if (trigger.isConnected && !bar.hidden) showMenu(trigger, owner, true, true); }, 180);
  });
  trigger.addEventListener('pointerleave', closeHoveredMenu);
  bar.append(trigger);
  owner.groupedTools = bar;
  document.body.append(bar);
}

splitMenu.addEventListener('pointerenter', () => clearTimeout(hoverClose));
splitMenu.addEventListener('pointerleave', closeHoveredMenu);
splitMenu.addEventListener('keydown', event => {
  if (event.defaultPrevented || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(splitMenu.querySelectorAll('button:not(:disabled)'));
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    index < 0 ? 0 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  event.preventDefault();
  items[next].focus();
});
document.addEventListener('pointerdown', event => {
  if (!splitMenu.hidden && !menuOwner?.contains(event.target) && !splitMenu.contains(event.target)) closeMenu();
}, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !splitMenu.hidden) {
    const returnFocus = splitMenu.contains(document.activeElement) ? menuOwner : null;
    closeMenu();
    returnFocus?.focus({ preventScroll: true });
    event.stopPropagation();
  }
}, true);
window.addEventListener('resize', closeMenu);

let contextRequest;
let sidebarContextMenu;
const windowCommand = /在新窗口中打开|在新視窗中開啟|Open in (?:a )?new window/i;
const closedMenu = '[hidden], [data-state="closed"]';

function inSidebarMenu(target) {
  if (!sidebarContextMenu?.isConnected || sidebarContextMenu.closest(closedMenu)) return false;
  const seen = new Set();
  let menu = target.closest?.('[role="menu"]');
  while (menu && !seen.has(menu)) {
    if (menu === sidebarContextMenu) return true;
    seen.add(menu);
    // Radix renders each submenu in its own portal and labels it with its trigger.
    const trigger = document.getElementById(menu.getAttribute('aria-labelledby') ?? '');
    menu = trigger?.closest('[role="menu"]');
  }
  return false;
}

function installSidebarCommands(menu, selection, signal) {
  if (signal.aborted || !menu?.isConnected || menu.closest(`.local-chat-ui, ${closedMenu}`)) return false;
  const target = Array.from(menu.querySelectorAll('[role="menuitem"]')).find(item =>
    windowCommand.test(item.getAttribute('aria-label')) || windowCommand.test(item.textContent));
  if (!target) return false;
  sidebarContextMenu = menu;
  menu.querySelectorAll('.secondary-chat-command').forEach(node => node.remove());
  const commands = [
    ['columns', '在右侧打开', 'split'],
    ['rows', '在下方打开', 'stacked'],
  ];
  for (const [direction, label, icon] of commands) {
    const action = button(label, event => {
      event.preventDefault();
      event.stopPropagation();
      menu.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
      }));
      setSplit(direction, selection);
    }, icon, label, 'secondary-chat-command');
    action.setAttribute('role', 'menuitem');
    action.tabIndex = -1;
    target.before(action);
  }
  const frame = requestAnimationFrame(() => {
    if (signal.aborted || !menu.isConnected || menu.closest(closedMenu)) return;
    const sidebar = document.getElementById('app-shell-sidebar');
    const limit = sidebar && isSplit() ? rect(sidebar).right - 5 : window.innerWidth - 8;
    menu.style.translate = '';
    const bounds = rect(menu);
    const scale = boxZoom(menu, bounds);
    const dx = Math.max(6 - bounds.left, Math.min(0, limit - bounds.right));
    const dy = Math.max(6 - bounds.top, Math.min(0, window.innerHeight - 8 - bounds.bottom));
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      menu.style.translate = (dx / scale) + 'px ' + (dy / scale) + 'px';
    }
  });
  const observer = new MutationObserver(() => {
    if (!menu.isConnected || menu.closest(closedMenu)) reset();
  });
  function reset() {
    cancelAnimationFrame(frame);
    observer.disconnect();
    signal.removeEventListener('abort', reset);
    menu.style.translate = '';
    if (sidebarContextMenu === menu) sidebarContextMenu = null;
  }
  const portal = menu.closest('[data-radix-popper-content-wrapper]') || menu;
  const attributes = { attributes: true, attributeFilter: ['data-state', 'hidden'] };
  observer.observe(portal, { ...attributes, childList: true, subtree: true });
  if (portal.parentElement) observer.observe(portal.parentElement, { ...attributes, childList: true });
  signal.addEventListener('abort', reset, { once: true });
  return true;
}

// Native context menus mount outside the transcript. Keep the observer off
// the message tree while a long response renders or streams.
document.addEventListener('contextmenu', event => {
  if (inSidebarMenu(event.target)) {
    if (!event.target.isContentEditable && !event.target.closest?.('input, textarea')) event.preventDefault();
    return;
  }
  contextRequest?.abort();
  const selection = sidebarTarget(event.target);
  if (!selection) return;
  const controller = contextRequest = new AbortController();
  const menuSelector = '[role="menu"]';
  const portalSelector = `[data-radix-popper-content-wrapper], ${menuSelector}`;
  const sidebar = document.getElementById('app-shell-sidebar');
  const shell = document.getElementById('root');
  const containers = [document.body, shell].filter(Boolean);
  const existing = new Set(sidebar ? [sidebar] : []);
  let attached = false;
  const finish = () => {
    observer.disconnect();
    clearTimeout(timeout);
    controller.signal.removeEventListener('abort', finish);
  };
  const attach = menu => {
    if (!attached && installSidebarCommands(menu, selection, controller.signal)) {
      attached = true;
      finish();
      return true;
    }
    return false;
  };
  const find = node => attach(node.closest(menuSelector)) ||
    Array.from(node.querySelectorAll(menuSelector)).some(attach);
  const options = { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-state', 'role', 'hidden'] };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (attach(record.target.closest?.(menuSelector))) return;
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || node.id === 'root' || node.closest('.local-chat-ui, main, header')) continue;
        if (record.target === shell && !node.matches(portalSelector)) continue;
        if (find(node)) return;
        if (containers.includes(record.target)) observer.observe(node, options);
      }
    }
  });
  const timeout = setTimeout(finish, 1000);
  controller.signal.addEventListener('abort', finish, { once: true });
  for (const container of containers) {
    observer.observe(container, { childList: true });
    for (const node of container.children) if (node.matches(portalSelector)) existing.add(node);
  }
  for (const node of existing) observer.observe(node, options);
  // Some releases reuse an existing menu instead of mounting a new portal.
  queueMicrotask(() => {
    if (!controller.signal.aborted) Array.from(existing).some(find);
  });
}, true);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const indexIdleAfterInputMs = 120;
const rect = node => node.getBoundingClientRect();
const textOf = node => (node.textContent || '').trim().replace(/\s+/g, ' ');
const hasArea = bounds => bounds.width > 0 && bounds.height > 0;
const isShown = node => node?.isConnected && !node.closest('[hidden],[data-app-shell-active-page="false"]') &&
  Array.prototype.some.call(node.getClientRects(), hasArea);

// A geometry read before the wide layout is installed would lay out a large
// answer at the default width and then immediately lay it out again.
function candidate(selector) {
  const matches = document.querySelectorAll(selector);
  if (matches.length === 1 && !matches[0].closest('[hidden],[data-app-shell-active-page="false"]')) {
    return matches[0];
  }
  return Array.from(matches).find(isShown);
}

let priorStage;
function isCodexMode() {
  const root = document.documentElement;
  const productMode = root.getAttribute('data-cpn-home-mode') ?? root.getAttribute('data-cpn-product-mode');
  if (productMode === 'codex' || productMode === 'work') return productMode === 'codex';
  if (document.querySelector('#app-shell-sidebar [data-sidebar-mode]')?.getAttribute('data-sidebar-mode') === 'codex') {
    return true;
  }
  const mode = document.querySelector('#app-shell-sidebar nav button[aria-label]');
  return /codex/i.test(mode?.getAttribute('aria-label') || '');
}

function isLocalThreadPane() {
  if (window.location.pathname.startsWith('/local/')) return true;
  const activeTopic = document.querySelector('[data-cpn-active-topic]');
  if (activeTopic?.getAttribute('data-cpn-active-topic')) return true;
  const badge = candidate('header.shell-header-controls')?.querySelector('[data-cpn-quota-label]')
    ?.getAttribute('data-cpn-quota-label');
  return badge === 'local' || badge === 'cpn-cli-quota';
}

function routeConversationType(activeView) {
  const kind = activeView?.getAttribute('data-cpn-route-kind');
  if (kind === 'chatgpt-thread') return 'chatgpt';
  if (kind === 'local-thread' || kind === 'client-local-thread' || kind === 'remote-thread') return 'codex';
  return null;
}

function updatePaneKind(codex) {
  const kind = codex ? 'codex' : 'chat';
  workspaceFeatures()?.reportMode(codex ? 'codex' : 'work');
  if (document.documentElement.getAttribute('data-cpn-pane-kind') !== kind) {
    document.documentElement.setAttribute('data-cpn-pane-kind', kind);
  }
}

function rightControlsEdge(nativeButtons, headerLeft, paneRight) {
  const usable = paneRight - headerLeft;
  const minRightLeft = headerLeft + Math.max(120, usable * 0.55);
  const iconButtons = nativeButtons.map(({ area }) => area)
    .filter(r => r.right <= paneRight + 2 && r.left >= headerLeft + 90 &&
      (r.width < 65 || r.right >= minRightLeft))
    .sort((a, b) => b.right - a.right);
  let right = paneRight - 6;
  for (const area of iconButtons) {
    if (area.right < right - 48) break;
    right = Math.min(right, area.left);
  }
  return right - 5;
}

function updateConversationBadge(owner) {
  if (!paneConversationType) {
    owner.conversationBadge?.remove();
    owner.conversationBadge = null;
    return;
  }
  const type = paneConversationType;
  if (owner.conversationBadge?.getAttribute('data-cpn-conversation-type') === type) return;
  const badge = owner.conversationBadge ?? element('span', 'cpn-conversation-badge');
  const label = type === 'codex' ? 'Codex' : 'ChatGPT';
  badge.setAttribute('data-cpn-conversation-type', type);
  badge.setAttribute('aria-label', `${label} 会话`);
  badge.textContent = label;
  if (!owner.conversationBadge) owner.tools.prepend(badge);
  owner.conversationBadge = badge;
}

function positionHeaderControls(owner, headerEl, headerRect, paneRight, hasThread) {
  updateConversationBadge(owner);
  const usable = paneRight - headerRect.left;
  const shellScale = boxZoom(headerEl, headerRect);
  const logicalWidth = usable / shellScale;
  owner.menuArea = { left: Math.max(0, headerRect.left), right: Math.min(window.innerWidth, paneRight),
    top: Math.max(0, headerRect.top) };
  const nativeButtons = Array.from(headerEl.querySelectorAll('button'), node => ({ node, area: rect(node) }))
    .filter(({ node, area }) => !node.hasAttribute('data-cpn-quota-label') && area.width > 0 && area.height > 0);
  const quotaLabel = headerEl.querySelector('[data-cpn-quota-label]');
  const chooser = isRight() ? document.getElementById('secondary-pane-actions') : null;
  const inset = isRight() ? hostTopInset() : 0;
  const titleCandidate = nativeButtons.find(({ node, area }) => area.left < headerRect.left + 110 &&
    area.width > 18 && (area.width > 68 || node === owner.titleArea || node.textContent?.trim()));
  owner.titleText = titleCandidate?.node.textContent.trim() || '';
  if (owner.titleText && (!titleCandidate.node.hasAttribute('title') || owner.titleTooltip === titleCandidate.node)) {
    if (titleCandidate.node.title !== owner.titleText) titleCandidate.node.title = owner.titleText;
    owner.titleTooltip = titleCandidate.node;
  }
  const headerKey = [
    Math.round(headerRect.left), Math.round(headerRect.top), Math.round(headerRect.width), Math.round(headerRect.height),
    Math.round(paneRight), hasThread ? 1 : 0, isRight() ? 1 : 0, isSplit() ? 1 : 0, hasSecondaryChat() ? 1 : 0,
    owner.widthButton?.hidden ? 1 : 0, paneConversationType,
    ...nativeButtons.map(({ area }) => `${Math.round(area.left)},${Math.round(area.right)}`),
    quotaLabel?.getAttribute('data-cpn-quota-label') || '',
    quotaLabel?.textContent || '', quotaLabel ? Math.round(rect(quotaLabel).width) : 0,
    chooser?.firstChild?.getAttribute?.('aria-pressed') || '', chooser?.firstChild?.textContent || '',
    chooser ? Math.round(rect(chooser).width) : 0,
    Math.round(inset), window.innerWidth,
  ].join('|');
  if (owner._lastHeaderKey === headerKey && owner._lastHeader === headerEl &&
      owner._lastTitleButton === titleCandidate?.node && owner._lastQuotaLabel === quotaLabel) {
    if (menuToolbar === owner) positionMenu();
    return { usable };
  }
  if (owner._lastHeader !== headerEl) owner._lastHeader?.removeAttribute('data-cpn-header-cramped');
  if (owner._lastTitleButton !== titleCandidate?.node) owner._lastTitleButton?.removeAttribute('data-cpn-pane-title');
  owner._lastHeaderKey = headerKey;
  owner._lastHeader = headerEl;
  owner._lastTitleButton = titleCandidate?.node;
  titleCandidate?.node.setAttribute('data-cpn-pane-title', '');
  owner._lastQuotaLabel = quotaLabel;
  const nativeRight = rightControlsEdge(nativeButtons.filter(({ node }) => node !== titleCandidate?.node), headerRect.left, paneRight);
  let right = nativeRight;
  const paneControls = !!orientation() && hasSecondaryChat();
  owner.moveButton.hidden = !paneControls && !usesWorkspace();
  owner.closeButton.hidden = !paneControls;
  const hasVisibleTools = Array.from(owner.tools.children).some(child =>
    !child.hidden && !(isRight() && child === owner.splitButton && !usesWorkspace()));
  owner.tools.hidden = !hasVisibleTools;
  updateRightControls(headerEl, hasThread || (!isRight() && hasVisibleTools), headerRect);
  const activeChooser = isRight() ? chooser ?? document.getElementById('secondary-pane-actions') : null;
  if (owner.chooser && owner.chooser !== activeChooser) {
    owner.chooser.removeAttribute('data-cpn-overflowed');
    owner.chooser.removeAttribute('inert');
  }
  owner.chooser = activeChooser;
  owner.quotaLabel = quotaLabel;
  if (activeChooser && !activeChooser.hidden) {
    activeChooser.toggleAttribute('data-compact', logicalWidth < 720);
    activeChooser.style.removeProperty('left');
    pixels(activeChooser, 'right', window.innerWidth - right);
    const chooserSize = rect(activeChooser);
    const centered = headerRect.top + (headerRect.height - chooserSize.height) / 2;
    pixels(activeChooser, 'top', Math.max(centered, inset > 0 ? inset + 6 : 0));
    right -= chooserSize.width + 5;
  }
  const tip = isSplit() ? '切换分屏方向或收起分屏' : '左右分屏或上下分屏';
  if (owner.splitButton.title !== tip) owner.splitButton.title = tip;
  pressed(owner.splitButton, isSplit());
  owner.tools.toggleAttribute('data-small', logicalWidth < (owner.tools.hasAttribute('data-small') ? 736 : 720));
  owner.tools.toggleAttribute('data-tiny', logicalWidth < 460);
  const inlineWidth = hasVisibleTools ? rect(owner.tools).width : 0;
  const buffer = owner.groupedTools.hidden ? 0 : 16;
  const quotaWidth = quotaLabel ? rect(quotaLabel).width / shellScale : 0;
  if (quotaWidth > 0) owner.quotaWidth = quotaWidth;
  const minCaption = quotaLabel ? Math.max(165, (owner.quotaWidth ?? 100) + 54) : 100;
  const grouped = hasVisibleTools && (logicalWidth < 420 + buffer ||
    (right - inlineWidth - headerRect.left) / shellScale < minCaption + buffer);
  const trigger = owner.groupedTools.firstElementChild;
  if (grouped ? menuOwner === owner.splitButton : menuOwner === trigger) closeMenu();
  // Keep the original toolbar measurable across the breakpoint.
  for (const control of [owner.tools, activeChooser].filter(Boolean)) {
    control.toggleAttribute('data-cpn-overflowed', grouped);
    control.toggleAttribute('inert', grouped);
  }
  owner.groupedTools.hidden = !grouped;
  const shownTools = grouped ? owner.groupedTools : owner.tools;
  const toolsSize = hasVisibleTools ? rect(shownTools) : { width: 0, height: 0 };
  const belowHeader = grouped && nativeRight - toolsSize.width < headerRect.left + 4;
  const toolsLeft = belowHeader ? Math.max(headerRect.left + 4, paneRight - toolsSize.width - 8) :
    Math.max(headerRect.left + 4, (grouped ? nativeRight : right) - toolsSize.width);
  if (hasVisibleTools) {
    pixels(shownTools, 'left', toolsLeft);
    pixels(shownTools, 'top', belowHeader ? headerRect.bottom + 4 : headerRect.top + (headerRect.height - toolsSize.height) / 2);
  }
  headerEl.toggleAttribute('data-cpn-header-cramped', grouped);
  if (menuOwner === trigger || menuOwner === owner.splitButton) positionMenu();
  const title = titleCandidate;
  let captionTarget = title?.node ?? null;
  if (captionTarget && quotaLabel) {
    let container = captionTarget.parentElement;
    while (container && container !== headerEl && !container.contains(quotaLabel)) {
      container = container.parentElement;
    }
    if (container && container !== headerEl) captionTarget = container;
  }
  if (owner.titleArea && captionTarget !== owner.titleArea) {
    owner.titleArea.removeAttribute('data-local-chat-caption');
    owner.titleArea.style.removeProperty('--local-chat-toolbar-space');
    owner.titleArea = null;
  }
  if (captionTarget) {
    const captionBounds = captionTarget === title.node ? title.area : rect(captionTarget);
    if (captionBounds.right > toolsLeft - 22 || captionTarget === owner.titleArea) {
      owner.titleArea = captionTarget;
      captionTarget.toggleAttribute('data-local-chat-caption', true);
      const titleRight = belowHeader ? nativeRight : toolsLeft;
      pixels(captionTarget, '--local-chat-toolbar-space', Math.max(0, (titleRight - captionBounds.left - 12) / shellScale));
    }
  }
  return { usable, toolsWidth: toolsSize.width, right };
}

function removeToolbar(owner) {
  if (menuOwner === owner.splitButton || owner.groupedTools.contains(menuOwner)) closeMenu();
  owner.chooser?.removeAttribute('data-cpn-overflowed');
  owner.chooser?.removeAttribute('inert');
  owner.groupedTools.remove();
  owner.tools.remove();
}

function inspectChat() {
  const scroller = candidate('main .thread-scroll-container');
  const content = scroller?.querySelector(contentSelector);
  if (!content) return null;
  const header = candidate('header.shell-header-controls');
  if (!header) return null;
  if (content !== directory?.content && !content.querySelector(promptSelector) &&
      !content.querySelector('[data-virtualized-turn]')) return null;
  const thread = content.closest('[data-conversation-id], [data-thread-id]');
  const activePage = scroller.closest('[data-app-shell-active-page="true"]');
  return {
    scroller, content, header, stage: scroller.parentElement, activePage,
    threadId: thread?.getAttribute('data-conversation-id') || thread?.getAttribute('data-thread-id') || '',
    route: window.location.pathname,
  };
}

function collectTurn(node, origin, id, bounds) {
  const items = [];
  for (const target of node.querySelectorAll(indexEntries)) {
    if (target.matches('.sr-only') || target.closest('pre, code, [hidden], [aria-hidden="true"], [role="dialog"]')) continue;
    const question = target.matches(promptSelector);
    if (question && target.matches('[data-message-author-role="user"]') && target.querySelector('.bg-user-message')) continue;
    if (!question && target.closest(promptSelector)) continue;
    const hit = rect(target);
    if (hit.width < 4 || hit.height < 3) continue;
    const label = textOf(target) || (question ? '图片或附件' : '');
    if (!label || (!question && /^[+−-]?\d+(?:\.\d+)?\s*(?:°|%|mm|m\/s|ms|px)$/.test(label))) continue;
    const level = question ? 0 : Number(target.tagName.slice(1));
    items.push({ id: id + '/' + items.length, targetRef: new WeakRef(target), label, level, offset: hit.top - origin });
  }
  return { id, top: bounds.top - origin, bottom: bounds.bottom - origin, items };
}

function liveTarget(item, content) {
  const node = item?.targetRef?.deref();
  return node && content.contains(node) && isShown(node) && !node.closest('[aria-hidden="true"]') &&
    node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false ? node : null;
}

function unloaded(turn, top, bottom) {
  const scale = (bottom - top) / Math.max(1, turn.bottom - turn.top);
  return {
    id: turn.id, top, bottom,
    items: turn.items.map(item => ({ ...item, targetRef: null, offset: top + (item.offset - turn.top) * scale })),
  };
}

function mergeTurns(previous, live, placeholders, moreAbove, heightChange) {
  if (!previous.length) return live;
  const result = new Map(live.map(turn => [turn.id, turn]));
  const cached = new Map(previous.map(turn => [turn.id, turn]));
  for (const { id, top, bottom } of placeholders) {
    if (cached.has(id) && !result.has(id)) result.set(id, unloaded(cached.get(id), top, bottom));
  }
  const current = [...result.values()].sort((a, b) => a.top - b.top);
  const positions = new Map(current.map((turn, i) => [turn.id, i]));
  const first = current[0];
  const hasPlaceholder = (top, bottom) => placeholders.some(slot => slot.top < bottom && slot.bottom > top);

  // Retain cached turns only in gaps between consecutive current anchors.
  // A new mounted turn between two anchors can replace the old sequence.
  let start = 0;
  for (let i = 0; i <= previous.length; i++) {
    const next = result.get(previous[i]?.id);
    if (!next && i !== previous.length) continue;
    const from = start;
    start = i + 1;
    if (i === from) continue;
    const preceding = previous[from - 1];
    const prior = result.get(preceding?.id);
    if (!prior && !next) {
      // A new sequence at the top can reuse the same transcript element.
      if (first?.top <= turnGap && previous[0].top <= turnGap) continue;
      for (const old of previous) {
        const shift = first && old.top >= first.top ? heightChange : 0;
        const top = old.top + shift;
        const bottom = old.bottom + shift;
        if (hasPlaceholder(top, bottom) || (bottom <= first?.top && (moreAbove || first.top > turnGap))) {
          result.set(old.id, unloaded(old, top, bottom));
        }
      }
      continue;
    }
    const left = prior ? positions.get(prior.id) : -1;
    const right = next ? positions.get(next.id) : current.length;
    if (right !== left + 1) continue;

    const oldStart = preceding ? preceding.bottom : previous[from].top;
    const oldEnd = next ? previous[i].top : previous[i - 1].bottom;
    const shift = next ? next.top - previous[i].top : prior.bottom - preceding.bottom;
    const newStart = prior ? prior.bottom : Math.max(0, oldStart + shift);
    let newEnd = next?.top;
    if (next) {
      const gapStart = prior?.bottom ?? 0;
      if (newEnd - gapStart <= turnGap && (prior || !moreAbove) && !hasPlaceholder(gapStart, newEnd)) continue;
    } else {
      // The container can be taller than the last turn because of viewport padding.
      const tail = placeholders.reduce((end, slot) => Math.max(end, slot.bottom), newStart);
      newEnd = Math.min(tail, oldEnd + shift);
    }
    if (newEnd <= newStart) continue;
    const scale = (newEnd - newStart) / Math.max(1, oldEnd - oldStart);
    for (let j = from; j < i; j++) {
      const old = previous[j];
      const top = newStart + (old.top - oldStart) * scale;
      const bottom = newStart + (old.bottom - oldStart) * scale;
      result.set(old.id, unloaded(old, top, bottom));
    }
  }
  return [...result.values()].sort((a, b) => a.top - b.top);
}

class Directory {
  constructor(chat) {
    Object.assign(this, chat);
    this.indexCache = new WeakMap();
    this.entryOffsets = [];
    this.promptOffsets = [];
    this.lastScroll = 0;
    this.indexQuietUntil = 0;
    this.followTimer = 0;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.entries = [];
    this.questionCount = 0;
    this.turns = [];
    this.placeholders = [];
    this.folded = new Set();
    this.height = 0;
    this.width = 0;
    this.anchorId = null;
    this.activeId = null;
    this.view = 'all';
    this.job = 0;
    this.popup = false;
    this.mobile = false;
    this.watching = false;
    this.filling = false;
    this.moreAbove = false;
    this.clicked = null;
    this.buildTools();
    this.stage.setAttribute('data-local-chat-stage', '');
    this.stage.toggleAttribute('data-chat-wide', wideFor(false));
    if (priorStage && !isSplit() && preferences.docked && priorStage.windowWidth === window.innerWidth) {
      this.stage.style.setProperty('--chat-gutter', priorStage.gutter);
    }
    // The rail only observes the transcript when visible. Ignore scroll-driven
    // mutations when the rail is closed and keep the layout observer separate.
    this.resize = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === this.stage) {
          schedule();
          if (this.watching) this.scheduleIndex();
        } else if (entry.target === this.content) this.scheduleIndex();
      }
    });
    this.resize.observe(this.stage);
    this.transcript = new MutationObserver(records => {
      let dirty = false;
      for (const record of records) {
        const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (!target || target.closest('svg, pre, canvas, math')) continue;
        const labelsChanged = target.closest(indexEntries);
        if (!labelsChanged && target.closest('code')) continue;
        const structureChanged = record.type === 'childList' &&
          [record.addedNodes, record.removedNodes].some(nodes => Array.from(nodes).some(node => {
            if (node.nodeType !== 1) return false;
            const selector = `${indexEntries}, ${turnBlocks}, ${turnContent}, [role="status"]`;
            return node.matches(selector) || node.querySelector(selector);
          }));
        if (record.type !== 'attributes' && !labelsChanged && !structureChanged) continue;
        const turn = target.closest('[data-virtualized-turn]') || target.closest('[data-turn-key]');
        this.indexCache.delete(turn || this.content);
        dirty = true;
      }
      // ResizeObserver handles normal paragraph wrapping and image sizing.
      if (dirty) this.scheduleIndex();
    });
    this.scroller.addEventListener('scroll', event => {
      if (event.target !== this.scroller || !this.watching || this.filling) return;
      const now = performance.now();
      this.lastScroll = now;
      if (now < this.indexQuietUntil) this.indexQuietUntil = now + indexIdleAfterInputMs;
      if (!this.entryOffsets.length) return;
      // Sample before the transcript's scroll handlers schedule rendering.
      // Reading from the timer can flush pending layout for the new turn.
      this.followScrollTop = this.scroller.scrollTop;
      if (!this.followTimer) {
        this.followTimer = setTimeout(() => {
          this.followTimer = 0;
          if (this.watching && !this.filling) this.follow(this.followScrollTop);
        }, 45);
      }
    }, { capture: true, passive: true, signal: this.signal });

    // A real scroll gesture takes precedence over a pending jump or fill.
    // Leave the wheel and touch events on the browser's native scroll path.
    const reserveInputTime = () => {
      this.indexQuietUntil = performance.now() + indexIdleAfterInputMs;
    };
    const manual = () => {
      reserveInputTime();
      this.cancelAutoScroll();
    };
    for (const type of ['wheel', 'touchmove']) {
      this.scroller.addEventListener(type, manual, { passive: true, signal: this.signal });
    }
    this.scroller.addEventListener('pointerdown', event => {
      if (isScrollbarPress(event, this.scroller)) manual();
    }, { passive: true, signal: this.signal });
    document.addEventListener('contextmenu', reserveInputTime, { capture: true, signal: this.signal });
    document.addEventListener('keydown', event => {
      if ((event.target === document.body || this.scroller.contains(event.target)) && isScrollKey(event)) manual();
    }, { signal: this.signal });

    document.addEventListener('pointerdown', event => {
      if (this.floating && this.popup && !this.panel?.contains(event.target) &&
          !this.tools.contains(event.target) && !this.groupedTools.contains(event.target) &&
          !(this.groupedTools.contains(menuOwner) && splitMenu.contains(event.target))) this.show(false);
    }, { capture: true, signal: this.signal });
    this.position();
  }

  stopIndex() {
    clearTimeout(this.indexTimer);
    if (this.idleIndex) cancelIdleCallback(this.idleIndex);
    this.indexTimer = this.idleIndex = 0;
    this.dirtySince = 0;
  }

  cancelAutoScroll() {
    if (!this.navigating && !this.filling) return;
    this.job++;
    this.navigating = false;
    this.filling = false;
    this.clicked = null;
    this.updateStatus();
  }

  watchIndex(show) {
    if (this.watching === show) return;
    this.watching = show;
    if (show) {
      this.resize.observe(this.content);
      this.transcript.observe(this.content, {
        subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['data-turn-key', 'data-message-id', 'data-virtualized-turn',
          'data-virtualized-turn-content', 'aria-hidden', 'hidden'],
      });
      this.scheduleIndex(0);
    } else {
      this.cancelAutoScroll();
      this.resize.unobserve(this.content);
      this.transcript.disconnect();
      this.stopIndex();
      clearTimeout(this.followTimer);
      this.followTimer = 0;
      this.indexCache = new WeakMap();
      this.keyboardSelection = false;
      // Release all references to messages that might later be virtualized.
      for (const e of this.entries) e.targetRef = null;
      this.entryOffsets = this.promptOffsets = [];
      if (this.list.firstChild) {
        this.directoryList.clear();
        this.ids = [];
        this.positions?.clear();
        this.activeId = null;
      }
    }
  }

  destroy(next) {
    this.job++;
    this.controller.abort();
    this.resize.disconnect();
    this.transcript.disconnect();
    this.watching = false;
    this.stopIndex();
    clearTimeout(this.followTimer);
    cancelAnimationFrame(this.revealFrame);
    clearTimeout(this.toastTimer);
    removeToolbar(this);
    this.panel?.remove();
    this.toast.remove();
    if (this.stage !== next?.stage) {
      this.stage.removeAttribute('data-local-chat-stage');
      this.stage.removeAttribute('data-chat-wide');
      this.stage.style.removeProperty('--chat-gutter');
    }
    this.header?.removeAttribute('data-cpn-header-cramped');
    this.titleArea?.style.removeProperty('--local-chat-toolbar-space');
    this.titleArea?.removeAttribute('data-local-chat-caption');
    this._lastTitleButton?.removeAttribute('data-cpn-pane-title');
  }

  buildTools() {
    this.tools = element('div', 'local-chat-ui');
    this.tools.id = 'secondary-chat-tools';
    this.tools.setAttribute('role', 'toolbar');
    this.tools.setAttribute('aria-label', 'Chat Pane Navigator 聊天布局');
    this.openButton = button('显示或收起目录', () => this.show(!this.panel || this.panel.hidden), 'list', '目录');
    this.widthButton = button('切换全宽与标准宽度', () => this.toggleWidth(), 'expand', '全宽');
    this.splitButton = splitToggle(this);
    this.moveButton = paneMoveButton(button('移动窗格', () => {}, null, '⠿'));
    this.closeButton = button('关闭此窗格', closeCurrentPane, null, '×');
    this.closeButton.classList.add('cpn-pane-close');
    this.moveButton.hidden = this.closeButton.hidden = true;
    this.tools.append(this.openButton, this.widthButton, this.splitButton, this.moveButton, this.closeButton);
    this.toast = element('div', 'local-chat-ui');
    this.toast.id = 'secondary-chat-toast';
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;
    document.body.append(this.tools, this.toast);
    buildGroupedTools(this);
  }

  buildPanel() {
    this.panel = element('aside', 'local-chat-ui');
    this.panel.id = 'secondary-chat-directory';
    this.panel.setAttribute('aria-label', '对话目录');
    this.panel.dataset.view = this.view;
    const head = element('div', 'nav-head');
    this.all = button('提问和标题', () => this.setView('all'), null, '全部', 'nav-tab');
    this.only = button('只看提问', () => this.setView('questions'), null, '提问', 'nav-tab');
    const views = element('div', 'nav-views');
    views.append(this.all, this.only);
    this.search = element('input');
    this.search.type = 'search';
    this.search.placeholder = '搜索提问或标题';
    this.search.setAttribute('aria-label', this.search.placeholder);
    this.search.autocomplete = 'off';
    this.search.spellcheck = false;
    this.search.addEventListener('input', () => {
      this.keyboardSelection = false;
      this.render();
    });
    this.search.addEventListener('blur', () => { this.keyboardSelection = false; });
    const field = element('div', 'nav-search');
    field.append(symbol('search'), this.search);
    this.list = element('div', 'nav-items');
    this.list.setAttribute('role', 'list');
    this.directoryList = new DirectoryList(this.list, (entry, row) => this.makeRow(entry, row), this.signal);
    const appearance = directoryAppearance(this.panel, this.signal, scale => this.directoryList.resizeText(scale));
    head.append(element('span', 'nav-title', '对话目录'), appearance.button,
      button('定位当前阅读位置', () => this.locate(), 'locate'),
      button('收起目录', () => this.show(false), 'fold'));
    this.status = element('span', 'nav-status');
    this.fillButton = button('加载尚未显示的轮次并回到原处', () => this.fill(), null, '补全目录', 'nav-fill');
    this.previous = button('跳到上一项', () => this.step(-1), 'up');
    this.next = button('跳到下一项', () => this.step(1), 'down');
    const bottom = element('div', 'nav-bottom');
    bottom.append(this.status, this.fillButton, this.previous, this.next);
    this.panel.append(head, appearance.controls, views, field, this.list, bottom);
    this.panel.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        if (!appearance.close()) {
          this.keyboardSelection = false;
          if (this.search.value) {
            this.search.value = '';
            this.render();
          } else this.show(false);
        }
      } else if (event.target === this.search && event.key === 'Enter') {
        this.navigate(this.activeId);
      } else if (event.target === this.search && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        this.step(event.key === 'ArrowDown' ? 1 : -1, true);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
    this.toast.before(this.panel);
    this.render();
  }

  position() {
    if (!this.stage.isConnected || this.signal.aborted) return;
    reproportion(this.header, this.stage);
    // Some release builds insert a display:contents portal around the scroll
    // layout. Read the real column and include only the margin reserved by us.
    const column = rect(this.stage);
    const header = rect(this.header);
    if (column.width < 1 || header.width < 1) return;
    // ChatGPT can independently zoom its app shell. The fixed controls use the
    // outer document's CSS pixels, the transcript uses the inner layout's scale.
    const shellScale = boxZoom(this.stage, column);
    const reserved = (parseFloat(getComputedStyle(this.stage).marginInlineStart) || 0) * shellScale;
    const stage = { left: column.left - reserved, top: column.top, width: column.width + reserved,
      bottom: column.bottom, height: column.height };
    // The native tab browser owns part of the header when open. Its controls
    // must never be counted as usable space in the conversation column.
    const paneRight = Math.min(column.right, header.right);
    positionHeaderControls(this, this.header, header, paneRight, true);
    this.mobile = isSplit() || stage.width < 815 || stage.height < 330;
    this.floating = stage.width < 675 || stage.height < 310;
    if (!this.mobile) this.popup = false;
    const shown = this.mobile ? this.popup : preferences.docked;
    if (shown && !this.panel) this.buildPanel();
    if (this.panel) {
      if (this.panel.hidden === shown) this.panel.hidden = !shown;
      this.panel.toggleAttribute('data-popup', this.floating);
    }
    this.watchIndex(shown);
    pressed(this.openButton, shown);
    this.stage.toggleAttribute('data-chat-wide', wideFor(false));
    pressed(this.widthButton, wideFor(false));
    const sidebarRoom = stage.left >= 232 ? stage.left - 18 : 304;
    const width = this.floating ? Math.max(170, Math.min(304, sidebarRoom, stage.width - 18)) :
      Math.round(Math.max(216, Math.min(300, stage.width * .186)));
    pixels(this.stage, '--chat-gutter', shown && !this.floating ? (width + 18) / shellScale : 0);
    if (shown && !this.mobile) priorStage = {
      windowWidth: window.innerWidth, gutter: this.stage.style.getPropertyValue('--chat-gutter'),
    };
    if (!shown) return;
    const left = this.floating && stage.left >= width + 16 ? stage.left - width - 9 : stage.left + 10;
    let top = stage.top + 9;
    for (const menu of document.querySelectorAll(menuSelector)) {
      if (!isShown(menu) || menu.closest('.local-chat-ui')) continue;
      const bounds = rect(menu);
      if (bounds.right <= left || bounds.left >= left + width || bounds.top > stage.top + 100) continue;
      top = Math.max(top, bounds.bottom + 9);
    }
    const footer = this.floating && left >= stage.left
      ? this.scroller.querySelector('[class*="footer-"]') : null;
    const paneBottom = Math.min(stage.bottom, window.innerHeight);
    let bottom = isShown(footer) ? Math.min(paneBottom, rect(footer).top) : paneBottom;
    const popupHeight = 220;
    if (this.floating && bottom - top - 15 < popupHeight) {
      bottom = paneBottom;
      // A short stacked pane can use the composer area or the full window.
      if (bottom - top - 15 < popupHeight) {
        bottom = window.innerHeight;
        top = Math.max(8, Math.min(top, bottom - popupHeight - 15));
      }
    }
    pixels(this.panel, 'left', Math.max(4, left));
    pixels(this.panel, 'width', width);
    pixels(this.panel, 'top', top);
    pixels(this.panel, 'height', Math.max(0, bottom - top - 15));
    if (this.lastTop !== top || this.lastWidth !== width) {
      this.lastTop = top;
      this.lastWidth = width;
      this.reveal();
    }
  }

  show(open) {
    if (this.mobile) this.popup = open;
    else preferences.docked = open;
    this.position();
    if (open) this.reveal();
  }

  toggleWidth() {
    reading.apply({ ...reading.preferences, width: wideFor(false) ? 'standard' : 'wide' });
    this.position();
    this.scheduleIndex();
  }

  notice(message) {
    this.toast.textContent = message;
    this.toast.hidden = false;
    const bounds = rect(this.groupedTools.hidden ? this.tools : this.groupedTools);
    pixels(this.toast, 'top', bounds.bottom + 10);
    pixels(this.toast, 'left', Math.max(10, bounds.right - rect(this.toast).width));
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast.hidden = true; }, 2200);
  }

  scheduleIndex(delay = 100) {
    if (!this.watching || this.signal.aborted || this.idleIndex || this.indexTimer) return;
    this.dirtySince ||= performance.now();
    this.indexTimer = setTimeout(() => {
      this.indexTimer = 0;
      const now = performance.now();
      if (now - this.dirtySince < 800 && this.entries.length && now - this.lastScroll < 105) {
        this.scheduleIndex(110);
        return;
      }
      this.idleIndex = requestIdleCallback(() => {
        this.idleIndex = 0;
        if (!this.watching || !this.content.isConnected || this.signal.aborted) return;
        // An idle callback can be queued before the user starts scrolling.
        // Check again before measuring the conversation, including on timeout.
        const remaining = Math.ceil(this.indexQuietUntil - performance.now());
        if (remaining > 0 && !this.navigating && !this.filling) this.scheduleIndex(remaining);
        else this.index();
      }, { timeout: this.entries.length ? 350 : 140 });
    }, delay);
  }

  index() {
    this.stopIndex();
    if (this.route !== window.location.pathname) {
      scheduleInspection();
      return;
    }
    const body = rect(this.content);
    if (!body.width) return;
    const blocks = [...this.content.querySelectorAll('[data-virtualized-turn]')];
    if (!blocks.length) blocks.push(...this.content.querySelectorAll('[data-turn-key]'));
    if (!blocks.length) blocks.push(this.content);
    const live = [];
    const placeholders = [];
    for (const [i, block] of blocks.entries()) {
      if (!isShown(block)) continue;
      const keyNode = block.matches('[data-turn-key]') ? block : block.querySelector('[data-turn-key]');
      const stableKey = keyNode?.getAttribute('data-turn-key') ||
        block.querySelector('[data-message-id]')?.getAttribute('data-message-id');
      const key = stableKey || 'item-' + i;
      const bounds = rect(block);
      const cached = this.indexCache.get(block);
      let turn;
      if (cached && cached.turn.id === key && cached.width === bounds.width && cached.height === bounds.height) {
        const top = bounds.top - body.top;
        const delta = top - cached.turn.top;
        turn = !delta ? cached.turn : { id: key, top, bottom: bounds.bottom - body.top,
          items: cached.turn.items.map(item => ({ ...item, offset: item.offset + delta })) };
      } else {
        turn = collectTurn(block, body.top, key, bounds);
      }
      this.indexCache.set(block, { width: bounds.width, height: bounds.height, turn });
      if (!turn.items.length && bounds.height > 0 && block.matches('[data-virtualized-turn]') &&
          !block.querySelector('[data-message-id], img, video, audio, svg, canvas, math, pre') && !textOf(block)) {
        placeholders.push({ id: stableKey, top: turn.top, bottom: turn.bottom });
      } else live.push(turn);
    }

    live.sort((a, b) => a.top - b.top);
    placeholders.sort((a, b) => a.top - b.top);
    this.moreAbove = [...this.content.querySelectorAll('[role="status"]')].some(status =>
      !status.closest(turnBlocks) && isShown(status) &&
      (rect(status).top - body.top < 85 || /更早的消息|earlier messages|older messages/i.test(status.textContent)));
    this.turns = mergeTurns(this.turns, live, placeholders, this.moreAbove, body.height - this.height);
    this.placeholders = placeholders;
    this.width = body.width;
    this.height = body.height;
    const items = this.turns.flatMap(t => t.items);
    const changed = items.length !== this.entries.length ||
      items.some((entry, i) => {
        const previous = this.entries[i];
        return entry.id !== previous.id || entry.label !== previous.label || entry.level !== previous.level;
      });
    let number = 0;
    const parents = [];
    for (const item of items) {
      if (!item.level) number++;
      item.number = number;
      while (parents.length && parents.at(-1).level >= item.level) parents.pop();
      item.parent = parents.at(-1)?.id;
      item.hasChildren = false;
      if (parents.length) parents.at(-1).hasChildren = true;
      parents.push(item);
    }
    this.entries = items;
    this.entryOffsets = items.filter(item => liveTarget(item, this.content)).sort((a, b) => a.offset - b.offset);
    this.promptOffsets = this.entryOffsets.filter(item => !item.level);
    const view = rect(this.scroller);
    const scrollTop = this.scroller.scrollTop;
    this.followScrollTop = scrollTop;
    this.scale = view.height / Math.max(1, this.scroller.offsetHeight);
    this.origin = view.top - body.top - scrollTop * this.scale;
    this.viewportHeight = view.height;
    this.byId = new Map(items.map(i => [i.id, i]));
    if (!this.byId.has(this.anchorId)) this.anchorId = null;
    for (const id of this.folded) if (!this.byId.has(id)) this.folded.delete(id);
    this.questionCount = number;
    this.gap = this.computeGap();
    if (changed || !this.list.firstChild) this.render();
    else this.updateStatus();
    if (!this.filling) this.follow(scrollTop);
  }

  nextGap() {
    return this.gap ?? null;
  }

  computeGap() {
    if (this.moreAbove || this.turns[0]?.top > turnGap) return 0;
    for (let i = 1; i < this.turns.length; i++) {
      const previous = this.turns[i - 1];
      if (this.turns[i].top - previous.bottom > turnGap) return previous.bottom + 110;
    }
    const end = this.turns.at(-1)?.bottom ?? 0;
    const pending = this.placeholders.find(slot => slot.bottom > end + 1);
    if (!pending) return null;
    const start = Math.max(end, pending.top);
    return start + Math.min(110, (pending.bottom - start) / 2);
  }

  setView(view) {
    this.view = view;
    this.panel.dataset.view = view;
    this.search.placeholder = view === 'all' ? '搜索提问或标题' : '搜索提问';
    this.search.setAttribute('aria-label', this.search.placeholder);
    this.search.value = '';
    this.keyboardSelection = false;
    this.render();
    this.follow();
  }

  render() {
    const query = this.search.value.trim().toLocaleLowerCase();
    const all = this.view === 'all';
    const rows = [];
    const hidden = new Set();
    pressed(this.all, all);
    pressed(this.only, !all);
    this.only.querySelector('.nav-caption').textContent = '提问 ' + (this.questionCount || 0);
    for (const entry of this.entries) {
      if (this.folded.has(entry.parent) || hidden.has(entry.parent)) hidden.add(entry.id);
      if (!all && entry.level) continue;
      if (query ? !entry.label.toLocaleLowerCase().includes(query) : all && hidden.has(entry.id)) continue;
      rows.push({ ...entry, disclosed: entry.hasChildren && all && !query });
    }
    this.list.querySelector('.nav-empty')?.remove();
    this.directoryList.setItems(rows);
    if (!rows.length) this.list.append(element('div', 'nav-empty', query ? '没有匹配项' : '暂无提问'));
    this.ids = rows.map(entry => entry.id);
    this.positions = this.directoryList.positions;
    const preserve = (query || this.keyboardSelection) && this.positions.has(this.activeId);
    if (!preserve) this.keyboardSelection = false;
    this.mark(preserve ? this.activeId : this.anchorId, false);
  }

  makeRow(entry, row = element('div', 'nav-row')) {
    const id = entry.id;
    let go = row.querySelector('.nav-go');
    if (!go) {
      row.setAttribute('role', 'listitem');
      go = button(entry.label, () => this.navigate(row.parentElement?.dataset.rowId), null, null, 'nav-go');
      go.append(element('span', 'nav-text'));
      row.append(go);
    }
    row.classList.toggle('nav-question', !entry.level);
    row.classList.toggle('nav-sub', entry.level > 1);
    row.style.setProperty('--depth', Math.min(3, Math.max(0, entry.level - 1)));
    let marker = go.previousElementSibling;
    const markerClass = entry.disclosed ? 'nav-disclosure' : entry.level ? 'nav-dot' : '';
    if (marker && (!markerClass || !marker.classList.contains(markerClass))) {
      const restoreFocus = marker === row.ownerDocument.activeElement;
      marker.remove();
      if (restoreFocus) go.focus({ preventScroll: true });
      marker = null;
    }
    if (entry.disclosed) {
      const folded = this.folded.has(id);
      const name = folded ? '展开下级' : '收起下级';
      if (!marker) {
        marker = button(name, () => {
          const rowId = row.parentElement?.dataset.rowId;
          if (!rowId) return;
          if (this.folded.has(rowId)) this.folded.delete(rowId);
          else this.folded.add(rowId);
          this.render();
        }, 'down', null, 'nav-disclosure');
        go.before(marker);
      }
      if (marker.title !== name) {
        marker.title = name;
        marker.setAttribute('aria-label', name);
      }
      marker.setAttribute('aria-expanded', String(!folded));
    } else if (markerClass && !marker) go.before(element('span', markerClass));
    if (go.title !== entry.label) {
      go.title = entry.label;
      go.setAttribute('aria-label', entry.label);
    }
    const label = go.querySelector('.nav-text');
    if (label.textContent !== entry.label) label.textContent = entry.label;
    let number = go.querySelector('.nav-number');
    if (entry.level) number?.remove();
    else {
      if (!number) {
        number = element('span', 'nav-number');
        go.prepend(number);
      }
      const text = '第 ' + entry.number + ' 问';
      if (number.textContent !== text) number.textContent = text;
    }
    return row;
  }

  mark(id, reveal = true) {
    while (id && !this.positions?.has(id)) id = this.byId?.get(id)?.parent;
    id ||= this.ids?.[0];
    const changed = this.activeId !== id;
    this.activeId = id;
    this.directoryList.setActive(id);
    if (reveal || changed) this.reveal();
    this.updateStatus();
  }

  reveal() {
    if (!this.panel || this.panel.hidden || this.revealFrame) return;
    this.revealFrame = requestAnimationFrame(() => {
      this.revealFrame = 0;
      this.directoryList.reveal(this.activeId);
    });
  }

  follow(scrollTop) {
    if (!this.watching || !this.entryOffsets.length) return;
    scrollTop ??= this.scroller.scrollTop;
    const top = scrollTop * this.scale + this.origin;
    const prompts = this.view === 'questions';
    const position = top + (prompts ? this.viewportHeight * .47 : Math.min(155, this.viewportHeight * .2));
    const visible = prompts ? this.promptOffsets : this.entryOffsets;
    // Offsets are sorted at index time. Do not walk the transcript on scroll.
    let lo = 0, hi = visible.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (visible[mid].offset <= position) lo = mid + 1;
      else hi = mid;
    }
    let current = visible[Math.max(0, lo - 1)];
    if (this.clicked && Math.abs(this.clicked.scroll - scrollTop) < 3) {
      current = this.byId.get(this.clicked.id) || current;
    } else this.clicked = null;
    if (!current || this.anchorId === current.id) return;
    this.anchorId = current.id;
    if (!this.search.value.trim() && !this.keyboardSelection) this.mark(current.id);
  }

  locate() {
    this.search.value = '';
    this.keyboardSelection = false;
    let item = this.byId?.get(this.anchorId);
    while (item?.parent) {
      this.folded.delete(item.parent);
      item = this.byId.get(item.parent);
    }
    this.render();
    this.reveal();
  }

  updateStatus() {
    const count = this.ids?.length || 0;
    const index = this.positions?.get(this.activeId) ?? -1;
    const searching = this.search.value.trim().length > 0;
    this.previous.disabled = this.filling || index <= 0;
    this.next.disabled = this.filling || index < 0 || index === count - 1;
    const gap = this.nextGap() != null;
    const collapsed = !this.filling && !gap;
    if (this.fillButton.hidden !== collapsed) this.fillButton.hidden = collapsed;
    const label = this.filling ? '停止' : '补全目录';
    if (this.fillButton.textContent !== label) this.fillButton.textContent = label;
    let text;
    if (this.filling) text = '已读取 ' + this.questionCount + ' 轮';
    else if (searching) text = '匹配 ' + (index + 1) + ' / ' + count;
    else if (gap) text = '已载入 ' + this.questionCount + ' 问';
    else if (this.view === 'questions') text = '提问 ' + (index + 1) + ' / ' + count;
    else text = this.questionCount + ' 问 · ' + (this.entries.length - this.questionCount) + ' 个标题';
    if (this.status.textContent !== text) this.status.textContent = text;
  }

  step(delta, preview = false) {
    const i = (this.positions?.get(this.activeId) ?? -1) + delta;
    if (i < 0 || i >= (this.ids?.length || 0)) return;
    if (preview) {
      this.keyboardSelection = true;
      this.mark(this.ids[i]);
    } else this.navigate(this.ids[i]);
  }

  moveTo(offset) {
    if (offset <= 0) {
      this.scroller.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    const dy = offset - (rect(this.scroller).top - rect(this.content).top);
    this.scrollDistance(dy);
  }

  scrollDistance(distance) {
    const scale = rect(this.scroller).height / Math.max(1, this.scroller.offsetHeight);
    this.scroller.scrollBy({ top: distance / scale, behavior: 'instant' });
  }

  async navigate(id, gap = 18) {
    if (!this.byId?.has(id) || this.filling) return;
    const job = ++this.job;
    const current = () => this.job === job && !this.signal.aborted && this.route === window.location.pathname;
    this.navigating = true;
    this.mark(id);
    // Keep the selected target until navigation finishes in a floating rail.
    const hideAfter = this.floating;
    // Paint the selection before a far seek can make Chromium lay out a new
    // reply. In a burst of requests, let only the latest selection seek.
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    for (let i = 0; i < 42 && current(); i++) {
      const entry = this.byId.get(id);
      if (!entry) break;
      const target = liveTarget(entry, this.content);
      if (target) {
        const distance = rect(target).top - rect(this.scroller).top - gap;
        if (Math.abs(distance) <= 2) break;
        const old = this.scroller.scrollTop;
        this.scrollDistance(distance);
        if (Math.abs(this.scroller.scrollTop - old) < 1) break;
      } else if (i % 4 === 0) this.moveTo(entry.offset - gap);
      await wait(i < 2 ? 90 : 180);
      if (!target && current() && !this.indexTimer && !this.idleIndex) {
        this.scheduleIndex(0);
      }
    }
    if (current()) {
      this.navigating = false;
      this.follow();
      if (liveTarget(this.byId.get(id), this.content)) {
        this.clicked = { id, scroll: this.scroller.scrollTop };
        this.anchorId = id;
        this.mark(id);
        if (hideAfter) this.show(false);
      } else this.notice('该段尚未加载，请补全目录后重试');
    }
  }

  async fill() {
    if (this.filling) {
      this.cancelAutoScroll();
      return;
    }
    if (this.nextGap() == null) return;
    this.cancelAutoScroll();
    const job = ++this.job;
    const anchor = this.byId.get(this.anchorId);
    const gap = anchor ? anchor.offset - rect(this.scroller).top + rect(this.content).top : 18;
    const position = rect(this.scroller).top - rect(this.content).top;
    this.filling = true;
    this.updateStatus();
    let lastKey = '', repeated = 0;
    for (let i = 0; i < 140 && job === this.job && !this.signal.aborted; i++) {
      const target = this.nextGap();
      if (target == null) break;
      const key = [Math.round(target), Math.round(this.height), this.turns.length].join(':');
      repeated = key === lastKey ? repeated + 1 : 0;
      if (repeated >= 5) break;
      lastKey = key;
      this.moveTo(target);
      let previous = '', equal = 0;
      for (let tick = 0; tick < 24 && job === this.job && !this.signal.aborted; tick++) {
        await wait(180);
        if (this.signal.aborted || job !== this.job) return;
        const current = [this.content.scrollHeight, this.entries.length, this.turns.length].join(':');
        equal = current === previous ? equal + 1 : 0;
        previous = current;
        if (tick >= 6 && equal >= 3 && (target > 0 || !this.moreAbove)) break;
      }
      if (!this.signal.aborted && job === this.job) this.index();
    }
    if (this.signal.aborted || job !== this.job) return;
    this.filling = false;
    this.updateStatus();
    if (anchor && this.byId.has(anchor.id)) {
      const recovery = this.navigate(anchor.id, gap);
      const recoveryJob = this.job;
      await recovery;
      if (this.signal.aborted || recoveryJob !== this.job) return;
    } else this.moveTo(position);
    this.notice(this.nextGap() == null ? '目录已补全' : '已返回阅读位置，可继续补全');
  }
}

class CodexSplitBar {
  constructor(header) {
    this.header = header;
    this.tools = element('div', 'local-chat-ui');
    this.tools.id = 'secondary-chat-tools';
    this.tools.setAttribute('data-codex-split', 'true');
    this.tools.setAttribute('role', 'toolbar');
    this.tools.setAttribute('aria-label', 'Codex 分屏');
    this.widthButton = button('切换全宽与标准宽度', () => {
      reading.apply({ ...reading.preferences, width: wideFor(true) ? 'standard' : 'wide' });
      this.position();
    }, 'expand', '全宽');
    this.widthButton.hidden = true;
    this.splitButton = splitToggle(this);
    this.moveButton = paneMoveButton(button('移动窗格', () => {}, null, '⠿'));
    this.closeButton = button('关闭此窗格', closeCurrentPane, null, '×');
    this.closeButton.classList.add('cpn-pane-close');
    this.moveButton.hidden = this.closeButton.hidden = true;
    this.tools.append(this.widthButton, this.splitButton, this.moveButton, this.closeButton);
    this.toast = element('div', 'local-chat-ui');
    this.toast.id = 'secondary-chat-toast';
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;
    this.toastTimer = 0;
    document.body.append(this.tools, this.toast);
    buildGroupedTools(this);
    this.resize = new ResizeObserver(schedule);
    this.resize.observe(header);
    this.position();
  }

  notice(message) {
    this.toast.textContent = message;
    this.toast.hidden = false;
    const bounds = rect(this.groupedTools.hidden ? this.tools : this.groupedTools);
    pixels(this.toast, 'top', bounds.bottom + 10);
    pixels(this.toast, 'left', Math.max(10, bounds.right - rect(this.toast).width));
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast.hidden = true; }, 3200);
  }

  setReadiness(label) {
    if (!label) {
      this.readiness?.remove();
      this.readiness = null;
      return;
    }
    if (!this.readiness) {
      this.readiness = element('span', 'cpn-pane-readiness');
      this.readiness.setAttribute('role', 'status');
      this.tools.prepend(this.readiness);
    }
    if (this.readiness.textContent !== label) {
      this.readiness.textContent = label;
      this.position();
    }
  }

  position() {
    if (!this.header.isConnected) return;
    reproportion(this.header);
    const header = rect(this.header);
    if (header.width < 1) return;
    const scroller = candidate('main .thread-scroll-container');
    const railScope = paneIsCodex ? scroller?.parentElement : null;
    if (railScope !== this.railScope) {
      this.railScope?.style.removeProperty('--cpn-native-rail-height');
      this.railScope?.removeAttribute('data-cpn-codex-wide');
      this.railScope = railScope;
    }
    this.widthButton.hidden = !railScope || !scroller.querySelector(contentSelector);
    pressed(this.widthButton, wideFor(true));
    railScope?.toggleAttribute('data-cpn-codex-wide', !this.widthButton.hidden && wideFor(true));
    if (railScope) {
      const scrollBounds = rect(scroller);
      pixels(railScope, '--cpn-native-rail-height', Math.max(24, scrollBounds.height * .78 / boxZoom(scroller, scrollBounds)));
    }
    const columnNode = scroller?.parentElement ?? candidate('main [data-app-shell-main-pane]');
    if (this.columnNode !== columnNode) {
      if (this.columnNode) this.resize.unobserve(this.columnNode);
      this.columnNode = columnNode;
      if (columnNode) this.resize.observe(columnNode);
    }
    const column = columnNode ? rect(columnNode) : header;
    const paneRight = column.width > 0 && column.right > header.left
      ? Math.min(column.right, header.right) : header.right;
    positionHeaderControls(this, this.header, header, paneRight, !!scroller);
  }

  destroy() {
    clearTimeout(this.toastTimer);
    this.resize.disconnect();
    removeToolbar(this);
    this.toast.remove();
    this.railScope?.style.removeProperty('--cpn-native-rail-height');
    this.railScope?.removeAttribute('data-cpn-codex-wide');
    this.header?.removeAttribute('data-cpn-header-cramped');
    this.titleArea?.style.removeProperty('--local-chat-toolbar-space');
    this.titleArea?.removeAttribute('data-local-chat-caption');
    this._lastTitleButton?.removeAttribute('data-cpn-pane-title');
  }
}

let directory;
let codexSplitBar;
let pending = 0;
let inspectAgain = true;

function sync() {
  pending = 0;
  if (document.documentElement.hasAttribute('data-local-pane-folded')) {
    directory?.watchIndex(false);
    return;
  }
  const activeView = inspectAgain ? document.querySelector('[data-cpn-route-kind]') : observedView;
  const routeType = inspectAgain ? routeConversationType(activeView) : paneConversationType;
  workspaceFeatures()?.reportReference(conversationReference(activeView));
  const localThread = inspectAgain && !routeType && isLocalThreadPane();
  const codex = inspectAgain ? (routeType ? routeType === 'codex' : localThread || isCodexMode()) : paneIsCodex;
  paneIsCodex = codex;
  updatePaneKind(codex);
  if (codex && codexSplitBar && !inspectAgain && codexSplitBar.header.isConnected) {
    codexSplitBar.position();
    return;
  }
  if (!codex && directory && !inspectAgain && directory.route === window.location.pathname &&
      directory.content.isConnected && directory.header.isConnected) {
    directory.position();
    return;
  }
  inspectAgain = false;
  const chat = codex ? null : inspectChat();
  // A retained thread may still be rendered behind a home page or tab.
  paneConversationType = routeType ?? (activeView ? null : localThread ? 'codex' : chat ? 'chatgpt' : null);
  if (directory && (!chat || directory.content !== chat.content || directory.stage !== chat.stage ||
      directory.activePage !== chat.activePage || directory.threadId !== chat.threadId ||
      directory.route !== chat.route)) {
    directory.destroy(chat);
    directory = null;
  }
  if (chat) {
    if (codexSplitBar) {
      codexSplitBar.destroy();
      codexSplitBar = null;
    }
    if (!directory) directory = new Directory(chat);
    else {
      directory.header = chat.header;
      directory.position();
    }
  } else {
    const header = candidate('header.shell-header-controls');
    if ((codex || usesWorkspace()) && header) {
      if (codexSplitBar && codexSplitBar.header !== header) {
        codexSplitBar.destroy();
        codexSplitBar = null;
      }
      if (!codexSplitBar) codexSplitBar = new CodexSplitBar(header);
      else codexSplitBar.position();
    } else {
      if (codexSplitBar) {
        codexSplitBar.destroy();
        codexSplitBar = null;
      }
      reproportion(header);
      updateRightControls(header, false);
    }
  }
  observeShell(chat, codexSplitBar?.header, activeView);
  reading.watch();
  const sidebar = document.querySelector('#app-shell-sidebar');
  const sidebarReady = sidebar?.querySelector('[data-sidebar-mode], [data-sidebar-cycle-item]');
  const readable = chat || (codex && activeView?.querySelector(contentSelector));
  document.documentElement.dataset.cpnStartupPhase = readable ? 'conversation' : sidebarReady ? 'sidebar' : 'window';
  if (codexSplitBar) {
    const nativeStatus = activeView?.querySelector('[role="alert"], [role="progressbar"]');
    const label = paneConversationType && !readable && !nativeStatus ?
      (sidebarReady ? '会话加载中' : '侧栏同步中') : '';
    codexSplitBar.setReadiness(label);
  }
}

function schedule() {
  if (!pending) pending = requestAnimationFrame(sync);
}

function scheduleInspection() {
  inspectAgain = true;
  schedule();
}

// Once a thread has mounted, monitor its layout ancestors, not all text,
// math spans and content widgets. The directory has its own thread observer.
let observedContent;
let observedHeader;
let observedStage;
let observedView;
let paneIsCodex = false;
let paneConversationType = null;
const changes = new MutationObserver(records => {
  for (const record of records) {
    const target = record.target;
    if (target.closest?.('.local-chat-ui')) continue;
    if (target.closest?.('[contenteditable]')) continue;
    if (directory?.content.contains(target) &&
        !['data-conversation-id', 'data-thread-id', 'data-cpn-route-kind', 'data-cpn-conversation-id'].includes(record.attributeName)) continue;
    if (!directory && routeConversationType(observedView) !== 'chatgpt' &&
        target.closest?.('.thread-scroll-container') &&
        !['data-conversation-id', 'data-thread-id', 'data-cpn-active-topic', 'data-cpn-route-kind', 'data-cpn-conversation-id']
          .includes(record.attributeName)) continue;
    if (directory && target === document.body &&
        [...record.addedNodes, ...record.removedNodes].every(node =>
          node.nodeType === 1 && node.id !== 'root')) {
      if (directory.watching) schedule();
      continue;
    }
    scheduleInspection();
    break;
  }
});

function observeShell(chat, codexHeader, activeView) {
  const activeHeader = chat?.header ?? codexHeader;
  if (chat?.content === observedContent && activeHeader === observedHeader &&
      chat?.stage === observedStage && activeView === observedView) return;
  observedContent = chat?.content;
  observedHeader = activeHeader;
  observedStage = chat?.stage;
  observedView = activeView;
  changes.disconnect();
  const options = { childList: true, attributes: true,
    attributeFilter: ['data-app-shell-active-page', 'data-conversation-id', 'data-thread-id',
      'data-cpn-active-topic', 'data-cpn-route-kind', 'data-cpn-conversation-id', 'data-cpn-quota-label',
      'data-sidebar-mode', 'hidden'] };
  if (!chat && !codexHeader) {
    changes.observe(document.body, { ...options, subtree: true });
    return;
  }
  const shell = new Set();
  for (const first of [chat?.content, activeHeader?.parentElement, activeView].filter(Boolean)) {
    for (let node = first; node; node = node.parentElement) {
      shell.add(node);
      if (node === document.body) break;
    }
  }
  for (const node of shell) changes.observe(node, options);
  if (!chat && routeConversationType(activeView) === 'chatgpt') {
    // A restored thread can mount its turns after the shell and route. Watch
    // the loading view until the directory can observe the transcript itself.
    changes.observe(activeView, { ...options, subtree: true });
  }
  const sidebar = document.getElementById('app-shell-sidebar');
  if (sidebar && !shell.has(sidebar)) {
    changes.observe(sidebar, { subtree: true, attributes: true, attributeFilter: ['data-sidebar-mode'] });
  }
  if (activeHeader) {
    changes.observe(activeHeader, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-state', 'aria-expanded', 'data-cpn-quota-label', 'hidden'] });
  }
}

changes.observe(document.body, { childList: true, subtree: true, attributes: true,
  attributeFilter: ['data-app-shell-active-page', 'data-cpn-active-topic', 'data-cpn-route-kind',
    'data-cpn-conversation-id', 'data-cpn-quota-label', 'data-sidebar-mode', 'hidden'] });
new MutationObserver(scheduleInspection).observe(document.documentElement, {
  attributes: true, attributeFilter: ['data-cpn-product-mode', 'data-cpn-home-mode'],
});
document.addEventListener('transitionend', event => {
  if (event.target.closest?.('.local-chat-ui') || directory?.content.contains(event.target)) return;
  if (/^(width|height|left|right|transform|margin|padding|flex|grid)/.test(event.propertyName)) schedule();
}, true);

usePanes(scheduleInspection, message => (directory ?? codexSplitBar)?.notice(message));
useWorkspace(createWorkspace());
installEditControl();
const hideQuotaTooltip = enableQuotaLabel(control => {
  if (splitMenu.contains(control)) closeMenu();
});
window.addEventListener('cpn-bookmark-jump', event => {
  if (typeof event.detail?.anchor !== 'string') return;
  if (directory?.filling || directory?.navigating) directory.cancelAutoScroll();
  reading.jump(event.detail);
});
window.addEventListener('cpn-reading-restore', event => reading.apply(event.detail));
window.addEventListener('cpn-reading-reference', () => {
  closeMenu();
  reading.close();
  reading.cancelJump();
  workspaceFeatures()?.layoutAction('reading', reading.preferences);
});
window.addEventListener('resize', () => {
  if (directory) directory._lastHeaderKey = null;
  if (codexSplitBar) codexSplitBar._lastHeaderKey = null;
  schedule();
});
window.navigation?.addEventListener('currententrychange', scheduleInspection);
window.addEventListener('popstate', scheduleInspection);
window.addEventListener('hashchange', scheduleInspection);
schedule();

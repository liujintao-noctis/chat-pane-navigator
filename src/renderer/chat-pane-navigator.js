// Local chat display controls. Read only the rendered conversation and keep its index in memory.
import { boxZoom, hasSecondaryChat, isRight, isSplit, orientation, releaseSecondaryChat, reproportion, setSplit, sidebarTarget, updateRightControls, usePanes } from './panes.js';
import { DirectoryList } from './directory-list.js';
import { directoryAppearance } from './directory-appearance.js';
import { isScrollbarPress, isScrollKey } from './scroll-intent.js';
const contentSelector = '[data-thread-user-message-navigation-content], [class*="transcriptContent-"]';
const promptSelector = '.bg-user-message, [data-message-author-role="user"]';
const headings = 'h1, h2, h3, h4, h5, h6';
const indexEntries = promptSelector + ', ' + headings;
const turnBlocks = '[data-virtualized-turn], [data-turn-key]';
const menuSelector = '[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';
const preferences = { docked: true, wide: true };
const svgPaths = {
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.3M3 12h.3M3 18h.3',
  expand: 'M3 6v12M21 6v12M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
  split: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M12 4v16',
  stacked: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M3 12h18',
  single: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2',
  locate: 'M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  fold: 'm14 5-7 7 7 7', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15.5 15.5 21 21',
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

function closeMenu() {
  splitMenu.hidden = true;
  menuOwner?.setAttribute('aria-expanded', 'false');
  menuOwner = undefined;
}

function showMenu(buttonNode) {
  if (!splitMenu.hidden) {
    closeMenu();
    return;
  }
  menuOwner = buttonNode;
  menuOwner.setAttribute('aria-expanded', 'true');
  const current = orientation();
  const choices = [['columns', '左右分屏', 'split'], ['rows', '上下分屏', 'stacked']];
  if (current) choices.push([null, '收起分屏', 'single']);
  splitMenu.replaceChildren();
  for (const [direction, label, icon] of choices) {
    const item = button(label, () => {
      closeMenu();
      setSplit(direction);
    }, icon, label, direction ? 'nav-direction' : 'nav-leave');
    item.setAttribute('role', direction ? 'menuitemradio' : 'menuitem');
    if (direction) item.setAttribute('aria-checked', String(direction === current));
    splitMenu.append(item);
  }
  if (hasSecondaryChat()) {
    const label = '关闭副窗并释放内存';
    const item = button(label, () => {
      closeMenu();
      releaseSecondaryChat();
    }, 'single', label, 'nav-leave');
    item.setAttribute('role', 'menuitem');
    splitMenu.append(item);
  }
  if (!splitMenu.isConnected) document.body.append(splitMenu);
  splitMenu.hidden = false;
  const anchor = buttonNode.getBoundingClientRect();
  pixels(splitMenu, 'left', Math.max(4, anchor.right - splitMenu.offsetWidth));
  pixels(splitMenu, 'top', anchor.bottom + 5);
}

function splitToggle() {
  const control = button('分屏', () => showMenu(control), 'split', '分屏');
  control.id = 'secondary-chat-split';
  control.setAttribute('aria-haspopup', 'menu');
  control.setAttribute('aria-expanded', 'false');
  control.append(symbol('down'));
  return control;
}

document.addEventListener('pointerdown', event => {
  if (!splitMenu.hidden && !menuOwner?.contains(event.target) && !splitMenu.contains(event.target)) closeMenu();
}, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !splitMenu.hidden) {
    closeMenu();
    event.stopPropagation();
  }
}, true);
window.addEventListener('resize', closeMenu);

let contextRequest;
const windowCommand = /在新窗口中打开|Open in (?:a )?new window/i;

function installSidebarCommands(menu, selection, signal) {
  if (!menu?.isConnected || menu.closest('.local-chat-ui, [hidden], [data-state="closed"]')) return false;
  const target = Array.from(menu.querySelectorAll('[role="menuitem"]')).find(item =>
    windowCommand.test(item.getAttribute('aria-label') || item.textContent));
  if (!target) return false;
  menu.querySelectorAll('.secondary-chat-command').forEach(node => node.remove());
  const commands = [
    ['columns', '在右侧打开', 'split'],
    ['rows', '在下方打开', 'stacked'],
  ];
  for (const [direction, label, icon] of commands) {
    const action = button(label, event => {
      event.preventDefault();
      event.stopPropagation();
      const opened = setSplit(direction, selection, () => {
        if (!target.isConnected || target.hasAttribute('data-disabled') ||
            target.getAttribute('aria-disabled') === 'true') return false;
        target.click();
        return true;
      });
      if (!opened) {
        menu.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }));
      }
    }, icon, label, 'secondary-chat-command');
    action.setAttribute('role', 'menuitem');
    action.tabIndex = -1;
    target.before(action);
  }
  requestAnimationFrame(() => {
    if (signal.aborted || !menu.isConnected) return;
    const sidebar = document.getElementById('app-shell-sidebar');
    const limit = sidebar && isSplit() ? rect(sidebar).right - 5 : window.innerWidth - 8;
    const bounds = rect(menu);
    const scale = boxZoom(menu, bounds);
    const dx = Math.max(6 - bounds.left, Math.min(0, limit - bounds.right));
    const dy = Math.max(6 - bounds.top, Math.min(0, window.innerHeight - 8 - bounds.bottom));
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      menu.style.translate = (dx / scale) + 'px ' + (dy / scale) + 'px';
    }
  });
  return true;
}

// Native context menus mount outside the transcript. Keep the observer off
// the message tree while a long response renders or streams.
document.addEventListener('contextmenu', event => {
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
  const finish = () => {
    observer.disconnect();
    clearTimeout(timeout);
    controller.signal.removeEventListener('abort', finish);
  };
  const attach = menu => {
    if (!controller.signal.aborted && installSidebarCommands(menu, selection, controller.signal)) {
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
const isShown = node => node?.isConnected && node.getClientRects().length > 0 &&
  !node.closest('[hidden],[data-app-shell-active-page="false"]');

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
function inspectChat() {
  const scroller = candidate('main .thread-scroll-container');
  const content = scroller?.querySelector(contentSelector);
  if (!content) return null;
  const header = candidate('header.shell-header-controls');
  if (!header) return null;
  const mode = document.querySelector('#app-shell-sidebar nav button[aria-label]');
  if (/codex/i.test(mode?.getAttribute('aria-label') || '')) return null;
  if (content !== directory?.content && !content.querySelector(promptSelector) &&
      !content.querySelector('[data-virtualized-turn]')) return null;
  const thread = content.closest('[data-conversation-id], [data-thread-id]');
  const activePage = scroller.closest('[data-app-shell-active-page="true"]');
  return {
    scroller, content, header, stage: scroller.parentElement, activePage,
    threadId: thread?.getAttribute('data-conversation-id') || thread?.getAttribute('data-thread-id') || '',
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

function liveTarget(item) {
  const node = item?.targetRef?.deref();
  return node?.isConnected ? node : null;
}

function unloaded(turn, delta = 0) {
  return {
    id: turn.id, top: turn.top + delta, bottom: turn.bottom + delta,
    items: turn.items.map(item => ({ ...item, targetRef: null, offset: item.offset + delta })),
  };
}

// The desktop virtualizer can remove several consecutive turns, briefly replacing
// long replies with short placeholders. Keep the order learned from overlapping
// turn IDs, even when the estimated document height temporarily shrinks.
function mergeTurns(previous, live, heightChange) {
  if (!previous.length) return live;
  const result = new Map(live.map(turn => [turn.id, turn]));
  // The most recent turn can remain mounted far below the visible group.
  // Preserve the unseen turns between two such anchors as well as the ends.
  let start = 0;
  for (let i = 0; i <= previous.length; i++) {
    const next = i < previous.length ? result.get(previous[i].id) : null;
    if (!next && i !== previous.length) continue;
    const preceding = previous[start - 1];
    const prior = preceding && result.get(preceding.id);
    if (i > start) {
      const oldStart = preceding ? preceding.bottom : previous[start].top;
      const oldEnd = next ? previous[i].top : previous[i - 1].bottom;
      const shift = next ? next.top - previous[i].top : prior ? prior.bottom - preceding.bottom : 0;
      const newStart = prior ? prior.bottom : oldStart + shift;
      const newEnd = next ? next.top : oldEnd + shift;
      const factor = (newEnd - newStart) / Math.max(1, oldEnd - oldStart);
      for (let j = start; j < i; j++) {
        const old = previous[j];
        if (!prior && !next) {
          result.set(old.id, unloaded(old, old.top >= live[0].top ? heightChange : 0));
          continue;
        }
        const top = newStart + (old.top - oldStart) * factor;
        const item = unloaded(old, top - old.top);
        item.bottom = top + (old.bottom - old.top) * factor;
        for (const e of item.items) e.offset = top + (e.offset - top) * factor;
        result.set(old.id, item);
      }
    }
    start = i + 1;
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
    this.stage.toggleAttribute('data-chat-wide', preferences.wide);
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
        if (!target || target.closest('svg, pre, code, canvas, math')) continue;
        const labelsChanged = target.closest(indexEntries);
        const structureChanged = record.type === 'childList' &&
          [record.addedNodes, record.removedNodes].some(nodes => Array.from(nodes).some(node => {
            if (node.nodeType !== 1) return false;
            const selector = `${indexEntries}, ${turnBlocks}, [role="status"]`;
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
          !this.tools.contains(event.target)) this.show(false);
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
        attributeFilter: ['data-turn-key', 'aria-hidden', 'hidden'],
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
    this.tools.remove();
    this.panel?.remove();
    this.toast.remove();
    if (this.splitButton === menuOwner) closeMenu();
    if (this.stage !== next?.stage) {
      this.stage.removeAttribute('data-local-chat-stage');
      this.stage.removeAttribute('data-chat-wide');
      this.stage.style.removeProperty('--chat-gutter');
    }
    this.titleArea?.style.removeProperty('--local-chat-toolbar-space');
    this.titleArea?.removeAttribute('data-local-chat-caption');
  }

  buildTools() {
    this.tools = element('div', 'local-chat-ui');
    this.tools.id = 'secondary-chat-tools';
    this.tools.setAttribute('role', 'toolbar');
    this.tools.setAttribute('aria-label', 'Chat Pane Navigator 聊天布局');
    this.openButton = button('显示或收起目录', () => this.show(!this.panel || this.panel.hidden), 'list', '目录');
    this.widthButton = button('切换全宽与标准宽度', () => this.toggleWidth(), 'expand', '全宽');
    this.splitButton = splitToggle();
    this.tools.append(this.openButton, this.widthButton, this.splitButton);
    this.toast = element('div', 'local-chat-ui');
    this.toast.id = 'secondary-chat-toast';
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;
    document.body.append(this.tools, this.toast);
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
    this.search.addEventListener('input', () => this.render());
    const field = element('div', 'nav-search');
    field.append(symbol('search'), this.search);
    this.list = element('div', 'nav-items');
    this.list.setAttribute('role', 'list');
    this.directoryList = new DirectoryList(this.list, row => this.makeRow(row), this.signal);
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
    const usable = paneRight - Math.max(header.left, stage.left);
    const nativeButtons = Array.from(this.header.querySelectorAll('button'), node => ({ node, area: rect(node) }))
      .filter(({ area }) => area.width > 0 && area.height > 0);
    const endControls = nativeButtons.map(({ area }) => area).filter(r => r.right <= paneRight + 2 &&
      r.left > paneRight - 139 && r.width < 65 && r.left >= stage.left + 90);
    let right = Math.min(paneRight - 6, ...endControls.map(r => r.left)) - 5;
    if (isRight()) {
      updateRightControls(this.header, true, header);
      const chooser = document.getElementById('secondary-pane-actions');
      pixels(chooser, 'right', window.innerWidth - right);
      const chooserSize = rect(chooser);
      pixels(chooser, 'top', header.top + (header.height - chooserSize.height) / 2);
      right -= chooserSize.width + 5;
    }
    const tip = isSplit() ? '切换分屏方向或收起分屏' : '左右分屏或上下分屏';
    if (this.splitButton.title !== tip) this.splitButton.title = tip;
    pressed(this.splitButton, isSplit());
    this.tools.toggleAttribute('data-small', usable < 650);
    this.tools.toggleAttribute('data-tiny', usable < 494);
    const { width: toolsWidth, height: toolsHeight } = rect(this.tools);
    pixels(this.tools, 'left', Math.max(header.left + 4, right - toolsWidth));
    pixels(this.tools, 'top', header.top + (header.height - toolsHeight) / 2);
    const title = nativeButtons.find(({ node, area }) => area.left < header.left + 110 &&
      area.width > 36 && (area.width > 68 || node === this.titleArea));
    if (this.titleArea && title?.node !== this.titleArea) {
      this.titleArea.removeAttribute('data-local-chat-caption');
      this.titleArea.style.removeProperty('--local-chat-toolbar-space');
      this.titleArea = null;
    }
    if (title) {
      this.titleArea = title.node;
      title.node.toggleAttribute('data-local-chat-caption', true);
      pixels(title.node, '--local-chat-toolbar-space', Math.max(42, (right - toolsWidth - title.area.left - 8) / shellScale));
    }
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
    pressed(this.widthButton, preferences.wide);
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
    pixels(this.panel, 'left', Math.max(4, left));
    pixels(this.panel, 'width', width);
    pixels(this.panel, 'top', top);
    const footer = this.floating && left >= stage.left
      ? this.scroller.querySelector('[class*="footer-"]') : null;
    const bottom = this.floating && left >= stage.left && footer ? rect(footer).top : stage.bottom;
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
    preferences.wide = !preferences.wide;
    this.stage.toggleAttribute('data-chat-wide', preferences.wide);
    this.position();
    this.scheduleIndex();
  }

  notice(message) {
    this.toast.textContent = message;
    this.toast.hidden = false;
    const bounds = rect(this.tools);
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
    const body = rect(this.content);
    if (!body.width) return;
    const blocks = [...this.content.querySelectorAll('[data-virtualized-turn]')];
    if (!blocks.length) blocks.push(...this.content.querySelectorAll('[data-turn-key]'));
    if (!blocks.length) blocks.push(this.content);
    const live = [];
    for (const [i, block] of blocks.entries()) {
      if (!isShown(block)) continue;
      const keyNode = block.matches('[data-turn-key]') ? block : block.querySelector('[data-turn-key]');
      const key = keyNode?.getAttribute('data-turn-key') ||
        block.querySelector('[data-message-id]')?.getAttribute('data-message-id') || 'item-' + i;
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
      if (turn.items.length) live.push(turn);
    }

    if (!live.length) return;
    live.sort((a, b) => a.top - b.top);
    this.turns = mergeTurns(this.turns, live, body.height - this.height);
    this.width = body.width;
    this.height = body.height;
    this.moreAbove = [...this.content.querySelectorAll('[role="status"]')].some(status =>
      !status.closest('[data-virtualized-turn], [data-turn-key]') &&
      (rect(status).top - body.top < 85 || /更早的消息|earlier messages|older messages/i.test(status.textContent)));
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
    this.entryOffsets = items.filter(item => liveTarget(item)).sort((a, b) => a.offset - b.offset);
    this.promptOffsets = this.entryOffsets.filter(item => !item.level);
    const view = rect(this.scroller);
    const scrollTop = this.scroller.scrollTop;
    this.followScrollTop = scrollTop;
    this.scale = view.height / Math.max(1, this.scroller.offsetHeight);
    this.origin = view.top - body.top - scrollTop * this.scale;
    this.viewportHeight = view.height;
    this.byId = new Map(items.map(i => [i.id, i]));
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
    if (!this.turns.length) return null;
    if (this.moreAbove || this.turns[0].top > 145) return 0;
    for (let i = 1; i < this.turns.length; i++) {
      const previous = this.turns[i - 1];
      if (this.turns[i].top - previous.bottom > 145) return previous.bottom + 110;
    }
    const end = this.turns.at(-1).bottom;
    return this.height - end > 180 ? end + 110 : null;
  }

  setView(view) {
    this.view = view;
    this.panel.dataset.view = view;
    this.search.placeholder = view === 'all' ? '搜索提问或标题' : '搜索提问';
    this.search.setAttribute('aria-label', this.search.placeholder);
    this.search.value = '';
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
    this.directoryList.setItems(rows);
    if (!rows.length) this.list.append(element('div', 'nav-empty', query ? '没有匹配项' : '暂无提问'));
    this.ids = rows.map(entry => entry.id);
    this.positions = this.directoryList.positions;
    this.activeId = null;
    this.mark(this.anchorId);
  }

  makeRow(entry) {
    const id = entry.id;
    const row = element('div', 'nav-row');
    row.setAttribute('role', 'listitem');
    row.classList.toggle('nav-question', !entry.level);
    row.classList.toggle('nav-sub', entry.level > 1);
    row.style.setProperty('--depth', Math.min(3, Math.max(0, entry.level - 1)));
    if (entry.disclosed) {
      const toggle = button(this.folded.has(id) ? '展开下级' : '收起下级', () => {
        const y = rect(row).top;
        if (this.folded.has(id)) this.folded.delete(id);
        else this.folded.add(id);
        this.render();
        const replacement = this.directoryList.row(id);
        if (replacement) this.list.scrollTop += rect(replacement).top - y;
      }, 'down', null, 'nav-disclosure');
      toggle.setAttribute('aria-expanded', String(!this.folded.has(id)));
      row.append(toggle);
    } else if (entry.level) row.append(element('span', 'nav-dot'));
    const go = button(entry.label, () => this.navigate(id), null, null, 'nav-go');
    if (!entry.level) go.append(element('span', 'nav-number', '第 ' + entry.number + ' 问'));
    go.append(element('span', 'nav-text', entry.label));
    row.append(go);
    return row;
  }

  mark(id) {
    while (id && !this.positions?.has(id)) id = this.byId?.get(id)?.parent;
    id ||= this.ids?.[0];
    this.activeId = id;
    this.directoryList.setActive(id);
    this.reveal();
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
    if (!this.search.value.trim()) this.mark(current.id);
  }

  locate() {
    this.search.value = '';
    let item = this.byId?.get(this.anchorId);
    while (item?.parent) {
      this.folded.delete(item.parent);
      item = this.byId.get(item.parent);
    }
    this.render();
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
    if (preview) this.mark(this.ids[i]);
    else this.navigate(this.ids[i]);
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
    const initial = this.byId?.get(id);
    if (!initial || this.filling) return;
    const job = ++this.job;
    this.navigating = true;
    this.mark(id);
    // Keep the selected target until navigation finishes in a floating rail.
    const hideAfter = this.floating;
    // Paint the selection before a far seek can make Chromium lay out a new
    // reply. In a burst of requests, let only the latest selection seek.
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    for (let i = 0; i < 42 && this.job === job && !this.signal.aborted; i++) {
      const entry = this.byId.get(id) || initial;
      const target = liveTarget(entry);
      if (target) {
        const distance = rect(target).top - rect(this.scroller).top - gap;
        if (Math.abs(distance) <= 2) break;
        const old = this.scroller.scrollTop;
        this.scrollDistance(distance);
        if (Math.abs(this.scroller.scrollTop - old) < 1) break;
      } else if (i % 4 === 0) this.moveTo(entry.offset - gap);
      await wait(i < 2 ? 90 : 180);
      if (!target && !this.signal.aborted && this.job === job && !this.indexTimer && !this.idleIndex) {
        this.scheduleIndex(0);
      }
    }
    if (this.job === job && !this.signal.aborted) {
      this.navigating = false;
      this.follow();
      if (liveTarget(this.byId.get(id))) {
        this.clicked = { id, scroll: this.scroller.scrollTop };
        this.anchorId = id;
        this.mark(id);
      }
      else this.notice('该段尚未加载，请补全目录后重试');
      if (hideAfter) this.show(false);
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

let directory;
let pending = 0;
let inspected = false;
let inspectAgain = true;

function sync() {
  pending = 0;
  if (document.documentElement.hasAttribute('data-local-pane-folded')) {
    directory?.watchIndex(false);
    return;
  }
  if (directory && !inspectAgain && directory.content.isConnected && directory.header.isConnected) {
    directory.position();
    return;
  }
  inspectAgain = false;
  const chat = inspectChat();
  if (!chat) {
    const header = candidate('header.shell-header-controls');
    reproportion(header);
    updateRightControls(header, false);
  }
  if (directory && (!chat || directory.content !== chat.content || directory.stage !== chat.stage ||
      directory.activePage !== chat.activePage || directory.threadId !== chat.threadId)) {
    directory.destroy(chat);
    directory = null;
  }
  if (chat) {
    if (!directory) directory = new Directory(chat);
    else {
      directory.header = chat.header;
      directory.position();
    }
  }
  observeShell(chat);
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
const changes = new MutationObserver(records => {
  for (const record of records) {
    const target = record.target;
    if (target.closest?.('.local-chat-ui')) continue;
    if (directory?.content.contains(target) &&
        !['data-conversation-id', 'data-thread-id'].includes(record.attributeName)) continue;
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

function observeShell(chat) {
  if (chat?.content === observedContent && chat?.header === observedHeader &&
      chat?.stage === observedStage) return;
  observedContent = chat?.content;
  observedHeader = chat?.header;
  observedStage = chat?.stage;
  changes.disconnect();
  const options = { childList: true, attributes: true,
    attributeFilter: ['data-app-shell-active-page', 'data-conversation-id', 'data-thread-id', 'hidden'] };
  if (!chat) {
    changes.observe(document.body, { ...options, subtree: true });
    return;
  }
  const shell = new Set();
  for (const first of [chat.content, chat.header.parentElement]) {
    for (let node = first; node; node = node.parentElement) {
      shell.add(node);
      if (node === document.body) break;
    }
  }
  for (const node of shell) changes.observe(node, options);
  changes.observe(chat.header, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-state', 'aria-expanded', 'hidden'] });
}

changes.observe(document.body, { childList: true, subtree: true, attributes: true,
  attributeFilter: ['data-app-shell-active-page', 'hidden'] });
document.addEventListener('transitionend', event => {
  if (event.target.closest?.('.local-chat-ui') || directory?.content.contains(event.target)) return;
  if (/^(width|height|left|right|transform|margin|padding|flex|grid)/.test(event.propertyName)) schedule();
}, true);

usePanes(scheduleInspection, message => directory?.notice(message));
window.addEventListener('resize', schedule);
window.addEventListener('popstate', scheduleInspection);
window.addEventListener('hashchange', scheduleInspection);
schedule();

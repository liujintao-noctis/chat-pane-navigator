const scrollerSelector = 'main .thread-scroll-container';
const blockSelector = 'table, pre, .katex-display, [data-wide-markdown-block]';
const approvalSelector = '[data-codex-approval-surface], [role="alertdialog"], [aria-busy="true"]';
const anchorAttributes = ['data-turn-key', 'data-message-id', 'data-chatgpt-conversation-turn-id'];
const anchorSelector = anchorAttributes.map(name => '[' + name + ']').join(',');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const previewTags = new Set(('DIV SPAN P PRE CODE TABLE THEAD TBODY TFOOT TR TD TH CAPTION BR B I EM STRONG ' +
  'MATH MROW MI MO MN MTEXT MSUP MSUB MSUBSUP MFRAC MSQRT MROOT MTABLE MTR MTD MUNDER MOVER MUNDEROVER ' +
  'MFENCED MSPACE MPADDED SEMANTICS SVG G PATH RECT CIRCLE ELLIPSE LINE POLYLINE POLYGON TEXT TSPAN').split(' '));
const safeAttributes = ['class', 'colspan', 'rowspan', 'scope', 'display', 'mathvariant', 'stretchy', 'fence', 'separator',
  'mathsize', 'columnalign', 'rowalign', 'encoding', 'aria-hidden', 'viewBox', 'width', 'height',
  'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'transform', 'stroke-width'];

function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

function scroller() {
  return [...document.querySelectorAll(scrollerSelector)].find(node =>
    !node.closest('[hidden],[data-app-shell-active-page="false"]') && node.getClientRects().length);
}

function scale(container) {
  return container.currentCSSZoom || container.getBoundingClientRect().height / Math.max(1, container.offsetHeight) || 1;
}

function offsetInViewport(container, entry) {
  return (entry.getBoundingClientRect().top - container.getBoundingClientRect().top) / scale(container);
}

function readOnlyContent(source, owner) {
  if (source.nodeType === 3) return owner.createTextNode(source.textContent);
  if (source.nodeType !== 1 || source.matches('script, style, button, iframe, input, video, audio, [contenteditable]')) return null;
  const tag = source.tagName.toUpperCase();
  const target = previewTags.has(tag) ? owner.createElementNS(source.namespaceURI, source.localName) :
    owner.createDocumentFragment();
  if (target.nodeType === 1) {
    for (const name of safeAttributes) {
      if (source.hasAttribute(name)) target.setAttribute(name, source.getAttribute(name));
    }
    for (const name of ['fill', 'stroke']) {
      const value = source.getAttribute(name);
      if (value && /^(?:none|currentColor|[a-z]+|#[0-9a-f]{3,8}|rgba?\([\d., %]+\))$/i.test(value)) {
        target.setAttribute(name, value);
      }
    }
  }
  for (const child of source.childNodes) {
    const copy = readOnlyContent(child, owner);
    if (copy) target.append(copy);
  }
  return target;
}

export function createReading({ changed, notice, indexedScrollTop }) {
  let preferences = { wrap: false, reply: false, width: null };
  let boundScroller;
  let observer;
  let frame;
  let dialog;
  let jumpController;
  const folded = new Map();
  const expanded = new WeakSet();

  function apply(next) {
    preferences = { wrap: next?.wrap === true, reply: next?.reply === true,
      width: ['wide', 'standard'].includes(next?.width) ? next.width : null };
    document.documentElement.toggleAttribute('data-cpn-wrap-code', preferences.wrap);
    changed(preferences);
    watch();
  }

  function updateOutputs() {
    frame = 0;
    const candidates = preferences.reply && boundScroller?.isConnected ?
      [...boundScroller.querySelectorAll('[data-cpn-successful-output]')].filter(output =>
        !expanded.has(output) && !output.closest(approvalSelector) && !output.querySelector(approvalSelector) &&
        !output.contains(document.activeElement)) : [];
    const keep = new Set(candidates);
    for (const [output, control] of folded) {
      if (keep.has(output)) continue;
      output.removeAttribute('data-cpn-output-folded');
      control.remove();
      folded.delete(output);
    }
    for (const output of candidates) {
      if (folded.has(output)) continue;
      const control = node('button', '展开已完成的工具输出');
      control.className = 'cpn-reveal-output local-chat-ui';
      control.type = 'button';
      control.addEventListener('click', () => {
        expanded.add(output);
        output.removeAttribute('data-cpn-output-folded');
        control.remove();
        folded.delete(output);
        output.setAttribute('tabindex', '-1');
        output.focus({ preventScroll: true });
      });
      output.before(control);
      output.setAttribute('data-cpn-output-folded', '');
      folded.set(output, control);
    }
  }

  function watch() {
    const current = preferences.reply ? scroller() : null;
    if (current === boundScroller) return;
    boundScroller = current;
    observer?.disconnect();
    if (current) {
      observer ??= new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(updateOutputs); });
      observer.observe(current, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['data-cpn-successful-output', 'data-codex-approval-surface', 'aria-busy'] });
    }
    if (!frame) frame = requestAnimationFrame(updateOutputs);
  }

  function anchor() {
    const container = scroller();
    if (!container) return null;
    const viewport = container.getBoundingClientRect();
    for (const entry of container.querySelectorAll(anchorSelector)) {
      const bounds = entry.getBoundingClientRect();
      if (!bounds.height || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom || entry.closest('[hidden]')) continue;
      const attribute = anchorAttributes.find(name => entry.getAttribute(name));
      if (attribute) return { anchor: attribute + ':' + entry.getAttribute(attribute),
        scrollTop: Math.max(0, Math.round(container.scrollTop)), offset: Math.round(offsetInViewport(container, entry)),
        name: entry.querySelector('h1, h2, h3, h4, h5, h6')?.textContent?.trim().slice(0, 80) || '阅读位置' };
    }
    return null;
  }

  async function jump(mark) {
    const index = mark.anchor.indexOf(':');
    const attribute = mark.anchor.slice(0, index);
    const value = mark.anchor.slice(index + 1);
    if (!anchorAttributes.includes(attribute) || !value) return;
    const container = scroller();
    if (!container) return notice('当前会话正文尚未加载');

    jumpController?.abort();
    const job = jumpController = new AbortController();
    const scrollerAtStart = container.scrollTop;
    const route = window.location.href;
    const current = () => !job.signal.aborted && window.location.href === route && scroller() === container;
    const find = () => {
      const target = container.querySelector('[' + attribute + '="' + CSS.escape(value) + '"]');
      return target?.getClientRects().length && !target.closest('[hidden]') ? target : null;
    };
    const move = top => container.scrollTo({ top, behavior: 'instant' });
    const desiredOffset = mark.offset ?? 16;
    const cancel = () => job.abort();
    for (const event of ['wheel', 'pointerdown', 'touchstart']) {
      container.addEventListener(event, cancel, { signal: job.signal, passive: true });
    }
    try {
      let target = find();
      if (!target) {
        const cached = indexedScrollTop?.(container, attribute, value);
        const hint = Number.isFinite(cached) ? Math.max(0, cached - desiredOffset) : mark.scrollTop;
        if (Number.isFinite(hint)) move(hint);
        for (let tick = 0; tick < 5 && current() && !target; tick++) {
          await wait(100);
          if (current()) target = find();
        }
        // Older bookmarks only have a key. Walk the virtualized viewport from
        // the nearest known position until the exact turn is mounted.
        if (!target && current()) {
          notice('正在定位书签…');
          const origin = container.scrollTop;
          const step = Math.max(1, container.clientHeight * .85);
          const max = () => Math.max(0, container.scrollHeight - container.clientHeight);
          let top = origin;
          let bottom = origin;
          for (let pass = 0; pass < 48 && current() && !target && (top > 0 || bottom < max()); pass++) {
            if (top > 0 && (pass % 2 === 0 || bottom >= max())) {
              top = Math.max(0, top - step);
              move(top);
            } else {
              bottom = Math.min(max(), bottom + step);
              move(bottom);
            }
            await wait(130);
            if (current()) target = find();
          }
        }
      }

      if (target) {
        for (let tick = 0; tick < 6 && current(); tick++) {
          if (target) {
            const viewport = container.getBoundingClientRect();
            const bounds = target.getBoundingClientRect();
            // Keep part of the marked turn visible after a layout change.
            const offset = Math.max(desiredOffset, 16 - bounds.height / scale(container));
            const delta = offsetInViewport(container, target) - offset;
            const before = container.scrollTop;
            if (Math.abs(delta) > 2) move(before + delta);
            if (Math.abs(container.scrollTop - before) < 2 && bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
              target.setAttribute('data-cpn-bookmark-highlight', '');
              setTimeout(() => target.removeAttribute('data-cpn-bookmark-highlight'), 1200);
              return notice('已定位到书签');
            }
          }
          await wait(90);
          if (current()) target = find();
        }
      }
      if (current()) {
        move(scrollerAtStart);
        notice('当前无法定位此书签，消息可能尚未加载或已移除');
      }
    } finally {
      job.abort();
      if (jumpController === job) jumpController = null;
    }
  }

  function openDialog(title) {
    dialog?.close();
    const active = document.activeElement;
    const panel = node('dialog');
    panel.className = 'cpn-reading-dialog local-chat-ui';
    panel.setAttribute('aria-label', title);
    const close = node('button', '关闭');
    close.type = 'button';
    close.addEventListener('click', () => panel.close());
    panel.append(node('h2', title), close);
    panel.addEventListener('close', () => {
      panel.remove();
      if (dialog === panel) dialog = null;
      if (active?.isConnected) active.focus({ preventScroll: true });
    }, { once: true });
    dialog = panel;
    document.body.append(panel);
    panel.showModal();
    return panel;
  }

  function expand() {
    const container = scroller();
    if (!container) return notice('当前会话正文尚未加载');
    const bounds = container.getBoundingClientRect();
    const target = [...container.querySelectorAll(blockSelector)].find(block => {
      const r = block.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > bounds.top && r.top < bounds.bottom &&
        !block.closest(approvalSelector);
    });
    if (!target) return notice('当前阅读位置没有可展开的内容');
    const preview = readOnlyContent(target, document);
    if (!preview || (!preview.textContent?.trim() && !target.matches('svg') && !target.querySelector('svg'))) {
      return notice('该图示请使用原生查看入口');
    }
    const panel = openDialog('展开阅读');
    const body = node('div');
    body.className = 'cpn-reading-preview';
    body.tabIndex = 0;
    body.append(preview);
    if (target.matches('pre') || target.querySelector('pre')) {
      const wrap = node('button', '切换此代码块换行');
      wrap.type = 'button';
      wrap.addEventListener('click', () => {
        const enabled = body.toggleAttribute('data-cpn-preview-wrap');
        wrap.setAttribute('aria-pressed', String(enabled));
      });
      panel.append(wrap);
    }
    panel.append(body);
    body.focus();
  }

  function find() {
    const container = scroller();
    if (!container) return notice('当前会话正文尚未加载');
    const panel = openDialog('查找当前窗格已加载正文');
    const search = node('input');
    search.type = 'search';
    search.placeholder = '搜索已加载的正文';
    search.setAttribute('aria-label', '搜索已加载的正文');
    const list = node('div');
    list.className = 'cpn-reading-results';
    const count = node('p');
    count.setAttribute('role', 'status');
    const render = () => {
      const query = search.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      if (!query) { count.textContent = ''; return; }
      const matches = [];
      for (const row of container.querySelectorAll('[data-virtualized-turn], [data-turn-key]')) {
        if (row.parentElement?.closest('[data-virtualized-turn], [data-turn-key]') || row.closest('[hidden]')) continue;
        const text = row.textContent ?? '';
        const index = text.toLocaleLowerCase().indexOf(query);
        if (index >= 0) matches.push({ row, label: text.slice(Math.max(0, index - 25), index + query.length + 45) });
        if (matches.length === 30) break;
      }
      count.textContent = matches.length ? `显示 ${matches.length} 个匹配轮次` : '已加载正文中无匹配';
      for (const { row, label } of matches) {
        const result = node('button', label);
        result.type = 'button';
        result.addEventListener('click', () => {
          panel.close();
          if (row.isConnected) row.scrollIntoView({ block: 'start' });
          else notice('该轮消息已移出已加载范围，请重新查找');
        });
        list.append(result);
      }
    };
    search.addEventListener('input', render);
    panel.append(search, count, list);
    search.focus();
  }

  return {
    get preferences() { return preferences; }, apply, watch, anchor, jump, expand, find,
    cancelJump() { jumpController?.abort(); },
    close() { dialog?.close(); },
  };
}

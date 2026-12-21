import { isScrollbarPress } from './scroll-intent.js';

// Keep ordinary outlines on the native scroll path. Window very large lists
// in batches so pixel-by-pixel scrolling rarely changes the mounted rows.
const ALL_ROWS_LIMIT = 200;
const OVERSCAN_PX = 300;
const ROW_BATCH = 8;
const RECYCLED_ROWS_LIMIT = 64;

// A Fenwick tree supports prefix offsets and measured height changes without
// rebuilding all following offsets each time newly visible rows are measured.
export class DirectoryHeights {
  constructor(rows) {
    this.rows = rows;
    this.sums = new Float64Array(rows.length + 1);
    this.firstStep = rows.length ? 1 << (31 - Math.clz32(rows.length)) : 0;
    for (let i = 1; i <= rows.length; i++) {
      this.sums[i] += rows[i - 1];
      const parent = i + (i & -i);
      if (parent <= rows.length) this.sums[parent] += this.sums[i];
    }
  }

  offset(index) {
    let sum = 0;
    for (let i = index; i > 0; i -= i & -i) sum += this.sums[i];
    return sum;
  }

  setHeight(index, height) {
    const delta = height - this.rows[index];
    this.rows[index] = height;
    for (let i = index + 1; i < this.sums.length; i += i & -i) this.sums[i] += delta;
  }

  rowAt(position) {
    let index = 0;
    for (let step = this.firstStep; step > 0; step >>= 1) {
      const next = index + step;
      if (next > this.rows.length || this.sums[next] > position) continue;
      position -= this.sums[next];
      index = next;
    }
    return Math.min(index, Math.max(0, this.rows.length - 1));
  }
}

// Store the measured heights separately from the rows so distant headings
// do not need DOM nodes for search, navigation, or scrollbar position.
export class DirectoryList {
  constructor(scroller, makeRow, signal) {
    this.scroller = scroller;
    this.makeRow = makeRow;
    this.nodes = new Map();
    this.recycled = [];
    this.measured = new Map();
    this.track = scroller.ownerDocument.createElement('div');
    this.track.className = 'nav-track';
    this.rows = scroller.ownerDocument.createElement('div');
    this.rows.className = 'nav-rows';
    this.track.append(this.rows);
    this.items = [];
    this.heights = new DirectoryHeights([]);
    this.heightScale = 1;
    this.frame = 0;
    this.virtual = false;
    this.observer = new ResizeObserver(entries => this.measure(entries));
    this.observer.observe(scroller);
    scroller.addEventListener('scroll', () => this.schedule(), { passive: true, signal });
    scroller.addEventListener('pointerdown', event => {
      if (this.virtual && isScrollbarPress(event, scroller)) {
        this.scrollbarDrag = { pointer: event.pointerId, startY: event.clientY, extent: scroller.scrollHeight };
      }
    }, { passive: true, signal });
    const release = event => {
      if (this.scrollbarDrag?.pointer === event.pointerId) this.endScrollbarDrag(event);
    };
    for (const type of ['pointerup', 'pointercancel']) {
      scroller.ownerDocument.addEventListener(type, release, { capture: true, passive: true, signal });
    }
    scroller.ownerDocument.defaultView?.addEventListener('blur', () => this.endScrollbarDrag(), { signal });
    signal.addEventListener('abort', () => {
      cancelAnimationFrame(this.frame);
      this.observer.disconnect();
      this.nodes.clear();
      this.recycled.length = 0;
    }, { once: true });
  }

  setItems(items) {
    const scroller = this.scroller;
    const scrollTop = scroller.scrollTop;
    const oldIndex = this.heights.rowAt(scrollTop);
    const anchor = this.items[oldIndex]?.id;
    const within = scrollTop - this.heights.offset(oldIndex);
    const focused = scroller.ownerDocument.activeElement;
    this.items = items;
    this.virtual = items.length > ALL_ROWS_LIMIT;
    this.track.toggleAttribute('data-virtual', this.virtual);
    if (!this.virtual) {
      this.scrollbarDrag = undefined;
      this.track.style.height = '';
      this.rows.style.top = '';
    }
    this.positions = new Map(items.map(({ id }, index) => [id, index]));
    for (const id of this.measured.keys()) {
      if (!this.positions.has(id)) this.measured.delete(id);
    }
    this.rebuildHeights();
    if (this.track.parentNode !== scroller) scroller.append(this.track);

    const index = this.positions.get(anchor);
    const next = index === undefined
      ? Math.min(scrollTop, Math.max(0, this.heights.offset(items.length) - scroller.clientHeight))
      : this.scrollAt(index, within);
    this.paint(next, true);
    if (scroller.scrollTop !== next) scroller.scrollTop = next;
    if (scroller.scrollTop !== next) this.schedule();
    if (scroller.contains(focused) && scroller.ownerDocument.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  dropRows() {
    for (const row of this.nodes.values()) this.observer.unobserve(row);
    this.nodes.clear();
    this.recycled.length = 0;
  }

  clear() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.dropRows();
    this.items = [];
    this.virtual = false;
    this.scrollbarDrag = undefined;
    this.heights = new DirectoryHeights([]);
    this.positions?.clear();
    this.measured.clear();
    this.active = null;
    this.rows.replaceChildren();
    this.scroller.replaceChildren();
  }

  rebuildHeights() {
    this.heights = new DirectoryHeights(Float64Array.from(this.items, item => {
      const estimate = item.level === 0 ? 84 : item.label.length > 30 ? 52 : 32;
      return this.measured.get(item.id) ?? estimate * this.heightScale;
    }));
  }

  scrollAt(index, within) {
    const top = this.heights.offset(index);
    const height = this.heights.rows[index];
    return top + Math.max(0, Math.min(within, height - 1));
  }

  resizeText(scale) {
    const scrollTop = this.scroller.scrollTop;
    const anchor = this.heights.rowAt(scrollTop);
    const offset = scrollTop - this.heights.offset(anchor);
    this.heightScale = scale;
    this.measured.clear();
    this.rebuildHeights();
    if (!this.items.length || !this.scroller.clientHeight) return;
    const next = this.scrollAt(anchor, offset);
    this.paint(next);
    this.scroller.scrollTop = next;
  }

  measure(entries) {
    if (!this.items.length) return;
    const visible = this.scroller.scrollTop;
    const anchor = this.heights.rowAt(visible);
    const shiftAt = this.heights.offset(anchor);
    const viewport = entries.find(entry => entry.target === this.scroller);
    const width = viewport?.contentRect.width;
    const widthChanged = width > 0 && width !== this.width;
    if (widthChanged) {
      this.width = width;
      this.measured.clear();
    }
    let changed = widthChanged;
    for (const entry of entries) {
      const id = entry.target.dataset.rowId;
      if (this.nodes.get(id) !== entry.target) continue;
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (height > 0 && Math.abs(height - (this.measured.get(id) ?? 0)) > .5) {
        this.measured.set(id, height);
        if (!widthChanged && !this.scrollbarDrag) this.heights.setHeight(this.positions.get(id), height);
        changed = true;
      }
    }
    if (this.scrollbarDrag) {
      this.scrollbarDrag.measured ||= changed;
      if (viewport) this.schedule();
      return;
    }
    if (widthChanged) this.rebuildHeights();
    if (changed) {
      const next = this.scrollAt(anchor, visible - shiftAt);
      if (this.end === this.items.length && this.atBottom(visible)) {
        // A drag to the end should stay at the end when estimates change.
        this.positionRows(this.start);
        this.scroller.scrollTop = this.scroller.scrollHeight;
      } else if (visible > 0 && Math.abs(next - visible) > .5) this.scroller.scrollTop = next;
    }
    if (viewport || changed) this.schedule();
  }

  schedule() {
    if (!this.frame && this.virtual) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.paint();
      });
    }
  }

  atBottom(scrollTop) {
    if (!this.virtual || this.scrollbarDrag || scrollTop <= 0) return false;
    const { clientHeight, scrollHeight } = this.scroller;
    return scrollTop + clientHeight >= scrollHeight - 1;
  }

  endScrollbarDrag(event) {
    if (!this.scrollbarDrag) return;
    const { extent, measured, startY } = this.scrollbarDrag;
    this.scrollbarDrag = undefined;
    const { scrollTop, clientHeight } = this.scroller;
    const anchor = this.heights.rowAt(scrollTop);
    const within = scrollTop - this.heights.offset(anchor);
    if (measured) this.rebuildHeights();
    const releasedAtEnd = event?.type === 'pointerup' && event.target === this.scroller &&
      event.clientY - startY >= 8 &&
      event.clientY >= this.scroller.getBoundingClientRect().bottom - 8;
    const atEnd = releasedAtEnd || scrollTop + clientHeight >= extent - 1;
    const next = atEnd ? this.heights.offset(this.items.length) : this.scrollAt(anchor, within);
    this.paint(next);
    this.scroller.scrollTop = next;
  }

  positionRows(start) {
    if (!this.virtual) return;
    const top = Math.round(this.heights.offset(start) * 64) / 64 + 'px';
    if (this.rows.style.top !== top) this.rows.style.top = top;
    // Keep the scrollbar's track stable as the thumb passes over new rows.
    if (this.scrollbarDrag) return;
    const height = Math.round(this.heights.offset(this.items.length) * 64) / 64 + 'px';
    if (this.track.style.height !== height) this.track.style.height = height;
  }

  paint(scrollTop = this.scroller.scrollTop, update = false) {
    if (!this.track.isConnected) return;
    const { clientHeight } = this.scroller;
    if (!clientHeight && !update) return;
    let start = 0;
    let end = this.items.length;
    if (this.virtual) {
      const first = this.heights.rowAt(Math.max(0, scrollTop - OVERSCAN_PX));
      const last = this.heights.rowAt(scrollTop + clientHeight + OVERSCAN_PX);
      start = Math.floor(first / ROW_BATCH) * ROW_BATCH;
      end = Math.min(end, (Math.floor(last / ROW_BATCH) + 1) * ROW_BATCH);
    }
    const sameRange = !update && start === this.start && end === this.end;
    const pinEnd = !update && end === this.items.length && this.atBottom(scrollTop);
    this.positionRows(start);
    if (sameRange) {
      if (pinEnd) this.scroller.scrollTop = this.scroller.scrollHeight;
      return;
    }
    this.start = start;
    this.end = end;
    const focused = this.scroller.ownerDocument.activeElement;
    for (const [id, node] of this.nodes) {
      const position = this.positions.get(id);
      if (position >= start && position < end) continue;
      this.observer.unobserve(node);
      this.nodes.delete(id);
      if (this.virtual && this.recycled.length < RECYCLED_ROWS_LIMIT && !node.contains(focused)) {
        this.recycled.push(node);
      }
      node.remove();
    }
    let next = null;
    for (let i = end - 1; i >= start; i--) {
      const item = this.items[i];
      let node = this.nodes.get(item.id);
      let row = node?.firstElementChild;
      const fresh = !node;
      if (!node) {
        node = this.recycled.pop() ?? this.scroller.ownerDocument.createElement('div');
        node.className = 'nav-row-slot';
        node.dataset.rowId = item.id;
        row = node.firstElementChild;
        if (row) this.makeRow(item, row);
        else {
          row = this.makeRow(item);
          node.append(row);
        }
        this.nodes.set(item.id, node);
        this.observer.observe(node);
      } else if (update) this.makeRow(item, row);
      if (fresh || update) {
        row.id = 'cpn-heading-' + i;
        row.setAttribute('aria-posinset', String(i + 1));
        row.setAttribute('aria-setsize', String(this.items.length));
      }
      if (node.parentNode !== this.rows || node.nextSibling !== next) {
        if (next) next.before(node);
        else this.rows.append(node);
      }
      this.highlight(node, item.id === this.active);
      next = node;
    }
    if (pinEnd) this.scroller.scrollTop = this.scroller.scrollHeight;
  }

  highlight(node, state) {
    const row = node?.firstElementChild;
    if (!row || row.classList.contains('nav-current') === state) return;
    row.classList.toggle('nav-current', state);
    if (state) row.setAttribute('aria-current', 'location');
    else row.removeAttribute('aria-current');
  }

  setActive(id) {
    if (id === this.active) return;
    this.highlight(this.nodes.get(this.active), false);
    this.active = id;
    this.highlight(this.nodes.get(id), true);
  }

  reveal(id) {
    const i = this.positions?.get(id);
    if (i === undefined) return;
    const node = this.nodes.get(id);
    const scroller = this.scroller;
    const start = scroller.scrollTop;
    const height = scroller.clientHeight;
    const startOffset = this.virtual ? this.heights.offset(this.start) : 0;
    const top = node ? startOffset + node.offsetTop : this.heights.offset(i);
    const bottom = node ? top + node.offsetHeight : this.heights.offset(i + 1);
    if (top < start || bottom > start + height) {
      scroller.scrollTop = top - Math.max(0, height - (bottom - top)) * .35;
      this.schedule();
    }
  }

  row(id) {
    return this.nodes.get(id)?.firstElementChild;
  }
}

const ALL_ROWS_LIMIT = 90;
const OVERSCAN_PX = 300;

export function rowAt(offsets, position) {
  let lo = 0;
  let hi = Math.max(0, offsets.length - 2);
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid] <= position) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// Store the measured heights separately from the rows so distant headings
// do not need DOM nodes for search, navigation, or scrollbar position.
export class DirectoryList {
  constructor(scroller, makeRow, signal) {
    this.scroller = scroller;
    this.makeRow = makeRow;
    this.nodes = new Map();
    this.measured = new Map();
    this.top = this.spacer();
    this.bottom = this.spacer();
    this.items = [];
    this.offsets = [0];
    this.heightScale = 1;
    this.frame = 0;
    this.observer = new ResizeObserver(entries => this.measure(entries));
    this.observer.observe(scroller);
    scroller.addEventListener('scroll', () => this.schedule(), { passive: true, signal });
    signal.addEventListener('abort', () => {
      cancelAnimationFrame(this.frame);
      this.observer.disconnect();
      this.nodes.clear();
    }, { once: true });
  }

  spacer() {
    const node = document.createElement('div');
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  setItems(items) {
    this.dropRows();
    this.items = items;
    this.positions = new Map(items.map(({ id }, index) => [id, index]));
    for (const id of this.measured.keys()) {
      if (!this.positions.has(id)) this.measured.delete(id);
    }
    this.offsets = [0];
    this.rebuildOffsets();
    this.scroller.replaceChildren(this.top, this.bottom);
    this.paint();
  }

  dropRows() {
    for (const row of this.nodes.values()) this.observer.unobserve(row);
    this.nodes.clear();
  }

  clear() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.dropRows();
    this.items = [];
    this.offsets = [0];
    this.positions?.clear();
    this.measured.clear();
    this.active = null;
    this.scroller.replaceChildren();
  }

  rebuildOffsets() {
    this.offsets = new Float64Array(this.items.length + 1);
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      const estimate = item.level === 0 ? 84 : item.label.length > 30 ? 52 : 32;
      this.offsets[i + 1] = this.offsets[i] + (this.measured.get(item.id) ?? estimate * this.heightScale);
    }
  }

  resizeText(scale) {
    const scrollTop = this.scroller.scrollTop;
    const anchor = rowAt(this.offsets, scrollTop);
    const offset = scrollTop - this.offsets[anchor];
    this.heightScale = scale;
    this.measured.clear();
    this.rebuildOffsets();
    if (!this.items.length || !this.scroller.clientHeight) return;
    const rowHeight = this.offsets[anchor + 1] - this.offsets[anchor];
    const next = this.offsets[anchor] + Math.min(offset, rowHeight - 1);
    this.paint(next);
    this.scroller.scrollTop = next;
  }

  measure(entries) {
    if (!this.items.length) return;
    const visible = this.scroller.scrollTop;
    const anchor = rowAt(this.offsets, visible);
    const shiftAt = this.offsets[anchor];
    let changed = false;
    for (const entry of entries) {
      if (entry.target === this.scroller) {
        const width = entry.contentRect.width;
        if (width && this.width !== width) {
          this.width = width;
          this.measured.clear();
          changed = true;
        }
        this.schedule();
        continue;
      }
      const id = entry.target.dataset.rowId;
      if (this.nodes.get(id) !== entry.target) continue;
      const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
      if (height > 0 && Math.abs(height - (this.measured.get(id) ?? 0)) > .5) {
        this.measured.set(id, height);
        changed = true;
      }
    }
    if (!changed) return;
    this.rebuildOffsets();
    const correction = this.offsets[anchor] - shiftAt;
    if (visible > 0 && Math.abs(correction) > .5) this.scroller.scrollTop = visible + correction;
    this.schedule();
  }

  schedule() {
    if (!this.frame && this.items.length) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.paint();
      });
    }
  }

  paint(scrollTop = this.scroller.scrollTop) {
    if (!this.items.length || !this.top.isConnected) return;
    const { clientHeight } = this.scroller;
    if (!clientHeight) return;
    const virtual = this.items.length > ALL_ROWS_LIMIT;
    const start = virtual ? rowAt(this.offsets, Math.max(0, scrollTop - OVERSCAN_PX)) : 0;
    const end = virtual ? rowAt(this.offsets, scrollTop + clientHeight + OVERSCAN_PX) + 1 : this.items.length;
    for (const [id, node] of this.nodes) {
      const position = this.positions.get(id);
      if (position >= start && position < end) continue;
      this.observer.unobserve(node);
      this.nodes.delete(id);
      node.remove();
    }
    let next = this.bottom;
    for (let i = end - 1; i >= start; i--) {
      const item = this.items[i];
      let node = this.nodes.get(item.id);
      if (!node) {
        node = document.createElement('div');
        node.className = 'nav-row-slot';
        node.dataset.rowId = item.id;
        const row = this.makeRow(item);
        row.id = 'cpn-heading-' + i;
        row.setAttribute('aria-posinset', String(i + 1));
        row.setAttribute('aria-setsize', String(this.items.length));
        node.append(row);
        this.nodes.set(item.id, node);
        this.observer.observe(node);
      }
      if (node.nextSibling !== next) next.before(node);
      this.highlight(node, item.id === this.active);
      next = node;
    }
    this.top.style.height = this.offsets[start] + 'px';
    this.bottom.style.height = (this.offsets.at(-1) - this.offsets[end]) + 'px';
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
    const top = node?.offsetTop ?? this.offsets[i];
    const bottom = node ? top + node.offsetHeight : this.offsets[i + 1];
    if (top < start || bottom > start + height) {
      scroller.scrollTop = top - Math.max(0, height - (bottom - top)) * .35;
      this.schedule();
    }
  }

  row(id) {
    return this.nodes.get(id)?.firstElementChild;
  }
}

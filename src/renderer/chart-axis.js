export function measureChartAxis(getAxis, applyWidth) {
  const axis = getAxis();
  if (!axis) return;

  const elements = axis.getMeasurementElements?.() ?? [];
  const reference = elements[0];
  const ownerDocument = reference?.ownerDocument;
  const Observer = ownerDocument?.defaultView?.IntersectionObserver;
  if (!Observer || !reference.closest('main .thread-scroll-container') ||
      elements.some(element => !element.isConnected || element.ownerDocument !== ownerDocument)) {
    applyWidth(axis.getCalculatedWidth());
    return;
  }

  const widths = new Map();
  const pending = new Set();
  let finished = false;
  const observer = new Observer(entries => {
    if (finished) return;
    for (const entry of entries) {
      if (pending.delete(entry.target)) widths.set(entry.target, entry.boundingClientRect.width);
    }
    if (pending.size) return;

    const current = getAxis();
    if (!current) {
      stop();
      return;
    }
    const targets = current.getMeasurementElements?.() ?? [];
    // A tick or label can be replaced between the layout effect and the first
    // observer notification. Sample the new group together in that case.
    if (targets.some(target => !widths.has(target))) {
      if (targets.every(target => target.isConnected && target.ownerDocument === ownerDocument)) {
        observe(targets);
        return;
      }
      stop();
      applyWidth(current.getCalculatedWidth());
      return;
    }

    let width;
    try {
      width = current.getCalculatedWidth(element => widths.get(element));
    } finally {
      stop();
    }
    applyWidth(width);
  });

  function observe(targets) {
    observer.disconnect();
    observer.takeRecords();
    widths.clear();
    pending.clear();
    for (const target of targets) pending.add(target);
    for (const target of pending) observer.observe(target);
  }

  function stop() {
    if (finished) return;
    finished = true;
    observer.disconnect();
    observer.takeRecords();
    pending.clear();
    widths.clear();
  }

  observe(elements);
  return stop;
}

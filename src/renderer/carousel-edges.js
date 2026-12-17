// Reply mutations frequently update text inside a slide without replacing it.
// Keep observing existing slides and update the decorative edges once per frame.
export function watchCarouselEdges(viewport, attributes, measure) {
  const view = viewport.ownerDocument.defaultView;
  if (!view || !viewport.closest('main .thread-scroll-container [data-dil-response]')) return;

  let frame = null;
  function schedule() {
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      measure();
    });
  }

  const contentObserver = view.ResizeObserver ? new view.ResizeObserver(schedule) : null;
  const borderObserver = view.ResizeObserver ? new view.ResizeObserver(schedule) : null;
  let observedChildren = new Set();

  function syncChildren() {
    if (!contentObserver) return;
    const children = new Set(viewport.children);
    for (const child of observedChildren) {
      if (!children.has(child)) contentObserver.unobserve(child);
    }
    for (const child of children) {
      if (!observedChildren.has(child)) contentObserver.observe(child);
    }
    observedChildren = children;
  }

  contentObserver?.observe(viewport);
  borderObserver?.observe(viewport, { box: 'border-box' });
  syncChildren();

  const changes = view.MutationObserver ? new view.MutationObserver(records => {
    if (records.some(record => record.target === viewport && record.type === 'childList')) syncChildren();
    schedule();
  }) : null;
  const options = { attributes: true, attributeFilter: attributes };
  changes?.observe(viewport, { ...options, childList: true, characterData: true, subtree: true });
  for (let parent = viewport.parentElement; changes && parent; parent = parent.parentElement) {
    changes.observe(parent, options);
  }

  viewport.addEventListener('scroll', schedule, { passive: true });
  viewport.addEventListener('load', schedule, true);
  view.addEventListener('resize', schedule);
  schedule();

  return () => {
    contentObserver?.disconnect();
    borderObserver?.disconnect();
    changes?.disconnect();
    viewport.removeEventListener('scroll', schedule);
    viewport.removeEventListener('load', schedule, true);
    view.removeEventListener('resize', schedule);
    if (frame !== null) view.cancelAnimationFrame(frame);
  };
}

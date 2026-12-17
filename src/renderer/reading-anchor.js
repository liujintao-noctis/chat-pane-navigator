const pending = new WeakMap();

export function scheduleReadingAnchor(scroller, signal, read) {
  const view = scroller.ownerDocument.defaultView;
  if (!view || signal.aborted) return;

  pending.get(scroller)?.();
  let frame, task;

  function cancel() {
    pending.delete(scroller);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    if (task !== undefined) view.clearTimeout(task);
    scroller.removeEventListener('scroll', onScroll, true);
    signal.removeEventListener('abort', cancel);
  }

  function onScroll(event) {
    if (event.target === scroller) cancel();
  }

  pending.set(scroller, cancel);
  scroller.addEventListener('scroll', onScroll, { capture: true, passive: true });
  signal.addEventListener('abort', cancel, { once: true });
  frame = view.requestAnimationFrame(() => {
    frame = undefined;
    task = view.setTimeout(() => {
      task = undefined;
      cancel();
      if (!signal.aborted && scroller.isConnected) read();
    }, 0);
  });
}

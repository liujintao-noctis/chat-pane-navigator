const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function isScrollKey(event) {
  return !event.defaultPrevented && !event.isComposing && !event.altKey &&
    !event.ctrlKey && !event.metaKey && scrollKeys.has(event.key) &&
    !event.target?.closest?.('input, textarea, select, button, [contenteditable], [role="textbox"]');
}

export function isScrollbarPress(event, scroller) {
  if (event.button !== 0 || event.target !== scroller) return false;
  const { offsetWidth, clientWidth, clientLeft } = scroller;
  if (offsetWidth <= clientWidth) return false;
  const { left, right, width } = scroller.getBoundingClientRect();
  const scale = width / offsetWidth;
  const { borderLeftWidth, borderRightWidth } = scroller.ownerDocument.defaultView.getComputedStyle(scroller);
  const borderLeft = Math.round(parseFloat(borderLeftWidth) || 0);
  const borderRight = Math.round(parseFloat(borderRightWidth) || 0);
  const x = event.clientX;
  // clientLeft includes the scrollbar when it is placed to the left of the content.
  return (x >= left + borderLeft * scale && x < left + clientLeft * scale) ||
    (x >= left + (clientLeft + clientWidth) * scale && x < right - borderRight * scale);
}

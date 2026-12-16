const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function isScrollKey(event) {
  return !event.defaultPrevented && !event.isComposing && !event.altKey &&
    !event.ctrlKey && !event.metaKey && scrollKeys.has(event.key) &&
    !event.target?.closest?.('input, textarea, select, button, [contenteditable], [role="textbox"]');
}

export function isScrollbarPress(event, scroller) {
  if (event.button !== 0 || event.target !== scroller) return false;
  const gutter = scroller.offsetWidth - scroller.clientWidth;
  return gutter > 0 && event.clientX >= scroller.getBoundingClientRect().right - gutter;
}

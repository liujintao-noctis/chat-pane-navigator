const popupSelector = '[data-radix-popper-content-wrapper], [role="tooltip"]';

export function watchPortalZoom(container, update) {
  const Observer = container.ownerDocument.defaultView?.MutationObserver;
  if (!Observer || !container.closest('main .thread-scroll-container')) return;

  let popup;
  const zoomObserver = new Observer(update);
  function syncPopup() {
    if (popup && container.contains(popup) && popup.matches(popupSelector)) return;
    popup = container.querySelector(popupSelector);
    zoomObserver.disconnect();
    if (!popup) return;

    update();
    for (let node = container; node; node = node.parentElement) {
      zoomObserver.observe(node, { attributes: true, attributeFilter: ['class', 'style'] });
    }
  }

  const contentObserver = new Observer(records => {
    if (popup || records.some(record => record.type === 'attributes'
      ? record.target.matches(popupSelector)
      : Array.from(record.addedNodes).some(node => node.matches?.(popupSelector) ||
        node.querySelector?.(popupSelector)))) {
      syncPopup();
    }
  });
  contentObserver.observe(container, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-radix-popper-content-wrapper', 'role'],
  });
  syncPopup();
  return () => {
    contentObserver.disconnect();
    zoomObserver.disconnect();
  };
}

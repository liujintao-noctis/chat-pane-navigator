'use strict';

// Isolated window coordination for this app's own display layer only.
// No JS API is exposed to the page or to an embedded browser.
if (process.isMainFrame && location.protocol === 'app:' && location.host === '-' &&
    ['/index.html', '/detached-window.html'].includes(location.pathname)) {
  const { ipcRenderer } = require('electron');
  const channel = 'chat-pane-navigator-geometry-v1';
  let viewId;
  let membership;
  let offering;
  let release;
  let last = '';
  let modalObserver;
  const modalCandidates = 'dialog, [role="alertdialog"], [role="dialog"][aria-modal]';
  const modalSelector = 'dialog:modal, [role="alertdialog"]:not([aria-modal="false"]), ' +
    '[role="dialog"][aria-modal="true"]';

  function hasVisibleModal() {
    return Array.from(document.querySelectorAll(modalSelector)).some(modal =>
      !modal.closest('[hidden], [inert], [aria-hidden="true"], [data-state="closed"]') &&
      modal.getClientRects().length > 0 && getComputedStyle(modal).visibility === 'visible');
  }

  function containsModal(node) {
    return node.nodeType === 1 && (node.matches(modalCandidates) ||
      (node.firstElementChild && node.querySelector(modalCandidates)));
  }

  function watchHostModals() {
    modalObserver = new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes'
        ? ['open', 'role', 'aria-modal'].includes(record.attributeName) || containsModal(record.target)
        : Array.from(record.addedNodes).some(containsModal) || Array.from(record.removedNodes).some(containsModal))) {
        measure();
      }
    });
    // Portal openings can happen without a divider or layout event.
    modalObserver.observe(document.body ?? document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['open', 'role', 'aria-modal', 'hidden', 'inert', 'aria-hidden', 'data-state'],
    });
  }

  window.addEventListener('secondary-chat-view-ready', event => {
    viewId = event.detail;
    ipcRenderer.send(channel, viewId, 'ready');
  });
  window.addEventListener('secondary-chat-open-request', event => {
    if (!ipcRenderer.sendSync(channel, event.detail, 'open', viewId)) event.preventDefault();
  });
  for (const action of ['open-file', 'cancel-open']) {
    window.addEventListener('secondary-chat-' + action, event => ipcRenderer.send(channel, event.detail, action));
  }
  ipcRenderer.on('chat-pane-navigator-pair-v1', (_event, action, id, value) => {
    if (action === 'child' || action === 'host') {
      offering = { id, side: action };
      try {
        window.dispatchEvent(new CustomEvent('secondary-chat-paired', { detail: { id, side: action, peer: value } }));
      } finally {
        offering = null;
      }
    } else if (action === 'ended') {
      if (membership?.id === id) {
        modalObserver?.disconnect();
        modalObserver = null;
        membership = null;
        last = '';
      }
      window.dispatchEvent(new CustomEvent('secondary-chat-pair-ended', { detail: { id, reason: value } }));
    } else if (action === 'release-check' && membership?.id === id) {
      release = { id, token: value };
      try {
        window.dispatchEvent(new Event('secondary-chat-check-release'));
      } finally {
        release = null;
      }
    } else if (action === 'release-declined' && membership?.id === id) {
      window.dispatchEvent(new Event('secondary-chat-release-declined'));
    } else if ((action === 'move-state' || action === 'move-point') && membership?.id === id) {
      window.dispatchEvent(new CustomEvent('secondary-chat-' + action, { detail: value }));
    }
  });
  window.addEventListener('secondary-chat-accept-pair', event => {
    if (!offering || offering.id !== event.detail || membership) return;
    membership = offering;
    ipcRenderer.send(channel, membership.id, membership.side + '-accepted');
    if (membership.side === 'host') watchHostModals();
  });
  window.addEventListener('secondary-chat-release-request', event => {
    if (membership) ipcRenderer.send(channel, membership.id, 'release-request',
      event.detail === 'current' ? 'current' : 'companion');
  });
  window.addEventListener('cpn-manage', () => {
    if (viewId) ipcRenderer.send(channel, viewId, 'manage');
  });
  for (const action of ['move-start', 'move-cancel']) {
    window.addEventListener('secondary-chat-' + action, event => {
      if (membership) ipcRenderer.send(channel, membership.id, action, event.detail);
    });
  }
  window.addEventListener('secondary-chat-release-result', event => {
    if (!release || typeof event.detail !== 'boolean') return;
    const { id, token } = release;
    release = null;
    ipcRenderer.send(channel, id, 'release-result', { token, allowed: event.detail });
  });
  // Capture cancellation before any editor/menu shortcuts consume it.
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (document.getElementById('secondary-chat-divider')?.classList.contains('dragging') ||
        document.querySelector('#secondary-chat-guide:not([hidden])') ||
        document.documentElement.hasAttribute('data-cpn-moving'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.dispatchEvent(new Event('secondary-chat-cancel'));
    }
  }, true);
  function measure() {
    if (membership?.side !== 'host') return;
    const slot = document.getElementById('secondary-chat-slot');
    if (slot?.dataset.pair !== membership.id || !slot.dataset.rw || !slot.dataset.rh) return;
    // The X11 child paints over the host renderer, including its modal portals.
    // Temporarily unmap the clip without folding or unpairing the conversation.
    const visible = !slot.hasAttribute('data-folded') && !hasVisibleModal();
    const shape = [Number(slot.dataset.rw), Number(slot.dataset.rh), Number(slot.dataset.inset),
      visible && slot.dataset.selected === '1' ? 1 : 0, visible ? 1 : 0,
      Number(slot.dataset.rx), Number(slot.dataset.ry)]
      .map(v => Math.max(0, Math.min(1, v)));
    const key = slot.dataset.pair + JSON.stringify(shape);
    if (key === last) return;
    last = key;
    ipcRenderer.send(channel, slot.dataset.pair, 'host', shape);
  }
  window.addEventListener('secondary-chat-layout', measure);
}

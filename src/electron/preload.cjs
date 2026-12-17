'use strict';

// Isolated window coordination for this app's own display layer only.
// No JS API is exposed to the page or to an embedded browser.
if (process.isMainFrame && location.protocol === 'app:' && location.host === '-' &&
    ['/index.html', '/detached-window.html'].includes(location.pathname)) {
  const { ipcRenderer } = require('electron');
  const channel = 'chat-pane-navigator-geometry-v1';
  ipcRenderer.on('chat-pane-navigator-peer-closed-v1', (_event, pair, childViewId, reason) => {
    if (document.getElementById('secondary-chat-slot')?.dataset.pair === pair) {
      const type = reason === 'failed' ? 'secondary-chat-peer-failed' : 'secondary-chat-peer-closed';
      window.dispatchEvent(new CustomEvent(type, { detail: childViewId }));
    }
  });
  window.addEventListener('secondary-chat-release', () => {
    const pair = document.documentElement.dataset.localChatChild;
    if (pair) ipcRenderer.send(channel, pair, 'release');
  });
  // Capture cancellation before any editor/menu shortcuts consume it.
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (document.getElementById('secondary-chat-divider')?.classList.contains('dragging') ||
        document.querySelector('#secondary-chat-guide:not([hidden])'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.dispatchEvent(new Event('secondary-chat-cancel'));
    }
  }, true);
  let last = '';
  function measure() {
    const peer = document.documentElement.dataset.localChatChild;
    if (peer) {
      if (last !== peer) ipcRenderer.send(channel, peer, 'child', document.documentElement.dataset.localChatViewId);
      last = peer;
      return;
    }
    const slot = document.getElementById('secondary-chat-slot');
    if (!slot?.dataset.pair || !slot.dataset.rw || !slot.dataset.rh) return;
    const shape = [Number(slot.dataset.rw), Number(slot.dataset.rh), Number(slot.dataset.inset),
      slot.dataset.selected === '1' ? 1 : 0, slot.hasAttribute('data-folded') ? 0 : 1]
      .map(v => Math.max(0, Math.min(1, v)));
    const key = slot.dataset.pair + JSON.stringify(shape);
    if (key === last) return;
    last = key;
    ipcRenderer.send(channel, slot.dataset.pair, 'host', shape);
  }
  window.addEventListener('secondary-chat-layout', measure);
}

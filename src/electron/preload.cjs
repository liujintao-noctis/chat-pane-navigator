'use strict';

// Window coordination and quota reads are restricted to the desktop app shell.
if (process.isMainFrame && location.protocol === 'app:' && location.host === '-' &&
    ['/index.html', '/detached-window.html'].includes(location.pathname)) {
  const { ipcRenderer, contextBridge } = require('electron');
  const savedQuotaSources = ipcRenderer.sendSync('cpn-read-quota-preferences');
  if (Array.isArray(savedQuotaSources)) {
    let sources = new Map(savedQuotaSources);
    ipcRenderer.on('cpn-quota-preferences', (_event, entries) => {
      if (Array.isArray(entries)) sources = new Map(entries);
    });
    contextBridge.exposeInMainWorld('cpnQuotaSource', {
      hostFor: threadId => sources.get(threadId) ?? null,
      hasCliPreference: () => [...sources.values()].includes('cpn-cli-quota'),
      readCliUsage: threadId => ipcRenderer.invoke('cpn-read-cli-usage', threadId),
      readAccount: (threadId, hostId) => ipcRenderer.invoke('cpn-read-quota-account', threadId, hostId),
      openMenu: (threadId, hostId, locale) => ipcRenderer.invoke('cpn-open-quota-menu', threadId, hostId, locale),
    });
    contextBridge.exposeInMainWorld('cpnEditAccess', {
      read: (threadId, hostId) => ipcRenderer.invoke('cpn-read-edit-state', threadId, hostId),
      writerReleased: (threadId, hostId) => ipcRenderer.invoke('cpn-writer-released', threadId, hostId),
      intent: (threadId, hostId, action) => ipcRenderer.invoke('cpn-edit-intent', threadId, hostId, action),
      onChange: callback => {
        ipcRenderer.on('cpn-edit-state', (_event, threadId, state) => callback(threadId, state));
      },
    });
  }
  const channel = 'chat-pane-navigator-geometry-v1';
  function watchVisibleTopics() {
    if (!document.querySelector('meta[name="cpn-native-handoff"]')) return;
    const clientLocal = '[data-cpn-route-kind="client-local-thread"]';
    const marker = '[data-cpn-active-topic], ' + clientLocal + ' [data-cpn-quota-thread]';
    const topicNodes = marker + ', ' + clientLocal;
    let last = null;
    let frame = 0;
    const publish = () => {
      frame = 0;
      const ids = [...new Set([...document.querySelectorAll(marker)]
        .flatMap(({ dataset }) => {
          const id = dataset.cpnActiveTopic ?? dataset.cpnQuotaThread;
          const host = dataset.cpnQuotaHost ?? dataset.cpnQuotaLabel;
          return id ? [(host === 'cpn-cli-quota' ? 'cpn-cli-quota:' : '') + id] : [];
        }))].sort();
      const key = ids.join(',');
      if (last === key) return;
      last = key;
      ipcRenderer.send('chat-pane-navigator-visible-topics', ids);
      if (ids.some(id => id.startsWith('cpn-cli-quota:'))) {
        window.dispatchEvent(new Event('cpn-cli-quota-visible'));
      }
    };
    const containsMarker = node => node.nodeType === 1 &&
      (node.matches(topicNodes) || !!node.querySelector(topicNodes));
    const observer = new MutationObserver(records => {
      if (!frame) {
        if (records.some(record => record.type === 'attributes' ||
            (!record.target.closest?.('[contenteditable]') &&
              [...record.addedNodes, ...record.removedNodes].some(containsMarker)))) {
          frame = window.requestAnimationFrame(publish);
        }
      }
    });
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-cpn-active-topic', 'data-cpn-quota-host', 'data-cpn-route-kind',
        'data-cpn-quota-thread', 'data-cpn-quota-label'],
    });
    publish();
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', watchVisibleTopics, { once: true });
  else watchVisibleTopics();
  let viewId;
  let membership;
  let offering;
  let release;
  let last = '';
  let surfaceObserver;
  let positionObserver;
  let surfaceResize;
  let observedSurfaces = new Set();
  let surfaceFrame = 0;
  let workspaceHost = false;
  let workspaceOverlay = '';
  const modalMarker = 'data-cpn-host-modal';
  const modalSelector = 'dialog:modal, [role="alertdialog"]:not([aria-modal="false"]), ' +
    '[role="dialog"][aria-modal="true"]';
  const wrapperSelector = '[data-radix-popper-content-wrapper]';
  const surfaceSelector = 'dialog, [role="alertdialog"], [role="dialog"][aria-modal], ' +
    wrapperSelector + ', [role="menu"], [role="tooltip"], [class*="Tooltip-"][data-side], [popover]';
  const hiddenSelector = '[hidden], [inert], [aria-hidden="true"], [data-state="closed"]';

  function floatingSurfaces(pane) {
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (!(width > 0 && height > 0)) {
      observeSurfacePositions(new Set());
      return null;
    }
    const surfaces = new Set();
    const modalCutouts = [];
    const otherCutouts = [];
    let modal = false;
    const edge = (pixel, length) => Math.round(Math.max(0, Math.min(1, pixel / length)) * 1e6) / 1e6;
    for (const element of document.querySelectorAll(surfaceSelector)) {
      const blocking = element.matches(modalSelector);
      if (element.matches('dialog:not([open]), [popover]:not(:popover-open)') ||
          element.closest(hiddenSelector)) continue;
      const surface = element.closest(wrapperSelector) ?? element;
      if (getComputedStyle(element).visibility !== 'visible') continue;
      const { left, top, right, bottom } = surface.getBoundingClientRect();
      if (right - left < 2 || bottom - top < 2) continue;
      modal ||= blocking;
      if (surfaces.has(surface)) {
        if (blocking && otherCutouts.length) {
          const moved = otherCutouts.findIndex(item => item.surface === surface);
          if (moved !== -1 && modalCutouts.length < 8) {
            modalCutouts.push(otherCutouts.splice(moved, 1)[0]);
          }
        }
        continue;
      }
      surfaces.add(surface);
      // Send physical coverage in host viewport fractions. Preserve the full
      // popup bounds so a pane that moves under it can still expose it.
      if (right > pane[5] * width && bottom > pane[6] * height &&
          left < (pane[5] + pane[0]) * width && top < (pane[6] + pane[1]) * height) {
        const l = edge(left, width);
        const t = edge(top, height);
        const r = edge(right, width);
        const b = edge(bottom, height);
        if (l < r && t < b) {
          const target = blocking ? modalCutouts : otherCutouts;
          if (target.length < 8) target.push({ surface, rect: [l, t, r, b] });
        }
      }
    }
    observeSurfacePositions(surfaces);
    const cutouts = [...modalCutouts, ...otherCutouts].slice(0, 8).map(item => item.rect);
    return modal || cutouts.length ? [modal, cutouts] : null;
  }

  function observeSurfacePositions(surfaces) {
    if (surfaces.size === observedSurfaces.size && [...surfaces].every(node => observedSurfaces.has(node))) return;
    positionObserver.disconnect();
    surfaceResize.disconnect();
    observedSurfaces = surfaces;
    for (const node of surfaces) {
      positionObserver.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
      surfaceResize.observe(node);
    }
  }

  function containsSurface(node) {
    return node.nodeType === 1 && (node.matches(surfaceSelector) ||
      (node.firstElementChild && node.querySelector(surfaceSelector)));
  }

  function scheduleMeasure() {
    if (!surfaceFrame) surfaceFrame = window.requestAnimationFrame(() => {
      surfaceFrame = 0;
      measure();
    });
  }

  function watchHostSurfaces() {
    if (surfaceObserver) return;
    positionObserver = new MutationObserver(scheduleMeasure);
    surfaceResize = new ResizeObserver(scheduleMeasure);
    surfaceObserver = new MutationObserver(records => {
      if (records.some(record => {
        if (record.target.closest?.(surfaceSelector)) return true;
        if (record.target.closest?.('.local-chat-ui')) return false;
        if (record.target.closest?.('[contenteditable]') && record.type === 'attributes') return false;
        if (record.type === 'attributes') return containsSurface(record.target);
        return Array.from(record.addedNodes).some(containsSurface) ||
          Array.from(record.removedNodes).some(containsSurface);
      })) scheduleMeasure();
    });
    // Portal openings and their anchor positions can change independently
    // of the divider.
    surfaceObserver.observe(document.body ?? document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['open', 'role', 'aria-modal', 'hidden', 'inert', 'aria-hidden', 'data-state', 'popover'],
    });
    window.addEventListener('resize', scheduleMeasure);
    document.addEventListener('toggle', scheduleMeasure, true);
  }

  function stopWatchingSurfaces() {
    surfaceObserver?.disconnect();
    surfaceObserver = null;
    observeSurfacePositions(new Set());
    window.cancelAnimationFrame(surfaceFrame);
    surfaceFrame = 0;
    window.removeEventListener('resize', scheduleMeasure);
    document.removeEventListener('toggle', scheduleMeasure, true);
  }

  window.addEventListener('cpn-workspace-command', event => {
    const { action, value } = event.detail ?? {};
    if (typeof action === 'string') ipcRenderer.send('cpn-workspace-command', action, value);
  });
  ipcRenderer.on('cpn-workspace', (_event, action, value) => {
    if (action === 'layout') {
      const host = value.host === viewId && value.count > 1 && !value.folded;
      if (host !== workspaceHost) {
        workspaceHost = host;
        workspaceOverlay = '';
        if (host) watchHostSurfaces();
        else if (!membership) stopWatchingSurfaces();
      }
      if (host) scheduleMeasure();
      document.documentElement.toggleAttribute(modalMarker, value.modal === true);
    }
    window.dispatchEvent(new CustomEvent('cpn-workspace-event', { detail: { action, value } }));
  });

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
        surfaceObserver?.disconnect();
        surfaceObserver = null;
        if (membership.side === 'host') observeSurfacePositions(new Set());
        window.cancelAnimationFrame(surfaceFrame);
        surfaceFrame = 0;
        window.removeEventListener('resize', scheduleMeasure);
        document.removeEventListener('toggle', scheduleMeasure, true);
        if (membership.side === 'child') document.documentElement.removeAttribute(modalMarker);
        membership = null;
        last = '';
      }
      window.dispatchEvent(new CustomEvent('secondary-chat-pair-ended', { detail: { id, reason: value } }));
    } else if (action === 'host-modal' && membership?.id === id && membership.side === 'child') {
      document.documentElement.toggleAttribute(modalMarker, value === true);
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
    if (membership.side === 'host') watchHostSurfaces();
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
    if (workspaceHost) {
      const surfaces = floatingSurfaces([1, 1, 0, 0, 1, 0, 0]);
      const key = JSON.stringify(surfaces);
      if (key !== workspaceOverlay) {
        workspaceOverlay = key;
        ipcRenderer.send('cpn-workspace-command', 'overlay', surfaces);
      }
    }
    if (membership?.side !== 'host') return;
    const slot = document.getElementById('secondary-chat-slot');
    if (slot?.dataset.pair !== membership.id || !slot.dataset.rw || !slot.dataset.rh) return;
    const visible = !slot.hasAttribute('data-folded');
    const shape = [Number(slot.dataset.rw), Number(slot.dataset.rh), Number(slot.dataset.inset),
      visible && slot.dataset.selected === '1' ? 1 : 0, visible ? 1 : 0,
      Number(slot.dataset.rx), Number(slot.dataset.ry)]
      .map(v => Math.max(0, Math.min(1, v)));
    const surfaces = visible && floatingSurfaces(shape);
    if (!visible) observeSurfacePositions(new Set());
    if (surfaces) {
      if (surfaces[0]) shape[3] = 0;
      shape.push(surfaces);
    }
    const key = slot.dataset.pair + JSON.stringify(shape);
    if (key === last) return;
    last = key;
    ipcRenderer.send(channel, slot.dataset.pair, 'host', shape);
  }
  window.addEventListener('secondary-chat-layout', measure);
}

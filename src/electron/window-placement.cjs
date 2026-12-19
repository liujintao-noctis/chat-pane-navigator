'use strict';

const { randomUUID } = require('node:crypto');
const { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const splitChildren = new WeakMap();

function showAccountReplacement(previous, next) {
  const visible = previous.isVisible();
  const focused = previous.isFocused();
  const minimized = previous.isMinimized();
  const fullscreen = previous.isFullScreen();

  // The new renderer has already prepared the transition. Unmap the old
  // window first so the window manager only presents one of them.
  previous.hide();
  previous.destroy();
  if (visible && !minimized) {
    if (focused) {
      next.show();
      next.focus();
    } else {
      next.showInactive();
    }
  }
  if (fullscreen) next.setFullScreen(true);
  if (minimized) next.minimize();
}

function restoreBounds(saved, area) {
  if (!saved || !area) return null;
  const { x, y, width, height } = saved;
  if (![x, y, width, height].every(Number.isSafeInteger) || width < 120 || height < 120) return null;
  const w = Math.min(width, area.width);
  const h = Math.min(height, area.height);
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - w)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - h)),
    width: w,
    height: h,
  };
}

function rememberPrimary(app, screen, profile) {
  const file = path.join(profile, 'navigator-primary-window.json');
  let primary = null;
  let restored = false;
  const eligible = new Set();
  const tracked = new WeakSet();
  const persist = () => {
    if (!primary || primary.isDestroyed()) return;
    const bounds = primary.getNormalBounds();
    const temp = `${file}.${randomUUID()}.tmp`;
    let created = false;
    try {
      const fd = openSync(temp, 'wx', 0o600);
      created = true;
      try {
        writeFileSync(fd, JSON.stringify({ bounds, maximized: primary.isMaximized() }));
      } finally {
        closeSync(fd);
      }
      renameSync(temp, file);
    } catch {
      // Window placement is auxiliary to opening the app.
      if (created) {
        try { unlinkSync(temp); } catch {}
      }
    }
  };
  const select = win => {
    if (win === primary) return;
    primary = win;
    if (!win || restored) return;
    const restore = () => {
      if (win.isDestroyed() || primary !== win || restored) return;
      restored = true;
      try {
        const last = JSON.parse(readFileSync(file, 'utf8'));
        if (!last.bounds) return;
        const area = screen.getDisplayMatching(last.bounds).workArea;
        const bounds = restoreBounds(last.bounds, area);
        if (!bounds) return;
        if (win.isMaximized()) win.unmaximize();
        win.setBounds(bounds);
        if (last.maximized) win.maximize();
      } catch {
        // A missing, malformed or obsolete placement is safe to ignore.
      }
    };
    if (win.isVisible()) restore();
    else win.once('show', restore);
  };
  const untrack = win => {
    eligible.delete(win);
    if (primary === win) select([...eligible].reverse().find(window => !window.isDestroyed()) ?? null);
  };
  const track = (win, prefer = true) => {
    if (win.isDestroyed()) return;
    if (prefer) eligible.delete(win);
    eligible.add(win);
    if (!tracked.has(win)) {
      tracked.add(win);
      win.on('close', () => {
        if (primary === win) persist();
      });
      win.once('closed', () => untrack(win));
    }
    if (!primary || prefer) select(win);
  };
  app.once('before-quit', persist);
  return { track, untrack, hasPrimary: () => primary !== null };
}

module.exports = { rememberPrimary, restoreBounds, showAccountReplacement, splitChildren };

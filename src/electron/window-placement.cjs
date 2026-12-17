'use strict';

const { readFileSync, renameSync, writeFileSync } = require('node:fs');
const path = require('node:path');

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
  const tracked = new WeakSet();
  const persist = () => {
    if (!primary || primary.isDestroyed()) return;
    const bounds = primary.getNormalBounds();
    const temp = file + '.' + process.pid + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify({ bounds, maximized: primary.isMaximized() }),
        { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    } catch {
      // Window placement is auxiliary to opening the app.
    }
  };
  const track = win => {
    if (primary === win) return;
    primary = win;
    if (!tracked.has(win)) {
      tracked.add(win);
      win.on('close', () => {
        if (primary === win) persist();
      });
      win.once('closed', () => {
        if (primary === win) primary = null;
      });
    }
    if (restored) return;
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
  app.once('before-quit', persist);
  return { track, hasPrimary: () => primary !== null };
}

module.exports = { rememberPrimary, restoreBounds };

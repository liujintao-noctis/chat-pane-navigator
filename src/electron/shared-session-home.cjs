'use strict';

const fs = require('node:fs');
const path = require('node:path');

const storageDirectory = '.chat-pane-navigator-session-storage';

function sharedSessionHome(env) {
  const root = env.CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT;
  const shared = env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME;
  if (!root || !shared || !path.isAbsolute(shared)) return null;
  const privateHome = path.join(root, 'codex');
  const data = env.CODEX_SQLITE_HOME;
  if (env.CODEX_HOME === privateHome && data === shared) return shared;
  if (env.CODEX_HOME !== shared || data !== path.join(shared, storageDirectory)) return null;

  try {
    const desktop = fs.statSync(privateHome);
    const visible = fs.statSync(shared);
    const storage = fs.statSync(data);
    return desktop.isDirectory() && visible.isDirectory() && storage.isDirectory() &&
      desktop.dev === visible.dev && desktop.ino === visible.ino &&
      (storage.dev !== visible.dev || storage.ino !== visible.ino) &&
      fs.realpathSync(data) === data ? data : null;
  } catch {
    return null;
  }
}

function desktopWorktreeRoot(env) {
  if (env.CODEX_HOME !== env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME || !sharedSessionHome(env)) return '';
  return path.join(env.CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT, 'codex', 'worktrees');
}

module.exports = { sharedSessionHome, desktopWorktreeRoot };

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createAccountSwitcher } = require('./account-switcher-runtime.cjs');
const { sharedSessionHome } = require('./shared-session-home.cjs');

function privateDirectory(directory) {
  const info = fs.lstatSync(directory);
  return info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o077) === 0 &&
    fs.realpathSync(directory) === directory;
}

function isolatedAccountRoot(env, userData) {
  const root = env.CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT;
  const shared = env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME;
  if (!root || !path.isAbsolute(root) || root !== path.resolve(root) ||
      env.CODEX_APP_SERVER_WS_URL !== undefined ||
      env.CODEX_CLI_PATH !== undefined || env.CODEX_APP_RUNTIME_CLI_PATH !== undefined) return null;

  const codexHome = path.join(root, 'codex');
  const desktop = path.join(root, 'desktop');
  if (env.CODEX_ELECTRON_USER_DATA_PATH !== desktop ||
      userData !== desktop || env.CODEX_APP_SERVER_FORCE_CLI !== '1') return null;
  try {
    const mainCli = path.join(os.homedir(), '.codex');
    const mainHome = fs.existsSync(mainCli) ? fs.realpathSync(mainCli) : mainCli;
    if (root === mainHome || root.startsWith(mainHome + path.sep) ||
        mainHome.startsWith(root + path.sep)) return null;
    if (shared !== undefined) {
      if (shared !== mainHome || !path.isAbsolute(env.CHAT_PANE_NAVIGATOR_CLI_PROJECT || '') ||
          !sharedSessionHome(env)) return null;
    } else if (env.CODEX_HOME !== codexHome || env.CODEX_SQLITE_HOME !== undefined) {
      return null;
    }
    if (![root, codexHome, desktop].every(privateDirectory)) return null;
    const auth = fs.lstatSync(path.join(codexHome, 'auth.json'), { throwIfNoEntry: false });
    return !auth || (auth.isFile() && auth.uid === process.getuid() && auth.nlink === 1 &&
      (auth.mode & 0o077) === 0) ? root : null;
  } catch {
    return null;
  }
}

function accountFileOverrides(hostConfig) {
  const { app } = require('electron');
  if (hostConfig.id !== 'local' || hostConfig.kind !== 'local') return [];
  const root = isolatedAccountRoot(process.env, app.getPath('userData'));
  const shared = process.env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME;
  if (!root) {
    if (shared && process.env.CODEX_SQLITE_HOME) throw new Error('Invalid shared session profile.');
    return [];
  }
  const overrides = ['cli_auth_credentials_store="file"', 'features.secret_auth_storage=false'];
  if (shared) {
    overrides.push(`sqlite_home=${JSON.stringify(process.env.CODEX_SQLITE_HOME)}`, 'thread_unload_delay_secs=1');
  }
  return overrides;
}

function openLoginBrowser(root, url) {
  const profile = path.join(root, 'login-browser');
  fs.mkdirSync(profile, { mode: 0o700, recursive: true });
  if (!privateDirectory(profile)) throw new Error('Expected a private login browser profile.');
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
    .find(browser => fs.existsSync(browser));
  if (!chrome) throw new Error('A Chromium browser is required for this login.');
  const proxy = process.argv.find(arg => arg.startsWith('--proxy-server='));
  const args = ['--no-first-run', '--no-default-browser-check', '--disable-sync',
    `--user-data-dir=${profile}`, ...(proxy ? [proxy] : []), url];
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function openAccountMenu(connections, hostId, window, locale) {
  if (connections.cpnAccountMenuOpen || connections.cpnQuotaMenuOpen) {
    throw new Error('Another account operation is in progress.');
  }
  const { app, BrowserWindow, dialog, Menu } = require('electron');
  const root = isolatedAccountRoot(process.env, app.getPath('userData'));
  if (!root || hostId !== 'local') throw new Error('Account switching requires an independent desktop profile.');
  connections.cpnAccountMenuOpen = true;
  try {
    const client = connections.getConnection(hostId);
    const codexHome = path.join(root, 'codex');
    if (client.hostConfig.id !== 'local' || client.hostConfig.kind !== 'local' ||
        await client.codexHome() !== process.env.CODEX_HOME) throw new Error('Unmatched local account profile.');
    const handoff = process.env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME
      ? require('./chat-pane-navigator-native-handoff.cjs') : null;
    connections.cpnAccountSwitcher ??= createAccountSwitcher({
      electron: { dialog, Menu, shell: { openExternal: url => openLoginBrowser(root, url) } },
      clients: () => connections.getAllHostIds().map(id => connections.getConnection(id)),
      getSharedTopics: hostId => hostId === 'cpn-cli-quota' ? handoff?.visibleCliTopics() ?? [] : null,
      home: codexHome,
    });
    await connections.cpnAccountSwitcher.open(
      client, window.browserWindow ?? BrowserWindow.fromWebContents(window.webContents), locale);
  } finally {
    connections.cpnAccountMenuOpen = false;
  }
}

module.exports = { accountFileOverrides, isolatedAccountRoot, openAccountMenu };

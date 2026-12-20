'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createConnection } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { sharedSessionHome } = require('./shared-session-home.cjs');

const CLI_HOST = 'cpn-cli-quota';
const contexts = new WeakMap();
const adopting = new Set();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sources = ['local', CLI_HOST];
const rpcTimeout = { timeoutMs: 8000 };
const sourceBoundMethods = new Set([
  'turn/start', 'turn/steer', 'review/start',
  'thread/resume', 'thread/fork', 'thread/compact/start', 'thread/goal/set', 'thread/goal/clear',
  'thread/archive', 'thread/unarchive', 'thread/delete', 'thread/name/set', 'thread/section/move',
]);
let currentRegistry;
let savedSources;
let pendingConnection;
let presentQuotaDialog;

function preferenceFile() {
  const root = process.env.CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT;
  if (!root || (process.env.CODEX_HOME !== path.join(root, 'codex') &&
      !sharedSessionHome(process.env))) return null;
  const info = fs.lstatSync(root);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 ||
      fs.realpathSync(root) !== root) return null;
  return path.join(root, 'codex-quota-sources.json');
}

function readSources(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return new Map();
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 || info.nlink !== 1) {
    throw new Error('The quota preference file is not private.');
  }
  const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(entries) || !entries.every(pair => Array.isArray(pair) &&
      pair.length === 2 && uuid.test(pair[0]) && sources.includes(pair[1]))) {
    throw new Error('Invalid quota preferences.');
  }
  return new Map(entries);
}

function preferences() {
  if (!savedSources) {
    try {
      const file = preferenceFile();
      savedSources = file ? readSources(file) : new Map();
    } catch {
      savedSources = new Map();
    }
  }
  return [...savedSources];
}

function rememberSource(threadId, hostId) {
  const file = preferenceFile();
  if (!file) throw new Error('A private desktop profile is required.');
  const next = readSources(file);
  next.set(threadId, hostId);
  const dir = fs.mkdtempSync(path.join(path.dirname(file), '.quota-sources-'));
  const staged = path.join(dir, 'sources.json');
  try {
    fs.writeFileSync(staged, JSON.stringify([...next]), { mode: 0o600, flag: 'wx' });
    fs.renameSync(staged, file);
    savedSources = next;
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

function matchesTurnSource(hostId, request, readLatest = false) {
  if (!sourceBoundMethods.has(request.method)) return true;
  const threadId = request.params?.threadId;
  if (!uuid.test(threadId ?? '')) return true;
  try {
    if (readLatest) {
      const file = preferenceFile();
      const selected = file ? readSources(file).get(threadId) : null;
      return selected == null || selected === hostId;
    }
    preferences();
    const selected = savedSources.get(threadId);
    return selected == null || selected === hostId;
  } catch {
    return false;
  }
}

function guardLocal(connection, NotSentError) {
  const send = connection.send.bind(connection);
  connection.send = (data, ...args) => {
    if (!matchesTurnSource('local', JSON.parse(data), true)) {
      throw new NotSentError('This conversation uses the main CLI account.');
    }
    return send(data, ...args);
  };
  return connection;
}

function publishPreferences() {
  const { BrowserWindow } = require('electron');
  const entries = preferences();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const url = win.webContents.getURL();
    if (/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(url)) {
      win.webContents.send('cpn-quota-preferences', entries);
    }
  }
}

function controlSocket() {
  const home = sharedSessionHome(process.env);
  if (!home) return null;
  try {
    const directory = path.join(home, 'app-server-control');
    const link = path.join(directory, 'app-server-control.sock');
    const socket = fs.realpathSync(link);
    const owner = process.getuid();
    const privateDirectory = name => {
      const info = fs.lstatSync(name);
      return info.isDirectory() && info.uid === owner && (info.mode & 0o077) === 0;
    };
    const info = fs.statSync(socket);
    return privateDirectory(directory) && privateDirectory(path.dirname(socket)) &&
      info.isSocket() && info.uid === owner && (info.mode & 0o077) === 0 ? socket : null;
  } catch {
    return null;
  }
}

// A desktop window can use the CLI's Codex backend, but account and
// configuration mutations belong to the CLI itself.
function allowedRequest(request) {
  if (!Object.hasOwn(request, 'method') || request.method === undefined) return Object.hasOwn(request, 'id');
  if (typeof request.method !== 'string') return false;
  if (request.method === 'getAuthStatus') {
    return request.params?.includeToken !== true && request.params?.refreshToken !== true;
  }
  if (request.method === 'account/read') return request.params?.refreshToken !== true;
  return /^(?:initialize|initialized|account\/rateLimits\/read|account\/usage\/read|model\/list|modelProvider\/list|modelProvider\/capabilities\/read|permissionProfile\/list|collaborationMode\/list|review\/start|config\/read|configRequirements\/read|skills\/list|mcpServerStatus\/list|experimentalFeature\/list|fs\/(?:readFile|getMetadata|readDirectory|watch|unwatch))$/.test(request.method) ||
    /^(?:thread|turn|item|threadGoal|goal)\//.test(request.method);
}

async function connectCli(host, makeTransport, NotSentError) {
  const socket = controlSocket();
  if (!socket) throw new Error('The main CLI app server is not available.');
  const connection = await makeTransport({
    hostConfig: host,
    websocketUrl: 'ws://localhost/',
    createConnection: () => createConnection(socket),
  }).connect();
  const send = connection.send.bind(connection);
  connection.send = (data, ...args) => {
    const request = JSON.parse(data);
    if (!allowedRequest(request)) {
      throw new NotSentError('This operation must be performed in the main CLI.');
    }
    if (!matchesTurnSource(CLI_HOST, request, true)) {
      throw new NotSentError('This conversation uses the independent desktop account.');
    }
    if (request.method === 'thread/resume') {
      // This applies only to the thread resumed by this connection.
      data = JSON.stringify({ ...request, params: { ...request.params,
        config: { ...request.params?.config, thread_unload_delay_secs: 1 } } });
      return send(data, Buffer.byteLength(data), ...args.slice(1));
    }
    return send(data, ...args);
  };
  return connection;
}

function bindQuotaHost(registry, context) {
  const first = !contexts.has(registry);
  contexts.set(registry, context);
  currentRegistry = registry;
  if (first && preferences().some(([, hostId]) => hostId === CLI_HOST)) {
    queueMicrotask(() => prepareVisibleCli().catch(() => {}));
  }
}

function prepareVisibleCli() {
  const context = contexts.get(currentRegistry);
  if (!context || !controlSocket()) return Promise.resolve(null);
  if (!pendingConnection) {
    pendingConnection = context.ensureCli().finally(() => { pendingConnection = null; });
  }
  return pendingConnection;
}

async function readQuotaAccount(hostId) {
  if (!sources.includes(hostId)) return null;
  const registry = currentRegistry;
  const switching = () => registry?.cpnAccountMenuOpen || registry?.cpnAccountSwitcher?.isBusy();
  if (switching()) return null;
  const client = registry?.getMaybeConnection(hostId);
  if (client?.getConnectionState() !== 'connected') return null;
  const { account } = await client.sendAppServerRequest('account/read', { refreshToken: false }, undefined, rpcTimeout);
  if (registry !== currentRegistry || switching()) return null;
  if (account?.type === 'apiKey') return { type: 'apiKey' };
  if (account?.type !== 'chatgpt') return null;
  const label = (value, max) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max) : '';
  return { type: 'chatgpt', email: label(account.email, 254), plan: label(account.planType, 32) };
}

async function openQuotaMenu(win, params, views) {
  if (currentRegistry) await switchThread(currentRegistry, params, { browserWindow: win }, views);
}

function bindQuotaDialog(present) {
  presentQuotaDialog = present;
}

async function readCliUsage(threadId) {
  if (!uuid.test(threadId ?? '')) return null;
  const target = await prepareVisibleCli();
  if (!target) return null;
  const { ordinaryUsageAllowed, rateLimits, rateLimitsByLimitId } = await target.sendAppServerRequest(
    'account/rateLimits/read', { excludeResetCreditDetails: true }, undefined, { timeoutMs: 8000 });
  return { ordinaryUsageAllowed, rateLimits, rateLimitsByLimitId };
}

async function readThread(client, id) {
  const reply = await client.sendAppServerRequest(
    'thread/read', { threadId: id, includeTurns: false }, undefined, rpcTimeout);
  return reply?.thread;
}

async function openWorkspaceReference(wc, ref, mayNavigate) {
  const registry = currentRegistry;
  const context = contexts.get(registry);
  if (!context || !uuid.test(ref?.id ?? '') || !['chat', 'codex'].includes(ref.kind)) {
    throw new Error('当前客户端无法恢复该会话');
  }
  let host = 'local';
  if (ref.kind === 'codex') {
    preferences();
    host = savedSources.get(ref.id) ?? 'local';
    const remote = host === CLI_HOST ? await prepareVisibleCli() : null;
    const thread = host === CLI_HOST
      ? (remote ? await readThread(remote, ref.id) : null)
      : (await context.readLocal(ref.id))?.thread;
    if (!thread || thread.cwd !== process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT) {
      throw new Error('找不到该项目的会话，或当前后端尚未连接');
    }
    if (thread.status?.type === 'active') throw new Error('该会话正在运行，请在原窗口继续');
  }
  if (!await mayNavigate() || registry !== currentRegistry ||
      registry.cpnAccountMenuOpen || registry.cpnAccountSwitcher?.isBusy()) {
    throw new Error('账号或窗格已经变化，请重新选择');
  }
  context.navigate(wc, ref.id, host, ref.kind);
}

async function rememberVisibleCliTopics(threadIds, isStillVisible) {
  const target = await prepareVisibleCli();
  if (!target) return;
  preferences();
  for (const threadId of new Set(threadIds)) {
    if (!uuid.test(threadId) || savedSources.has(threadId) || adopting.has(threadId)) continue;
    adopting.add(threadId);
    try {
      const thread = await readThread(target, threadId);
      if (thread?.cwd === process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT &&
          isStillVisible(threadId) && !savedSources.has(threadId)) {
        rememberSource(threadId, CLI_HOST);
        publishPreferences();
      }
    } catch {
      // One unreadable thread must not prevent adopting the remaining visible CLI topics.
    } finally {
      adopting.delete(threadId);
    }
  }
}

async function waitUntil(check, timeout = 6000) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return true;
    await delay(200);
  } while (Date.now() < deadline);
  return false;
}

async function switchThread(registry, params, window, views) {
  const { threadId, hostId } = params;
  if (registry.cpnAccountMenuOpen || registry.cpnAccountSwitcher?.isBusy() || registry.cpnQuotaMenuOpen ||
      !uuid.test(threadId ?? '') || !sources.includes(hostId)) return;
  const { dialog, BrowserWindow } = require('electron');
  const owner = window.browserWindow ?? BrowserWindow.fromWebContents(window.webContents);
  if (!owner || owner.isDestroyed() || !contexts.has(registry) ||
      !views.windowShowsTopic(owner.id, threadId, hostId)) return;
  const context = contexts.get(registry);
  const cli = hostId === CLI_HOST;
  const cn = params.locale?.startsWith?.('zh');
  const title = cn ? 'Codex 额度来源' : 'Codex usage source';
  const localName = cn ? '独立桌面账号' : 'Independent desktop account';
  const cliName = cn ? '主 CLI 账号' : 'Main CLI account';
  const present = options => presentQuotaDialog ? presentQuotaDialog(owner, options) : dialog.showMessageBox(owner, options);
  const warn = detail => present({ type: 'warning', message: title, detail });
  registry.cpnQuotaMenuOpen = true;
  let stage = 'source';
  let leftSource = false;
  try {
    const reply = await present({
      type: 'question', message: title,
      detail: cn ? `当前会话使用${cli ? cliName : localName}的额度。` :
        `This conversation uses ${cli ? cliName : localName}.`,
      buttons: [cli ? localName : cliName, cn ? '取消' : 'Cancel'],
      defaultId: 1, cancelId: 1, noLink: true,
    });
    if (reply?.response !== 0 || owner.isDestroyed() || !views.windowShowsTopic(owner.id, threadId, hostId)) return;
    const source = registry.getMaybeConnection(hostId);
    const cliUnavailable = cli && (!controlSocket() || source?.getConnectionState() !== 'connected');
    const thread = await readThread(cliUnavailable ? registry.getConnection('local') : source, threadId);
    if (thread?.cwd !== process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT) {
      return await warn(cn ? '此工作区尚未接入额度切换。' : 'This workspace is not configured for usage switching.');
    }
    if (thread.status?.type === 'active' || views.countViews(threadId) !== 1) {
      return await warn(cn ? '请等当前任务完成，并关闭同一会话的其他桌面视图。' :
        'Wait for this task to finish and close any other desktop view of the conversation.');
    }
    if (!cli) {
      stage = 'connection';
      if (!controlSocket()) throw new Error('CLI app server unavailable.');
      const target = await prepareVisibleCli();
      if (!target) throw new Error('CLI app server unavailable.');
      stage = 'identity';
      const account = await target.sendAppServerRequest('account/read', { refreshToken: false }, undefined, rpcTimeout);
      if (account?.account?.type !== 'chatgpt') throw new Error('CLI ChatGPT login unavailable.');
      stage = 'destination';
      const existing = await readThread(target, threadId);
      if (existing?.status?.type !== 'notLoaded') {
        return await warn(cn ? '请先在 CLI 中离开这个会话，等它释放后再切换。' :
          'Leave this conversation in the CLI and wait for it to unload before switching.');
      }
    }
    if (!views.windowShowsTopic(owner.id, threadId, hostId) || views.countViews(threadId) !== 1) return;
    if (!cliUnavailable) {
      stage = 'release';
      // A visible native conversation may immediately re-subscribe. Leave its
      // route before asking the app server to unload it and release the writer.
      context.navigate(owner.webContents, null, 'local');
      leftSource = true;
      if (!await waitUntil(() => views.countViews(threadId) === 0, 3000)) {
        throw new Error('The original conversation is still visible.');
      }
      if ((await readThread(source, threadId))?.status?.type === 'active') {
        throw new Error('The conversation started running.');
      }
      await source.sendAppServerRequest('thread/unsubscribe', { threadId }, undefined, rpcTimeout);
      if (!await waitUntil(async () => (await readThread(source, threadId))?.status?.type === 'notLoaded')) {
        throw new Error('The original app server is still using the conversation.');
      }
    }
    // If the CLI connection is unavailable, the user can still explicitly
    // choose the desktop source. Native resume must acquire the same writer lock.
    if (!owner.isDestroyed()) {
      const target = cli ? 'local' : CLI_HOST;
      rememberSource(threadId, target);
      publishPreferences();
      context.navigate(owner.webContents, threadId, target);
    }
  } catch {
    if (!owner.isDestroyed()) {
      if (leftSource) context.navigate(owner.webContents, threadId, hostId);
      const authUnavailable = stage === 'connection' || stage === 'identity';
      await warn(authUnavailable
        ? (cn ? '无法连接已登录的主 CLI。请确认主 CLI 的本地后端正在运行。' :
          'Could not connect to a signed-in CLI. Check that its local app server is running.')
        : (cn ? '未能切换这个会话。请确认会话已空闲后重试。' :
          'Could not switch this conversation. Confirm it is idle and try again.'));
    }
  } finally {
    registry.cpnQuotaMenuOpen = false;
  }
}

module.exports = {
  CLI_HOST, allowedRequest, bindQuotaHost, connectCli, controlSocket, guardLocal, matchesTurnSource,
  preferences, prepareVisibleCli, readCliUsage, rememberVisibleCliTopics, switchThread,
  openWorkspaceReference, openQuotaMenu, readQuotaAccount, bindQuotaDialog,
};

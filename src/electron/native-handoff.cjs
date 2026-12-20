'use strict';

const { execFile } = require('node:child_process');
const { isAbsolute } = require('node:path');
const { promisify } = require('node:util');

const runGit = promisify(execFile);
const viewers = new Map();
const scheduled = new Map();
const CLI_HOST = 'cpn-cli-quota';
let connections;
let unsubscribeInactive;

function bindConnection(registry, unsubscribe) {
  connections = registry;
  unsubscribeInactive = unsubscribe;
}

async function workspacePrincipal() {
  const registry = connections;
  if (!registry || registry.cpnAccountMenuOpen || registry.cpnAccountSwitcher?.isBusy()) return null;
  const account = await registry.getConnection('local').getAuthenticatedPrincipal();
  if (registry !== connections || registry.cpnAccountMenuOpen || registry.cpnAccountSwitcher?.isBusy()) return null;
  return account?.accountId && account.userId ? account : null;
}

function isVisible(id) {
  return [...viewers.values()].some(ids => ids.has(id));
}

function countViews(id) {
  return [...viewers.values()].filter(ids => ids.has(id) || ids.has(CLI_HOST + ':' + id)).length;
}

function windowShowsTopic(windowId, id, hostId) {
  return viewers.get(windowId)?.has(hostId === CLI_HOST ? CLI_HOST + ':' + id : id) === true;
}

function visibleCliTopics() {
  const prefix = CLI_HOST + ':';
  return [...new Set([...viewers.values()].flatMap(ids =>
    [...ids].filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length))))];
}

function scheduleRelease(id, delay = 800) {
  if (scheduled.has(id)) return;
  const timer = setTimeout(() => {
    scheduled.delete(id);
    releaseInactiveTopic(id).catch(() => {});
  }, delay);
  timer.unref();
  scheduled.set(id, timer);
}

async function sharesProjectDirectory(cwd, project) {
  if (cwd === project) return true;
  if (!isAbsolute(cwd || '') || !isAbsolute(project || '')) return false;
  const readLocation = directory => runGit('git', ['--no-optional-locks', '-C', directory,
    'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-prefix'], {
    timeout: 2000,
    env: { ...process.env, GIT_DIR: undefined, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined },
  });
  try {
    const [actual, configured] = await Promise.all([readLocation(cwd), readLocation(project)]);
    // Git returns its common directory and the path within the checkout.
    return actual.stdout === configured.stdout;
  } catch {
    return false;
  }
}

async function releaseInactiveTopic(key) {
  const registry = connections;
  if (!registry || isVisible(key)) return;
  const prefix = CLI_HOST + ':';
  const cli = key.startsWith(prefix);
  const id = cli ? key.slice(prefix.length) : key;
  const host = cli ? CLI_HOST : 'local';
  const client = registry.getConnection(host);
  const home = cli ? process.env.CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME : process.env.CODEX_HOME;
  if (!home || client.hostConfig.kind !== 'local' || await client.codexHome() !== home) return;
  const { thread } = await client.sendAppServerRequest('thread/read', { threadId: id, includeTurns: false });
  const project = process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT;
  const status = thread?.status?.type;
  if (!project || !['active', 'idle', 'systemError'].includes(status) || isVisible(key) ||
      !await sharesProjectDirectory(thread.cwd, project) || registry !== connections || isVisible(key)) return;
  if (status === 'active') {
    scheduleRelease(key, 2500);
    return;
  }
  await unsubscribeInactive(host, id);
}

function updateVisibleTopics(windowId, topics) {
  const previous = viewers.get(windowId);
  const next = new Set(topics);
  if (next.size) viewers.set(windowId, next);
  else viewers.delete(windowId);
  for (const id of next) {
    clearTimeout(scheduled.get(id));
    scheduled.delete(id);
  }
  for (const id of previous ?? []) {
    if (!isVisible(id)) scheduleRelease(id);
  }
}

module.exports = { bindConnection, countViews, updateVisibleTopics, visibleCliTopics, windowShowsTopic, workspacePrincipal };

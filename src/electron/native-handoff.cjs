'use strict';

const viewers = new Map();
const scheduled = new Map();
const CLI_HOST = 'cpn-cli-quota';
let connections;

function bindConnection(registry) {
  connections = registry;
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

async function releaseInactiveTopic(key) {
  if (!connections || isVisible(key)) return;
  const prefix = CLI_HOST + ':';
  const cli = key.startsWith(prefix);
  const id = cli ? key.slice(prefix.length) : key;
  const client = connections.getConnection(cli ? CLI_HOST : 'local');
  const home = cli ? process.env.CODEX_SQLITE_HOME : process.env.CODEX_HOME;
  if (!home || client.hostConfig.kind !== 'local' || await client.codexHome() !== home) return;
  const { thread } = await client.sendAppServerRequest('thread/read', { threadId: id, includeTurns: false });
  if (!thread || thread.cwd !== process.env.CHAT_PANE_NAVIGATOR_CLI_PROJECT || isVisible(key)) return;
  if (thread.status?.type === 'active') {
    scheduleRelease(key, 2500);
    return;
  }
  if (['idle', 'systemError'].includes(thread.status?.type)) {
    await client.sendAppServerRequest('thread/unsubscribe', { threadId: id });
  }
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

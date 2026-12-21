import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import quota from '../src/electron/quota-source.cjs';
import { composerQuotaFromCli } from '../src/renderer/quota-usage.js';

const requireFromQuotaSource = createRequire(new URL('../src/electron/quota-source.cjs', import.meta.url));

test('CLI-backed turns and limit reads cannot change or export the CLI login', () => {
  for (const method of ['initialize', 'initialized', 'thread/resume', 'turn/start', 'account/rateLimits/read']) {
    assert.equal(quota.allowedRequest({ method }), true, method);
  }
  assert.equal(quota.allowedRequest({ method: 'account/read', params: { refreshToken: false } }), true);
  assert.equal(quota.allowedRequest({ id: 3, result: { decision: 'decline' } }), true);
  for (const request of [
    { method: 'getAuthStatus', params: { includeToken: true } },
    { method: 'getAuthStatus', params: { refreshToken: true } },
    { method: 'account/read', params: { refreshToken: true } },
    { method: 'account/logout' },
    { method: 'account/login/start' },
    { method: 'account/login/cancel' },
    { method: 'config/value/write' },
    { method: 'config/batchWrite' },
    { id: 4, method: 123 },
  ]) assert.equal(quota.allowedRequest(request), false, String(request.method));
});

test('desktop CLI transport stages attachments without giving either client general filesystem writes', async t => {
  const profile = mkdtempSync(path.join(tmpdir(), 'cpn-cli-attachments-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const home = path.join(profile, 'codex');
  const main = path.join(profile, 'main');
  const control = path.join(main, 'app-server-control');
  const socket = path.join(control, 'app-server-control.sock');
  mkdirSync(control, { recursive: true, mode: 0o700 });
  const server = createServer();
  await new Promise(resolve => server.listen(socket, resolve));
  t.after(() => server.close());
  chmodSync(socket, 0o600);
  const module = { exports: {} };
  runInNewContext(readFileSync(new URL('../src/electron/quota-source.cjs', import.meta.url), 'utf8'), {
    module, require: requireFromQuotaSource,
    process: { getuid: process.getuid, env: {
      CODEX_HOME: home, CODEX_SQLITE_HOME: main, CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT: profile,
      CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME: main,
    } },
  });
  const sent = [];
  const connect = () => module.exports.connectCli({}, () => ({
    connect: async () => ({ send(data, size) {
      assert.equal(size, Buffer.byteLength(data));
      const req = JSON.parse(data);
      sent.push(req.method);
      const dest = req.params?.path;
      if (req.method === 'fs/createDirectory') mkdirSync(dest, { recursive: true });
      if (req.method === 'fs/writeFile') writeFileSync(dest, req.params.dataBase64, { flag: 'wx' });
      if (req.method === 'fs/remove') rmSync(dest, { recursive: true });
    } }),
  }), Error);
  const cli = await connect();
  const send = (method, params, transport = cli) => {
    const data = JSON.stringify({ id: 1, method, params });
    transport.send(data, Buffer.byteLength(data));
  };
  const root = path.join(main, 'attachments');
  const dir = path.join(root, '01234567-89ab-4def-8123-456789abcdef');
  const historic = path.join(root, '11234567-89ab-4def-8123-456789abcdef');
  const write = { path: path.join(dir, '截图.png'), dataBase64: 'aW1hZ2U=' };
  const remove = { path: dir, recursive: true, force: true };
  const blocked = /must be performed in the main CLI/;
  assert.throws(() => send('fs/writeFile', write), blocked);
  assert.throws(() => send('fs/createDirectory', { path: main + '/sessions/01234567-89ab-4def-8123-456789abcdef' }), blocked);
  send('fs/createDirectory', { path: dir, recursive: true });
  assert.throws(() => send('fs/writeFile', { ...write, path: dir + '/../pasted-text-attachments.json' }), blocked);
  assert.throws(() => send('fs/writeFile', { ...write, environmentId: 'elsewhere' }), blocked);
  const linked = path.join(dir, 'linked');
  symlinkSync(path.join(main, 'auth.json'), linked);
  assert.throws(() => send('fs/writeFile', { ...write, path: linked }), blocked);
  const otherConnection = await connect();
  assert.throws(() => send('fs/writeFile', write, otherConnection), blocked);
  send('fs/writeFile', write);
  assert.equal(readFileSync(write.path, 'utf8'), write.dataBase64);
  assert.throws(() => send('fs/writeFile', write), blocked);
  mkdirSync(historic);
  assert.throws(() => send('fs/createDirectory', { path: historic, recursive: true }), blocked);
  assert.throws(() => send('fs/remove', { ...remove, path: historic }), blocked);
  assert.throws(() => send('fs/remove', remove, otherConnection), blocked);
  assert.throws(() => send('account/logout', {}), blocked);
  assert.throws(() => send('config/value/write', {}), blocked);
  send('fs/remove', remove);
  const threadId = '018cc251-f400-7000-8000-000000000001'; // 2024-01-01 UTC
  const visualizationRoot = path.join(main, 'visualizations');
  const visualizationPath = path.join(visualizationRoot, '2024/01/01', threadId);
  mkdirSync(visualizationRoot);
  symlinkSync(root, path.join(visualizationRoot, '2024'));
  assert.throws(() => send('fs/createDirectory', { path: visualizationPath }), blocked);
  rmSync(path.join(visualizationRoot, '2024'));
  assert.throws(() => send('fs/createDirectory', { path: visualizationPath.replace('/01/01/', '/01/02/') }), blocked);
  send('fs/createDirectory', { path: visualizationPath, recursive: true });
  send('fs/createDirectory', { path: visualizationPath, recursive: true });
  assert.throws(() => send('fs/writeFile', { ...write, path: path.join(visualizationPath, 'file.png') }), blocked);
  assert.throws(() => send('fs/remove', { ...remove, path: visualizationPath }), blocked);
  send('turn/start', { threadId });
  assert.deepEqual(sent, [
    'fs/createDirectory', 'fs/writeFile', 'fs/remove', 'fs/createDirectory', 'fs/createDirectory', 'turn/start',
  ]);
  for (const method of ['fs/createDirectory', 'fs/writeFile', 'fs/remove']) {
    assert.equal(module.exports.allowedRequest({ method, params: { path: dir } }), false);
  }
});

test('quota label reads only display fields from the selected, already connected account', async () => {
  const module = { exports: {} };
  runInNewContext(readFileSync(new URL('../src/electron/quota-source.cjs', import.meta.url), 'utf8'), {
    module, require: requireFromQuotaSource, process: { env: {} },
  });
  const source = module.exports;
  const hosts = [
    ['local', { email: 'desktop@example.invalid', planType: 'plus' }],
    [quota.CLI_HOST, { email: 'cli@example.invalid', planType: 'pro' }],
  ];
  const requests = [];
  source.bindQuotaHost({ getMaybeConnection(host) {
    const account = hosts.find(([hostId]) => hostId === host)?.[1];
    return account && { getConnectionState: () => 'connected', async sendAppServerRequest(method, params) {
      requests.push([host, method, { ...params }]);
      return { account: { type: 'chatgpt', ...account, token: 'fixture-secret' } };
    } };
  } }, { ensureCli: () => assert.fail('Hover must not start a connection') });
  for (const [host, account] of hosts) {
    assert.deepEqual({ ...await source.readQuotaAccount(host) }, { type: 'chatgpt', email: account.email, plan: account.planType });
  }
  assert.equal(await source.readQuotaAccount('remote'), null);
  assert.deepEqual(requests, hosts.map(([host]) => [host, 'account/read', { refreshToken: false }]));
});

test('a waiting workspace reference never navigates on a replaced account registry', async () => {
  const module = { exports: {} };
  runInNewContext(readFileSync(new URL('../src/electron/quota-source.cjs', import.meta.url), 'utf8'), {
    module, require: requireFromQuotaSource, process: { env: {} },
  });
  const source = module.exports;
  const { promise, resolve } = Promise.withResolvers();
  const old = { navigate() { assert.fail('The previous account registry cannot navigate'); } };
  source.bindQuotaHost({}, old);
  const pending = source.openWorkspaceReference({}, { kind: 'chat', id: '01234567-89ab-cdef-0123-456789abcdef' }, () => promise);
  source.bindQuotaHost({}, { navigate() { assert.fail('A new account must open its own workspace'); } });
  resolve(true);
  await assert.rejects(pending, /账号或窗格已经变化/);
});

test('a saved per-thread source rejects a stale desktop submission', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'cpn-source-'));
  const previous = { root:process.env.CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT, home:process.env.CODEX_HOME };
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
    for (const [key, value] of [['CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT', previous.root], ['CODEX_HOME', previous.home]]) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT = directory;
  process.env.CODEX_HOME = path.join(directory, 'codex');
  const threadId = '01234567-89ab-cdef-0123-456789abcdef';
  writeFileSync(path.join(directory, 'codex-quota-sources.json'),
    JSON.stringify([[threadId, 'cpn-cli-quota']]), { mode: 0o600 });
  const request = { method: 'turn/start', params: { threadId } };
  assert.equal(quota.matchesTurnSource('local', request), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'turn/addUserMessage' }), false);
  assert.equal(quota.matchesTurnSource('cpn-cli-quota', request), true);
  assert.equal(quota.matchesTurnSource('durable', request), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/fork' }), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/compact/start' }), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/goal/set' }), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/delete' }), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/archive' }), true);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/unarchive' }), true);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/name/set' }), false);
  assert.equal(quota.matchesTurnSource('local', { ...request, params: { threadId: 'other' } }), true);
  assert.equal(quota.matchesTurnSource('local', { ...request, method: 'thread/read' }), true);

  const messages = [];
  const transport = quota.guardLocal({ send(data) { messages.push(JSON.parse(data)); } }, Error);
  assert.throws(() => transport.send(JSON.stringify(request)), /main CLI account/);
  assert.deepEqual(messages, []);
  writeFileSync(path.join(directory, 'codex-quota-sources.json'), JSON.stringify([[threadId, 'local']]));
  transport.send(JSON.stringify(request));
  assert.deepEqual(messages, [request]);
});

test('CLI usage preserves only the windows and model limits returned by its backend', () => {
  const primary = { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 };
  const cli = composerQuotaFromCli({
    ordinaryUsageAllowed: true,
    rateLimits: { primary, secondary: null, limitName: 'codex' },
    rateLimitsByLimitId: {
      codex: { primary, secondary: null },
      model: { limitName: 'Model-Limit', normalModelSlug: 'model', primary: { ...primary, usedPercent: 80 } },
    },
  });
  assert.equal(cli.rate_limit.primary_window.limit_window_seconds, 18000);
  assert.equal(cli.rate_limit.primary_window.used_percent, 12);
  assert.equal(cli.rate_limit.secondary_window, null);
  assert.equal(cli.additional_rate_limits[0].rate_limit.primary_window.used_percent, 80);
  assert.equal(cli.additional_rate_limits[0].limit_name, 'model');
  assert.equal(composerQuotaFromCli(null), null);
});

test('an explicit switch back to desktop succeeds when the CLI daemon is disconnected', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'cpn-quota-offline-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const threadId = '01234567-89ab-cdef-0123-456789abcdef';
  const preferencesFile = path.join(directory, 'codex-quota-sources.json');
  writeFileSync(preferencesFile, JSON.stringify([[threadId, 'cpn-cli-quota']]), { mode: 0o600 });
  const events = [];
  const prompts = [];
  const owner = {
    id: 7, isDestroyed: () => false,
    webContents: { getURL: () => 'app://-/index.html', send: channel => events.push(channel) },
  };
  const thirdParty = { isDestroyed: () => false,
    webContents: { getURL: () => 'https://example.invalid', send: () => assert.fail() } };
  const native = requireFromQuotaSource;
  const module = { exports: {} };
  runInNewContext(readFileSync(new URL('../src/electron/quota-source.cjs', import.meta.url), 'utf8'), {
    module,
    require: name => name === 'electron' ? {
      BrowserWindow: { getAllWindows: () => [owner, thirdParty] },
      dialog: { showMessageBox: () => assert.fail('the quota dialog must use the workspace presenter') },
    } : native(name),
    process: { getuid: process.getuid,
      env: { CODEX_HOME: path.join(directory, 'codex'), CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT: directory,
        CHAT_PANE_NAVIGATOR_CLI_PROJECT: '/fixture/project' } },
    queueMicrotask,
  });
  const local = { async sendAppServerRequest(method, params) {
    assert.equal(method, 'thread/read');
    assert.equal(params.threadId, threadId);
    events.push(method);
    return { thread: { cwd: '/fixture/project', status: { type: 'notLoaded' } } };
  } };
  const registry = {
    getMaybeConnection: () => undefined,
    getConnection: host => { assert.equal(host, 'local'); return local; },
  };
  module.exports.bindQuotaHost(registry, {
    ensureCli: async () => assert.fail(),
    navigate: (_, id, host) => { assert.equal(id, threadId); events.push(host); },
  });
  module.exports.bindQuotaDialog(async (requestingWindow, options) => {
    assert.equal(requestingWindow, owner);
    prompts.push(options.type);
    return { response: 0 };
  });
  const params = { threadId, hostId: 'cpn-cli-quota' };
  const views = { windowShowsTopic: () => false, countViews: () => 1 };
  await module.exports.switchThread(registry, params, { browserWindow: owner }, views);
  assert.deepEqual(events, []);
  assert.deepEqual(prompts, []);
  views.windowShowsTopic = (id, candidate, host) => id === owner.id && candidate === threadId && host === params.hostId;
  await module.exports.switchThread(registry, params, { browserWindow: owner }, views);
  assert.deepEqual(events, ['thread/read', 'cpn-quota-preferences', 'local']);
  assert.deepEqual(prompts, ['question']);
  assert.deepEqual(JSON.parse(readFileSync(preferencesFile, 'utf8')), [[threadId, 'local']]);
});

test('rememberVisibleCliTopics continues after a single thread read failure', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'cpn-quota-batch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const firstId = '01234567-89ab-cdef-0123-456789abcdef';
  const secondId = 'fedcba98-7654-3210-fedc-ba9876543210';
  const preferencesFile = path.join(directory, 'codex-quota-sources.json');
  const controlDir = path.join(directory, 'main', 'app-server-control');
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  const sockPath = path.join(controlDir, 'app-server-control.sock');
  const server = createServer();
  await new Promise(resolve => server.listen(sockPath, resolve));
  chmodSync(sockPath, 0o600);
  t.after(() => server.close());
  const native = requireFromQuotaSource;
  const module = { exports: {} };
  runInNewContext(readFileSync(new URL('../src/electron/quota-source.cjs', import.meta.url), 'utf8'), {
    module,
    require: name => name === 'electron' ? {
      BrowserWindow: { getAllWindows: () => [] },
    } : native(name),
    process: { getuid: process.getuid,
      env: { CODEX_HOME: path.join(directory, 'codex'), CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT: directory,
        CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME: path.join(directory, 'main'),
        CODEX_SQLITE_HOME: path.join(directory, 'main'),
        CHAT_PANE_NAVIGATOR_CLI_PROJECT: '/fixture/project' } },
    queueMicrotask,
  });
  const cli = {
    async sendAppServerRequest(method, { threadId }) {
      assert.equal(method, 'thread/read');
      if (threadId === firstId) throw new Error('transient timeout');
      return { thread: { cwd: '/fixture/project' } };
    },
  };
  module.exports.bindQuotaHost({}, { ensureCli: async () => cli, navigate() {} });
  await module.exports.rememberVisibleCliTopics([firstId, secondId], () => true);
  assert.deepEqual(JSON.parse(readFileSync(preferencesFile, 'utf8')), [[secondId, 'cpn-cli-quota']]);
});

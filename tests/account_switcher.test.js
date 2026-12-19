import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import accountMenu from '../src/electron/account-switcher.cjs';
import runtime from '../src/electron/account-switcher-runtime.cjs';

function profile(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'cpn-account-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codex = path.join(root, 'codex');
  const desktop = path.join(root, 'desktop');
  mkdirSync(codex, { mode: 0o700 });
  mkdirSync(desktop, { mode: 0o700 });
  const env = {
    CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT: root,
    CODEX_HOME: codex,
    CODEX_ELECTRON_USER_DATA_PATH: desktop,
    CODEX_APP_SERVER_FORCE_CLI: '1',
  };
  return { root, codex, desktop, env };
}

test('account menu accepts only the dedicated local desktop and credential paths', t => {
  const { root, desktop, env } = profile(t);
  const { isolatedAccountRoot } = accountMenu;
  assert.equal(isolatedAccountRoot(env, desktop), root);
  assert.equal(isolatedAccountRoot({}, desktop), null);
  assert.equal(isolatedAccountRoot(env, path.join(root, 'other-desktop')), null);
  assert.equal(isolatedAccountRoot({ ...env, CODEX_HOME: path.join(root, 'other-codex') }, desktop), null);
  assert.equal(isolatedAccountRoot({ ...env, CODEX_APP_SERVER_WS_URL: 'ws://127.0.0.1:1234' }, desktop), null);
  chmodSync(desktop, 0o755);
  assert.equal(isolatedAccountRoot(env, desktop), null);
});

test('a shared credential file is rejected before enabling the account menu', t => {
  const { root, codex, desktop, env } = profile(t);
  const shared = path.join(root, 'separate-cli-auth.json');
  writeFileSync(shared, 'synthetic main account', { mode: 0o600 });
  linkSync(shared, path.join(codex, 'auth.json'));
  assert.equal(accountMenu.isolatedAccountRoot(env, desktop), null);
  assert.equal(readFileSync(shared, 'utf8'), 'synthetic main account');
});

function fakeAuth(id) {
  const token = claims => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
  return JSON.stringify({ auth_mode: 'chatgpt', tokens: {
    account_id: `account-${id}`,
    id_token: token({ sub: `user-${id}`, email: `${id}@example.invalid` }),
    access_token: token({ 'https://api.openai.com/auth': { account_id: `account-${id}`, user_id: `user-${id}` } }),
    refresh_token: `fixture-refresh-${id}`,
  } });
}

test('adding, switching both ways and failed switch recovery keep startup credentials scoped', async t => {
  const { root, codex } = profile(t);
  const cli = path.join(root, 'separate-cli-auth.json');
  writeFileSync(cli, 'synthetic main account', { mode: 0o600 });
  const auth = path.join(codex, 'auth.json');
  writeFileSync(auth, fakeAuth('first'), { mode: 0o600 });
  let active = 'first';
  let failSecond = false;
  let notify;
  let choice = 'add';
  let visibleShared = [];
  const cliReads = [];
  const errors = [];
  const client = {
    hostConfig: { id: 'local' },
    getPendingRequestCount: async () => 0,
    getAuthenticatedPrincipal: async () => ({ accountId: `account-${active}`, userId: `user-${active}` }),
    registerInternalNotificationHandler: callback => { notify = callback; return () => { notify = null; }; },
    restart: async () => {
      const id = JSON.parse(readFileSync(auth)).tokens.account_id.slice(8);
      if (failSecond && id === 'second') throw new Error('simulated reconnect failure');
      active = id;
    },
    sendAppServerRequest: async method => {
      if (method === 'thread/loaded/list') return { data: [], nextCursor: null };
      if (method === 'account/read') return {};
      assert.equal(method, 'account/login/start');
      return { type: 'chatgpt', loginId: 'fixture', authUrl: 'https://auth.openai.com/oauth/authorize' };
    },
  };
  const cliClient = {
    hostConfig: { id: 'cpn-cli-quota' },
    getPendingRequestCount: async () => 0,
    async sendAppServerRequest(method, { threadId }) {
      assert.equal(method, 'thread/read');
      cliReads.push(threadId);
      return { thread: { status: { type: 'idle' } } };
    },
  };
  const electron = {
    Menu: { buildFromTemplate: entries => ({ popup: ({ callback }) => {
      const item = entries.find(entry => entry.value === choice || entry.label?.startsWith(`${choice}@`));
      assert.ok(item);
      item.click();
      callback();
    } }) },
    shell: { openExternal: async () => {
      writeFileSync(auth, fakeAuth('second'));
      active = 'second';
      notify({ method: 'account/login/completed', params: { loginId: 'fixture', success: true } });
    } },
    dialog: { showMessageBox: async settings => {
      if (settings.type === 'error') errors.push(settings.detail);
      return { response: 0 };
    } },
  };
  const key = randomBytes(32).toString('hex');
  const switcher = runtime.createAccountSwitcher({
    home: codex, electron, clients: () => [client, cliClient],
    getSharedTopics: host => host === 'cpn-cli-quota' ? visibleShared : null,
    runSecretTool: async () => ({ code: 0, stdout: key }),
  });
  await switcher.open(client);
  assert.equal(active, 'second');
  assert.deepEqual(cliReads, []);
  visibleShared = ['visible-cli-thread'];
  choice = 'first';
  await switcher.open(client);
  assert.equal(active, 'first');
  assert.deepEqual(cliReads, ['visible-cli-thread']);
  visibleShared = [];
  choice = 'second';
  await switcher.open(client);
  assert.equal(active, 'second');
  choice = 'first';
  await switcher.open(client);
  failSecond = true;
  choice = 'second';
  await switcher.open(client);
  assert.equal(active, 'first');
  assert.equal(readFileSync(auth, 'utf8'), fakeAuth('first'));
  assert.match(errors.at(-1), /previous account was restored/);
  assert.equal(readFileSync(cli, 'utf8'), 'synthetic main account');
});

test('a new login can still forget a saved account when the vault is full', async t => {
  const { codex } = profile(t);
  const auth = path.join(codex, 'auth.json');
  const vault = path.join(codex, '.community-account-switcher', 'accounts.json');
  const choices = [];
  let active;
  const client = {
    async getAuthenticatedPrincipal() {
      return { accountId: `account-${active}`, userId: `user-${active}` };
    },
  };
  const electron = {
    Menu: { buildFromTemplate: entries => ({ popup: ({ callback }) => {
      const choose = choices.shift();
      if (choose) {
        const entry = entries.find(choose);
        assert.ok(entry);
        entry.click();
      }
      callback();
    } }) },
    dialog: { async showMessageBox() { assert.fail('The vault should remain usable'); } },
  };
  const key = randomBytes(32).toString('hex');
  const switcher = runtime.createAccountSwitcher({
    home: codex, electron, clients: () => [client], runSecretTool: async () => ({ code: 0, stdout: key }),
  });
  for (let index = 0; index < 20; index++) {
    active = String(index);
    writeFileSync(auth, fakeAuth(active), { mode: 0o600 });
    await switcher.open(client);
  }
  active = 'other';
  writeFileSync(auth, fakeAuth(active), { mode: 0o600 });
  await switcher.open(client);
  assert.equal(JSON.parse(readFileSync(vault)).accounts.length, 20);
  choices.push(entry => entry.value === 'forget', entry => entry.label?.startsWith('0@'));
  await switcher.open(client);
  assert.equal(JSON.parse(readFileSync(vault)).accounts.length, 19);
  assert.equal(readFileSync(auth, 'utf8'), fakeAuth('other'));
});

test('switching desktop accounts proceeds when the CLI backend is disconnected', async t => {
  const { codex } = profile(t);
  const auth = path.join(codex, 'auth.json');
  writeFileSync(auth, fakeAuth('first'), { mode: 0o600 });
  let active = 'first';
  let choice = 'second';
  const errors = [];
  const client = {
    hostConfig: { id: 'local' },
    getPendingRequestCount: async () => 0,
    getAuthenticatedPrincipal: async () => ({ accountId: `account-${active}`, userId: `user-${active}` }),
    registerInternalNotificationHandler: () => () => {},
    restart: async () => { active = JSON.parse(readFileSync(auth)).tokens.account_id.slice(8); },
    sendAppServerRequest: async method => {
      if (method === 'thread/loaded/list') return { data: [], nextCursor: null };
      if (method === 'account/read') return {};
      assert.fail(method);
    },
  };
  const disconnectedCli = {
    hostConfig: { id: 'cpn-cli-quota' },
    getConnectionState: () => 'disconnected',
    getPendingRequestCount: async () => assert.fail('disconnected CLI should not be polled'),
    sendAppServerRequest: async () => assert.fail('disconnected CLI should not receive RPC'),
  };
  const key = randomBytes(32).toString('hex');
  const switcher = runtime.createAccountSwitcher({
    home: codex,
    clients: () => [client, disconnectedCli],
    getSharedTopics: host => host === 'cpn-cli-quota' ? ['visible-cli-thread'] : null,
    runSecretTool: async () => ({ code: 0, stdout: key }),
    electron: {
      Menu: { buildFromTemplate: entries => ({ popup: ({ callback }) => {
        const entry = entries.find(item => item.label?.startsWith(`${choice}@`));
        if (entry) entry.click();
        callback();
      } }) },
      dialog: { async showMessageBox(settings) { errors.push(settings.detail); return { response: 0 }; } },
    },
  });
  await switcher.open(client);
  writeFileSync(auth, fakeAuth('second'), { mode: 0o600 });
  active = 'second';
  choice = 'first';
  await switcher.open(client);
  assert.equal(active, 'first');
  assert.deepEqual(errors, []);
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import access from '../src/electron/edit-access.cjs';
import bridge from '../src/electron/edit-bridge.cjs';
import quota from '../src/electron/quota-source.cjs';

const threadId = '01234567-89ab-cdef-0123-456789abcdef';
const cli = 'cli:fixture';
const host = 'cpn-cli-quota';
const turn = { id: 'turn-fixture', status: 'inProgress' };
const send = id => ({ id, method: 'turn/start', params: { threadId, input: [] } });
const event = (method, fields) => ({ method, params: { threadId, ...fields } });

test('reading does not occupy editing, and the other end can take over after work finishes', () => {
  const edit = access.createEditAccess();
  assert.equal(edit.begin(host, cli, cli, { method: 'thread/read', params: { threadId } }), true);
  assert.deepEqual(edit.status(threadId), { owner: null, mine: false, busy: false });
  assert.equal(edit.claim(threadId), true);
  assert.equal(edit.begin(host, cli, cli, send(1)), false);
  assert.equal(edit.begin(host, host, access.DESKTOP, send(2)), true);
  assert.equal(edit.claim(threadId, cli, true), false);
  edit.observe(host, host, { id: 2, result: { turn } });
  edit.observe(host, cli, event('turn/started', { turn }));
  assert.deepEqual(edit.status(threadId, cli), { owner: 'desktop', mine: false, busy: true });
  edit.observe(host, host, event('turn/completed', { turn: { ...turn, status: 'completed' } }));
  assert.equal(edit.begin(host, cli, cli, send(3)), true);
  assert.equal(edit.begin(host, host, access.DESKTOP, send(4)), false);
  edit.observe(host, cli, { id: 3, error: { message: 'fixture' } });
  assert.equal(edit.claim(threadId), true);
});

test('unattributed daemon activity allows drafts and rejects edits to the running turn', () => {
  const edit = access.createEditAccess();
  assert.equal(edit.claim(threadId), true);
  edit.observe(host, host, event('thread/status/changed', { status: { type: 'active' } }));
  assert.deepEqual(edit.status(threadId), { owner: 'background', mine: false, busy: true });
  assert.equal(edit.claim(threadId, access.DESKTOP, true), false);
  assert.equal(edit.begin('local', 'local', access.DESKTOP, send(1)), false);
  edit.observe(host, host, event('thread/status/changed', { status: { type: 'idle' } }));
  assert.equal(edit.release(threadId), true);
  assert.equal(edit.claim(threadId, cli), true);
  assert.equal(edit.claim(threadId, access.DESKTOP, true), true);
});

test('disconnecting an editing relay allows drafts before its background turn finishes', () => {
  const edit = access.createEditAccess();
  const request = send(1);
  assert.equal(edit.begin(host, cli, cli, request), true);
  edit.observe(host, cli, { id: request.id, result: { turn } });
  assert.deepEqual(edit.status(threadId), { owner: 'cli', mine: false, busy: true });
  edit.disconnect(cli, cli);
  assert.deepEqual(edit.status(threadId), { owner: 'background', mine: false, busy: true });
  assert.equal(edit.begin(host, host, access.DESKTOP, send(2)), false);
  edit.observe(host, host, event('turn/started', { turn }));
  assert.deepEqual(edit.status(threadId), { owner: 'background', mine: false, busy: true });
  edit.observe(host, host, event('turn/completed', { turn: { ...turn, status: 'completed' } }));
  assert.deepEqual(edit.status(threadId), { owner: null, mine: false, busy: false });
  assert.equal(edit.begin(host, host, access.DESKTOP, send(3)), true);
});

test('disconnect before the daemon acknowledges a turn retains the send guard', () => {
  const edit = access.createEditAccess();
  assert.equal(edit.begin(host, cli, cli, send(1)), true);
  edit.disconnect(cli, cli);
  assert.deepEqual(edit.status(threadId), { owner: 'background', mine: false, busy: true });
  assert.equal(edit.begin(host, host, access.DESKTOP, send(2)), false);

  edit.observe(host, host, event('turn/started', { turn }));
  assert.deepEqual(edit.status(threadId), { owner: 'background', mine: false, busy: true });
  edit.observe(host, host, event('turn/completed', { turn: { ...turn, status: 'completed' } }));
  assert.deepEqual(edit.status(threadId), { owner: null, mine: false, busy: false });
  assert.equal(edit.begin(host, host, access.DESKTOP, send(3)), true);
});

test('closing a CLI releases an idle claim and a late response cannot restore a completed turn', () => {
  const edit = access.createEditAccess();
  edit.claim(threadId, cli);
  edit.disconnect(cli, cli);
  assert.equal(edit.claim(threadId), true);
  edit.begin(host, host, access.DESKTOP, send(1));
  edit.observe(host, host, event('turn/started', { turn }));
  edit.observe(host, host, event('turn/completed', { turn: { ...turn, status: 'completed' } }));
  edit.observe(host, host, { id: 1, result: { turn } });
  assert.deepEqual(edit.status(threadId), { owner: null, mine: false, busy: false });
});

test('adding a queued message does not mark the session as running', () => {
  const edit = access.createEditAccess();
  const request = { id: 4, method: 'turn/addUserMessage', params: { threadId, mode: 'queue' } };
  assert.equal(edit.begin(host, host, access.DESKTOP, request), true);
  assert.deepEqual(edit.status(threadId), { owner: 'desktop', mine: true, busy: false });
  assert.equal(edit.begin(host, cli, cli, request), false);
  assert.equal(edit.release(threadId), true);
});

test('native worker reports desktop submission ownership and completion to the main process', () => {
  const edit = access.createEditAccess();
  const worker = access.desktopWorkerEdits(host);
  const receive = packet => {
    const message = worker.message(packet, 'received');
    if (message) edit.observe(host, host, message);
    return message;
  };
  for (const method of ['turn/start', 'turn/addUserMessage']) {
    const request = { ...send(8), method };
    assert.equal(worker.handles(method), true);
    assert.equal(edit.begin(host, host, access.DESKTOP, request), true);
    worker.message(request, 'sent');
    receive(event('thread/status/changed', { status: { type: 'active' } }));
    assert.deepEqual(edit.status(threadId), { owner: 'desktop', mine: true, busy: true });
    const reply = receive({ id: request.id, result: { turn: { ...turn, items: ['private'] } } });
    assert.deepEqual(reply.result, { turn });
    receive(event('turn/completed', { turn: { ...turn, status: 'completed' } }));
    assert.equal(edit.status(threadId).busy, false);
  }
  assert.equal(receive({ id: 8, result: { turn } }), undefined);
  receive(event('turn/started', { turn }));
  assert.deepEqual(edit.status(threadId), { owner: 'background', mine: false, busy: true });
  assert.equal(edit.begin(host, host, access.DESKTOP, send(9)), false);
  assert.equal(access.desktopWorkerEdits('remote-fixture'), undefined);
});

test('a sidebar status lookup cannot clear a desktop turn that began during the lookup', async () => {
  const edit = access.createEditAccess();
  const { promise, resolve } = Promise.withResolvers();
  const refresh = edit.refresh(host, threadId, () => promise);
  assert.equal(edit.begin(host, host, access.DESKTOP, send(1)), true);
  edit.observe(host, host, { id: 1, result: { turn } });
  resolve({ type: 'idle' });
  await refresh;
  assert.deepEqual(edit.status(threadId), { owner: 'desktop', mine: true, busy: true });
  edit.observe(host, host, event('turn/completed', { turn: { ...turn, status: 'completed' } }));
});

test('the Unix CLI bridge enforces the desk lease before forwarding', async t => {
  const nativeRequire = createRequire(import.meta.url);
  let WS;
  try {
    WS = nativeRequire('/usr/share/nodejs/ws');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    t.skip('system node-ws is unavailable');
    return;
  }
  const root = mkdtempSync(path.join(tmpdir(), 'cpn-edit-'));
  const realSocket = path.join(root, 'app-server.sock');
  const seen = [];
  const snapshot = Promise.withResolvers();
  const server = createServer();
  const upstream = new WS.Server({ server });
  await promisify(server.listen.bind(server))(realSocket);
  upstream.on('connection', peer => peer.on('message', raw => {
    const request = JSON.parse(raw);
    seen.push(request.method);
    if (request.method === 'thread/read' && request.id === 7) {
      snapshot.resolve(() => peer.send(JSON.stringify({ id: request.id,
        result: { thread: { id: threadId, status: { type: 'active' } } } })));
      return;
    }
    if (request.method === 'thread/resume') {
      assert.deepEqual(request.params.config, { model: 'fixture', thread_unload_delay_secs: 1 });
    }
    peer.send(JSON.stringify({ id: request.id, result: request.method === 'turn/start' ? { turn } : {} }));
  }));
  const edit = access.createEditAccess();
  let blockedLocalThread = null;
  const relay = await bridge.startEditBridge({ root, upstreamSocket: () => realSocket, allowedRequest: quota.allowedRequest,
    matchesSource: message => !(blockedLocalThread && message.params?.threadId === blockedLocalThread && message.method === 'turn/start'),
    editAccess: edit, adaptRequest: quota.shortThreadLifetime });
  const terminal = new WS(`ws+unix://${relay.socketPath}:/app-server`);
  t.after(async () => {
    terminal.terminate();
    relay.close();
    for (const peer of upstream.clients) peer.terminate();
    await promisify(upstream.close.bind(upstream))();
    await promisify(server.close.bind(server))();
    rmSync(root, { recursive: true, force: true });
  });
  await once(terminal, 'open');
  async function request(value) {
    const reply = once(terminal, 'message');
    terminal.send(JSON.stringify(value));
    return JSON.parse((await reply)[0].toString());
  }
  assert.equal(edit.claim(threadId), true);
  assert.ok((await request({ id: 1, method: 'thread/read', params: { threadId } })).result);
  assert.match((await request(send(2))).error.message, /another client/);
  assert.match((await request({ id: 3, method: 'account/logout' })).error.message, /main CLI/);
  assert.deepEqual(seen, ['thread/read']);
  assert.equal(edit.release(threadId), true);
  assert.ok((await request({ id: 6, method: 'thread/resume', params: { threadId, config: { model: 'fixture' } } })).result);
  assert.ok((await request(send(4))).result);
  assert.equal(edit.begin('local', 'local', access.DESKTOP, send(5)), false);
  assert.deepEqual(seen, ['thread/read', 'thread/resume', 'turn/start']);

  const delayedRead = request({ id: 7, method: 'thread/read', params: { threadId } });
  const sendSnapshot = await snapshot.promise;
  edit.observe(host, host, event('turn/completed', { turn: { ...turn, status: 'completed' } }));
  sendSnapshot();
  assert.equal((await delayedRead).result.thread.status.type, 'active');
  assert.deepEqual(edit.status(threadId), { owner: null, mine: false, busy: false });

  blockedLocalThread = threadId;
  assert.match((await request(send(8))).error.message, /independent desktop account/);
  assert.deepEqual(seen, ['thread/read', 'thread/resume', 'turn/start', 'thread/read']);
});

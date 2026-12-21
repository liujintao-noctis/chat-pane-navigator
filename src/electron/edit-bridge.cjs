'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function websocket() {
  try {
    return require('ws');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return require('/usr/share/nodejs/ws');
  }
}

async function clearStaleSocket(socketPath) {
  const info = fs.lstatSync(socketPath, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isSocket() || info.uid !== process.getuid()) throw new Error('Invalid editing socket');
  await new Promise((resolve, reject) => {
    const probe = net.createConnection(socketPath);
    probe.once('connect', () => {
      probe.destroy();
      reject(new Error('The editing socket already has a server'));
    });
    probe.once('error', error => {
      if (error.code !== 'ECONNREFUSED') return reject(error);
      const current = fs.lstatSync(socketPath, { throwIfNoEntry: false });
      if (current?.ino === info.ino && current.dev === info.dev) fs.unlinkSync(socketPath);
      resolve();
    });
  });
}

async function startEditBridge({ root, upstreamSocket, allowedRequest, matchesSource = () => true, editAccess, adaptRequest }) {
  const info = fs.lstatSync(root);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 ||
      fs.realpathSync(root) !== root) throw new Error('A private desktop profile is required');
  const socketPath = path.join(root, 'codex-edit.sock');
  await clearStaleSocket(socketPath);
  const WebSocket = websocket();
  const server = http.createServer((_request, response) => response.writeHead(404).end());
  const wss = new WebSocket.Server({ server });
  const host = 'cpn-cli-quota';

  wss.on('connection', client => {
    const target = upstreamSocket();
    if (!target) {
      client.close(1013, 'The main CLI editing connection is unavailable');
      return;
    }
    const actor = `cli:${randomUUID()}`;
    const upstream = new WebSocket(`ws+unix://${target}:/`, { handshakeTimeout: 3000 });
    const queue = [];
    const reads = new Map();
    let closed = false;
    const close = (abrupt = false) => {
      if (closed) return;
      closed = true;
      reads.clear();
      editAccess.disconnect(actor, actor);
      if (abrupt) {
        client.terminate();
        upstream.terminate();
      } else {
        client.close();
        upstream.close();
      }
    };
    const fail = () => close(true);
    const sendError = (message, text) => {
      if (message.id != null) client.send(JSON.stringify({ id: message.id, error: { code: -32000, message: text } }));
    };

    function forward(data) {
      const message = JSON.parse(data);
      if (!message || Array.isArray(message) || typeof message !== 'object' || !allowedRequest(message)) {
        if (message && !Array.isArray(message)) sendError(message, 'This operation belongs to the main CLI.');
        return;
      }
      if (!matchesSource(message)) {
        sendError(message, 'This conversation uses the independent desktop account.');
        return;
      }
      if (!editAccess.begin(host, actor, actor, message)) {
        sendError(message, 'This conversation is being edited in another client. Release editing there or wait for its turn to finish.');
        return;
      }
      const outgoing = adaptRequest(message);
      if (message.id != null && ['thread/read', 'thread/resume'].includes(message.method) && reads.size < 1024) {
        const threadId = message.params?.threadId;
        const apply = editAccess.captureStatus(host, threadId);
        reads.set(message.id, thread => { if (thread?.id === threadId) apply(thread?.status); });
      }
      upstream.send(outgoing === message ? data : JSON.stringify(outgoing));
    }

    upstream.on('open', () => {
      try {
        for (const data of queue.splice(0)) forward(data);
      } catch {
        fail();
      }
    });
    client.on('message', raw => {
      try {
        const data = raw.toString();
        if (upstream.readyState === WebSocket.OPEN) forward(data);
        else if (upstream.readyState === WebSocket.CONNECTING && queue.length < 8) queue.push(data);
        else fail();
      } catch {
        fail();
      }
    });
    upstream.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        editAccess.observe(host, actor, message);
        if (!message.method && reads.has(message.id)) {
          const apply = reads.get(message.id);
          reads.delete(message.id);
          apply(message.result?.thread);
        }
        if (client.readyState === WebSocket.OPEN) client.send(raw.toString());
      } catch {
        fail();
      }
    });
    client.once('close', () => close());
    upstream.once('close', () => close());
    client.once('error', fail);
    upstream.once('error', fail);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  fs.chmodSync(socketPath, 0o600);
  return {
    socketPath,
    close() {
      for (const peer of wss.clients) peer.terminate();
      wss.close();
      server.close();
    },
  };
}

module.exports = { startEditBridge };

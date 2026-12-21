'use strict';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const workMethods = new Set(['turn/start', 'turn/addUserMessage', 'review/start',
  'thread/queue/start', 'thread/compact/start']);
const editMethods = new Set([...workMethods, 'turn/steer', 'turn/interrupt', 'thread/queue/add',
  'thread/queue/update', 'thread/queue/delete', 'thread/queue/reorder', 'thread/inject_items',
  'thread/realtime/start', 'thread/realtime/appendText', 'thread/realtime/appendAudio',
  'thread/realtime/appendSpeech', 'thread/realtime/stop']);
const DESKTOP = 'desktop';
const BACKGROUND = 'cli-background';
const activityMethods = new Set(['turn/started', 'turn/completed', 'thread/closed', 'thread/status/changed']);

function isWorkRequest(message) {
  return workMethods.has(message.method) &&
    !(message.method === 'turn/addUserMessage' && message.params?.mode === 'queue');
}

function desktopWorkerEdits(host) {
  if (host !== 'local' && host !== 'cpn-cli-quota') return;
  const sent = new Set();
  const turnState = turn => turn && { id: turn.id, status: turn.status };
  return {
    handles: method => editMethods.has(method),
    message(message, direction) {
      if (direction === 'sent') {
        if (message.id != null && isWorkRequest(message)) {
          if (sent.size >= 1024) sent.delete(sent.values().next().value);
          sent.add(message.id);
        }
        return;
      }
      if (activityMethods.has(message.method)) {
        const { threadId, status, turn } = message.params ?? {};
        return { method: message.method, params: { threadId,
          status: status && { type: status.type }, turn: turnState(turn) } };
      }
      if (!message.method && sent.delete(message.id)) {
        return { id: message.id, result: { turn: turnState(message.result?.turn) },
          error: message.error ? true : undefined };
      }
    },
  };
}

function createEditAccess() {
  const claims = new Map();
  const activity = new Map();
  const requests = new Map();
  const listeners = new Set();
  let revision = 0;
  const hostKey = (host, id) => `${host}:${id}`;
  const externalOwner = host => host === 'local' ? DESKTOP : BACKGROUND;
  const side = owner => owner === BACKGROUND ? 'background' : owner?.startsWith('desktop') ? 'desktop' : owner ? 'cli' : null;

  function status(id, actor = DESKTOP) {
    const turns = [...activity.values()].filter(entry => entry.id === id);
    const running = turns.find(entry => entry.owner !== actor) ?? turns[0];
    const pending = [...requests.values()].find(entry => entry.id === id);
    const claim = claims.get(id);
    // A live relay can still hold editing rights while the backend is active.
    const owner = running?.owner === BACKGROUND && claim?.startsWith('cli:')
      ? claim : running?.owner ?? pending?.actor ?? claim;
    return { owner: side(owner), mine: owner === actor, busy: !!(running || pending) };
  }

  function changed(id) {
    revision++;
    for (const listener of listeners) listener(id);
  }

  function claim(id, actor = DESKTOP, takeOver = false) {
    if (!uuid.test(id ?? '')) return false;
    const current = status(id, actor);
    if (current.owner && !current.mine && (current.busy || !takeOver)) return false;
    if (claims.get(id) !== actor) {
      claims.set(id, actor);
      changed(id);
    }
    return true;
  }

  function release(id, actor = DESKTOP) {
    if (claims.get(id) !== actor || status(id, actor).busy) return false;
    claims.delete(id);
    changed(id);
    return true;
  }

  function begin(host, channel, actor, message) {
    const id = message.params?.threadId;
    if (!editMethods.has(message.method) || !uuid.test(id ?? '')) return true;
    if (!claim(id, actor)) return false;
    if (isWorkRequest(message) && message.id != null) {
      const key = hostKey(channel, message.id);
      if (requests.has(key)) return true;
      const timer = setTimeout(() => finishRequest(key, false), 30000);
      timer.unref();
      requests.set(key, { id, host, channel, actor, timer });
      changed(id);
    }
    return true;
  }

  function finishRequest(key, succeeded, turn) {
    const request = requests.get(key);
    if (!request) return;
    const { id, host, actor, timer } = request;
    clearTimeout(timer);
    requests.delete(key);
    const keyForTurn = hostKey(host, id);
    if (succeeded && turn?.status === 'inProgress' && turn.id !== request.completedTurn) {
      activity.set(keyForTurn, { id, host, owner: actor, turn: turn.id });
    } else if ((turn && succeeded) || (!succeeded && actor !== DESKTOP)) {
      release(id, actor);
    }
    changed(id);
  }

  function stopActivity(key) {
    const previous = activity.get(key);
    if (!previous) return;
    activity.delete(key);
    release(previous.id, previous.owner);
    changed(previous.id);
  }

  function observe(host, channel, message) {
    if (!message.method && message.id != null) {
      finishRequest(hostKey(channel, message.id), !message.error, message.result?.turn);
      const thread = message.result?.thread;
      if (thread?.status?.type === 'active') {
        observe(host, channel, { method: 'thread/status/changed', params: { threadId: thread.id, status: thread.status } });
      }
      return;
    }
    const id = message.params?.threadId;
    if (!uuid.test(id ?? '')) return;
    const key = hostKey(host, id);
    if (message.method === 'turn/started' || (message.method === 'thread/status/changed' && message.params.status?.type === 'active')) {
      const known = activity.get(key);
      const pending = [...requests.values()].find(entry => entry.id === id && entry.host === host);
      const owner = known?.owner ?? pending?.actor ?? externalOwner(host);
      activity.set(key, { id, host, owner, turn: message.params.turn?.id ?? known?.turn });
      changed(id);
    } else if (message.method === 'turn/completed') {
      const known = activity.get(key);
      for (const pending of requests.values()) {
        if (pending.id === id && pending.host === host) pending.completedTurn = message.params.turn?.id;
      }
      if (known && (!known.turn || known.turn === message.params.turn?.id)) stopActivity(key);
    } else if (message.method === 'thread/closed' || message.method === 'thread/status/changed') {
      stopActivity(key);
    }
  }

  function disconnect(channel, actor) {
    const detached = new Set();
    for (const running of activity.values()) {
      if (running.owner === actor) {
        // The daemon can finish the turn after the editing client exits.
        running.owner = BACKGROUND;
        detached.add(running.id);
      }
    }
    for (const [id, owner] of claims) {
      if (owner !== actor) continue;
      claims.delete(id);
      detached.add(id);
    }
    for (const [key, pending] of requests) {
      if (pending.channel === channel) finishRequest(key, false);
    }
    for (const id of detached) changed(id);
  }

  async function refresh(host, threadId, readStatus) {
    const before = revision;
    const status = await readStatus();
    if (status && revision === before) {
      observe(host, host, { method: 'thread/status/changed', params: { threadId, status } });
    }
  }

  return {
    begin, claim, disconnect, observe, refresh, release, status,
    onChange(callback) { listeners.add(callback); return () => listeners.delete(callback); },
  };
}

module.exports = { DESKTOP, createEditAccess, desktopWorkerEdits, editAccess: createEditAccess() };

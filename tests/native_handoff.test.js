import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/electron/native-handoff.cjs', import.meta.url), 'utf8');

function fixture() {
  const calls = [];
  const timers = new Map();
  const statuses = { first: 'idle', second: 'active', other: 'idle', unloaded: 'notLoaded' };
  const scopes = { first: '/work/project', second: '/work/project', other: '/work/elsewhere',
    unloaded: '/work/project' };
  const reads = [];
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    process: { env: { CODEX_HOME: '/desktop/codex', CODEX_SQLITE_HOME: '/main/codex',
      CHAT_PANE_NAVIGATOR_CLI_PROJECT: '/work/project' } },
    setTimeout(callback, wait) {
      const timer = { unref() {} };
      timers.set(timer, { callback, wait });
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  });
  module.exports.bindConnection({
    getConnection: host => ({
      hostConfig: { kind: 'local' },
      codexHome: async () => host === 'local' ? '/desktop/codex' : '/main/codex',
      async sendAppServerRequest(method, params) {
        if (method === 'thread/read') {
          reads.push(params.threadId);
          return { thread: { cwd: scopes[params.threadId], status: { type: statuses[params.threadId] } } };
        }
        assert.equal(method, 'thread/unsubscribe');
        calls.push(host === 'local' ? params.threadId : host + ':' + params.threadId);
      },
    }),
  });
  return { ...module.exports, calls, reads, timers, statuses,
    async fire() {
      for (const [timer, { callback }] of [...timers]) {
        timers.delete(timer);
        callback();
      }
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test('releases a shared topic only when its last visible view leaves', async () => {
  const f = fixture();
  f.updateVisibleTopics(1, ['first']);
  f.updateVisibleTopics(2, ['first']);
  f.updateVisibleTopics(1, []);
  await f.fire();
  assert.deepEqual(f.calls, []);
  f.updateVisibleTopics(2, []);
  await f.fire();
  assert.deepEqual(f.calls, ['first']);
});

test('leaves other projects alone and waits for a departed task to become idle', async () => {
  const f = fixture();
  f.updateVisibleTopics(1, ['other', 'second']);
  f.updateVisibleTopics(1, []);
  await f.fire();
  assert.deepEqual(f.calls, []);
  assert.equal(f.timers.size, 1);
  f.statuses.second = 'idle';
  await f.fire();
  assert.deepEqual(f.calls, ['second']);
});

test('CLI views retain their own subscription and count as views of the same topic', async () => {
  const f = fixture();
  f.updateVisibleTopics(1, ['first']);
  f.updateVisibleTopics(2, ['cpn-cli-quota:first']);
  assert.equal(f.countViews('first'), 2);
  assert.deepEqual([...f.visibleCliTopics()], ['first']);
  assert.equal(f.windowShowsTopic(1, 'first', 'cpn-cli-quota'), false);
  assert.equal(f.windowShowsTopic(2, 'first', 'cpn-cli-quota'), true);
  f.updateVisibleTopics(1, []);
  await f.fire();
  assert.equal(f.countViews('first'), 1);
  assert.deepEqual(f.calls, ['first']);
  f.updateVisibleTopics(2, []);
  await f.fire();
  assert.deepEqual(f.calls, ['first', 'cpn-cli-quota:first']);
});

test('checks the exact departed thread and skips an already unloaded thread', async () => {
  const f = fixture();
  f.updateVisibleTopics(1, ['unloaded']);
  f.updateVisibleTopics(1, []);
  await f.fire();
  assert.deepEqual(f.reads, ['unloaded']);
  assert.deepEqual(f.calls, []);
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/electron/native-handoff.cjs', import.meta.url), 'utf8');
const nativeRequire = createRequire(new URL('../src/electron/native-handoff.cjs', import.meta.url));

function fixture() {
  const calls = [];
  const timers = new Map();
  const statuses = { first: 'idle', second: 'active', other: 'idle', unloaded: 'notLoaded',
    linked: 'idle', linkedSubdir: 'idle' };
  const scopes = { first: '/work/project', second: '/work/project', other: '/work/elsewhere',
    unloaded: '/work/project', linked: '/work/worktree', linkedSubdir: '/work/worktree/subdir' };
  const locations = new Map([
    ['/work/project', '/work/project/.git\n\n'],
    ['/work/worktree', '/work/project/.git\n\n'],
    ['/work/worktree/subdir', '/work/project/.git\nsubdir/\n'],
    ['/work/elsewhere', '/work/elsewhere/.git\n\n'],
  ]);
  const execFile = () => assert.fail('expected an asynchronous Git lookup');
  execFile[promisify.custom] = async (command, args) => {
    assert.equal(command, 'git');
    assert.equal(args.at(-1), '--show-prefix');
    return { stdout: locations.get(args[args.indexOf('-C') + 1]) };
  };
  const reads = [];
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    require: name => name === 'node:child_process' ? { execFile } : nativeRequire(name),
    process: { env: { CODEX_HOME: '/main/codex', CODEX_SQLITE_HOME: '/main/codex/.storage',
      CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME: '/main/codex',
      CHAT_PANE_NAVIGATOR_CLI_PROJECT: '/work/project' } },
    setTimeout(callback, wait) {
      const timer = { unref() {} };
      timers.set(timer, { callback, wait });
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  });
  module.exports.bindConnection({
    getConnection: () => ({
      hostConfig: { kind: 'local' },
      codexHome: async () => '/main/codex',
      async sendAppServerRequest(method, params) {
        assert.equal(method, 'thread/read');
        reads.push(params.threadId);
        return { thread: { cwd: scopes[params.threadId], status: { type: statuses[params.threadId] } } };
      },
    }),
  }, async (host, id) => {
    calls.push(host === 'local' ? id : host + ':' + id);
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

test('releases a linked worktree after the last view leaves the configured project directory', async () => {
  const f = fixture();
  f.updateVisibleTopics(1, ['linked', 'linkedSubdir']);
  f.updateVisibleTopics(2, ['linked']);
  f.updateVisibleTopics(1, []);
  await f.fire();
  assert.deepEqual(f.calls, []);
  f.updateVisibleTopics(2, []);
  await f.fire();
  assert.deepEqual(f.calls, ['linked']);
});

test('checks a real writer lock and treats the leftover lock file as available', {
  skip: process.platform !== 'linux',
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'cpn-writer-'));
  t.after(() => rm(home, { recursive: true }));
  const directory = join(home, 'thread-writer-locks');
  await mkdir(directory);
  const id = '01234567-89ab-4abc-9def-0123456789ab';
  const unheld = '01234567-89ab-4abc-9def-0123456789ac';
  const linked = '01234567-89ab-4abc-9def-0123456789ad';
  const file = join(directory, id + '.lock');
  const { writerReleased } = nativeRequire('./native-handoff.cjs');
  await writeFile(file, '');
  await symlink(file, join(directory, linked + '.lock'));
  const writer = spawn('/usr/bin/flock', ['-x', file, '/bin/sh', '-c', 'printf ready && cat >/dev/null']);
  const closed = once(writer, 'exit');
  t.after(() => writer.stdin.end());
  await once(writer.stdout, 'data');
  assert.equal(await writerReleased(id, home), false);
  assert.equal(await writerReleased(unheld, home), true);
  assert.equal(await writerReleased(linked, home), false);
  assert.equal(await writerReleased('../invalid', home), false);
  writer.stdin.end();
  assert.deepEqual(await closed, [0, null]);
  assert.equal(await writerReleased(id, home), true);
});

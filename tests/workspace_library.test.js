import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLibrary } from '../src/electron/workspace-library.cjs';
import { conversationReference } from '../src/renderer/workspace.js';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cpn-library-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { library: createLibrary(directory), file: join(directory, 'navigator-workspaces.json'),
    a: 'a'.repeat(64), b: 'b'.repeat(64) };
}

test('workspaces save only layout, native references and reading settings within their account scope', t => {
  const { library, file, a, b } = setup(t);
  const pane = randomUUID();
  const id = randomUUID();
  library.save(a, '双屏测试', { tree: pane, active: pane, font: 115, draft: 'private draft',
    panes: [{ key: pane, ref: { kind: 'chat', id, token: 'private token' }, reading: { wrap: true } }] });
  const [saved] = library.list(a);
  assert.equal(saved.name, '双屏测试');
  assert.deepEqual(saved, { id: saved.id, name: '双屏测试', count: 1, thumbnail: true });
  assert.deepEqual(library.list(b), []);
  assert.throws(() => library.get(b, saved.id), /找不到/);
  assert.deepEqual(library.get(a, saved.id).panes, [
    { key: pane, ref: { kind: 'chat', id }, reading: { wrap: true, reply: false, width: null } },
  ]);
  assert.ok(!readFileSync(file, 'utf8').includes('private'));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  library.rename(a, saved.id, '已重命名');
  assert.equal(library.list(a)[0].name, '已重命名');
  library.remove(a, saved.id);
  assert.deepEqual(library.list(a), []);
});

test('invalid layouts and unreadable versions leave the previous saved data intact', t => {
  const { library, file, a } = setup(t);
  const id = randomUUID();
  library.save(a, '合法', { tree: id, active: id, font: 100, panes: [{ key: id }] });
  const original = readFileSync(file, 'utf8');
  assert.throws(() => library.save(a, '重复窗格', {
    tree: { axis: 'columns', ratio: .5, first: id, second: id }, active: id, font: 100, panes: [{ key: id }],
  }), /布局无效/);
  assert.equal(readFileSync(file, 'utf8'), original);
  writeFileSync(file, '{"version":12}');
  assert.throws(() => library.save(a, '不覆盖', { tree: id, active: id, font: 100, panes: [{ key: id }] }), /版本/);
  assert.equal(readFileSync(file, 'utf8'), '{"version":12}');
});

test('bookmarks are local to the current account and native conversation', t => {
  const { library, a, b } = setup(t);
  const ref = { kind: 'codex', id: randomUUID() };
  const mark = { anchor: 'data-turn-key:turn-3', name: '第三轮' };
  library.bookmark(a, ref, mark, false);
  assert.deepEqual(library.bookmarks(a, ref), [mark]);
  assert.deepEqual(library.bookmarks(b, ref), []);
  assert.deepEqual(library.bookmarks(a, { ...ref, id: randomUUID() }), []);
  library.bookmark(a, ref, mark, true);
  assert.deepEqual(library.bookmarks(a, ref), []);
});

test('bookmarks preserve notes and can track different positions within one turn', t => {
  const { library, a } = setup(t);
  const ref = { kind: 'codex', id: randomUUID() };
  const legacy = { anchor: 'data-turn-key:turn-3', name: '第三轮' };
  const first = { ...legacy, bookmarkId: randomUUID(), note: '第一行\n第二行', scrollTop: 840, offset: -20 };
  const second = { ...first, bookmarkId: randomUUID(), scrollTop: 900, offset: -80 };
  library.bookmark(a, ref, legacy, false);
  library.bookmark(a, ref, { ...first, note: ' 第一行\r\n第二行 ' }, false);
  library.bookmark(a, ref, second, false);
  assert.deepEqual(library.bookmarks(a, ref), [legacy, first, second]);
  const updated = { ...second, name: '新标题', note: '下次继续读' };
  library.bookmark(a, ref, updated, false);
  assert.deepEqual(library.bookmarks(a, ref), [legacy, first, updated]);
  library.bookmark(a, ref, first, true);
  assert.deepEqual(library.bookmarks(a, ref), [legacy, updated]);
});

test('the native ChatGPT route produces the same reference for snapshots and bookmarks', t => {
  const { library, a } = setup(t);
  const id = randomUUID();
  const attrs = new Map([['data-cpn-route-kind', 'chatgpt-thread'], ['data-cpn-conversation-id', id]]);
  const ref = conversationReference({ getAttribute: key => attrs.get(key) });
  library.bookmark(a, ref, { anchor: 'data-turn-key:turn-1', name: '第一轮' }, false);
  assert.deepEqual(ref, { kind: 'chat', id });
  assert.equal(library.bookmarks(a, ref).length, 1);
  attrs.set('data-cpn-route-kind', 'remote-thread');
  assert.equal(conversationReference({ getAttribute: key => attrs.get(key) }), null);
});

test('damaged bookmark anchors can still be removed and hard-linked storage files are rejected', t => {
  const { library, file, a } = setup(t);
  const ref = { kind: 'codex', id: randomUUID() };
  const damaged = 'data-turn-key:' + 'x'.repeat(300);
  writeFileSync(file, JSON.stringify({
    version: 1,
    scopes: [{ key: a, workspaces: [], bookmarks: [{ ...ref, anchor: damaged, name: '损坏书签' }] }],
  }), { mode: 0o600 });
  library.bookmark(a, ref, { anchor: damaged }, true);
  assert.deepEqual(library.bookmarks(a, ref), []);

  const linked = file + '.link';
  linkSync(file, linked);
  t.after(() => rmSync(linked, { force: true }));
  assert.throws(() => library.list(a), /私有文件/);
});

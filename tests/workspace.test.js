import assert from 'node:assert/strict';
import test from 'node:test';
import tree from '../src/electron/pane-tree.cjs';
import workspace from '../src/electron/workspace.cjs';

const area = { left: 0, top: 40, width: 1000, height: 760 };

test('splitting any leaf produces columns, a three-pane layout, or a two-by-two grid', () => {
  const two = tree.insert('a', 'a', 'b', 'right');
  const threeColumns = tree.insert(two, 'b', 'c', 'right');
  assert.equal(new Set(tree.layout(threeColumns, area).panes.map(box => box.left)).size, 3);

  const three = tree.insert(two, 'a', 'c', 'bottom');
  const [a, c, b] = tree.layout(three, area).panes;
  assert.equal(a.width, c.width);
  assert.equal(b.height, area.height);
  assert.equal(c.top, a.top + a.height + 10);

  const grid = tree.insert(three, 'b', 'd', 'bottom');
  const boxes = tree.layout(grid, area).panes;
  assert.deepEqual(boxes.map(({ id, left, top }) => [id, left, top]), [
    ['a', 0, 40], ['c', 0, 425], ['b', 505, 40], ['d', 505, 425],
  ]);
  const moved = tree.insert(tree.replace(grid, 'a', null), 'd', 'a', 'left');
  assert.deepEqual(tree.leaves(moved), ['c', 'b', 'a', 'd']);
  assert.deepEqual(tree.leaves(tree.exchange(moved, 'b', 'd')), ['c', 'd', 'a', 'b']);

  const withTop = tree.insert(tree.insert('top', 'top', 'bottom-left', 'bottom'),
    'bottom-left', 'bottom-right', 'right');
  const [top, lowerLeft, lowerRight] = tree.layout(withTop, area).panes;
  assert.equal(top.width, area.width);
  assert.equal(lowerLeft.top, lowerRight.top);
  assert.equal(lowerLeft.width + lowerRight.width + 10, top.width);
});

test('nested divider resizing preserves sibling dimensions and fits narrow windows', () => {
  const split = tree.insert(tree.insert('a', 'a', 'b', 'right'), 'a', 'c', 'bottom');
  const before = tree.layout(split, area);
  const after = tree.layout(tree.resize(split, '0', .75), area);
  assert.deepEqual(after.panes[2], before.panes[2]);
  assert.ok(after.panes[0].height > before.panes[0].height);
  const narrow = tree.layout(split, { ...area, width: 500, height: 420 });
  assert.equal(narrow.panes[1].top + narrow.panes[1].height, 460);
  assert.equal(narrow.panes[2].left + narrow.panes[2].width, 500);
});

function fixture({ globalPointer = false, watchPointer, screenToDipPoint, getAllDisplays, dipToScreenPoint,
  waitForDetach = () => {}, linkReady, library, fitBounds, retainedPreview = false } = {}) {
  const session = {};
  const openRequests = [];
  const attachments = new Set();
  const previews = [];
  const frames = [];
  const activations = [];
  let point = { x: 0, y: 0 };
  let pointerSample;
  let endPointer;
  const controller = workspace.createWorkspaces({
    screen: { getCursorScreenPoint: () => point, screenToDipPoint, getAllDisplays, dipToScreenPoint,
      getDisplayNearestPoint: ({ x }) => x >= 1400 ? { id: 2, workArea: { x: 1400, y: -80, width: 1400, height: 980 } }
        : { id: 1, workArea: { x: 0, y: 0, width: 1400, height: 1000 } } },
    treeModel: tree,
    library, fitBounds,
    available: state => !state.win.isDestroyed(),
    preview: value => previews.push(value),
    activatePane(...args) { activations.push(args); },
    watchPointer: watchPointer ?? (globalPointer ? (sample, end) => {
      pointerSample = sample;
      endPointer = end;
      return { stop() { pointerSample = null; }, preview(model) { frames.push(model); },
        ...(retainedPreview ? { finish() { frames.push('finish'); } } : {}) };
    } : undefined),
    preventRestore() {},
    track() {},
    attach(host, child, link, shape, overlay) {
      link ??= { host, child, ready: linkReady };
      link.shape = shape;
      link.overlay = overlay;
      attachments.add(link);
      return link;
    },
    async detach(link) {
      attachments.delete(link);
      await waitForDetach(link);
    },
    openWindow(host, request) { openRequests.push(request); },
  });
  function state(id, request = undefined, bounds = { x: 0, y: 0, width: 1000, height: 800 }) {
    const messages = [];
    const win = {
      isDestroyed: () => false, isMaximized: () => false, isMinimized: () => false, isVisible: () => true,
      getContentBounds: () => bounds, getNormalBounds: () => bounds, getBounds: () => bounds,
      getMinimumSize: () => [270, 230],
      setBounds(value) { bounds = value; }, show() {}, focus() {}, close() {},
    };
    const pane = { win, session, wc: { send: (...args) => messages.push(args) }, messages };
    controller.ready(pane, id, request);
    return pane;
  }
  function measure(pane) {
    controller.command(pane, 'measure', { width: 1000, height: 800, left: 0, top: 40 });
  }
  function split(pane, id, edge, selection) {
    controller.command(pane, 'split', { edge, selection });
    return state(id, openRequests.shift());
  }
  async function drag(pane, x, y) {
    point = { x, y };
    controller.command(pane, 'drag', 'move');
    controller.command(pane, 'drag', 'end');
    await new Promise(resolve => setImmediate(resolve));
  }
  return { controller, state, measure, split, drag, attachments, previews, frames, openRequests, activations,
    cursor(x, y) { point = { x, y }; },
    sample(released, physical = point) { pointerSample(released, physical); },
    endPointer() { endPointer(); },
  };
}

test('conflicting actions wait for native embedding and can continue after its acknowledgement', async () => {
  const { controller, state, measure, split, cursor, attachments } = fixture({ linkReady: false });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  cursor(820, 80);
  controller.command(child, 'drag', 'move');
  controller.command(child, 'close');
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'notice', '正在连接窗格，请稍候再试']);
  assert.equal(child.messages.some(([, action]) => action === 'check-close'), false);
  assert.equal(child.messages.findLast(([, action]) => action === 'layout')[2].pending, true);

  [...attachments][0].ready = true;
  controller.frameChanged(host);
  assert.equal(child.messages.findLast(([, action]) => action === 'layout')[2].pending, false);
  controller.command(child, 'drag', 'move');
  cursor(1650, 330);
  controller.command(child, 'drag', 'end');
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(child.workspace.group, host.workspace.group);
});

test('display removal cancels an active drag and brings the host into the remaining work area', () => {
  const { controller, state, measure, split, cursor, previews } = fixture({
    fitBounds: bounds => ({ ...bounds, x: 0, y: Math.max(0, bounds.y) }),
  });
  const host = state('host', undefined, { x: 1650, y: -60, width: 1000, height: 800 });
  measure(host);
  const child = split(host, 'child', 'right');
  const original = host.workspace.group.tree;
  cursor(2320, 75);
  controller.command(child, 'drag', 'move');
  controller.displaysChanged(true);
  assert.equal(previews.at(-1), null);
  assert.deepEqual(host.win.getBounds(), { x: 0, y: 0, width: 1000, height: 800 });
  assert.equal(host.workspace.group.tree, original);
});

test('restoring into a new host opens only the selected conversation until another slot is clicked', async () => {
  const calls = [];
  const first = { kind: 'chat', id: '114ebe69-5738-4df1-bae9-782e865f0d47' };
  const second = { kind: 'codex', id: '214ebe69-5738-4df1-bae9-782e865f0d47' };
  const snapshot = { tree: { axis: 'columns', ratio: .7, first: 'left', second: 'right' }, active: 'right',
    panes: [{ key: 'left', ref: first }, { key: 'right', ref: second }], font: 115 };
  const { controller, state, measure, split, openRequests } = fixture({ library: {
    scope: async () => 'account-a', newId: () => 'placeholder', store: { get: () => snapshot },
    referenceOf: value => value, async navigate(pane, ref, allowed) {
      if (await allowed()) calls.push([pane, ref]);
    },
  } });
  const original = state('original');
  measure(original);
  split(original, 'current-child', 'right');
  controller.command(original, 'library', { action: 'restore', id: 'saved' });
  await new Promise(resolve => setImmediate(resolve));
  const reopened = state('restored', openRequests.shift());
  measure(reopened);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tree.leaves(original.workspace.group.tree), ['original', 'current-child']);
  assert.deepEqual(calls, [[reopened, second]]);
  assert.equal(reopened.workspace.group.font, 115);
  assert.deepEqual(tree.leaves(reopened.workspace.group.tree), ['placeholder', 'restored']);
  controller.command(reopened, 'load-slot', 'placeholder');
  const extra = state('lazy', openRequests.shift());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [[reopened, second], [extra, first]]);
  assert.deepEqual(tree.leaves(reopened.workspace.group.tree), ['lazy', 'restored']);
  controller.forget(extra);
  controller.forget(reopened);
});

test('closing a restored pane while its account lookup is pending cancels navigation', async () => {
  const ref = { kind: 'chat', id: '114ebe69-5738-4df1-bae9-782e865f0d47' };
  const snapshot = { tree: 'saved', active: 'saved', panes: [{ key: 'saved', ref }], font: 100 };
  const { promise, resolve } = Promise.withResolvers();
  const navigations = [];
  let checks = 0;
  const { controller, state, openRequests } = fixture({ library: {
    scope: async () => ++checks === 2 ? promise : 'account-a',
    store: { get: () => snapshot },
    newId: () => assert.fail('A single saved pane does not require a placeholder'),
    async navigate(pane) { navigations.push(pane); },
  } });
  const original = state('original');
  controller.command(original, 'library', { action: 'restore', id: 'preset' });
  await new Promise(resolve => setImmediate(resolve));
  const restored = state('restored', openRequests.shift());
  assert.equal(checks, 2);
  controller.forget(restored);
  resolve('account-a');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(navigations.length, 0);
});

test('locating a saved conversation reveals the embedded pane and activates its other workspace', async () => {
  const ref = { kind: 'chat', id: '114ebe69-5738-4df1-bae9-782e865f0d47' };
  const snapshot = { tree: 'saved', active: 'saved', panes: [{ key: 'saved', ref }], font: 100 };
  const { controller, state, measure, split, openRequests, activations } = fixture({ library: {
    scope: async () => 'account-a', store: { get: () => snapshot }, referenceOf: value => value,
    navigate() { assert.fail('locating an existing conversation must not reopen it'); },
  } });
  const host = state('original');
  measure(host);
  const child = split(host, 'existing', 'right');
  controller.command(child, 'reference', ref);
  controller.command(host, 'fold');
  assert.equal(host.workspace.group.folded, true);

  const other = state('another-workspace');
  controller.command(other, 'library', { action: 'restore', id: 'saved' });
  await new Promise(resolve => setImmediate(resolve));
  const restored = state('restored', openRequests.shift());
  controller.command(restored, 'locate-existing');
  assert.equal(host.workspace.group.folded, false);
  assert.equal(host.workspace.group.active, child.workspace.id);
  assert.equal(child.workspace.link.shape[3], 1);
  assert.deepEqual(activations.at(-1), [host, child, true]);
});

test('the renderer gets an acknowledgement for the current conversation reference', () => {
  const { controller, state } = fixture({ library: { referenceOf: ref => ref, scope: async () => 'account-a' } });
  const window = state('host');
  const ref = { kind: 'chat', id: '114ebe69-5738-4df1-bae9-782e865f0d47' };
  controller.command(window, 'reference', ref);
  assert.deepEqual(window.messages.at(-1), ['cpn-workspace', 'reference-ready', ref]);
  controller.command(window, 'reference', null);
  assert.deepEqual(window.messages.at(-1), ['cpn-workspace', 'reference-ready', null]);
});

test('an existing pane cannot save or bookmark its old conversation under a different desktop account', async () => {
  let account = 'account-a';
  let writes = 0;
  const { controller, state } = fixture({ library: {
    scope: async () => account, referenceOf: ref => ref,
    store: { save() { writes++; }, bookmark() { writes++; } },
  } });
  const window = state('host');
  controller.command(window, 'reference', { kind: 'chat', id: '114ebe69-5738-4df1-bae9-782e865f0d47' });
  await new Promise(resolve => setImmediate(resolve));
  account = 'account-b';
  controller.command(window, 'library', { action: 'save', name: '旧账号会话' });
  controller.command(window, 'library', { action: 'bookmark', mark: { anchor: 'turn-1' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
  assert.match(window.messages.at(-1)[2].message, /账号不匹配/);
});

test('sidebar mode and new chat follow the focused leaf of a mixed workspace', () => {
  const { controller, state, measure, split, activations } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  controller.command(host, 'pane-mode', 'work');
  controller.command(child, 'pane-mode', 'codex');
  controller.command(child, 'focus');
  assert.equal(host.messages.findLast(([, action]) => action === 'layout')[2].activeMode, 'codex');
  controller.command(host, 'new-chat');
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'new-chat', 'codex']);
  controller.command(host, 'new-chat', 'work');
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'new-chat', 'work']);
  assert.deepEqual(activations.at(-1), [host, child]);
  controller.command(host, 'focus');
  assert.equal(host.messages.at(-1)[2].activeMode, 'work');
  controller.command(host, 'new-chat');
  assert.deepEqual(host.messages.at(-1), ['cpn-workspace', 'new-chat', 'work']);
  assert.equal(child.messages.filter(([, action]) => action === 'new-chat').length, 2);
  controller.command(host, 'fold');
  controller.command(host, 'new-chat');
  assert.equal(host.messages.filter(([, action]) => action === 'new-chat').length, 1);
});

test('toolbar history follows the active embedded pane and its native availability', () => {
  const { controller, state, measure, split, activations } = fixture();
  const host = state('host');
  measure(host);
  const right = split(host, 'right', 'right');
  const lower = split(right, 'lower', 'bottom');
  const count = pane => pane.messages.filter(([, action]) => action === 'navigate-history').length;
  const history = () => host.messages.findLast(([, action]) => action === 'layout')[2].focusedHistory;

  controller.command(host, 'history-state', '01');
  controller.command(right, 'history-state', '10');
  assert.equal(history(), '00');
  controller.command(host, 'navigate-history', 'back');
  assert.equal(count(lower), 0);

  controller.command(right, 'focus');
  assert.equal(history(), '10');
  controller.command(host, 'navigate-history', 'forward');
  assert.equal(count(right), 0);
  controller.command(host, 'navigate-history', 'back');
  assert.deepEqual(right.messages.at(-1), ['cpn-workspace', 'navigate-history', 'back']);
  assert.deepEqual(activations.at(-1), [host, right]);
  assert.equal(count(host), 0);
  assert.equal(count(lower), 0);

  controller.command(right, 'history-state', '01');
  assert.deepEqual(host.messages.at(-1), ['cpn-workspace', 'focused-history', '01']);
  controller.command(host, 'navigate-history', 'forward');
  assert.deepEqual(right.messages.at(-1), ['cpn-workspace', 'navigate-history', 'forward']);

  controller.command(host, 'focus');
  assert.equal(history(), null);
  controller.command(host, 'navigate-history', 'forward');
  controller.command(lower, 'navigate-history', 'forward');
  assert.equal(count(host), 0);
  assert.equal(count(right), 2);
});

test('sidebar pages and their selection follow only the focused embedded pane', () => {
  const { controller, state, measure, split, activations } = fixture();
  const host = state('host');
  measure(host);
  const right = split(host, 'right', 'right');
  const bottom = split(right, 'bottom', 'bottom');
  const selected = () => host.messages.findLast(([, action]) => action === 'layout')[2].focusedDestination;
  const navigations = pane => pane.messages.filter(([, action]) => action === 'navigate-sidebar');
  const review = { to: '/code-review', options: { state: { sidebarPrimaryContent: true } } };
  controller.command(right, 'sidebar-destination', 'builtin:space');
  controller.command(right, 'focus');
  assert.equal(selected(), 'builtin:space');
  controller.command(host, 'navigate-sidebar', review);
  assert.deepEqual(navigations(right), [['cpn-workspace', 'navigate-sidebar', review]]);
  assert.deepEqual(activations.at(-1), [host, right]);
  controller.command(right, 'sidebar-destination', 'builtin:pull-requests');
  assert.deepEqual(host.messages.at(-1), ['cpn-workspace', 'focused-destination', 'builtin:pull-requests']);

  controller.command(right, 'sidebar-destination', '');
  assert.deepEqual(host.messages.at(-1), ['cpn-workspace', 'focused-destination', '']);
  controller.command(bottom, 'focus');
  assert.equal(selected(), '');
  const scheduled = { to: { pathname: '/scheduled', search: '?view=all' } };
  controller.command(host, 'navigate-sidebar', scheduled);
  assert.deepEqual(navigations(bottom), [['cpn-workspace', 'navigate-sidebar', scheduled]]);
  for (const to of ['//example.test', 'https://example.test/page', '/\\example.test', 1]) {
    controller.command(host, 'navigate-sidebar', { to });
  }
  controller.command(right, 'navigate-sidebar', review);
  controller.command(host, 'focus');
  assert.equal(selected(), null);
  controller.command(host, 'navigate-sidebar', review);
  assert.equal(navigations(right).length, 1);
  assert.equal(navigations(bottom).length, 1);
  assert.equal(navigations(host).length, 0);
});

test('model popup cutouts update the native clip without republishing the composer layout', () => {
  const { controller, state, measure, split, attachments } = fixture({ linkReady: true });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  const count = pane => pane.messages.filter(([, action]) => action === 'layout').length;
  const before = [count(host), count(child)];
  const menuRect = [[.45, .7, .60, .97]];
  controller.command(host, 'overlay', [false, menuRect]);
  assert.deepEqual([...attachments][0].overlay, [false, menuRect]);
  controller.command(host, 'overlay', null);
  assert.equal([...attachments][0].overlay, null);
  assert.deepEqual([count(host), count(child)], before);

  controller.command(host, 'overlay', [true, menuRect]);
  assert.equal(child.messages.at(-1)[2].modal, true);
  controller.command(host, 'overlay', null);
  assert.equal(child.messages.at(-1)[2].modal, false);
});

test('a native dialog for a split pane stays with its host and releases the focused pane on dismissal', async () => {
  const { controller, state, split, measure, attachments, activations } = fixture();
  const host = state('host');
  measure(host);
  const right = split(host, 'right', 'right');
  const above = split(host, 'above', 'top');
  controller.command(right, 'focus');
  const normalOverlay = [false, [[.1, .2, .3, .4]]];
  controller.command(host, 'overlay', normalOverlay);
  const rightLink = [...attachments].find(link => link.child === right);
  assert.equal(rightLink.shape[3], 1);

  let dismiss;
  const open = controller.showModal(right, owner => {
    assert.equal(owner, host.win);
    return new Promise(resolve => { dismiss = resolve; });
  });
  for (const link of attachments) {
    assert.deepEqual(link.overlay, [true, normalOverlay[1]]);
    assert.equal(link.shape[3], 0);
    assert.equal(link.shape[4], 1);
  }
  controller.command(above, 'focus');
  controller.command(host, 'new-chat', 'work');
  assert.deepEqual(activations.at(-1), [host, right]);
  assert.ok(!right.messages.some(([, action]) => action === 'new-chat'));

  dismiss({ response: 1 });
  assert.deepEqual(await open, { response: 1 });
  assert.deepEqual(rightLink.overlay, normalOverlay);
  assert.equal(rightLink.shape[3], 1);
  controller.command(host, 'new-chat', 'work');
  assert.deepEqual(right.messages.at(-1), ['cpn-workspace', 'new-chat', 'work']);

  await assert.rejects(controller.showModal(right, async () => { throw new Error('dialog unavailable'); }), /unavailable/);
  assert.deepEqual(rightLink.overlay, normalOverlay);
  assert.equal(rightLink.shape[3], 1);
});

test('a child can take the content area without rebuilding the layout and restore the prior focus', () => {
  const { controller, state, measure, split, attachments } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  controller.command(host, 'focus');
  const original = host.workspace.group.tree;
  controller.command(child, 'solo');
  const message = host.messages.findLast(([, action]) => action === 'layout')[2];
  assert.equal(message.hidePrimary, true);
  assert.equal(message.active, 'child');
  assert.equal(host.workspace.group.tree, original);
  assert.equal(attachments.size, 1);
  controller.command(child, 'solo');
  assert.equal(host.workspace.group.active, 'host');
  assert.equal(host.workspace.group.tree, original);
});

test('undo reverses a cross-window detach with its original live views', async () => {
  const { controller, state, measure, split, drag } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  const original = host.workspace.group.tree;
  await drag(child, 1600, 270);
  assert.notEqual(host.workspace.group, child.workspace.group);
  controller.command(child, 'undo');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.workspace.group, child.workspace.group);
  assert.equal(host.workspace.group.tree, original);
});

test('undoing a split uses the existing draft and task close guard', () => {
  const { controller, state, measure, split } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  controller.command(host, 'undo');
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'check-close', undefined]);
  controller.command(child, 'close-answer', false);
  assert.deepEqual(tree.leaves(host.workspace.group.tree), ['host', 'child']);
  assert.match(child.messages.at(-1)[2], /草稿/);
});

test('detaching and merging panes retain their existing native window and selection', async () => {
  const { controller, state, measure, split, drag, attachments } = fixture();
  const host = state('a');
  measure(host);
  const b = split(host, 'b', 'right', { key: 'task' });
  const c = split(b, 'c', 'bottom');
  assert.deepEqual(tree.leaves(host.workspace.group.tree), ['a', 'b', 'c']);
  assert.equal(attachments.size, 2);
  assert.deepEqual(b.messages.find(([, action]) => action === 'choose')?.[2], { key: 'task' });

  const originalWindow = c.win;
  await drag(c, 1050, 450);
  assert.equal(c.workspace.group.host.state.win, originalWindow);
  assert.equal(attachments.size, 1);
  assert.deepEqual(tree.leaves(host.workspace.group.tree), ['a', 'b']);

  controller.activated(host);
  controller.activated(c);
  await drag(c, 975, 520);
  assert.equal(c.workspace.group, host.workspace.group);
  assert.equal(c.win, originalWindow);
  assert.equal(host.workspace.group.active, 'c');
  assert.equal(attachments.size, 2);
  controller.command(host, 'choose', { key: 'another' });
  assert.deepEqual(c.messages.at(-1), ['cpn-workspace', 'choose', { key: 'another' }]);
});

test('moving the host pane out promotes a remaining pane without opening new windows', async () => {
  const { state, measure, split, drag, attachments } = fixture();
  const a = state('a');
  measure(a);
  const b = split(a, 'b', 'right');
  const c = split(b, 'c', 'bottom');
  await drag(a, 1350, 450);
  assert.equal(a.workspace.group.host.state, a);
  assert.equal(b.workspace.group.host.state, b);
  assert.equal(c.workspace.group.host.state, b);
  measure(b);
  assert.deepEqual([...attachments].map(link => [link.host, link.child]), [[b, c]]);
});

test('a late window cannot block subsequent splits after its target has detached', async () => {
  const { controller, state, measure, split, drag, openRequests } = fixture();
  const host = state('host');
  measure(host);
  const remaining = split(host, 'remaining', 'right');
  controller.command(host, 'focus');
  controller.command(host, 'split', { edge: 'bottom' });
  const pending = openRequests.shift();
  assert.equal(pending.target, 'host');
  await drag(host, 1350, 450);
  const late = state('late', pending);
  assert.deepEqual(tree.leaves(late.workspace.group.tree), ['late']);

  controller.command(remaining, 'split', { edge: 'bottom' });
  assert.equal(openRequests.length, 1);
});

test('renderer measurements cannot reattach peers to a departing host during promotion', async () => {
  let resume;
  const held = new Promise(resolve => { resume = resolve; });
  const { controller, state, measure, split, drag, attachments, activations } = fixture({ waitForDetach: () => held });
  const host = state('host');
  measure(host);
  const first = split(host, 'first', 'right');
  const second = split(first, 'second', 'bottom');
  await drag(host, 1350, 450);
  assert.equal(attachments.size, 0);
  controller.command(second, 'pane-chrome', { top: 39, scale: 1.25 });
  assert.equal(attachments.size, 0);
  controller.command(second, 'focus');
  assert.deepEqual(activations, []);

  resume();
  await new Promise(resolve => setImmediate(resolve));
  measure(first);
  assert.deepEqual([...attachments].map(link => [link.host, link.child]), [[first, second]]);
  controller.command(second, 'focus');
  assert.deepEqual(activations, [[first, second]]);
});

test('native title-bar movement can dock on the other display without a renderer pointer-up', async () => {
  const { controller, state, measure, cursor, sample, previews } = fixture({ globalPointer: true });
  const destination = state('destination', undefined, { x: 1500, y: -20, width: 1000, height: 800 });
  measure(destination);
  const source = state('source', undefined, { x: 430, y: 50, width: 650, height: 540 });
  source.win.setBounds({ x: 520, y: 50, width: 650, height: 540 });
  cursor(880, 64);
  controller.nativeMove(source);
  sample(false);
  cursor(1590, -8);
  sample(false);
  assert.deepEqual(previews.at(-1), {
    display: { id: 2, workArea: { x: 1400, y: -80, width: 1400, height: 980 } },
    bounds: { x: 1507, y: 20, width: 986, height: 372 }, label: '合并到上方', floating: false,
    panes: [{ x: 1507, y: 20, width: 986, height: 372, highlighted: true },
      { x: 1507, y: 402, width: 986, height: 371, highlighted: false }],
    dividers: [{ x: 1507, y: 392, width: 986, height: 10 }],
  });
  sample(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(source.workspace.group, destination.workspace.group);
  assert.equal(previews.at(-1), null);
  assert.deepEqual(tree.leaves(source.workspace.group.tree), ['source', 'destination']);
});

test('the full preview matches the committed tree and fades only after the current placement was applied', async () => {
  const { controller, state, measure, split, cursor, sample, previews, frames, attachments } = fixture({
    globalPointer: true, linkReady: true, retainedPreview: true, screenToDipPoint: point => point,
  });
  const host = state('host');
  measure(host);
  const right = split(host, 'right', 'right');
  const lower = split(host, 'lower', 'bottom');
  cursor(800, 74);
  controller.command(right, 'arm-drag', { x: 800, y: 74 });
  cursor(250, 400);
  sample(false);
  assert.equal(previews.at(-1).label, '交换窗格');
  assert.equal(previews.at(-1).panes.filter(pane => pane.highlighted).length, 2);
  sample(true, { x: 12, y: 610 });
  const confirmedPreview = previews.at(-1);
  assert.equal(confirmedPreview.label, '合并到左侧');
  assert.equal(confirmedPreview.panes.filter(pane => pane.highlighted).length, 1);
  assert.equal(frames.at(-1).boards[0].rectangles.length, 5);
  await new Promise(resolve => setImmediate(resolve));
  const lastLayout = host.messages.findLast(([, action]) => action === 'layout')[2];
  assert.ok(lastLayout.placement > 0);
  const toRect = ({ left, top, width, height }) => ({ x: left, y: top, width, height });
  assert.deepEqual(host.workspace.group.grid.panes.map(toRect),
    confirmedPreview.panes.map(({ highlighted, ...pane }) => pane));
  assert.deepEqual(host.workspace.group.grid.dividers.map(toRect), confirmedPreview.dividers);
  controller.command(host, 'layout-applied', lastLayout.placement - 1);
  for (const link of attachments) link.placed = lastLayout.placement - 1;
  controller.nativePlaced(host);
  assert.notEqual(frames.at(-1), 'finish');
  controller.command(host, 'layout-applied', lastLayout.placement);
  assert.notEqual(frames.at(-1), 'finish');
  for (const link of attachments) link.placed = lastLayout.placement;
  controller.nativePlaced(host);
  assert.equal(frames.at(-1), 'finish');
  assert.equal(previews.at(-1), null);
  assert.equal(lower.workspace.group, host.workspace.group);
});

test('drag release uses the X11 sample even if Electron and renderer report stale positions', async () => {
  const { controller, state, measure, split, cursor, sample, previews } = fixture({
    globalPointer: true,
    screenToDipPoint: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
  });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  cursor(760, 70);
  controller.command(child, 'drag', 'move');
  sample(false, { x: 3280, y: 600 });
  assert.equal(previews.at(-1).display.id, 2);
  controller.command(child, 'drag', 'end');
  assert.equal(child.workspace.group, host.workspace.group);
  sample(true, { x: 3280, y: 600 });
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(child.workspace.group, host.workspace.group);
  assert.ok(child.win.getBounds().x >= 1400);
});

test('a spanning dock preview is clipped and transformed for each physical display', () => {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1400, height: 1000 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 1400, y: -80, width: 1400, height: 980 }, scaleFactor: 2 },
  ];
  const { controller, state, measure, cursor, sample, frames } = fixture({ globalPointer: true,
    getAllDisplays: () => displays,
    screenToDipPoint: ({ x, y }) => x < 1400 ? { x, y } : { x: 1400 + (x - 1400) / 2, y: y / 2 },
    dipToScreenPoint: ({ x, y }) => x < 1400 ? { x, y } : { x: 1400 + (x - 1400) * 2, y: y * 2 },
  });
  const destination = state('destination', undefined, { x: 1000, y: 0, width: 1000, height: 800 });
  measure(destination);
  const source = state('source', undefined, { x: 100, y: 80, width: 650, height: 540 });
  cursor(300, 134);
  controller.command(source, 'arm-drag', { x: 300, y: 134, dark: false, reduceMotion: true });
  sample(false, { x: 1700, y: 800 });
  const { boards, dark, reduceMotion } = frames.at(-1);
  assert.equal(dark, false);
  assert.equal(reduceMotion, true);
  assert.deepEqual(boards.map(board => board.id), [1, 2]);
  assert.ok(boards[0].rectangles.every(rect => rect.x + rect.width <= 1400));
  assert.ok(boards[1].rectangles.every(rect => rect.x >= 1400));
  assert.equal(boards[0].label, '');
  assert.equal(boards[1].label, '合并到右侧');
  assert.equal(boards[1].rectangles.find(rect => rect.kind === 'selected').height, 1506);
  controller.command(source, 'cancel-drag');
});

test('the drag handle can track a rapid cross-screen release without moving on a click', async () => {
  const { controller, state, measure, split, cursor, sample } = fixture({
    globalPointer: true, screenToDipPoint: point => point,
  });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  cursor(760, 70);
  controller.command(child, 'arm-drag', { x: 760, y: 70 });
  sample(true, { x: 762, y: 70 });
  assert.equal(child.workspace.group, host.workspace.group);

  controller.command(child, 'arm-drag', { x: 760, y: 70 });
  sample(true, { x: 1650, y: 300 });
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(child.workspace.group, host.workspace.group);
  assert.ok(child.win.getBounds().x >= 1400);
});

test('a stopped X11 tracker still allows a renderer release to finish the drag', async () => {
  const { controller, state, measure, split, cursor, endPointer } = fixture({ globalPointer: true });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  cursor(760, 70);
  controller.command(child, 'drag', 'move');
  cursor(1650, 300);
  controller.command(child, 'drag', 'end');
  assert.equal(child.workspace.group, host.workspace.group);
  endPointer();
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(child.workspace.group, host.workspace.group);
  assert.ok(child.win.getBounds().x >= 1400);
});

test('a stopped X11 tracker without a renderer release clears the gesture', async () => {
  const { controller, state, measure, split, cursor, sample, endPointer } = fixture({ globalPointer: true });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  cursor(760, 70);
  controller.command(child, 'drag', 'move');
  endPointer();
  await new Promise(resolve => setTimeout(resolve, 380));
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'drag-finished', undefined]);
  assert.equal(child.workspace.group, host.workspace.group);

  controller.command(child, 'drag', 'move');
  cursor(1650, 300);
  sample(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(child.workspace.group, host.workspace.group);
});

test('detached windows can change their font independently and adopt the destination font when merged', async () => {
  const { controller, state, measure, split, drag, previews } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  controller.command(child, 'font', 130);
  controller.command(host, 'font', 85);
  await drag(child, 1750, 200);
  const indicator = previews.find(model => model?.floating);
  assert.equal(indicator.display.id, 2);
  assert.deepEqual(child.win.getNormalBounds(), indicator.bounds);
  assert.equal(child.messages.filter(([, action]) => action === 'layout').at(-1)[2].font, 85);
  controller.command(child, 'font-wheel', 1);
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'font', 90]);
  controller.command(host, 'font', 115);
  assert.deepEqual(child.messages.at(-1), ['cpn-workspace', 'font', 90]);
  await drag(child, 900, 350);
  assert.equal(child.messages.filter(([, action]) => action === 'layout').at(-1)[2].font, 115);
  controller.command(child, 'font-wheel', 1);
  assert.deepEqual(host.messages.at(-1), ['cpn-workspace', 'font', 120]);
});

test('the floated pane restores the preview bounds after a delayed native maximize', async () => {
  const { state, measure, split, drag, previews } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  const setBounds = child.win.setBounds;
  let maximized = false;
  child.win.on = () => {};
  child.win.isMaximized = () => maximized;
  child.win.unmaximize = () => { maximized = false; };
  child.win.show = () => setTimeout(() => {
    maximized = true;
    setBounds({ x: 1400, y: -80, width: 1400, height: 980 });
  }, 5);
  await drag(child, 1750, 240);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(maximized, false);
  assert.deepEqual(child.win.getBounds(), previews.find(frame => frame?.floating).bounds);
  assert.equal(child.messages.findLast(([, action]) => action === 'layout')[2].host, 'child');
});

test('native divider guide moves across an embedded window while the layout waits for release', () => {
  const { controller, state, measure, split, cursor, sample, previews } = fixture({ globalPointer: true });
  const host = state('host');
  measure(host);
  split(host, 'child', 'right');
  const group = host.workspace.group;
  const initial = group.grid.dividers[0];
  cursor(initial.left + 5, 200);
  controller.command(host, 'resize-start', { kind: 'divider', path: '' });
  sample(false);
  cursor(initial.left + 119, 200);
  sample(false);
  assert.equal(group.tree.ratio, .5);
  const { x, width } = previews.at(-1).bounds;
  assert.equal(x + width / 2, initial.left + 119);
  assert.match(previews.at(-1).label, /^\d+% \/ \d+%$/);
  assert.equal(previews.at(-1).guide, true);
  sample(true);
  assert.ok(group.tree.ratio > .6);
  assert.equal(previews.at(-1), null);
});

test('a pointer entering an embedded surface clears the divider even without DOM leave', async () => {
  const { controller, state, measure, split, cursor } = fixture();
  const host = state('host');
  measure(host);
  split(host, 'child', 'right');
  const separator = host.workspace.group.grid.dividers[0];
  cursor(separator.left + 5, 300);
  controller.command(host, 'divider-hover', separator.path);
  cursor(separator.left + separator.width + 20, 300);
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.deepEqual(host.messages.at(-1), ['cpn-workspace', 'divider-hover-ended', separator.path]);
});

test('Escape in an embedded pane cancels the host divider without applying the preview', () => {
  const { controller, state, measure, split, cursor, sample, previews } = fixture({ globalPointer: true });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'bottom');
  const group = host.workspace.group;
  const initial = group.grid.dividers[0];
  cursor(300, initial.top + 5);
  controller.command(host, 'resize-start', { kind: 'divider', path: '' });
  sample(false);
  cursor(300, initial.top + 125);
  sample(false);

  assert.equal(controller.cancelFromKeyboard({ session: host.session }), false);
  assert.equal(previews.at(-1).guide, true);
  assert.equal(controller.cancelFromKeyboard(child), true);
  assert.equal(previews.at(-1), null);
  assert.equal(group.tree.ratio, .5);
  controller.command(host, 'resize-update', 'end');
  assert.equal(group.tree.ratio, .5);
  assert.equal(controller.cancelFromKeyboard(child), false);
});

test('each embedded titlebar is clipped according to its own chrome height and display scale', () => {
  const { controller, state, split, attachments } = fixture();
  const host = state('host');
  controller.command(host, 'measure', { width: 1000, height: 800, left: 0, top: 54, scale: 1.6 });
  const upper = split(host, 'upper', 'right');
  const lower = split(upper, 'lower', 'bottom');
  controller.command(upper, 'pane-chrome', { top: 32, scale: 1.25 });
  controller.command(lower, 'pane-chrome', { top: 44, scale: 1.6 });
  const shape = pane => [...attachments].find(link => link.child === pane).shape;
  assert.equal(shape(upper)[2], (32 * 1.25 - 1) / (800 * 1.6));
  assert.equal(shape(lower)[2], (44 * 1.6 - 1) / (800 * 1.6));
  controller.command(lower, 'pane-chrome', { top: 28, scale: 1.25 });
  assert.equal(shape(lower)[2], (28 * 1.25 - 1) / (800 * 1.6));
});

test('resizing from any outside edge keeps the opposite edge anchored', () => {
  const { controller, state, cursor, sample } = fixture({ globalPointer: true });
  for (const [edge, dx, dy, bounds] of [
    ['left', -100, 0, { x: -100, y: 0, width: 1100, height: 800 }],
    ['right', 100, 0, { x: 0, y: 0, width: 1100, height: 800 }],
    ['top', 0, -75, { x: 0, y: -75, width: 1000, height: 875 }],
    ['bottom', 0, 75, { x: 0, y: 0, width: 1000, height: 875 }],
  ]) {
    const host = state(edge);
    cursor(500, 400);
    controller.command(host, 'resize-start', { kind: 'frame', edge });
    cursor(500 + dx, 400 + dy);
    sample(true);
    assert.deepEqual(host.win.getBounds(), bounds);
  }
});

test('dropEdge handles zero-sized boxes safely and cross-window merge rechecks pane capacity', async () => {
  assert.equal(tree.dropEdge({ left: 0, top: 0, width: 0, height: 0 }, 0, 0), 'left');
  const { controller, state, measure, split, drag } = fixture();
  const source = state('source');
  measure(source);
  const destination = state('destination');
  measure(destination, { x: 1400, y: 0, width: 1000, height: 800 });
  for (let i = 1; i < 8; i++) split(destination, `d${i}`, i % 2 ? 'right' : 'bottom');
  assert.equal(tree.leaves(destination.workspace.group.tree).length, 8);
  await drag(source, 1900, 400);
  assert.equal(tree.leaves(destination.workspace.group.tree).length, 8);
  assert.notEqual(source.workspace.group, destination.workspace.group);
});

test('closing the other pane while in solo mode exits solo so the remaining pane can split', async () => {
  const { controller, state, measure, split, openRequests } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  controller.command(host, 'solo');
  assert.equal(host.workspace.group.solo, 'host');
  controller.forget(child);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.workspace.group.solo, null);
  assert.equal(host.messages.findLast(([, action]) => action === 'layout')[2].solo, false);
  controller.command(host, 'split', { edge: 'right' });
  assert.equal(openRequests.length, 1);
});

test('removing the last empty restored slot clears paused, folded, and solo flags', async () => {
  const first = { kind: 'chat', id: '114ebe69-5738-4df1-bae9-782e865f0d47' };
  const snapshot = {
    tree: { axis: 'columns', ratio: .5, first: 'left', second: 'right' }, active: 'left',
    panes: [{ key: 'left', ref: first }, { key: 'right', ref: null }], font: 100,
  };
  const { controller, state, measure, openRequests } = fixture({ library: {
    scope: async () => 'account-a', newId: () => 'empty-slot', store: { get: () => snapshot },
    referenceOf: value => value, async navigate() {},
  } });
  const original = state('original');
  controller.command(original, 'library', { action: 'restore', id: 'saved' });
  await new Promise(resolve => setImmediate(resolve));
  const reopened = state('restored', openRequests.shift());
  measure(reopened);
  controller.command(reopened, 'pause-restore');
  controller.command(reopened, 'solo');
  assert.equal(reopened.workspace.group.paused, true);
  assert.equal(reopened.workspace.group.solo, 'restored');
  controller.command(reopened, 'remove-empty-slot', 'empty-slot');
  assert.equal(reopened.workspace.group.paused, false);
  assert.equal(reopened.workspace.group.folded, false);
  assert.equal(reopened.workspace.group.solo, null);
  controller.command(reopened, 'split', { edge: 'right' });
  assert.equal(openRequests.length, 1);
});

test('disconnecting during standalone bounds confirmation does not record a stale undo entry', async () => {
  const { controller, state, measure, split, drag } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  child.win.on = () => {};
  const move = drag(child, 1750, 240);
  await new Promise(resolve => setTimeout(resolve, 10));
  controller.forget(child);
  await move;
  await new Promise(resolve => setTimeout(resolve, 40));
  controller.command(host, 'undo');
  assert.match(host.messages.at(-1)[2], /没有可撤销/);
});

test('synchronous watchPointer failure falls back to renderer drag events instead of a dead handle', async () => {
  const { controller, state, measure, split, cursor } = fixture({
    watchPointer: (_sample, onEnd) => {
      onEnd();
      return { stop() {}, finish() {}, preview() {} };
    },
  });
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  cursor(700, 320);
  controller.command(child, 'drag', 'move');
  cursor(1750, 240);
  controller.command(child, 'drag', 'end');
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(host.workspace.group, child.workspace.group);
});

test('undo is deferred while a modal overlay is open and suppresses nativeMove during restore', async () => {
  const { controller, state, measure, split, drag } = fixture();
  const host = state('host');
  measure(host);
  const child = split(host, 'child', 'right');
  const original = host.workspace.group.tree;
  await drag(child, 1600, 270);
  child.workspace.group.overlays = [true, []];
  controller.command(child, 'undo');
  assert.match(child.messages.at(-1)[2], /没有可撤销/);
  child.workspace.group.overlays = null;
  controller.command(child, 'undo');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.workspace.group.tree, original);
  assert.ok(host.workspace.suppressNativeUntil > Date.now());
});

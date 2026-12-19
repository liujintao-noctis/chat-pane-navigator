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

function fixture({ globalPointer = false } = {}) {
  const session = {};
  const openRequests = [];
  const attachments = new Set();
  const previews = [];
  let point = { x: 0, y: 0 };
  let pointerSample;
  const controller = workspace.createWorkspaces({
    screen: { getCursorScreenPoint: () => point,
      getDisplayNearestPoint: ({ x }) => x >= 1400 ? { id: 2, workArea: { x: 1400, y: -80, width: 1400, height: 980 } }
        : { id: 1, workArea: { x: 0, y: 0, width: 1400, height: 1000 } } },
    treeModel: tree,
    available: state => !state.win.isDestroyed(),
    preview: value => previews.push(value),
    watchPointer: globalPointer ? sample => {
      pointerSample = sample;
      return { stop() { pointerSample = null; }, preview() {} };
    } : undefined,
    preventRestore() {},
    track() {},
    attach(host, child, link, shape) {
      link ??= { host, child };
      link.shape = shape;
      attachments.add(link);
      return link;
    },
    async detach(link) { attachments.delete(link); },
    openWindow(host, request) { openRequests.push(request); },
  });
  function state(id, request = undefined, bounds = { x: 0, y: 0, width: 1000, height: 800 }) {
    const messages = [];
    const win = {
      isDestroyed: () => false, isMaximized: () => false, isMinimized: () => false, isVisible: () => true,
      getContentBounds: () => bounds, getNormalBounds: () => bounds,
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
  return { controller, state, measure, split, drag, attachments, previews,
    cursor(x, y) { point = { x, y }; }, sample(released) { pointerSample(released); } };
}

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
    bounds: { x: 1500, y: 20, width: 1000, height: 375 }, label: '合并到上方', floating: false,
  });
  sample(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(source.workspace.group, destination.workspace.group);
  assert.equal(previews.at(-1), null);
  assert.deepEqual(tree.leaves(source.workspace.group.tree), ['source', 'destination']);
});

test('moving a pane to the second display previews its real window bounds and keeps its font level', async () => {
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
  assert.equal(child.messages.filter(([, action]) => action === 'layout').at(-1)[2].font, 130);
  await drag(child, 900, 350);
  assert.equal(child.messages.filter(([, action]) => action === 'layout').at(-1)[2].font, 130);
  assert.equal(host.messages.filter(([, action]) => action === 'layout').at(-1)[2].font, 85);
});

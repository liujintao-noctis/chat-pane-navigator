import assert from 'node:assert/strict';
import test from 'node:test';
import { box, makeDocument, installGlobals } from './directory_dom_fixture.js';
import { createReading } from '../src/renderer/conversation-reading.js';

test('reply priority collapses only successful outputs and preserves approval and active work', t => {
  const document = makeDocument();
  const frames = [];
  installGlobals(t, {
    document,
    requestAnimationFrame: callback => { frames.push(callback); return frames.length; },
    MutationObserver: class { observe() {} disconnect() {} },
  });
  const main = document.createElement('main');
  const scroller = document.createElement('div');
  scroller.className = 'thread-scroll-container';
  main.append(scroller);
  document.body.append(main);
  const success = document.createElement('div');
  const pendingApproval = document.createElement('div');
  const approval = document.createElement('button');
  const stillRunning = document.createElement('div');
  success.setAttribute('data-cpn-successful-output', '');
  pendingApproval.setAttribute('data-cpn-successful-output', '');
  approval.setAttribute('data-codex-approval-surface', '');
  pendingApproval.append(approval);
  scroller.append(success, pendingApproval, stillRunning);

  const reader = createReading({ changed() {}, notice() {} });
  reader.apply({ reply: true, wrap: true });
  frames.shift()();
  assert.equal(document.documentElement.hasAttribute('data-cpn-wrap-code'), true);
  assert.equal(success.hasAttribute('data-cpn-output-folded'), true);
  assert.equal(pendingApproval.hasAttribute('data-cpn-output-folded'), false);
  assert.equal(stillRunning.hasAttribute('data-cpn-output-folded'), false);
  document.querySelector('.cpn-reveal-output').click();
  assert.equal(success.hasAttribute('data-cpn-output-folded'), false);
  assert.equal(document.activeElement, success);
});

test('a bookmark restores the offset inside an unmounted turn after it renders again', async t => {
  const document = makeDocument();
  const window = { location: { href: 'app://-/index.html?thread=reading' } };
  installGlobals(t, { document, window, CSS: { escape: value => value } });
  const main = document.createElement('main');
  const scroller = document.createElement('div');
  scroller.className = 'thread-scroll-container';
  scroller.bounds = box(0, 40, 500, 360);
  scroller.scrollHeight = 9000;
  const turn = document.createElement('article');
  turn.setAttribute('data-turn-key', 'old-turn');
  const title = document.createElement('h2');
  title.textContent = '可恢复的阅读位置';
  turn.append(title);
  const turnTop = 1100;
  turn.getBoundingClientRect = () => box(0, 40 + turnTop - scroller.scrollTop, 500, 600);
  let render;
  scroller.scrollTo = ({ top }) => {
    scroller.scrollTop = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
    clearTimeout(render);
    if (Math.abs(scroller.scrollTop - turnTop) < 360) render = setTimeout(() => scroller.append(turn), 20);
    else turn.remove();
  };
  main.append(scroller);
  document.body.append(main);
  scroller.scrollTop = 1230;
  scroller.append(turn);
  const notifications = [];
  const reader = createReading({ notice: message => notifications.push(message) });
  const mark = reader.anchor();
  assert.deepEqual(mark, { anchor: 'data-turn-key:old-turn', name: title.textContent, scrollTop: 1230, offset: -130 });
  scroller.scrollTo({ top: 8000 });
  assert.equal(turn.isConnected, false);
  await reader.jump(mark);
  assert.equal(turn.isConnected, true);
  assert.equal(scroller.scrollTop, 1230);
  assert.deepEqual(notifications, ['已定位到书签']);

  // Bookmarks from the previous release have only a key and a title.
  scroller.scrollTo({ top: 1900 });
  assert.equal(turn.isConnected, false);
  await reader.jump({ anchor: mark.anchor, name: mark.name });
  assert.equal(scroller.scrollTop, turnTop - 16);
  assert.equal(turn.isConnected, true);

  scroller.scrollTo({ top: 8000 });
  const interrupted = reader.jump(mark);
  window.location.href = 'app://-/index.html?thread=different';
  await interrupted;
  assert.equal(notifications.filter(message => message === '已定位到书签').length, 2);
});

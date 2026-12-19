import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDocument, installGlobals } from './directory_dom_fixture.js';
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

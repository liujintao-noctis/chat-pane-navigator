import assert from 'node:assert/strict';
import test from 'node:test';
import { createNearCodeEditor } from '../src/renderer/code-visibility.js';

test('a historical code pane exposes its source until the native editor comes near', () => {
  const root = {};
  let notify;
  let effect;
  let ready = false;
  class Observer {
    constructor(callback) { notify = callback; }
    observe(element) { assert.equal(element, target); }
    unobserve(element) { assert.equal(element, target); }
    disconnect() {}
  }
  const target = { closest: () => root, ownerDocument: { defaultView: { IntersectionObserver: Observer } } };
  const React = {
    useState: () => [ready, value => { ready = value; }],
    useEffect: callback => { effect = callback; },
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  const Editor = () => assert.fail('React must render the editor as a child');
  const render = createNearCodeEditor(React, Editor);
  const initial = { code: 'x < y\n', language: 'LaTeX', editorStateRef: {} };
  const props = { anchor: { current: target }, eager: false, editorProps: initial };
  const preview = render(props).children[0];
  assert.match(preview.props.className, /cpn-editor-code-wrap/);
  assert.equal(preview.children[0].children[0], initial.code);
  const cancel = effect();
  notify([{ target, isIntersecting: false }]);
  assert.equal(ready, false);
  notify([{ target, isIntersecting: true }]);
  const editable = render(props);
  assert.equal(editable.type, Editor);
  assert.equal(editable.props, initial);
  cancel();
});

test('a streaming code pane creates its editor without waiting for observation', () => {
  let effect;
  const React = {
    useState: ready => [ready, () => assert.fail('streaming editor should already be ready')],
    useEffect: callback => { effect = callback; },
    createElement: (type, props) => ({ type, props }),
  };
  const Editor = () => assert.fail('React must render the editor as a child');
  const render = createNearCodeEditor(React, Editor);
  const props = { code: 'running' };
  assert.deepEqual(render({ anchor: { current: null }, eager: true, editorProps: props }), { type: Editor, props });
  assert.equal(effect(), undefined);
});

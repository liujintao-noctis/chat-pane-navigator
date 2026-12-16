import assert from 'node:assert/strict';
import test from 'node:test';
import { renderConversationMath } from '../src/renderer/conversation-math.js';

test('reply math preserves annotations, display classes and KaTeX fallbacks', t => {
  globalThis.MathMLElement = class {};
  t.after(() => { delete globalThis.MathMLElement; });

  const native = '<span class="katex"><math xmlns="http://www.w3.org/1998/Math/MathML">' +
    '<semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math></span>';
  const math = native.replace('class="katex"', 'class="katex conversation-mathml"');
  const calls = [];
  class ParseError extends Error {}
  const katex = {
    ParseError,
    renderToString(source, options) {
      calls.push([source, options.output]);
      if (options.output !== 'mathml') return 'full markup';
      if (source === 'unsupported') return native.replace('<mi>', '<menclose>').replace('</mi>', '</menclose>');
      if (source === 'matrix') return native.replace('<mi>', '<mtable>').replace('</mi>', '</mtable>');
      if (source === 'error') throw new Error('test parse error');
      if (source === 'invalid') throw new ParseError('invalid formula');
      return native;
    },
  };

  assert.equal(renderConversationMath(katex, 'x', {}), math);
  assert.equal(renderConversationMath(katex, 'x', { displayMode: true, fleqn: true }),
    `<span class="katex-display fleqn">${math}</span>`);
  assert.equal(renderConversationMath(katex, String.raw`\boxed{x}`, {}), 'full markup');
  assert.equal(renderConversationMath(katex, String.raw`x\tag{3}`, { displayMode: true }), 'full markup');
  assert.equal(renderConversationMath(katex, String.raw`\custom`, { macros: { '\\custom': 'x' } }), 'full markup');
  assert.equal(renderConversationMath(katex, 'x', { output: 'html' }), 'full markup');
  assert.equal(renderConversationMath(katex, 'unsupported', {}), 'full markup');
  assert.equal(renderConversationMath(katex, 'matrix', {}), 'full markup');
  assert.equal(renderConversationMath(katex, 'error', {}), 'full markup');
  assert.throws(() => renderConversationMath(katex, 'invalid', {}), ParseError);
  delete globalThis.MathMLElement;
  assert.equal(renderConversationMath(katex, 'x', {}), 'full markup');
  assert.deepEqual(calls.map(c => c[1]), [
    'mathml', 'mathml', undefined, undefined, undefined, 'html',
    'mathml', undefined, 'mathml', undefined, 'mathml', undefined, 'mathml', undefined,
  ]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { renderConversationMath, restoreKaTeXForSearch } from '../src/renderer/conversation-math.js';
import { installGlobals } from './directory_dom_fixture.js';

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

test('an exterior display box keeps its MathML and TeX annotation', t => {
  globalThis.MathMLElement = class {};
  t.after(() => { delete globalThis.MathMLElement; });

  const source = String.raw`\boxed{x}`;
  const expression = '<menclose notation="box"><mi>x</mi></menclose>';
  const katex = {
    renderToString(tex, { output }) {
      if (output !== 'mathml') return 'full markup';
      const contents = tex === source ? expression : expression + '<mo>+</mo><mi>y</mi>';
      return '<span class="katex"><math display="block"><semantics><mrow>' + contents +
        '</mrow><annotation encoding="application/x-tex">' + tex + '</annotation></semantics></math></span>';
    },
  };

  const box = renderConversationMath(katex, source, { displayMode: true, fleqn: true });
  assert.match(box, /^<span class="katex-display fleqn"><span class="katex conversation-mathml conversation-mathml-box">/);
  assert.ok(box.includes('<semantics><mrow><mi>x</mi></mrow>'));
  assert.ok(box.includes('<annotation encoding="application/x-tex">' + source + '</annotation>'));
  assert.doesNotMatch(box, /menclose/);
  assert.equal(renderConversationMath(katex, source + '+y', { displayMode: true }), 'full markup');
  assert.equal(renderConversationMath(katex, source, { displayMode: true, minRuleThickness: 0.06 }), 'full markup');
  assert.equal(renderConversationMath(katex, String.raw`\boxed{\begin{matrix}x\end{matrix}}`,
    { displayMode: true }), 'full markup');
});

test('plain display matrices use CSS cell spacing and preserve TeX', t => {
  globalThis.MathMLElement = class {};
  t.after(() => { delete globalThis.MathMLElement; });

  const tex = String.raw`\begin{bmatrix}x\end{bmatrix}`;
  const table = '<mtable rowspacing="0.16em" columnalign="center"><mtr><mtd><mi>x</mi></mtd></mtr></mtable>';
  const katex = {
    renderToString(source, { output }) {
      if (output !== 'mathml') return 'full markup';
      const body = source.startsWith(String.raw`\boxed`)
        ? '<mrow><menclose notation="box">' + table + '</menclose></mrow>'
        : table;
      return '<span class="katex"><math display="block"><semantics>' + body +
        '<annotation encoding="application/x-tex">' + source + '</annotation></semantics></math></span>';
    },
  };
  const matrix = renderConversationMath(katex, tex, { displayMode: true });
  assert.match(matrix, /<mtable class="conversation-mathml-matrix"><mtr><mtd><mi>x<\/mi><\/mtd>/);
  assert.ok(matrix.includes('<annotation encoding="application/x-tex">' + tex + '</annotation>'));
  const boxed = renderConversationMath(katex, String.raw`\boxed{${tex}}`, { displayMode: true });
  assert.match(boxed, /conversation-mathml-box/);
  assert.match(boxed, /conversation-mathml-matrix/);

  assert.equal(renderConversationMath(katex, tex, {}), 'full markup');
  assert.equal(renderConversationMath(katex, tex + tex, { displayMode: true }), 'full markup');
  for (const source of [
    String.raw`\begin{vmatrix}x\end{vmatrix}`,
    String.raw`\begin{aligned}x\end{aligned}`,
    String.raw`\begin{bmatrix}x\\[1em]y\end{bmatrix}`,
    String.raw`\begin{bmatrix}x\hline\end{bmatrix}`,
  ]) {
    assert.equal(renderConversationMath(katex, source, { displayMode: true }), 'full markup');
  }
});

test('the read-only renderer can retain its fixed integral macro', t => {
  globalThis.MathMLElement = class {};
  t.after(() => { delete globalThis.MathMLElement; });

  const macro = '\\iiiint';
  const expansion = String.raw`\mathop{\iint\!\!\!\iint}\nolimits`;
  const options = { macros: { [macro]: expansion } };
  const katex = {
    renderToString(source, opts) {
      if (opts.output !== 'mathml') return 'full markup';
      assert.equal(opts.macros[macro], expansion);
      opts.macros['\\temporary'] = 'x';
      return '<span class="katex"><math display="block"><semantics><mo>∫</mo>' +
        '<annotation encoding="application/x-tex">' + source + '</annotation></semantics></math></span>';
    },
  };

  assert.equal(renderConversationMath(katex, macro, options), 'full markup');
  assert.match(renderConversationMath(katex, macro, options, true), /conversation-mathml/);
  assert.deepEqual(options.macros, { [macro]: expansion });
  assert.equal(renderConversationMath(katex, macro, { macros: { [macro]: 'x' } }, true), 'full markup');
  assert.equal(renderConversationMath(katex, String.raw`\gdef\newmacro{x}`, options, true), 'full markup');
});

test('circled text and explicit line breaks use the full KaTeX renderer', t => {
  installGlobals(t, { MathMLElement: class {} });
  const options = { displayMode: true };
  const katex = {
    renderToString(tex, passed) {
      assert.equal(passed, options);
      return tex;
    },
  };
  for (const tex of [String.raw`\textcircled{A}`, String.raw`a\allowbreak2`, String.raw`a\nobreak_b`]) {
    assert.equal(renderConversationMath(katex, tex, options), tex);
  }
});

function searchableMath() {
  const math = { className: 'conversation-mathml' };
  const lightweight = { className: 'katex-display', children: [math] };
  const html = { className: 'katex-html' };
  const full = { className: 'katex-display', children: [html] };
  const whitespace = { textContent: ' ' };
  const template = {
    content: { querySelector: selector => selector === '.katex-html' ? html : null },
  };
  function contains(nodes, predicate) {
    return nodes.some(node => predicate(node) || contains(node.children ?? [], predicate));
  }
  const element = {
    isConnected: true,
    dataset: { mathSource: 'x' },
    childNodes: [whitespace, lightweight],
    ownerDocument: { createElement(tag) {
      assert.equal(tag, 'template');
      return template;
    } },
    querySelector(selector) {
      return contains(this.childNodes, node => '.' + node.className === selector);
    },
    contains(node) { return contains(this.childNodes, child => child === node); },
    replaceChildren(...nodes) { this.childNodes = nodes[0] === template.content ? [full] : nodes; },
  };
  const katex = {
    renderToString(source, options) {
      assert.equal(source, 'x');
      assert.deepEqual(options, { displayMode: true, throwOnError: false });
      return '<span class="katex-html">x</span>';
    },
  };
  const expand = (...args) => restoreKaTeXForSearch(katex, element, 'x', { displayMode: true }, ...args);
  return { element, html, full, lightweight, whitespace, expand };
}

test('math search abort restores the original subtree and four arguments retain native KaTeX', () => {
  const { element, html, full, lightweight, whitespace, expand } = searchableMath();
  const controller = new AbortController();
  assert.equal(expand(controller.signal), html);
  assert.deepEqual(element.childNodes, [full]);
  html.children = [{ className: 'highlight' }];
  controller.abort();
  assert.deepEqual(element.childNodes, [whitespace, lightweight]);
  assert.equal(element.childNodes[1], lightweight);
  assert.equal(element.contains(html), false);

  assert.equal(expand(controller.signal), null);
  assert.equal(element.childNodes[1], lightweight);
  assert.equal(expand(), html);
  assert.deepEqual(element.childNodes, [full]);
});

test('math search abort leaves changed sources, replaced nodes and detached holders alone', () => {
  for (const change of ['source', 'fresh node', 'detached']) {
    const { element, html, expand } = searchableMath();
    const controller = new AbortController();
    assert.equal(expand(controller.signal), html);
    if (change === 'source') element.dataset.mathSource = 'y';
    if (change === 'fresh node') element.replaceChildren({ className: 'katex-html' });
    if (change === 'detached') element.isConnected = false;
    const current = element.childNodes;
    controller.abort();
    assert.equal(element.childNodes, current, change);
  }
});

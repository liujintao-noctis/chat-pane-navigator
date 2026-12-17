const fullRenderingCommands = /\\(?:tag|label|ref|eqref|href|url|includegraphics|html\w*|cancel|bcancel|xcancel|cancelto|enclose|raisebox|rule|smash|phantom|vphantom|hphantom|fbox|colorbox|fcolorbox|def|gdef|newcommand|renewcommand|providecommand|let|futurelet)\b/;
const fullRenderingElements = /<(?:menclose|mfenced|mlabeledtr|maction|mglyph|mphantom)\b/;
const boxedCommand = /\\boxed\b/;
const displayBoxStart = /^\s*\\boxed\s*\{/;
const mathMLBox = /<semantics><mrow><menclose notation="box">([\s\S]+)<\/menclose><\/mrow>(?=<annotation encoding="application\/x-tex">)/;
const matrixEnvironment = /^\\begin\s*\{(?:matrix|pmatrix|[bB]matrix)\}$/;
const mathMLMatrix = /<mtable rowspacing="0\.16em" columnalign="center(?: center)*"(?: columnspacing="1em")?>/;

function canUseMatrix(source, displayMode) {
  if (!displayMode || /\\\\\s*\[|\\(?:hline|hdashline|arraystretch|cr|substack|bordermatrix|multicolumn|vspace|displaylines)\b/.test(source)) {
    return false;
  }
  const environments = source.match(/\\begin\s*\{[^}]*\}/g);
  return environments?.length === 1 && matrixEnvironment.test(environments[0]);
}

// Markdown replies can display the accessible MathML directly. Preserve the
// display wrapper used by the wide layout and LaTeX copy handler.
export function renderConversationMath(katex, source, options) {
  if (typeof MathMLElement !== 'function' || options.output != null ||
      Object.keys(options.macros ?? {}).length || fullRenderingCommands.test(source)) {
    return katex.renderToString(source, options);
  }
  const boxed = boxedCommand.test(source);
  if (boxed && (!options.displayMode || !displayBoxStart.test(source) ||
      (/\\begin\s*\{/.test(source) && !canUseMatrix(source, options.displayMode)) ||
      options.minRuleThickness > 0.04)) {
    return katex.renderToString(source, options);
  }

  let markup;
  try {
    markup = katex.renderToString(source, { ...options, output: 'mathml' });
  } catch (error) {
    if (error instanceof katex.ParseError) throw error;
    return katex.renderToString(source, options);
  }
  // Draw a single exterior border in CSS for Chromium and keep the formula
  // and its TeX annotation in MathML.
  let body = boxed ? markup.replace(mathMLBox, '<semantics><mrow>$1</mrow>') : markup;
  if ((boxed && body === markup) || !body.startsWith('<span class="katex"><math ') ||
      !body.includes('encoding="application/x-tex"') || fullRenderingElements.test(body)) {
    return katex.renderToString(source, options);
  }
  // Use the CSS cell spacing only for one plain matrix with standard layout.
  const tableIndex = body.indexOf('<mtable');
  if (tableIndex !== -1) {
    const table = mathMLMatrix.exec(body);
    if (!canUseMatrix(source, options.displayMode) || table?.index !== tableIndex ||
        body.indexOf('<mtable', tableIndex + 1) !== -1) {
      return katex.renderToString(source, options);
    }
    body = body.replace(mathMLMatrix, '<mtable class="conversation-mathml-matrix">');
  }
  const boxClass = boxed ? ' conversation-mathml-box' : '';
  const math = body.replace('class="katex"', `class="katex conversation-mathml${boxClass}"`);
  if (!options.displayMode) return math;
  const classes = ['katex-display'];
  if (options.leqno) classes.push('leqno');
  if (options.fleqn) classes.push('fleqn');
  return `<span class="${classes.join(' ')}">${math}</span>`;
}

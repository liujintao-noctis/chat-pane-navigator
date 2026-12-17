const fullRenderingCommands = /\\(?:tag|label|ref|eqref|href|url|includegraphics|html\w*|cancel|bcancel|xcancel|cancelto|enclose|raisebox|rule|smash|phantom|vphantom|hphantom|fbox|colorbox|fcolorbox|def|gdef|newcommand|renewcommand|providecommand|let|futurelet)\b/;
// Keep KaTeX's alignment and delimiters for matrices and aligned equations.
const fullRenderingElements = /<(?:mtable|menclose|mfenced|mlabeledtr|maction|mglyph|mphantom)\b/;
const boxedCommand = /\\boxed\b/;
const displayBoxStart = /^\s*\\boxed\s*\{/;
const mathMLBox = /<semantics><mrow><menclose notation="box">([\s\S]+)<\/menclose><\/mrow>(?=<annotation encoding="application\/x-tex">)/;

// Markdown replies can display the accessible MathML directly. Preserve the
// display wrapper used by the wide layout and LaTeX copy handler.
export function renderConversationMath(katex, source, options) {
  if (typeof MathMLElement !== 'function' || options.output != null ||
      Object.keys(options.macros ?? {}).length || fullRenderingCommands.test(source)) {
    return katex.renderToString(source, options);
  }
  const boxed = boxedCommand.test(source);
  if (boxed && (!options.displayMode || !displayBoxStart.test(source) ||
      /\\begin\s*\{/.test(source) || options.minRuleThickness > 0.04)) {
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
  const body = boxed ? markup.replace(mathMLBox, '<semantics><mrow>$1</mrow>') : markup;
  if ((boxed && body === markup) || !body.startsWith('<span class="katex"><math ') ||
      !body.includes('encoding="application/x-tex"') || fullRenderingElements.test(body)) {
    return katex.renderToString(source, options);
  }
  const boxClass = boxed ? ' conversation-mathml-box' : '';
  const math = body.replace('class="katex"', `class="katex conversation-mathml${boxClass}"`);
  if (!options.displayMode) return math;
  const classes = ['katex-display'];
  if (options.leqno) classes.push('leqno');
  if (options.fleqn) classes.push('fleqn');
  return `<span class="${classes.join(' ')}">${math}</span>`;
}

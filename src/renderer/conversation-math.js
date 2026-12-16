const fullRenderingCommands = /\\(?:tag|label|ref|eqref|href|url|includegraphics|html\w*|cancel|bcancel|xcancel|cancelto|enclose|raisebox|rule|smash|phantom|vphantom|hphantom|boxed|fbox|colorbox|fcolorbox|def|gdef|newcommand|renewcommand|providecommand|let|futurelet)\b/;
// Keep KaTeX's alignment and delimiters for matrices and aligned equations.
const fullRenderingElements = /<(?:mtable|menclose|mfenced|mlabeledtr|maction|mglyph|mphantom)\b/;

// Markdown replies can display the accessible MathML directly. Preserve the
// display wrapper used by the wide layout and LaTeX copy handler.
export function renderConversationMath(katex, source, options) {
  if (typeof MathMLElement !== 'function' || options.output != null ||
      Object.keys(options.macros ?? {}).length || fullRenderingCommands.test(source)) {
    return katex.renderToString(source, options);
  }

  let markup;
  try {
    markup = katex.renderToString(source, { ...options, output: 'mathml' });
  } catch (error) {
    if (error instanceof katex.ParseError) throw error;
    return katex.renderToString(source, options);
  }
  if (!markup.startsWith('<span class="katex"><math ') ||
      !markup.includes('encoding="application/x-tex"') || fullRenderingElements.test(markup)) {
    return katex.renderToString(source, options);
  }
  const math = markup.replace('class="katex"', 'class="katex conversation-mathml"');
  if (!options.displayMode) return math;
  const classes = ['katex-display'];
  if (options.leqno) classes.push('leqno');
  if (options.fleqn) classes.push('fleqn');
  return `<span class="${classes.join(' ')}">${math}</span>`;
}

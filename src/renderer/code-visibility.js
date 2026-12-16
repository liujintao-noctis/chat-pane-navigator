import { watchNearConversation } from './viewport-work.js';

export function createNearCodeEditor(React, Editor) {
  return function NearCodeEditor({ anchor, eager, editorProps }) {
    const [ready, setReady] = React.useState(Boolean(eager));

    React.useEffect(() => {
      if (ready) return;
      if (!eager) {
        const cancel = watchNearConversation(anchor.current, () => setReady(true));
        if (cancel) return cancel;
      }
      setReady(true);
    }, [anchor, eager, ready]);

    // Once mounted, the native editor owns its input, selection and state.
    if (ready || eager) return React.createElement(Editor, editorProps);

    const { code, language, wrapLines } = editorProps;
    const wrap = wrapLines || /^(?:latex|tex)$/i.test(language?.trim() ?? '');
    const classes = 'cpn-editor-code text-size-code text-default' + (wrap ? ' cpn-editor-code-wrap' : '');
    return React.createElement('div', { className: 'cpn-code-editor-preview', dir: 'ltr' },
      React.createElement('pre', { className: classes }, React.createElement('code', null, code)));
  };
}

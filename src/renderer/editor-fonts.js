let pendingEditors = new Set();

// Reading fonts.ready can flush document layout. Share the read after the
// editors mounted in this frame have finished their synchronous DOM work.
export function refreshEditorFonts(editor) {
  const fonts = document.fonts;
  if (!fonts) return;
  if (!pendingEditors.size) {
    requestAnimationFrame(() => {
      const editors = pendingEditors;
      pendingEditors = new Set();
      fonts.ready.then(() => {
        for (const view of editors) {
          if (view.destroyed) continue;
          view.viewState.mustMeasureContent = 'refresh';
          view.requestMeasure();
        }
      });
    });
  }
  pendingEditors.add(editor);
}

const activeView = '[data-cpn-active-topic], [data-cpn-route-kind="client-local-thread"]';
const editors = ':is([data-composer-input], [data-codex-composer]):is([contenteditable], textarea), ' +
  '[data-pip-obstacle="thread-footer"] :is([contenteditable], textarea), ' +
  '[data-codex-composer] :is([contenteditable], textarea)';
const visibleEditor = scope => [...scope.querySelectorAll(editors)].find(editor =>
  editor.getClientRects().length && !editor.closest('[hidden], [inert], [data-app-shell-active-page="false"]'));
const composerDock = editor => editor?.closest('[data-pip-obstacle="thread-footer"]') ??
  editor?.closest('[data-codex-composer]')?.parentElement;

export function watchWriterRelease(threadId, hostId, retry, access = window.cpnEditAccess) {
  if (!access?.writerReleased || !['local', 'cpn-cli-quota'].includes(hostId)) return;
  let disposed = false;
  let timer;
  async function check() {
    let delay = 850;
    if (!document.hidden) {
      try {
        if (await access.writerReleased(threadId, hostId) && !disposed && !document.hidden) {
          retry();
          delay = 2500;
        }
      } catch {}
    }
    if (!disposed) timer = setTimeout(check, delay);
  }
  void check();
  return () => {
    disposed = true;
    clearTimeout(timer);
  };
}

export function installEditControl(access = window.cpnEditAccess) {
  if (!access) return;
  let selected;
  let state;
  let reading;
  let acquiring = false;
  let marked;
  const banner = document.createElement('div');
  banner.className = 'cpn-edit-control';
  const label = document.createElement('span');
  label.setAttribute('role', 'status');
  const action = document.createElement('button');
  action.type = 'button';
  banner.append(label, action);

  function view() {
    for (const pane of document.querySelectorAll(activeView)) {
      if (pane.closest('[hidden], [inert], [data-app-shell-active-page="false"]')) continue;
      const badge = pane.querySelector('[data-cpn-quota-thread]');
      const id = pane.dataset.cpnActiveTopic ?? badge?.dataset.cpnQuotaThread;
      const host = pane.dataset.cpnQuotaHost ?? badge?.dataset.cpnQuotaLabel ?? 'local';
      const editor = visibleEditor(pane);
      if (id && editor && ['local', 'cpn-cli-quota'].includes(host)) return { id, host, editor };
    }
    return null;
  }

  function track() {
    const next = view();
    if (next?.id !== selected?.id || next?.host !== selected?.host) state = null;
    selected = next;
    return next;
  }

  function render() {
    const editor = selected?.editor;
    const draftOnly = state?.owner === 'background';
    const locked = !!(state?.owner && !state.mine && !draftOnly);
    if (marked && (marked.editor !== editor || !locked)) {
      if (marked.previous == null) marked.editor.removeAttribute('aria-readonly');
      else marked.editor.setAttribute('aria-readonly', marked.previous);
      marked = null;
    }
    if (editor && locked && !marked) {
      marked = { editor, previous: editor.getAttribute('aria-readonly') };
      editor.setAttribute('aria-readonly', 'true');
    }
    const dock = composerDock(editor);
    if (!dock || !state?.owner) {
      banner.remove();
      return;
    }
    const cn = document.documentElement.lang.startsWith('zh');
    const message = state.mine ? (cn ? '桌面端持有编辑权' : 'Desktop has editing control') :
      draftOnly ? (cn ? '后台仍在运行 · 可写草稿' : 'Running in the background · You can draft') :
        (cn ? 'CLI 正在编辑 · 只读' : 'CLI is editing · Read-only');
    const caption = state.mine ? (cn ? '交还编辑权' : 'Release editing') : (cn ? '接手编辑' : 'Take over editing');
    if (label.textContent !== message) label.textContent = message;
    if (action.textContent !== caption) action.textContent = caption;
    action.disabled = state.busy;
    action.hidden = draftOnly;
    if (banner.parentElement !== dock) dock.prepend(banner);
  }

  async function refresh() {
    const ref = track();
    render();
    if (!ref || (reading?.id === ref.id && reading.host === ref.host)) return;
    reading = ref;
    try {
      const next = await access.read(ref.id, ref.host);
      if (reading === ref && selected?.id === ref.id && selected.host === ref.host && next) {
        state = next;
        render();
      }
    } catch {} finally {
      if (reading === ref) reading = undefined;
    }
  }

  function edit(event) {
    const ref = track();
    if (!ref?.editor.contains(event.target) || !state?.owner || state.mine) return;
    if (state.owner === 'background' && !(event.type === 'keydown' && event.key === 'Enter' &&
        !event.isComposing && event.keyCode !== 229 && !event.shiftKey)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  document.addEventListener('input', async event => {
    const ref = track();
    if (acquiring || state?.owner || !ref?.editor.contains(event.target)) return;
    acquiring = true;
    try {
      await access.intent(ref.id, ref.host, 'edit');
      await refresh();
    } catch {} finally {
      acquiring = false;
    }
  }, true);

  action.addEventListener('click', async () => {
    const ref = selected;
    if (!ref) return;
    await refresh();
    if (selected?.id !== ref.id || selected.host !== ref.host || state?.busy) return;
    try {
      await access.intent(ref.id, ref.host, state?.mine ? 'release' : 'take');
      await refresh();
    } catch {}
  });
  access.onChange((id, next) => {
    if (id === selected?.id) {
      state = next;
      window.requestAnimationFrame(render);
    }
  });
  for (const event of ['beforeinput', 'compositionstart', 'paste', 'drop']) {
    document.addEventListener(event, edit, true);
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === 'Process' ||
        (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) edit(event);
  }, true);
  document.addEventListener('click', event => {
    track();
    if (!state?.owner || state.mine) return;
    const dock = composerDock(selected?.editor);
    const button = event.target?.closest('button');
    if (!button || !dock?.contains(button)) return;
    const name = button.getAttribute('aria-label') ?? '';
    if (button.type === 'submit' || button.dataset.testid === 'send-button' || /^(发送|傳送|Send\b)/i.test(name)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('focusin', event => {
    if (event.target?.closest?.(editors)) void refresh();
  });
  setInterval(() => {
    if (document.hidden) return;
    const previous = selected;
    const next = track();
    if (next?.id !== previous?.id || next?.host !== previous?.host || next?.editor !== previous?.editor) {
      void refresh();
    }
  }, 350);
  void refresh();
}

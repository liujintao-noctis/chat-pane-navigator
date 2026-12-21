function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

function drawLayout(value) {
  const tile = node('div');
  if (typeof value === 'boolean') {
    tile.className = 'cpn-layout-tile';
    tile.toggleAttribute('data-active', value);
  } else {
    tile.className = 'cpn-layout-branch';
    tile.dataset.axis = value.axis;
    const ratio = Math.min(.9, Math.max(.1, value.ratio));
    tile.style.setProperty('--cpn-first', ratio + 'fr');
    tile.style.setProperty('--cpn-second', (1 - ratio) + 'fr');
    tile.append(drawLayout(value.first), drawLayout(value.second));
  }
  return tile;
}

export function createLibraryUi(command, jumpToBookmark, notice) {
  let dialog;
  let list;
  let status;
  let heading;
  let kind;
  let editor;
  let closeButton;
  let pending;

  function request(action, values) {
    command('library', { action, ...values });
  }

  function button(label, callback) {
    const control = node('button', label);
    control.type = 'button';
    control.addEventListener('click', callback);
    return control;
  }

  function close() {
    dialog?.close();
  }

  function prepareDialog(view, title) {
    kind = view;
    pending = null;
    if (!dialog) {
      dialog = node('dialog');
      dialog.className = 'cpn-library local-chat-ui';
      dialog.setAttribute('aria-labelledby', 'cpn-library-heading');
      heading = node('h2');
      heading.id = 'cpn-library-heading';
      status = node('p');
      status.setAttribute('role', 'status');
      editor = node('div');
      list = node('div');
      closeButton = button('关闭', close);
      closeButton.className = 'cpn-library-close';
      dialog.append(heading, editor, status, list, closeButton);
      document.body.append(dialog);
    }
    heading.textContent = title;
    dialog.dataset.view = view;
    closeButton.hidden = view === 'bookmark-editor';
    status.textContent = '';
    list.replaceChildren();
    editor.replaceChildren();
    editor.after(status);
  }

  function show(view) {
    prepareDialog(view, view === 'bookmarks' ? '会话书签' : '工作区');
    status.textContent = '正在读取';
    if (view === 'workspaces') {
      editor.className = 'cpn-library-editor';
      const name = node('input');
      name.type = 'text';
      name.maxLength = 80;
      name.placeholder = '工作区名称';
      name.setAttribute('aria-label', '工作区名称');
      const save = button('保存当前布局', () => {
        if (pending) return;
        pending = { id: crypto.randomUUID(), save };
        save.disabled = true;
        status.textContent = '正在保存…';
        request('save', { requestId: pending.id, name: name.value });
      });
      editor.append(name, save);
    }
    if (!dialog.open) dialog.showModal();
    request(view === 'bookmarks' ? 'bookmarks' : 'list');
  }

  function editBookmark(mark, editing = false) {
    prepareDialog('bookmark-editor', editing ? '编辑书签' : '添加阅读书签');
    const form = node('form');
    form.className = 'cpn-bookmark-form';
    const name = node('input');
    name.type = 'text';
    name.maxLength = 80;
    name.required = true;
    name.value = mark.name;
    const nameLabel = node('label');
    nameLabel.append(node('span', '书签标题'), name);
    const location = node('p', typeof mark.scrollTop === 'number' ?
      '返回书签时，会定位到当前阅读位置。' : '返回书签时，会定位到已记录的消息。');
    location.className = 'cpn-bookmark-location';
    const note = node('textarea');
    note.maxLength = 600;
    note.rows = 4;
    note.placeholder = '记录关键结论或下次要看的内容';
    note.value = mark.note ?? '';
    const noteLabel = node('label');
    noteLabel.append(node('span', '备注（选填）'), note);
    const actions = node('div');
    actions.className = 'cpn-bookmark-actions';
    const save = node('button', '保存书签');
    save.type = 'submit';
    save.className = 'cpn-bookmark-primary';
    actions.append(button('取消', () => editing ? show('bookmarks') : close()), save);
    form.append(nameLabel, location, noteLabel, status, actions);
    // Keep a single live region for both the editor and the list.
    editor.append(form);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (pending) return;
      if (!name.value.trim()) {
        status.textContent = '请输入书签标题';
        name.focus();
        return;
      }
      pending = { id: crypto.randomUUID(), save, editing };
      save.disabled = true;
      status.textContent = '正在保存…';
      request('bookmark', { requestId: pending.id, mark: { ...mark, name: name.value, note: note.value } });
    });
    if (!dialog.open) dialog.showModal();
    name.focus();
    if (!editing) name.select();
  }

  function receive(value) {
    if (!dialog?.open) return;
    if (kind === 'bookmark-editor') {
      if (!pending || pending.id !== value.requestId) return;
      const { save, editing } = pending;
      pending = null;
      if (value.kind === 'error') {
        save.disabled = false;
        status.textContent = value.message;
      } else if (value.kind === 'bookmarks') {
        if (editing) {
          prepareDialog('bookmarks', '会话书签');
          receive(value);
        } else close();
        notice('已保存书签');
      }
      return;
    }
    if (kind === 'workspaces' && pending && value.requestId === pending.id) {
      const { save } = pending;
      pending = null;
      save.disabled = false;
      if (value.kind === 'error') {
        status.textContent = value.message;
        return;
      }
    } else if (value.requestId && value.kind === 'error') return;
    if (value.kind === 'error') {
      status.textContent = value.message;
      return;
    }
    if (value.kind !== kind) return;
    status.textContent = value.entries.length ? '' : kind === 'bookmarks' ? '还没有书签' : '还没有保存的工作区';
    list.replaceChildren();
    for (const entry of value.entries) {
      const row = node('div');
      row.className = 'cpn-library-row';
      if (kind === 'bookmarks') {
        const caption = node('div');
        caption.className = 'cpn-bookmark-caption';
        caption.append(node('h3', entry.name));
        if (entry.note) caption.append(node('p', entry.note));
        const actions = node('div');
        actions.className = 'cpn-bookmark-actions';
        const locate = button('定位', () => { close(); jumpToBookmark(entry); });
        locate.className = 'cpn-bookmark-primary';
        actions.append(button('编辑', () => editBookmark(entry, true)),
          button('移除', () => request('remove-bookmark', { mark: entry })), locate);
        row.append(caption, actions);
      } else {
        const caption = node('div');
        caption.className = 'cpn-bookmark-caption';
        caption.append(node('h3', entry.name));
        if (entry.count) caption.append(node('p', entry.count + ' 个窗格'));
        if (entry.thumbnail !== undefined) {
          const thumbnail = node('div');
          thumbnail.className = 'cpn-layout-thumbnail';
          thumbnail.setAttribute('aria-hidden', 'true');
          thumbnail.append(drawLayout(entry.thumbnail));
          row.append(thumbnail);
        }
        const actions = node('div');
        actions.className = 'cpn-bookmark-actions';
        const restore = button('在新窗口恢复', () => {
          close();
          request('restore', { id: entry.id });
        });
        restore.className = 'cpn-bookmark-primary';
        actions.append(restore, button('改名', () => {
          const input = node('input');
          input.value = entry.name;
          input.maxLength = 80;
          input.setAttribute('aria-label', '新的工作区名称');
          row.replaceChildren(input,
            button('保存名称', () => request('rename', { id: entry.id, name: input.value })),
            button('取消', () => request('list')));
          input.focus();
        }), button('移除预设', () => {
          row.replaceChildren(node('span', `移除「${entry.name}」的布局预设，保留原会话`),
            button('移除', () => request('remove', { id: entry.id })),
            button('取消', () => request('list')));
        }));
        row.append(caption, actions);
      }
      list.append(row);
    }
  }

  return { show, editBookmark, receive, closeBookmarks() { if (kind !== 'workspaces') close(); } };
}

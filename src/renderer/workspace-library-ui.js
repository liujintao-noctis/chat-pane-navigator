function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

export function createLibraryUi(command, jumpToBookmark) {
  let dialog;
  let list;
  let status;
  let heading;
  let kind;
  let editor;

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

  function show(view) {
    kind = view;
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
      dialog.append(heading, editor, status, list, button('关闭', close));
      document.body.append(dialog);
    }
    heading.textContent = view === 'bookmarks' ? '会话书签' : '工作区';
    status.textContent = '正在读取';
    list.replaceChildren();
    editor.replaceChildren();
    if (view === 'workspaces') {
      const name = node('input');
      name.type = 'text';
      name.maxLength = 80;
      name.placeholder = '工作区名称';
      name.setAttribute('aria-label', '工作区名称');
      editor.append(name, button('保存当前布局', () => request('save', { name: name.value })));
    }
    if (!dialog.open) dialog.showModal();
    request(view === 'bookmarks' ? 'bookmarks' : 'list');
  }

  function receive(value) {
    if (!dialog?.open) return;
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
      row.append(node('span', entry.name));
      if (kind === 'bookmarks') {
        row.append(button('定位', () => { close(); jumpToBookmark(entry.anchor); }),
          button('移除', () => request('remove-bookmark', { mark: entry })));
      } else {
        row.append(button('在新窗口恢复', () => {
          close();
          request('restore', { id: entry.id });
        }), button('改名', () => {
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
      }
      list.append(row);
    }
  }

  return { show, receive, closeBookmarks() { if (kind === 'bookmarks') close(); } };
}

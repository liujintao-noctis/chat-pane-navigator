'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxFile = 512 * 1024;
const cleanName = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80) : '';

function referenceOf(value) {
  if (!value || !['chat', 'codex'].includes(value.kind) || typeof value.id !== 'string' || !uuid.test(value.id)) return null;
  return { kind: value.kind, id: value.id.toLowerCase() };
}

function readingOf(value) {
  return { wrap: value?.wrap === true, reply: value?.reply === true,
    width: ['wide', 'standard'].includes(value?.width) ? value.width : null };
}

function snapshotOf(value) {
  const slots = [];
  const seen = new Set();
  function visit(tree, depth) {
    if (typeof tree === 'string' && uuid.test(tree) && !seen.has(tree) && slots.length < 8) {
      const leaf = value.panes?.find(pane => pane?.key === tree);
      if (!leaf) throw new Error('工作区缺少窗格记录');
      const ref = referenceOf(leaf?.ref);
      if (leaf?.ref != null && !ref) throw new Error('会话引用无效');
      seen.add(tree);
      slots.push({ key: tree, ref, reading: readingOf(leaf?.reading) });
      return tree;
    }
    if (depth < 8 && tree && ['columns', 'rows'].includes(tree.axis) &&
        Number.isFinite(tree.ratio) && tree.ratio >= 0 && tree.ratio <= 1) {
      return { axis: tree.axis, ratio: tree.ratio, first: visit(tree.first, depth + 1), second: visit(tree.second, depth + 1) };
    }
    throw new Error('工作区布局无效');
  }
  if (!Array.isArray(value?.panes) || value.panes.length > 8) throw new Error('工作区窗格数量无效');
  const tree = visit(value.tree, 0);
  if (seen.size !== value.panes.length || !seen.has(value.active) ||
      !Number.isInteger(value.font) || value.font < 70 || value.font > 160) {
    throw new Error('工作区活动窗格或字号无效');
  }
  const { x, y, width, height } = value.bounds ?? {};
  const bounds = [x, y, width, height].every(Number.isSafeInteger) && width >= 120 && height >= 120
    ? { x, y, width, height } : null;
  return { tree, panes: slots, active: value.active, font: value.font, bounds, maximized: value.maximized === true };
}

function bookmarkOf(value) {
  if (typeof value?.anchor !== 'string' || !value.anchor || value.anchor.length > 230 ||
      /[\x00-\x1f\x7f]/.test(value.anchor)) throw new Error('当前消息没有可保存的阅读位置');
  const mark = { anchor: value.anchor, name: cleanName(value.name) || '阅读位置' };
  if (typeof value.bookmarkId === 'string' && uuid.test(value.bookmarkId)) mark.bookmarkId = value.bookmarkId;
  const note = typeof value.note === 'string' ? value.note.replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 600) : '';
  if (note) mark.note = note;
  if (Number.isFinite(value.scrollTop) && value.scrollTop >= 0) mark.scrollTop = Math.round(value.scrollTop);
  if (Number.isFinite(value.offset)) mark.offset = Math.round(value.offset);
  return mark;
}

function workspaceSummary(saved) {
  const { id, name } = saved;
  try {
    const { tree, active, panes } = snapshotOf(saved);
    const describe = node => typeof node === 'string' ? node === active : {
      axis: node.axis, ratio: node.ratio, first: describe(node.first), second: describe(node.second),
    };
    return { id, name, count: panes.length, thumbnail: describe(tree) };
  } catch {
    // A damaged preset can still be renamed or removed from the list.
    return { id, name };
  }
}

function createLibrary(directory) {
  const file = path.join(directory, 'navigator-workspaces.json');

  function read() {
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > maxFile) {
        throw new Error('工作区存储不是有效的私有文件');
      }
      const data = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (data?.version !== 1 || !Array.isArray(data.scopes)) throw new Error('工作区存储版本不受支持');
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, scopes: [] };
      throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function write(data) {
    const serialized = JSON.stringify(data) + '\n';
    if (Buffer.byteLength(serialized) > maxFile) throw new Error('本机工作区存储已满');
    const temp = file + '.' + randomUUID() + '.tmp';
    let created = false;
    try {
      const fd = fs.openSync(temp, 'wx', 0o600);
      created = true;
      try {
        fs.writeFileSync(fd, serialized);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, file);
      created = false;
    } finally {
      if (created) {
        try { fs.unlinkSync(temp); } catch {}
      }
    }
  }

  function access(key, change) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('当前桌面账号尚未就绪');
    const data = read();
    const section = data.scopes.find(item => item?.key === key) ?? { key, workspaces: [], bookmarks: [] };
    if (!Array.isArray(section.workspaces) || !Array.isArray(section.bookmarks)) throw new Error('工作区记录无效');
    if (!change) return section;
    const result = change(section);
    if (!data.scopes.includes(section)) data.scopes.push(section);
    write(data);
    return result;
  }

  return {
    list: key => access(key).workspaces.map(workspaceSummary),
    get(key, id) {
      const saved = access(key).workspaces.find(item => item.id === id);
      if (!saved) throw new Error('找不到该工作区');
      return snapshotOf(saved);
    },
    save(key, name, value) {
      const label = cleanName(name);
      if (!label) throw new Error('请输入工作区名称');
      const snapshot = snapshotOf(value);
      access(key, section => {
        if (section.workspaces.length >= 32) throw new Error('最多保存 32 个工作区');
        section.workspaces.push({ id: randomUUID(), name: label, ...snapshot });
      });
    },
    rename(key, id, name) {
      const label = cleanName(name);
      if (!label) throw new Error('请输入工作区名称');
      access(key, section => {
        const saved = section.workspaces.find(item => item.id === id);
        if (!saved) throw new Error('找不到该工作区');
        saved.name = label;
      });
    },
    remove(key, id) {
      access(key, section => {
        section.workspaces = section.workspaces.filter(item => item.id !== id);
      });
    },
    bookmarks(key, ref) {
      return access(key).bookmarks.filter(item => item.kind === ref.kind && item.id === ref.id).map(bookmarkOf);
    },
    bookmark(key, ref, value, removing) {
      if (removing) {
        const bookmarkId = typeof value?.bookmarkId === 'string' && uuid.test(value.bookmarkId) ? value.bookmarkId : null;
        const anchor = typeof value?.anchor === 'string' ? value.anchor : null;
        if (!bookmarkId && !anchor) return;
        access(key, section => {
          const index = section.bookmarks.findIndex(item => item.kind === ref.kind && item.id === ref.id &&
            (bookmarkId ? item.bookmarkId === bookmarkId : !item.bookmarkId && item.anchor === anchor));
          if (index >= 0) section.bookmarks.splice(index, 1);
        });
        return;
      }
      const mark = bookmarkOf(value);
      access(key, section => {
        const index = section.bookmarks.findIndex(item => item.kind === ref.kind && item.id === ref.id &&
          (mark.bookmarkId ? item.bookmarkId === mark.bookmarkId : !item.bookmarkId && item.anchor === mark.anchor));
        if (index >= 0) section.bookmarks[index] = { ...ref, ...mark };
        else {
          if (section.bookmarks.length >= 256) throw new Error('最多保存 256 个书签');
          section.bookmarks.push({ ...ref, ...mark });
        }
      });
    },
  };
}

module.exports = { createLibrary, referenceOf, readingOf };

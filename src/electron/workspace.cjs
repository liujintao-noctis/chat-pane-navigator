'use strict';

const edges = new Set(['left', 'right', 'top', 'bottom']);
const maxPanes = 8;
const fontSizes = new Set([85, 100, 115, 130, 150]);
const dockLabels = { left: '合并到左侧', right: '合并到右侧', top: '合并到上方', bottom: '合并到下方', center: '交换窗格' };
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function createWorkspaces({ screen, available, preventRestore, track, attach, detach, openWindow, treeModel,
  preview = () => {}, watchPointer }) {
  const { contains, dropEdge, exchange, insert, layout, leaves, replace, resize } = treeModel;
  const windows = new Map();
  const groups = new Set();
  let drag;
  let busy = false;
  let order = 0;

  function send(member, action, value) {
    if (available(member.state)) member.state.wc.send('cpn-workspace', action, value);
  }

  function groupFor(member) {
    const group = { host: member, active: member.id, tree: member.id, order: ++order, overlays: null };
    member.group = group;
    groups.add(group);
    return group;
  }

  function members(group) {
    return leaves(group.tree).map(id => windows.get(id)).filter(Boolean);
  }

  function publish(group) {
    const data = group.metrics;
    const grid = data && layout(group.folded ? group.host.id : group.tree, {
      left: data.left, top: data.top, width: data.width - data.left, height: data.height - data.top,
    });
    group.grid = grid;
    const axis = typeof group.tree === 'object' ? group.tree.axis : null;
    const count = leaves(group.tree).length;
    const modal = group.overlays?.[0] === true;
    for (const member of members(group)) {
      const box = grid?.panes.find(pane => pane.id === member.id);
      const host = group.host === member;
      send(member, 'layout', { host: group.host.id, active: group.active, picker: group.picker,
        axis, count, folded: !!group.folded, modal: !host && modal, inset: data?.top ?? 0, font: member.state.paneFont ?? 100,
        primary: host && count > 1 && !group.folded && box ? box : null,
        dividers: host && count > 1 ? grid?.dividers ?? [] : [], opening: !!group.opening });
      if (host || !data) continue;
      if (!member.link && !box) continue;
      const shape = box ? [box.width / data.width, box.height / data.height, data.top / data.height,
        !modal && group.active === member.id ? 1 : 0, 1, box.left / data.width, box.top / data.height]
        : [0, 0, data.top / data.height, 0, 0, 0, 0];
      member.link = attach(group.host.state, member.state, member.link, shape, group.overlays,
        () => embedFailed(member));
    }
  }

  function connected(member) {
    return windows.get(member.id) === member && available(member.state);
  }

  async function disconnectLink(member) {
    const link = member.link;
    member.link = null;
    if (link) await detach(link);
  }

  function focus(group, member) {
    if (group.active === member.id && !group.picker) return;
    group.active = member.id;
    group.picker = null;
    publish(group);
  }

  function removeLeaf(group, member) {
    group.tree = replace(group.tree, member.id, null);
    if (group.active === member.id) group.active = leaves(group.tree)[0];
    if (group.picker === member.id) group.picker = null;
    if (leaves(group.tree).length <= 1) group.folded = false;
    if (group.tree === null) groups.delete(group);
  }

  async function removeFromGroup(member) {
    const group = member.group;
    const promote = member === group.host && leaves(group.tree).length > 1;
    const win = member.state.win;
    const bounds = promote ? (win.isDestroyed() ? group.lastBounds : win.getNormalBounds()) : null;
    const maximized = promote && (win.isDestroyed() ? group.wasMaximized : win.isMaximized());
    removeLeaf(group, member);
    await disconnectLink(member);
    if (promote) {
      await Promise.all(members(group).map(disconnectLink));
      const host = members(group).find(connected);
      if (host) {
        group.host = host;
        group.metrics = null;
        group.grid = null;
        group.overlays = null;
        if (bounds) host.state.win.setBounds(bounds);
        if (maximized) host.state.win.maximize();
        track(host.state);
      }
    }
    if (group.tree && connected(group.host)) publish(group);
  }

  function showStandalone(member, bounds) {
    if (!connected(member)) return;
    const win = member.state.win;
    if (bounds) {
      member.suppressNativeUntil = Date.now() + 500;
      if (win.isMaximized()) win.unmaximize();
      win.setBounds(bounds);
    }
    const group = groupFor(member);
    win.show();
    win.focus();
    track(member.state);
    publish(group);
  }

  function embedFailed(member) {
    if (!connected(member) || !member.link) return;
    removeFromGroup(member).then(() => {
      showStandalone(member);
      send(member, 'notice', '窗格连接中断，已恢复为独立窗口');
    }).catch(() => send(member, 'notice', '无法恢复窗格布局'));
  }

  function ready(state, id, request) {
    if (windows.has(id) || state.workspace) return;
    const member = { state, id, nativeBounds: state.win.getContentBounds() };
    windows.set(id, member);
    state.workspace = member;
    const group = request?.group;
    if (group && groups.has(group) && group.opening === request && connected(group.host) &&
        leaves(group.tree).includes(request.target)) {
      group.opening = null;
      group.tree = insert(group.tree, request.target, id, request.edge);
      group.active = id;
      group.folded = false;
      member.group = group;
      preventRestore(state);
      publish(group);
      if (request.selection) send(member, 'choose', request.selection);
    } else {
      publish(groupFor(member));
    }
  }

  function split(member, value) {
    const group = member.group;
    if (busy || group.opening || !edges.has(value?.edge) || leaves(group.tree).length >= maxPanes) {
      send(member, 'notice', group.opening || busy ? '请等待当前窗格操作完成' : `每个窗口最多容纳 ${maxPanes} 个窗格`);
      return;
    }
    const target = member === group.host ? group.active : member.id;
    const request = { group, target, edge: value.edge, selection: value.selection };
    group.opening = request;
    publish(group);
    openWindow(group.host.state, request, () => {
      if (group.opening !== request) return;
      group.opening = null;
      publish(group);
      send(member, 'notice', '新窗格未能打开，请重试');
    });
  }

  function geometry(group) {
    const content = group.host.state.win.getContentBounds();
    const data = group.metrics ?? { width: content.width, height: content.height, left: 0, top: 36 };
    const area = { left: data.left, top: data.top, width: data.width - data.left, height: data.height - data.top };
    return { content, data, area, grid: group.grid ?? layout(group.tree, area) };
  }

  function screenBox(box, { content, data }) {
    const sx = content.width / data.width;
    const sy = content.height / data.height;
    return { x: Math.round(content.x + box.left * sx), y: Math.round(content.y + box.top * sy),
      width: Math.round(box.width * sx), height: Math.round(box.height * sy) };
  }

  function floatingBounds(source, point, anchor) {
    const display = screen.getDisplayNearestPoint(point);
    const { workArea } = display;
    const current = geometry(source.group);
    const box = current.grid.panes.find(pane => pane.id === source.id);
    const normal = box && source.group.tree !== source.id ? screenBox(box, current) : source.state.win.getNormalBounds();
    const width = Math.min(workArea.width, Math.max(580, normal.width));
    const height = Math.min(workArea.height, Math.max(460, normal.height));
    const x = clamp(Math.round(point.x - width * anchor), workArea.x, workArea.x + workArea.width - width);
    const y = clamp(Math.round(point.y - 29), workArea.y, workArea.y + workArea.height - height);
    return { display, bounds: { x, y, width, height }, floating: true, label: '释放以移到独立窗口' };
  }

  function hit(point, source) {
    const eligible = [...groups].filter(group => connected(group.host) &&
      group.host.state.session === source.state.session && !group.host.state.win.isMinimized());
    eligible.sort((a, b) => b.order - a.order);
    for (const group of eligible) {
      const win = group.host.state.win;
      if (!win.isVisible()) continue;
      if (group === source.group && group.tree === source.id) continue;
      const frame = win.getBounds?.() ?? win.getContentBounds();
      if (!contains({ left: frame.x, top: frame.y, width: frame.width, height: frame.height }, point.x, point.y)) continue;
      const { content: { x, y, width, height }, data, grid } = geometry(group);
      const left = (point.x - x) * data.width / width;
      const top = (point.y - y) * data.height / height;
      // Window chrome and separators still belong to the nearest pane.
      let box;
      let distance = Infinity;
      for (const pane of grid.panes) {
        const nearestX = clamp(left, pane.left, pane.left + pane.width);
        const nearestY = clamp(top, pane.top, pane.top + pane.height);
        const offset = (nearestX - left) ** 2 + (nearestY - top) ** 2;
        if (offset < distance) {
          box = pane;
          distance = offset;
        }
      }
      if (!box || box.id === source.id || group.opening || group.folded ||
          (group !== source.group && leaves(group.tree).length >= maxPanes)) return { group };
      const edge = dropEdge(box, left, top);
      return { group, box, edge: group !== source.group && edge === 'center' ? 'right' : edge };
    }
    return null;
  }

  function nextTree(source, target) {
    const current = target.group;
    if (target.edge === 'center') return exchange(current.tree, source.id, target.box.id);
    return insert(current === source.group ? replace(current.tree, source.id, null) : current.tree,
      target.box.id, source.id, target.edge);
  }

  function indicate(target, point) {
    let model = null;
    if (target?.box) {
      const current = geometry(target.group);
      const box = layout(nextTree(drag.source, target), current.area).panes.find(p => p.id === drag.source.id);
      const display = screen.getDisplayNearestPoint(point);
      model = { display, bounds: screenBox(box, current), floating: false, label: dockLabels[target.edge] };
    } else if (!target && !drag.native) {
      model = floatingBounds(drag.source, point, drag.anchor);
    }
    preview(model);
    const physical = drag.physical;
    if (!physical) return;
    if (!model) return drag.tracker?.preview(null);
    const scale = model.display.scaleFactor ?? 1;
    const { bounds, floating, label } = model;
    drag.tracker?.preview({ x: Math.round(physical.x + (bounds.x - point.x) * scale),
      y: Math.round(physical.y + (bounds.y - point.y) * scale), width: Math.round(bounds.width * scale),
      height: Math.round(bounds.height * scale), floating, label });
  }

  function stopDrag() {
    if (!drag) return;
    const current = drag;
    drag = null;
    current.tracker?.stop();
    preview(null);
    send(current.source, 'drag-finished');
    return current;
  }

  function updateDrag(released = false) {
    if (!drag || !connected(drag.source)) return;
    const point = screen.getCursorScreenPoint();
    const target = hit(point, drag.source);
    drag.target = target;
    if (!released) return indicate(target, point);
    const current = stopDrag();
    if (!current.held || (current.native && !target?.box) || (target && !target.box)) return;
    const bounds = !target ? floatingBounds(current.source, point, current.anchor).bounds : null;
    busy = true;
    move(current.source, target, bounds).catch(() => send(current.source, 'notice', '无法移动窗格，请重试'))
      .finally(() => { busy = false; });
  }

  function beginDrag(member, native = false) {
    const current = geometry(member.group);
    const box = current.grid.panes.find(pane => pane.id === member.id);
    const frame = box ? screenBox(box, current) : current.content;
    const pointer = screen.getCursorScreenPoint();
    const capture = { source: member, native, held: !native,
      anchor: clamp((pointer.x - frame.x) / Math.max(1, frame.width), .14, .86) };
    drag = capture;
    capture.tracker = watchPointer?.((released, physical) => {
      if (drag !== capture) return;
      if (!released) capture.held = true;
      capture.physical = physical;
      updateDrag(released);
    }, () => {
      if (drag !== capture) return;
      if (native) stopDrag();
      else capture.tracker = null;
    });
    if (!native) updateDrag();
  }

  function nativeMove(state) {
    const member = state.workspace;
    if (!member) return;
    const before = member.nativeBounds;
    const bounds = state.win.getContentBounds();
    member.nativeBounds = bounds;
    if (busy || drag || !watchPointer || !connected(member) || member.group.tree !== member.id ||
        member.suppressNativeUntil > Date.now() || !before ||
        (before.x === bounds.x && before.y === bounds.y) ||
        before.width !== bounds.width || before.height !== bounds.height) return;
    const { x, y } = screen.getCursorScreenPoint();
    if (x >= bounds.x - 12 && x <= bounds.x + bounds.width + 12 && y >= bounds.y - 18 && y <= bounds.y + 58) {
      beginDrag(member, true);
    }
  }

  async function move(source, target, bounds) {
    const previous = source.group;
    const planned = target?.box ? nextTree(source, target) : null;
    if (target?.box && target.group === previous) {
      previous.tree = planned;
      previous.active = source.id;
      publish(previous);
      return;
    }
    if (target && !target.box) return;
    await removeFromGroup(source);
    if (!connected(source)) return;
    if (target && groups.has(target.group) && connected(target.group.host) &&
        leaves(target.group.tree).includes(target.box.id)) {
      const group = target.group;
      group.tree = nextTree(source, target);
      group.active = source.id;
      source.group = group;
      preventRestore(source.state);
      publish(group);
    } else showStandalone(source, bounds);
  }

  function command(state, action, value) {
    const member = state.workspace;
    if (!member || !connected(member)) return;
    const group = member.group;
    if (action === 'measure' && member === group.host) {
      const { width, height, left, top } = value ?? {};
      if ([width, height, left, top].every(Number.isFinite) && width > left && height > top &&
          left >= 0 && top >= 0 && (width !== group.metrics?.width || height !== group.metrics?.height ||
            left !== group.metrics?.left || top !== group.metrics?.top)) {
        group.metrics = { width, height, left, top };
        publish(group);
      }
    } else if (action === 'overlay' && member === group.host) {
      if (JSON.stringify(group.overlays) === JSON.stringify(value)) return;
      group.overlays = value;
      publish(group);
    } else if (action === 'split') {
      split(member, value);
    } else if (action === 'fold' && member === group.host && leaves(group.tree).length > 1) {
      group.folded = !group.folded;
      group.active = member.id;
      group.picker = null;
      publish(group);
    } else if (action === 'focus' && !group.folded) {
      focus(group, member);
    } else if (action === 'pick' && member !== group.host && !group.folded) {
      group.picker = group.picker === member.id ? null : member.id;
      group.active = member.id;
      publish(group);
    } else if (action === 'cancel-pick' && group.picker && (member === group.host || group.picker === member.id)) {
      group.picker = null;
      publish(group);
    } else if (action === 'choose' && member === group.host && !group.folded) {
      const destination = windows.get(group.picker ?? group.active);
      if (destination?.group === group && destination !== member) {
        focus(group, destination);
        send(destination, 'choose', value);
      }
    } else if (action === 'resize' && member === group.host && !group.folded) {
      const divider = group.grid?.dividers.find(d => d.path === value?.path);
      if (divider && Number.isFinite(value.ratio)) {
        group.tree = resize(group.tree, divider.path, value.ratio);
        publish(group);
      }
    } else if (action === 'close') {
      const other = members(group).find(peer => peer !== member && peer.id === group.active) ??
        members(group).find(peer => peer !== member);
      const target = value === 'other' ? other : member;
      if (target && !target.closeRequested) {
        target.closeRequested = true;
        send(target, 'check-close');
      }
    } else if (action === 'close-answer' && member.closeRequested) {
      member.closeRequested = false;
      if (value === true) member.state.win.close();
      else send(member, 'notice', '此窗格仍有草稿、附件或正在生成的回复，已保留');
    } else if (action === 'place-edge' && edges.has(value) && !busy && !group.folded) {
      const target = group.grid?.panes.find(pane => pane.id === group.active && pane.id !== member.id) ??
        group.grid?.panes.find(pane => pane.id !== member.id);
      if (target) move(member, { group, box: target, edge: value });
    } else if (action === 'detach' && !busy && leaves(group.tree).length > 1) {
      busy = true;
      move(member, null).catch(() => send(member, 'notice', '无法移出窗格，请重试'))
        .finally(() => { busy = false; });
    } else if (action === 'font' && fontSizes.has(value)) {
      state.paneFont = value;
      send(member, 'font', value);
    } else if (action === 'drag' && !busy && (!drag || drag.source === member)) {
      if (!drag && value !== 'end') beginDrag(member);
      else if (drag && (value === 'end' || !drag.tracker)) updateDrag(value === 'end');
    } else if (action === 'cancel-drag' && drag?.source === member) {
      stopDrag();
    }
  }

  function forget(state) {
    const member = state.workspace;
    if (!member) return;
    if (drag?.source === member || drag?.target?.group === member.group) stopDrag();
    state.workspace = null;
    windows.delete(member.id);
    removeFromGroup(member).catch(() => {});
  }

  function activated(state) {
    if (state.workspace) state.workspace.group.order = ++order;
  }

  function prepareClose(state, retry) {
    const member = state.workspace;
    if (member?.closing) return true;
    if (!member || member.group.host !== member || leaves(member.group.tree).length < 2) {
      return false;
    }
    member.closing = true;
    removeFromGroup(member).then(() => {
      if (!connected(member)) return;
      publish(groupFor(member));
      member.closing = false;
      retry();
    }).catch(() => {
      member.closing = false;
      send(member, 'notice', '暂时无法关闭承载窗口，请重试');
    });
    return true;
  }

  return { ready, command, forget, activated, prepareClose, nativeMove };
}

module.exports = { createWorkspaces };

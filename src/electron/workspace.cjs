'use strict';

const edges = new Set(['left', 'right', 'top', 'bottom']);
const maxPanes = 8;

function createWorkspaces({ screen, available, preventRestore, track, attach, detach, openWindow, treeModel }) {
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
        axis, count, folded: !!group.folded, modal: !host && modal, inset: data?.top ?? 0,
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

  function showStandalone(member, point, paneSize) {
    if (!connected(member)) return;
    const win = member.state.win;
    if (point) {
      const { workArea } = screen.getDisplayNearestPoint(point);
      const normal = paneSize ?? win.getNormalBounds();
      const width = Math.min(workArea.width, Math.max(580, normal.width));
      const height = Math.min(workArea.height, Math.max(460, normal.height));
      const x = Math.min(workArea.x + workArea.width - width, Math.max(workArea.x, point.x - Math.round(width / 3)));
      const y = Math.min(workArea.y + workArea.height - height, Math.max(workArea.y, point.y - 28));
      if (win.isMaximized()) win.unmaximize();
      win.setBounds({ x, y, width, height });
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
    const member = { state, id };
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

  function hit(point, source) {
    const eligible = [...groups].filter(group => connected(group.host) &&
      group.host.state.session === source.state.session && !group.host.state.win.isMinimized());
    eligible.sort((a, b) => b.order - a.order);
    let overSource = false;
    for (const group of eligible) {
      const win = group.host.state.win;
      if (!win.isVisible()) continue;
      const { x, y, width, height } = win.getContentBounds();
      if (!contains({ left: x, top: y, width, height }, point.x, point.y)) continue;
      if (group === source.group && group.tree === source.id) {
        // The window being dragged may cover the destination window.
        overSource = true;
        continue;
      }
      const data = group.metrics;
      if (!data || !group.grid) return { group };
      const left = (point.x - x) * data.width / width;
      const top = (point.y - y) * data.height / height;
      const box = group.grid.panes.find(pane => contains(pane, left, top));
      if (!box || box.id === source.id || group.opening || group.folded ||
          (group !== source.group && leaves(group.tree).length >= maxPanes)) return { group };
      return { group, box, edge: dropEdge(box, left, top) };
    }
    return overSource ? { group: source.group } : null;
  }

  function clearPreview() {
    if (drag?.preview) {
      for (const member of members(drag.preview.group)) send(member, 'preview', null);
      drag.preview = null;
    }
  }

  function preview(target, source) {
    const previous = drag.preview;
    if (previous?.group === target?.group && previous?.box?.id === target?.box?.id && previous?.edge === target?.edge) return;
    clearPreview();
    if (!target?.box) return;
    drag.preview = target;
    const { group, box } = target;
    const edge = target.edge === 'center' && group !== source.group ? 'right' : target.edge;
    const highlight = { ...box };
    if (edge === 'left' || edge === 'right') {
      highlight.width /= 2;
      if (edge === 'right') highlight.left += highlight.width;
    } else if (edge === 'top' || edge === 'bottom') {
      highlight.height /= 2;
      if (edge === 'bottom') highlight.top += highlight.height;
    }
    for (const member of members(group)) send(member, 'preview', { box: highlight,
      pane: member === group.host ? null : group.grid.panes.find(pane => pane.id === member.id), inset: group.metrics.top });
  }

  async function move(source, target, point) {
    const previous = source.group;
    if (target?.box && target.group === previous) {
      previous.tree = target.edge === 'center' ? exchange(previous.tree, source.id, target.box.id)
        : insert(replace(previous.tree, source.id, null), target.box.id, source.id, target.edge);
      previous.active = source.id;
      publish(previous);
      return;
    }
    if (target && !target.box) return;
    const box = previous.grid?.panes.find(pane => pane.id === source.id);
    const origin = previous.host.state.win.getContentBounds();
    const paneSize = box && previous.tree !== source.id && previous.metrics ? {
      width: Math.round(box.width * origin.width / previous.metrics.width),
      height: Math.round(box.height * origin.height / previous.metrics.height),
    } : null;
    await removeFromGroup(source);
    if (!connected(source)) return;
    if (target && groups.has(target.group) && connected(target.group.host) &&
        leaves(target.group.tree).includes(target.box.id)) {
      const group = target.group;
      group.tree = insert(group.tree, target.box.id, source.id, target.edge === 'center' ? 'right' : target.edge);
      group.active = source.id;
      source.group = group;
      preventRestore(source.state);
      publish(group);
    } else showStandalone(source, point, paneSize);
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
    } else if (action === 'drag' && !busy && (!drag || drag.source === member)) {
      if (!drag) drag = { source: member };
      const point = screen.getCursorScreenPoint();
      const target = hit(point, member);
      if (value === 'end') {
        clearPreview();
        drag = null;
        busy = true;
        move(member, target, point).catch(() => send(member, 'notice', '无法移动窗格，请重试'))
          .finally(() => { busy = false; });
      } else preview(target, member);
    } else if (action === 'cancel-drag' && drag?.source === member) {
      clearPreview();
      drag = null;
    }
  }

  function forget(state) {
    const member = state.workspace;
    if (!member) return;
    if (drag?.source === member || drag?.preview?.group === member.group) {
      clearPreview();
      drag = null;
    }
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

  return { ready, command, forget, activated, prepareClose };
}

module.exports = { createWorkspaces };

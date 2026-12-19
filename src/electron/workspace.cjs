'use strict';

const edges = new Set(['left', 'right', 'top', 'bottom']);
const frameEdges = /^(top|bottom)?(?:left|right)?$/;
const resizeBorder = 7;
const maxPanes = 8;
const fontSizes = new Set([85, 100, 115, 130, 150]);
const dockLabels = { left: '合并到左侧', right: '合并到右侧', top: '合并到上方', bottom: '合并到下方', center: '交换窗格' };
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function createWorkspaces({ screen, available, preventRestore, track, attach, detach, openWindow, treeModel,
  preview = () => {}, watchPointer, activatePane = () => {}, fitBounds }) {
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
    const group = { host: member, active: member.id, tree: member.id, order: ++order, overlays: null,
      font: member.group?.font ?? member.state.workspaceFont ?? 100 };
    member.group = group;
    groups.add(group);
    return group;
  }

  function members(group) {
    return leaves(group.tree).map(id => windows.get(id)).filter(Boolean);
  }

  function settling(group) {
    return !!(group.transition || members(group).some(member => member.link?.ready === false));
  }

  function canResize(win) {
    return !win.isMaximized() && !win.isFullScreen?.() && win.isResizable?.() !== false;
  }

  function layoutArea(group, data) {
    const border = canResize(group.host.state.win) ? resizeBorder : 0;
    const left = Math.max(data.left, border);
    return { left, top: data.top, width: Math.max(1, data.width - left - border),
      height: Math.max(1, data.height - data.top - border) };
  }

  function publish(group) {
    if (group.transition || !groups.has(group) || !connected(group.host)) return;
    const data = group.metrics;
    const grid = data && layout(group.folded ? group.host.id : group.tree, layoutArea(group, data));
    group.grid = grid;
    const axis = typeof group.tree === 'object' ? group.tree.axis : null;
    const count = leaves(group.tree).length;
    const modal = group.overlays?.[0] === true;
    const panes = members(group);
    for (const member of panes) {
      const box = grid?.panes.find(pane => pane.id === member.id);
      const host = group.host === member;
      if (host || !data) continue;
      if (!member.link && !box) continue;
      const insetFraction = member.chrome
        ? clamp((member.chrome.top * member.chrome.scale - 1) / (data.height * data.scale), 0, .5)
        : data.top / data.height;
      const shape = box ? [box.width / data.width, box.height / data.height, insetFraction,
        !modal && group.active === member.id ? 1 : 0, 1, box.left / data.width, box.top / data.height]
        : [0, 0, insetFraction, 0, 0, 0, 0];
      member.link = attach(group.host.state, member.state, member.link, shape, group.overlays,
        () => embedFailed(member));
    }
    const pending = settling(group);
    for (const member of panes) {
      member.state.workspaceFont = group.font;
      const box = grid?.panes.find(pane => pane.id === member.id);
      const host = group.host === member;
      const inset = member.chrome?.top ?? data?.top ?? 0;
      send(member, 'layout', { host: group.host.id, active: group.active, picker: group.picker,
        axis, count, folded: !!group.folded, modal: !host && modal, inset, font: group.font,
        resizable: host && !modal && canResize(member.state.win),
        primary: host && count > 1 && !group.folded && box ? box : null,
        dividers: host && count > 1 ? grid?.dividers ?? [] : [], opening: !!group.opening, pending });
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

  function windowFont(group, value) {
    if (group.font === value) return;
    group.font = value;
    for (const member of members(group)) {
      member.state.workspaceFont = value;
      send(member, 'font', value);
    }
  }

  function removeLeaf(group, member) {
    group.tree = replace(group.tree, member.id, null);
    if (group.active === member.id) group.active = leaves(group.tree)[0];
    if (group.picker === member.id) group.picker = null;
    if (leaves(group.tree).length <= 1) group.folded = false;
    if (group.tree === null) groups.delete(group);
  }

  function removeFromGroup(member) {
    const group = member.group;
    // Native reparenting is asynchronous. Keep layout messages from rebuilding
    // a clip against the old host, and serialize close events for this group.
    const transition = Promise.resolve(group.transition).catch(() => {}).then(async () => {
      if (member.group !== group || !leaves(group.tree).includes(member.id)) return false;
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
          if (host.state.win.isVisible?.() === false) host.state.win.show();
          track(host.state);
        }
      }
      return true;
    });
    group.transition = transition;
    return transition.finally(() => {
      if (group.transition !== transition) return;
      group.transition = null;
      publish(group);
    });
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
    removeFromGroup(member).then(removed => {
      if (!removed) return;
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
    const pending = group && group.opening === request;
    if (pending) group.opening = null;
    if (pending && groups.has(group) && !group.transition && connected(group.host) &&
        leaves(group.tree).includes(request.target)) {
      group.tree = insert(group.tree, request.target, id, request.edge);
      group.active = id;
      group.folded = false;
      member.group = group;
      preventRestore(state);
      publish(group);
      if (request.selection) send(member, 'choose', request.selection);
    } else {
      publish(groupFor(member));
      if (pending) publish(group);
    }
  }

  function split(member, value) {
    const group = member.group;
    if (busy || group.opening || settling(group) || !edges.has(value?.edge) || leaves(group.tree).length >= maxPanes) {
      send(member, 'notice', group.opening || settling(group) || busy ? '请等待当前窗格操作完成' : `每个窗口最多容纳 ${maxPanes} 个窗格`);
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
    const area = layoutArea(group, data);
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
      if (!box || box.id === source.id || group.opening || settling(group) || group.folded ||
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
    showPreview(model, point, drag.physical);
  }

  function showPreview(model, point, physical) {
    preview(model);
    if (!physical) return;
    if (!model) return drag.tracker?.preview(null);
    const scale = model.display.scaleFactor ?? 1;
    const { bounds, floating, label, guide } = model;
    drag.tracker?.preview({ x: Math.round(physical.x + (bounds.x - point.x) * scale),
      y: Math.round(physical.y + (bounds.y - point.y) * scale), width: Math.round(bounds.width * scale),
      height: Math.round(bounds.height * scale), floating: !!floating, label: label ?? '', guide: !!guide });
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

  function cancelDrag() {
    const { source, resize, lastBounds, bounds } = drag;
    if (resize === 'frame' && lastBounds) source.state.win.setBounds(bounds);
    stopDrag();
  }

  function cancelFromKeyboard(state) {
    const member = state.workspace;
    if (!drag || !member || !connected(member) || drag.source.state.session !== state.session) return false;
    cancelDrag();
    return true;
  }

  function pointerPosition({ physical }) {
    return (physical && screen.screenToDipPoint?.(physical)) || screen.getCursorScreenPoint();
  }

  function updateDrag(released = false) {
    if (!drag || !connected(drag.source)) return;
    if (drag.resize) return updateResize(released);
    const point = pointerPosition(drag);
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
    trackGesture({ source: member, native, held: !native,
      anchor: clamp((pointer.x - frame.x) / Math.max(1, frame.width), .14, .86) });
  }

  function trackGesture(capture) {
    drag = capture;
    capture.tracker = watchPointer?.((released, physical) => {
      if (drag !== capture) return;
      if (!released) capture.held = true;
      capture.physical = physical;
      updateDrag(released);
    }, () => {
      if (drag !== capture) return;
      if (capture.native) stopDrag();
      else {
        capture.tracker = null;
        capture.physical = null;
        if (capture.rendererReleased) updateDrag(true);
      }
    });
    if (!capture.native) updateDrag();
  }

  function updateFromRenderer(value) {
    const released = value === 'end';
    if (!drag.tracker) updateDrag(released);
    // The native tracker observes the actual release position even when the
    // renderer reports pointer-up first or Electron still has a stale cursor.
    else if (released) drag.rendererReleased = true;
  }

  function beginResize(member, value) {
    if (busy || drag || member.group.transition || member !== member.group.host || member.group.overlays?.[0]) return;
    const capture = { source: member, resize: value?.kind, origin: screen.getCursorScreenPoint() };
    if (capture.resize === 'divider') {
      if (member.group.folded) return;
      capture.divider = member.group.grid?.dividers.find(d => d.path === value.path);
      if (!capture.divider?.available) return;
    } else if (capture.resize === 'frame') {
      if (!value.edge || !frameEdges.test(value.edge) || !canResize(member.state.win)) return;
      capture.edge = value.edge;
      capture.bounds = member.state.win.getBounds();
      capture.updated = 0;
    } else return;
    trackGesture(capture);
  }

  function updateResize(released) {
    const capture = drag;
    const { source, origin, physical } = capture;
    const point = screen.getCursorScreenPoint();
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    if (capture.resize === 'divider') {
      const { divider } = capture;
      const current = geometry(source.group);
      const vertical = divider.axis === 'columns';
      const delta = vertical ? dx * current.data.width / current.content.width : dy * current.data.height / current.content.height;
      const position = Math.round(clamp(divider.position + delta, divider.low, divider.high));
      if (released) {
        stopDrag();
        if (position !== divider.position) {
          source.group.tree = resize(source.group.tree, divider.path, position / divider.available);
          publish(source.group);
        }
      } else if (physical && position !== capture.position) {
        capture.position = position;
        const guide = vertical ? { ...divider, left: divider.start + position + divider.width / 2, width: 2 }
          : { ...divider, top: divider.start + position + divider.height / 2, height: 2 };
        const display = screen.getDisplayNearestPoint(point);
        showPreview({ display, bounds: screenBox(guide, current), guide: true }, point, physical);
      }
      return;
    }
    const now = Date.now();
    if (!released && now - capture.updated < 16) return;
    capture.updated = now;
    const win = source.state.win;
    const start = capture.bounds;
    const [minWidth, minHeight] = win.getMinimumSize();
    const left = capture.edge.includes('left');
    const top = capture.edge.includes('top');
    const width = Math.max(100, minWidth, start.width + (left ? -dx : capture.edge.includes('right') ? dx : 0));
    const height = Math.max(100, minHeight, start.height + (top ? -dy : capture.edge.includes('bottom') ? dy : 0));
    const bounds = { x: Math.round(start.x + (left ? start.width - width : 0)),
      y: Math.round(start.y + (top ? start.height - height : 0)), width: Math.round(width), height: Math.round(height) };
    if (Object.keys(bounds).some(key => bounds[key] !== capture.lastBounds?.[key])) {
      if (dx || dy || capture.lastBounds) win.setBounds(bounds);
      capture.lastBounds = bounds;
    }
    if (released) stopDrag();
  }

  function nativeMove(state) {
    const member = state.workspace;
    if (!member) return;
    const before = member.nativeBounds;
    const bounds = state.win.getContentBounds();
    member.nativeBounds = bounds;
    if (busy || drag || !watchPointer || !connected(member) || settling(member.group) || member.group.tree !== member.id ||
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
      if (previous.folded) return;
      previous.tree = planned;
      previous.active = source.id;
      publish(previous);
      return;
    }
    if (target && !target.box) return;
    if (!await removeFromGroup(source) || !connected(source)) return;
    if (target && groups.has(target.group) && !settling(target.group) && !target.group.folded &&
        connected(target.group.host) && leaves(target.group.tree).length < maxPanes &&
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
    if (!leaves(group.tree).includes(member.id)) return;
    if (settling(group) && ['close', 'detach', 'place-edge', 'fold', 'drag'].includes(action)) {
      if (action !== 'drag' || value !== 'end') send(member, 'notice', '正在连接窗格，请稍候再试');
      if (action === 'drag') send(member, 'drag-finished');
      return;
    }
    if (action === 'measure' && member === group.host) {
      const { width, height, left, top, scale = 1 } = value ?? {};
      if ([width, height, left, top].every(Number.isFinite) && width > left && height > top &&
          left >= 0 && top >= 0 && Number.isFinite(scale) && scale > 0 && scale <= 8 &&
          (width !== group.metrics?.width || height !== group.metrics?.height ||
            left !== group.metrics?.left || top !== group.metrics?.top || scale !== group.metrics?.scale)) {
        group.metrics = { width, height, left, top, scale };
        publish(group);
      }
    } else if (action === 'pane-chrome') {
      const { top, scale } = value ?? {};
      if (Number.isFinite(top) && top >= 0 && top <= 240 && Number.isFinite(scale) && scale > 0 && scale <= 8 &&
          (top !== member.chrome?.top || scale !== member.chrome?.scale)) {
        member.chrome = { top, scale };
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
    } else if (action === 'focus' && !group.folded && !group.transition && connected(group.host)) {
      activatePane(group.host.state, state);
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
    } else if (action === 'place-edge' && edges.has(value) && !busy && !group.transition && !group.folded) {
      const target = group.grid?.panes.find(pane => pane.id === group.active && pane.id !== member.id) ??
        group.grid?.panes.find(pane => pane.id !== member.id);
      if (target) {
        busy = true;
        move(member, { group, box: target, edge: value })
          .catch(() => send(member, 'notice', '无法移动窗格，请重试'))
          .finally(() => { busy = false; });
      }
    } else if (action === 'detach' && !busy && !group.transition && leaves(group.tree).length > 1) {
      busy = true;
      move(member, null).catch(() => send(member, 'notice', '无法移出窗格，请重试'))
        .finally(() => { busy = false; });
    } else if (action === 'font' && fontSizes.has(value)) {
      windowFont(group, value);
    } else if (action === 'font-wheel' && (value === -1 || value === 1)) {
      windowFont(group, clamp(group.font + value * 5, 70, 160));
    } else if (action === 'resize-start') {
      beginResize(member, value);
    } else if (action === 'resize-update' && drag?.source === member && drag.resize) {
      if (value === 'end' || !drag.tracker) updateDrag(value === 'end');
    } else if (action === 'drag' && !busy && !group.transition && (!drag || (drag.source === member && !drag.resize))) {
      if (!drag && value !== 'end') beginDrag(member);
      else if (drag) updateFromRenderer(value);
    } else if (action === 'cancel-drag' && drag?.source === member) {
      cancelDrag();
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

  function frameChanged(state) {
    const member = state.workspace;
    if (member && member.group.host === member) publish(member.group);
  }

  function displaysChanged(removed = false) {
    if (drag) cancelDrag();
    for (const group of groups) {
      if (!connected(group.host)) continue;
      const win = group.host.state.win;
      if (removed && canResize(win) && fitBounds) {
        const current = win.getBounds();
        const next = fitBounds(current);
        if (next && Object.keys(next).some(key => next[key] !== current[key])) {
          group.host.suppressNativeUntil = Date.now() + 500;
          win.setBounds(next);
        }
      }
      publish(group);
    }
  }

  function prepareClose(state, retry) {
    const member = state.workspace;
    if (member?.closing) return true;
    if (!member || member.group.host !== member || leaves(member.group.tree).length < 2) {
      return false;
    }
    member.closing = true;
    removeFromGroup(member).then(removed => {
      if (!connected(member)) return;
      if (removed) publish(groupFor(member));
      member.closing = false;
      retry();
    }).catch(() => {
      member.closing = false;
      send(member, 'notice', '暂时无法关闭承载窗口，请重试');
    });
    return true;
  }

  return { ready, command, forget, activated, prepareClose, nativeMove, frameChanged, displaysChanged, cancelFromKeyboard };
}

module.exports = { createWorkspaces };

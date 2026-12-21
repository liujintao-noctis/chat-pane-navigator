'use strict';

const edges = new Set(['left', 'right', 'top', 'bottom']);
const frameEdges = /^(top|bottom)?(?:left|right)?$/;
const resizeBorder = 7;
const maxPanes = 8;
const dragReleaseGraceMs = 300;
const historyFlags = /^[01]{2}$/;
const fontSizes = new Set([85, 100, 115, 130, 150]);
const dockLabels = { left: '合并到左侧', right: '合并到右侧', top: '合并到上方', bottom: '合并到下方', center: '交换窗格' };
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function sidebarPath(value) {
  const path = typeof value?.to === 'string' ? value.to : value?.to?.pathname;
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') &&
    !/[\u0000-\u0020\u007f]/.test(path);
}

function createWorkspaces({ screen, available, preventRestore, track, attach, detach, openWindow, treeModel,
  preview = () => {}, watchPointer, activatePane = () => {}, fitBounds, library, darkTheme = () => true }) {
  const { contains, dropEdge, exchange, insert, layout, leaves, replace, resize } = treeModel;
  const windows = new Map();
  const groups = new Set();
  let drag;
  let placing;
  let dividerHover;
  let nextPlacement = 0;
  let busy = false;
  let order = 0;
  let undoEntry;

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

  function activeEmbeddedPane(group) {
    const peer = windows.get(group.active);
    return !group.folded && peer && peer !== group.host && peer.group === group && connected(peer) ? peer : null;
  }

  function layoutArea(group, data) {
    const border = canResize(group.host.state.win) ? resizeBorder : 0;
    const left = Math.max(data.left, border);
    return { left, top: data.top, width: Math.max(1, data.width - left - border),
      height: Math.max(1, data.height - data.top - border) };
  }

  function publish(group, overlayOnly = false) {
    if (group.transition || !groups.has(group) || !connected(group.host)) return;
    const data = group.metrics;
    const grid = overlayOnly && group.grid ? group.grid :
      data && layout(group.folded ? group.host.id : group.solo ?? group.tree, layoutArea(group, data));
    group.grid = grid;
    const axis = typeof group.tree === 'object' ? group.tree.axis : null;
    const count = leaves(group.tree).length;
    const overlay = group.nativeModals ? [true, group.overlays?.[1] ?? []] : group.overlays;
    const modal = overlay?.[0] === true;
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
      member.link = attach(group.host.state, member.state, member.link, shape, overlay,
        () => embedFailed(member), placing?.group === group ? placing.ticket : null);
    }
    // A model menu or tooltip moves the X11 cutout, without changing the
    // workspace published to the composers and sidebars.
    if (overlayOnly && group.sentModal === modal) return;
    group.sentModal = modal;
    const pending = settling(group);
    const activeMode = windows.get(group.active)?.mode ?? null;
    const activeChild = activeEmbeddedPane(group);
    for (const member of panes) {
      member.state.workspaceFont = group.font;
      const box = grid?.panes.find(pane => pane.id === member.id);
      const host = group.host === member;
      const inset = member.chrome?.top ?? data?.top ?? 0;
      const hidden = !host && !!(group.folded || (group.solo && group.solo !== member.id));
      send(member, 'layout', { host: group.host.id, active: group.active, activeMode, picker: group.picker,
        focusedHistory: host && activeChild ? activeChild.history ?? '00' : null,
        focusedDestination: host && activeChild ? activeChild.destination ?? '' : null,
        axis, count, folded: !!group.folded, hidden, solo: !!group.solo,
        hidePrimary: host && !!group.solo && group.solo !== member.id,
        modal: !host && modal, inset, font: group.font,
        resizable: host && !modal && canResize(member.state.win),
        placement: host && placing?.group === group ? placing.ticket : null,
        primary: host && count > 1 && !group.folded && box ? box : null,
        dividers: host && count > 1 ? grid?.dividers ?? [] : [], opening: !!group.opening, pending,
        library: !!library,
        slots: host && group.slots ? (grid?.panes ?? []).filter(pane => group.slots.has(pane.id))
          .map(pane => ({ ...pane, empty: !group.slots.get(pane.id).ref })) : [],
        waiting: member.slot?.status ?? null,
        duplicate: !!member.slot?.duplicate,
        restoring: !!group.slots?.size,
        paused: !!group.paused,
      });
    }
  }

  function connected(member) {
    return windows.get(member.id) === member && available(member.state);
  }

  async function showModal(state, show) {
    const group = state.workspace?.group;
    const host = group?.host.state.win;
    if (!host || host.isDestroyed()) return;
    if (drag && (drag.source.group === group || drag.target?.group === group)) cancelDrag();
    if (placing?.group === group) finishPlacement();
    if (host === state.win && leaves(group.tree).length === 1) return show(host);
    // X11 reparents the embedded window. Its native transient can end up
    // underneath the workspace even though it still blocks the renderer.
    group.nativeModals = (group.nativeModals ?? 0) + 1;
    publish(group);
    try {
      return await show(host);
    } finally {
      group.nativeModals--;
      publish(group);
    }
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
    if (group.active === member.id) group.active = members(group)[0]?.id;
    if (group.solo === member.id) group.solo = null;
    if (group.picker === member.id) group.picker = null;
    if (leaves(group.tree).length <= 1) {
      group.folded = false;
      group.solo = null;
    }
    if (!members(group).length) groups.delete(group);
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
    if (bounds) member.suppressNativeUntil = Date.now() + 500;
    const group = groupFor(member);
    win.show();
    const place = () => {
      if (win.isMaximized()) win.unmaximize();
      win.setBounds(bounds);
    };
    if (bounds) place();
    win.focus();
    track(member.state);
    if (bounds && typeof win.on === 'function') {
      // A reparented X11 window can inherit a stale maximized state on remap.
      // Confirm normal bounds after the window manager has processed the map.
      return new Promise(resolve => {
        let checked = 0;
        let matched = 0;
        const confirm = () => {
          if (!connected(member) || member.group !== group) return resolve();
          const actual = win.getBounds();
          const exact = !win.isMaximized() && Object.keys(bounds).every(key => Math.abs(actual[key] - bounds[key]) <= 1);
          matched = exact ? matched + 1 : 0;
          if (++checked < 5 && matched < 2) {
            if (!exact) place();
            setTimeout(confirm, 24);
          } else {
            publish(group);
            resolve(exact);
          }
        };
        setTimeout(confirm, 24);
      });
    }
    publish(group);
    return true;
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
    if (request?.restore) {
      makeRestoredGroup(member, request.restore);
      return;
    }
    const group = request?.group;
    const pending = group && group.opening === request;
    if (pending) group.opening = null;
    if (pending && groups.has(group) && !group.transition && connected(group.host) &&
        leaves(group.tree).includes(request.target)) {
      const before = request.slot ? null : snapshot(group);
      if (request.slot) {
        group.tree = replace(group.tree, request.target, id);
        group.slots.delete(request.target);
        member.slot = request.slot;
        member.owner = group.owner;
      } else group.tree = insert(group.tree, request.target, id, request.edge);
      group.active = id;
      group.folded = false;
      member.group = group;
      preventRestore(state);
      if (before) rememberUndo([before], [group], member);
      publish(group);
      if (request.selection) send(member, 'choose', request.selection);
      if (member.slot) openReference(member);
    } else {
      publish(groupFor(member));
      if (pending) publish(group);
    }
  }

  function sameReference(a, b) {
    return !!a && !!b && a.kind === b.kind && a.id === b.id;
  }

  function otherView(member, ref) {
    return [...windows.values()].find(peer => peer !== member && connected(peer) &&
      peer.state.session === member.state.session &&
      (sameReference(peer.ref, ref) || (peer.slot?.status === 'loading' && sameReference(peer.slot.ref, ref))));
  }

  function makeRestoredGroup(member, { scope, snapshot }) {
    const group = groupFor(member);
    group.owner = scope;
    member.owner = scope;
    group.slots = new Map();
    group.font = snapshot.font;
    const ids = new Map();
    const active = snapshot.panes.find(pane => pane.key === snapshot.active && pane.ref) ??
      snapshot.panes.find(pane => pane.ref) ?? snapshot.panes.find(pane => pane.key === snapshot.active);
    for (const pane of snapshot.panes) {
      const id = pane.key === active.key ? member.id : library.newId();
      ids.set(pane.key, id);
      const slot = { ref: pane.ref, reading: pane.reading };
      if (id === member.id) member.slot = slot;
      else group.slots.set(id, slot);
    }
    function restoreTree(node) {
      return typeof node === 'string' ? ids.get(node) :
        { ...node, first: restoreTree(node.first), second: restoreTree(node.second) };
    }
    group.tree = restoreTree(snapshot.tree);
    const win = member.state.win;
    const bounds = snapshot.bounds && fitBounds?.(snapshot.bounds);
    if (bounds) win.setBounds(bounds);
    if (snapshot.maximized) win.maximize();
    track(member.state);
    publish(group);
    openReference(member);
  }

  async function openReference(member) {
    const slot = member.slot;
    if (!slot || slot.status === 'loading') return;
    clearTimeout(slot.timer);
    slot.timer = null;
    const group = member.group;
    if (!slot.ref) {
      slot.status = '未保存会话，请从侧栏选择';
      publish(group);
      return;
    }
    const ref = slot.ref;
    if (sameReference(member.ref, ref)) {
      reportReference(member, ref);
      return;
    }
    const duplicate = otherView(member, ref);
    slot.duplicate = duplicate?.id;
    if (duplicate || library.visible?.(ref)) {
      slot.status = duplicate ? '会话已在其他窗格打开' : '共享会话已在其他视图打开';
      publish(group);
      return;
    }
    slot.status = 'loading';
    publish(group);
    const stillOwnsSlot = () => connected(member) && member.group === group && member.slot === slot;
    const valid = async () => {
      if (!stillOwnsSlot()) return false;
      const scope = await library.scope();
      return stillOwnsSlot() && scope != null && scope === group.owner && !otherView(member, ref);
    };
    try {
      if (!await valid()) throw new Error('桌面账号或窗格状态已变化');
      await library.navigate(member.state, ref, valid);
      if (stillOwnsSlot()) {
        slot.timer = setTimeout(() => {
          if (member.slot !== slot || !connected(member)) return;
          slot.status = '会话暂未就绪，可重试';
          publish(member.group);
        }, 20000);
        slot.timer.unref();
      }
    } catch (error) {
      if (member.slot !== slot || !connected(member)) return;
      slot.status = error.message || '无法恢复会话，可重试';
      publish(member.group);
    }
  }

  function reportReference(member, ref) {
    member.ref = library.referenceOf(ref);
    if (member.ref && !member.owner && !member.ownerCheck) {
      member.ownerCheck = library.scope().then(scope => {
        if (scope && connected(member)) member.owner = scope;
      }).catch(() => {}).finally(() => { member.ownerCheck = null; });
    }
    send(member, 'reference-ready', member.ref);
    if (member.slot && !member.slot.ref && member.ref) {
      const slot = member.slot;
      member.slot = null;
      send(member, 'reading', slot.reading);
      publish(member.group);
      return;
    }
    if (member.slot?.ref && sameReference(member.ref, member.slot.ref)) {
      const slot = member.slot;
      clearTimeout(slot.timer);
      member.slot = null;
      send(member, 'reading', slot.reading);
      publish(member.group);
    }
  }

  function loadSlot(member, id) {
    const group = member.group;
    const slot = group.slots?.get(id);
    if (member !== group.host || !slot?.ref || group.opening || settling(group)) return;
    const request = { group, target: id, slot };
    group.paused = false;
    group.opening = request;
    publish(group);
    openWindow(member.state, request, () => {
      if (group.opening !== request) return;
      group.opening = null;
      publish(group);
      send(member, 'notice', '窗格未能打开，请重试');
    });
  }

  function removeEmptySlot(member, id) {
    const group = member.group;
    if (member !== group.host || !group.slots?.has(id) || group.slots.get(id).ref || settling(group)) return;
    group.slots.delete(id);
    group.tree = replace(group.tree, id, null);
    if (group.active === id) group.active = members(group)[0]?.id;
    if (!group.slots.size) group.paused = false;
    if (leaves(group.tree).length <= 1) {
      group.folded = false;
      group.solo = null;
    }
    publish(group);
  }

  async function libraryAction(member, request) {
    const group = member.group;
    const ref = member.ref;
    const requestId = typeof request?.requestId === 'string' && request.requestId.length === 36 ? request.requestId : null;
    const sendResult = value => send(member, 'library', requestId ? { ...value, requestId } : value);
    try {
      const scope = await library.scope();
      await member.ownerCheck;
      if (!connected(member) || member.group !== group) return;
      if (!scope || (group.owner && group.owner !== scope) || (member.owner && member.owner !== scope)) {
        throw new Error('当前窗格与已登录的桌面账号不匹配');
      }
      if (member.ref && member.owner !== scope) throw new Error('尚未确认当前会话归属，请重新打开会话');
      const { action, id, name, mark } = request ?? {};
      if (action === 'restore') {
        if (busy || drag || group.transition) throw new Error('请等当前窗格操作完成后再恢复');
        const snapshot = library.store.get(scope, id);
        openWindow(group.host.state, { restore: { scope, snapshot } },
          () => send(member, 'notice', '工作区窗口未能打开，请重试'));
        return;
      }
      if (action === 'save') {
        if (busy || drag || settling(group)) throw new Error('请等窗格连接完成后再保存');
        const tree = group.tree;
        const panes = members(group);
        await Promise.all(panes.map(pane => pane.ownerCheck));
        const confirmedScope = await library.scope();
        if (!connected(member) || member.group !== group) return;
        if (group.tree !== tree || busy || drag || settling(group) || confirmedScope !== scope) {
          throw new Error('保存期间布局或账号已变化，请重试');
        }
        if (panes.some(pane => pane.ref && pane.owner !== scope)) {
          throw new Error('有窗格的账号归属尚未确认，请重新打开该会话');
        }
        library.store.save(scope, name, {
          tree, active: group.active, font: group.font,
          bounds: group.host.state.win.getNormalBounds(), maximized: group.host.state.win.isMaximized(),
          panes: leaves(tree).map(key => {
            const pane = windows.get(key);
            return { key, ref: pane?.ref ?? pane?.slot?.ref ?? group.slots?.get(key)?.ref,
              reading: pane?.reading ?? pane?.slot?.reading ?? group.slots?.get(key)?.reading };
          }),
        });
      } else if (action === 'rename') library.store.rename(scope, id, name);
      else if (action === 'remove') library.store.remove(scope, id);
      if (['bookmarks', 'bookmark', 'remove-bookmark'].includes(action)) {
        if (!sameReference(ref, member.ref)) throw new Error('当前会话尚未就绪');
        if (action !== 'bookmarks') library.store.bookmark(scope, ref, mark, action === 'remove-bookmark');
        sendResult({ kind: 'bookmarks', entries: library.store.bookmarks(scope, ref) });
      } else sendResult({ kind: 'workspaces', entries: library.store.list(scope) });
    } catch (error) {
      const message = error.code ? '无法读写本机工作区存储' :
        String(error.message || '工作区操作失败').slice(0, 160);
      if (request?.action === 'restore') send(member, 'notice', message);
      sendResult({ kind: 'error', message });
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
    const [minWidth, minHeight] = source.state.win.getMinimumSize();
    const width = Math.min(workArea.width, Math.max(580, minWidth, normal.width));
    const height = Math.min(workArea.height, Math.max(460, minHeight, normal.height));
    const x = clamp(Math.round(point.x - width * anchor), workArea.x, workArea.x + workArea.width - width);
    const y = clamp(Math.round(point.y - 29), workArea.y, workArea.y + workArea.height - height);
    return { display, bounds: { x, y, width, height }, floating: true, label: '释放以移到独立窗口' };
  }

  function blocked(group, source) {
    if (group.nativeModals || group.overlays?.[0]) return '请先关闭目标窗口中的对话框';
    if (group.opening || settling(group)) return '目标窗口正在连接窗格';
    if (group.folded || group.solo) return '请先恢复目标窗口的分屏';
    if (group !== source.group && leaves(group.tree).length >= maxPanes) return '目标窗口已满（8 个窗格）';
    return '';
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
      if (!box || box.id === source.id) return { group };
      const reason = blocked(group, source);
      if (reason) return { group, reason, area: screenBox(box, geometry(group)) };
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

  function dropPlan(gesture, target, point) {
    const { source } = gesture;
    if (target?.box) {
      const current = geometry(target.group);
      const tree = nextTree(source, target);
      const grid = layout(tree, current.area);
      const panes = grid.panes.map(pane => ({ ...screenBox(pane, current),
        highlighted: pane.id === source.id || (target.edge === 'center' && pane.id === target.box.id) }));
      const box = grid.panes.find(pane => pane.id === source.id);
      const display = screen.getDisplayNearestPoint(point);
      return { target, tree, model: { display, bounds: screenBox(box, current), floating: false,
        label: dockLabels[target.edge], panes, dividers: grid.dividers.map(divider => screenBox(divider, current)) } };
    }
    if (target?.reason) return { target, model: { display: screen.getDisplayNearestPoint(point),
      bounds: target.area, blocked: true, label: target.reason } };
    if (!target && !gesture.native) {
      const model = floatingBounds(source, point, gesture.anchor);
      return { bounds: model.bounds, model };
    }
    return { target, model: null };
  }

  function showPreview(gesture, model, point) {
    preview(model);
    if (!gesture.physical || !gesture.tracker) return;
    if (!model) return gesture.tracker.preview(null);
    const { bounds, display, label, floating, guide, blocked: unavailable, panes, dividers } = model;
    const boxes = panes ? [
      ...panes.map(pane => ({ ...pane, kind: pane.highlighted ? 'selected' : 'pane' })),
      ...dividers.map(divider => ({ ...divider, kind: 'divider' })),
    ] : [{ ...bounds, kind: guide ? 'guide' : floating ? 'floating' : 'blocked' }];
    const boards = (screen.getAllDisplays?.() ?? [display]).flatMap(output => {
      const area = output.bounds ?? output.workArea;
      const scale = output.scaleFactor ?? 1;
      const current = output.id === display.id;
      const origin = current ? { x: gesture.physical.x - point.x * scale, y: gesture.physical.y - point.y * scale } :
        (() => {
          const sample = { x: area.x + 1, y: area.y + 1 };
          const raw = screen.dipToScreenPoint?.(sample) ?? sample;
          return { x: raw.x - sample.x * scale, y: raw.y - sample.y * scale };
        })();
      const toPhysical = point => ({ x: Math.round(origin.x + point.x * scale), y: Math.round(origin.y + point.y * scale) });
      const clip = rect => {
        const start = toPhysical({ x: Math.max(area.x, rect.x), y: Math.max(area.y, rect.y) });
        const end = toPhysical({ x: Math.min(area.x + area.width, rect.x + rect.width),
          y: Math.min(area.y + area.height, rect.y + rect.height) });
        const width = end.x - start.x;
        const height = end.y - start.y;
        return width > 0 && height > 0 ? { ...start, width, height, kind: rect.kind } : null;
      };
      const rectangles = boxes.map(clip).filter(Boolean);
      if (!rectangles.length) return [];
      const labelBox = current && label ? clip(bounds) ?? rectangles[0] : null;
      const screenBounds = clip(area);
      return [{ id: output.id, rectangles, label: labelBox ? label : '', labelBox, screen: screenBounds,
        point: guide && current ? gesture.physical : null }];
    });
    gesture.tracker.preview({ sequence: ++gesture.sequence, boards, dark: gesture.dark,
      reduceMotion: gesture.reduceMotion, animate: !floating && !guide && !unavailable });
  }

  function stopDrag(keepPreview = false) {
    if (!drag) return;
    const current = drag;
    drag = null;
    clearTimeout(current.releaseDeadline);
    if (!keepPreview) {
      current.tracker?.stop();
      preview(null);
    }
    send(current.source, 'drag-finished');
    return current;
  }

  function finishPlacement(animate = false) {
    if (!placing) return;
    const { tracker, timeout } = placing;
    placing = null;
    clearTimeout(timeout);
    if (animate) tracker.finish();
    else tracker.stop();
    preview(null);
  }

  function checkPlacement(group) {
    if (placing?.group !== group || !placing.rendered || !group.host.state.win.isVisible()) return;
    if (members(group).every(pane => pane === group.host || !group.grid?.panes.some(box => box.id === pane.id) ||
        (pane.link?.ready && pane.link.placed === placing.ticket))) finishPlacement(true);
  }

  function beginPlacement(gesture) {
    const pending = placing = { source: gesture.source, tracker: gesture.tracker, ticket: ++nextPlacement };
    pending.timeout = setTimeout(() => {
      if (placing !== pending) return;
      if (!pending.group || settling(pending.group)) send(gesture.source, 'notice', '正在放置窗格…');
      finishPlacement();
    }, 350);
    pending.timeout.unref();
    return pending;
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
    if (drag.origin && Math.hypot(point.x - drag.origin.x, point.y - drag.origin.y) < 7) {
      if (released) stopDrag();
      return;
    }
    drag.origin = null;
    const target = hit(point, drag.source);
    drag.target = target;
    const plan = dropPlan(drag, target, point);
    if (!released) return showPreview(drag, plan.model, point);
    if (!drag.held || (drag.native && !target?.box) || (target && !target.box)) return stopDrag();
    const keepPreview = !!(drag.physical && drag.tracker?.finish && plan.model);
    if (keepPreview) showPreview(drag, plan.model, point);
    const current = stopDrag(keepPreview);
    const pending = keepPreview ? beginPlacement(current) : null;
    const fallback = target ? floatingBounds(current.source, point, current.anchor).bounds : null;
    busy = true;
    move(current.source, target, plan.bounds, plan.tree, fallback).then(placed => {
      if (!pending || placing !== pending) return;
      if (!placed || !connected(current.source)) return finishPlacement();
      pending.group = current.source.group;
      publish(pending.group);
    }).catch(() => {
      if (pending && placing === pending) finishPlacement();
      send(current.source, 'notice', '无法移动窗格，请重试');
    })
      .finally(() => { busy = false; });
  }

  function beginDrag(member, native = false, press, appearance = press) {
    const current = geometry(member.group);
    const box = current.grid.panes.find(pane => pane.id === member.id);
    const frame = box ? screenBox(box, current) : current.content;
    const pointer = screen.getCursorScreenPoint();
    const origin = press && Number.isFinite(press.x) && Number.isFinite(press.y) &&
      contains({ left: frame.x, top: frame.y - 44, width: frame.width, height: frame.height + 44 }, press.x, press.y)
      ? { x: press.x, y: press.y } : press ? pointer : null;
    trackGesture({ source: member, native, held: !native,
      origin, dark: appearance?.dark, reduceMotion: appearance?.reduceMotion,
      anchor: clamp(((origin ?? pointer).x - frame.x) / Math.max(1, frame.width), .14, .86) });
  }

  function trackGesture(capture) {
    finishPlacement();
    clearDividerHover();
    drag = capture;
    capture.sequence = 0;
    capture.dark = typeof capture.dark === 'boolean' ? capture.dark : darkTheme();
    capture.reduceMotion = capture.reduceMotion === true;
    let ended = false;
    const tracker = watchPointer?.((released, physical) => {
      if (drag !== capture) return;
      if (!released) capture.held = true;
      capture.physical = physical;
      updateDrag(released);
    }, () => {
      ended = true;
      if (drag !== capture) return;
      if (capture.native || (capture.resize && !capture.rendererReleased)) cancelDrag();
      else {
        capture.tracker = null;
        capture.physical = null;
        if (capture.rendererReleased) updateDrag(true);
        else waitForRendererRelease(capture);
      }
    });
    if (drag === capture && !ended) capture.tracker = tracker;
    if (!capture.native && (capture.resize || !capture.origin)) updateDrag();
  }

  function waitForRendererRelease(gesture) {
    clearTimeout(gesture.releaseDeadline);
    // A live renderer can still finish an in-window gesture. If its pointer
    // was released outside the window, retire the gesture after inactivity.
    gesture.releaseDeadline = setTimeout(() => {
      if (drag === gesture) stopDrag();
    }, dragReleaseGraceMs);
    gesture.releaseDeadline.unref();
  }

  function updateFromRenderer(value) {
    const released = value === 'end';
    if (!drag.tracker) {
      if (!released && drag.releaseDeadline) waitForRendererRelease(drag);
      updateDrag(released);
    } else if (released) {
      // Native tracking sees the release position even if Electron still has a stale cursor.
      drag.rendererReleased = true;
    }
  }

  function clearDividerHover() {
    if (!dividerHover) return;
    const { member, path, timer } = dividerHover;
    dividerHover = null;
    clearInterval(timer);
    send(member, 'divider-hover-ended', path);
  }

  function watchDividerHover(member, path) {
    const group = member.group;
    if (group.host !== member) return;
    if (path === null) {
      if (dividerHover?.member === member) clearDividerHover();
      return;
    }
    if (drag || typeof path !== 'string' || !group.grid?.dividers.some(divider => divider.path === path) ||
        (dividerHover?.member === member && dividerHover.path === path)) return;
    clearDividerHover();
    // X11 can enter a reparented sibling while Chromium still considers the
    // host's divider hovered. Watch the physical pointer only during hover.
    const timer = setInterval(() => {
      if (!connected(member) || member.group !== group || group.host !== member) return clearDividerHover();
      const current = geometry(group);
      const box = current.grid.dividers.find(divider => divider.path === path);
      if (!box) return clearDividerHover();
      const point = screen.getCursorScreenPoint();
      const { x, y, width, height } = screenBox(box, current);
      if (!contains({ left: x, top: y, width, height }, point.x, point.y)) clearDividerHover();
    }, 55);
    timer.unref();
    dividerHover = { member, path, timer };
  }

  function beginResize(member, value) {
    if (busy || drag || member.group.transition || member !== member.group.host || member.group.overlays?.[0]) return;
    const capture = { source: member, resize: value?.kind, origin: screen.getCursorScreenPoint(),
      dark: value?.dark, reduceMotion: value?.reduceMotion };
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
    const point = pointerPosition(capture);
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
          resizeLayout(source.group, divider.path, position / divider.available);
        }
      } else if (physical && position !== capture.position) {
        capture.position = position;
        const guide = vertical ? { ...divider, left: divider.start + position + divider.width / 2 - 1, width: 2 }
          : { ...divider, top: divider.start + position + divider.height / 2 - 1, height: 2 };
        const display = screen.getDisplayNearestPoint(point);
        const ratio = Math.round(100 * position / divider.available);
        showPreview(capture, { display, bounds: screenBox(guide, current), guide: true,
          label: ratio + '% / ' + (100 - ratio) + '%' }, point);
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

  async function move(source, target, bounds, planned = target?.box ? nextTree(source, target) : null, fallback) {
    const previous = source.group;
    const before = [snapshot(previous)];
    const targetTree = target?.group.tree;
    if (target?.box && target.group === previous) {
      if (blocked(previous, source)) return false;
      previous.tree = planned;
      previous.active = source.id;
      rememberUndo(before, [previous]);
      publish(previous);
      return true;
    }
    if (target && !target.box) return;
    if (target) before.push(snapshot(target.group));
    if (!await removeFromGroup(source) || !connected(source)) return;
    if (target && groups.has(target.group) && target.group.tree === targetTree &&
        !blocked(target.group, source) && connected(target.group.host)) {
      const group = target.group;
      group.tree = planned;
      group.active = source.id;
      source.group = group;
      preventRestore(source.state);
      rememberUndo(before, [previous, group]);
      publish(group);
      return true;
    } else {
      const placed = await showStandalone(source, bounds ?? fallback);
      if (!connected(source)) return false;
      rememberUndo(before.slice(0, 1), [previous, source.group]);
      if (target) send(source, 'notice', '目标布局已变化，窗格已恢复为独立窗口');
      return !target && placed;
    }
  }

  function snapshot(group) {
    const win = group.host.state.win;
    return { group, tree: group.tree, live: members(group), host: group.host, active: group.active, folded: group.folded,
      font: group.font, bounds: win.getNormalBounds(), maximized: win.isMaximized() };
  }

  function rememberUndo(before, groupsAfter, extra) {
    undoEntry = { before, extra, after: groupsAfter.map(group => ({ group, tree: group.tree })) };
  }

  function resizeLayout(group, path, ratio) {
    const before = snapshot(group);
    group.tree = resize(group.tree, path, ratio);
    rememberUndo([before], [group]);
    publish(group);
  }

  function undo(member) {
    const entry = undoEntry;
    if (!entry || !entry.after.some(({ group }) => group === member.group) ||
        entry.after.some(({ group, tree }) => group.tree !== tree || settling(group) || group.solo ||
          group.opening || group.nativeModals || group.overlays?.[0]) ||
        entry.before.some(item => item.live.some(pane => !connected(pane)))) {
      send(member, 'notice', '当前布局没有可撤销的操作');
      return;
    }
    if (entry.extra) {
      if (entry.extra.closeRequested || !connected(entry.extra)) return;
      entry.extra.closeRequested = true;
      entry.extra.undoClose = entry;
      send(entry.extra, 'check-close');
      return;
    }
    const groupsAfter = entry.after.map(({ group }) => group);
    const panes = [...new Set(groupsAfter.flatMap(members))];
    const restore = Promise.resolve().then(async () => {
      await Promise.all(panes.map(disconnectLink));
      if (panes.some(pane => !connected(pane)) || entry.after.some(({ group, tree }) => group.tree !== tree)) {
        throw new Error('窗格在撤销过程中发生变化');
      }
      groupsAfter.forEach(group => groups.delete(group));
      for (const saved of entry.before) {
        const { group, tree, host, active, folded, font, bounds, maximized } = saved;
        Object.assign(group, { tree, host, active, folded, font, metrics: null, grid: null, picker: null });
        groups.add(group);
        for (const pane of members(group)) {
          pane.group = group;
          if (pane !== host) preventRestore(pane.state);
        }
        const win = host.state.win;
        host.suppressNativeUntil = Date.now() + 500;
        if (win.isMaximized() && !maximized) win.unmaximize();
        win.setBounds(fitBounds?.(bounds) ?? bounds);
        if (maximized) win.maximize();
        win.show();
        track(host.state);
      }
      if (undoEntry === entry) undoEntry = null;
    });
    for (const group of groupsAfter) group.transition = restore;
    busy = true;
    restore.catch(() => send(member, 'notice', '无法恢复原布局'))
      .finally(() => {
        busy = false;
        for (const group of groupsAfter) if (group.transition === restore) group.transition = null;
        for (const { group } of entry.before) publish(group);
      });
  }

  function command(state, action, value) {
    const member = state.workspace;
    if (!member || !connected(member)) return;
    const group = member.group;
    if (!leaves(group.tree).includes(member.id)) return;
    if (action === 'layout-applied') {
      if (placing?.group === group && group.host === member && value === placing.ticket) {
        placing.rendered = true;
        checkPlacement(group);
      }
      return;
    }
    if (action === 'pane-mode') {
      if ((value === 'work' || value === 'codex') && member.mode !== value) {
        member.mode = value;
        if (group.active === member.id) publish(group);
      }
      return;
    }
    if (action === 'history-state') {
      if (typeof value === 'string' && historyFlags.test(value) && member.history !== value) {
        member.history = value;
        if (activeEmbeddedPane(group) === member) send(group.host, 'focused-history', value);
      }
      return;
    }
    if (action === 'sidebar-destination') {
      if (typeof value === 'string' && value !== member.destination) {
        member.destination = value;
        if (activeEmbeddedPane(group) === member) send(group.host, 'focused-destination', value);
      }
      return;
    }
    if (action === 'navigate-history' || action === 'navigate-sidebar') {
      if (group.host !== member || busy || drag || group.nativeModals || group.overlays?.[0] || settling(group)) return;
      const target = activeEmbeddedPane(group);
      if (!target) return;
      if (action === 'navigate-history') {
        const index = value === 'back' ? 0 : value === 'forward' ? 1 : -1;
        if (target.history?.[index] !== '1') return;
      } else if (!sidebarPath(value)) return;
      activatePane(member.state, target.state);
      send(target, action, value);
      return;
    }
    if (action === 'new-chat') {
      if (group.host !== member || group.folded || group.nativeModals || leaves(group.tree).length < 2 || settling(group)) return;
      const target = windows.get(group.active);
      if (target && connected(target)) {
        focus(group, target);
        activatePane(group.host.state, target.state);
        send(target, 'new-chat', value === 'work' || value === 'codex' ? value : target.mode ?? null);
      }
      return;
    }
    if (library) {
      if (action === 'library') { libraryAction(member, value); return; }
      if (action === 'reference') { reportReference(member, value); return; }
      if (action === 'reading') { member.reading = library.readingOf(value); return; }
      if (action === 'load-slot') { loadSlot(member, value); return; }
      if (action === 'remove-empty-slot') { removeEmptySlot(member, value); return; }
      if (action === 'retry-slot') { openReference(member); return; }
      if (action === 'locate-existing') {
        const peer = otherView(member, member.slot?.ref);
        if (peer) {
          const target = peer.group;
          let revealed = false;
          if (peer !== target.host && target.folded) {
            target.folded = false;
            revealed = true;
          }
          if (target.solo && target.solo !== peer.id) {
            target.solo = peer.id;
            revealed = true;
          }
          if (revealed && target.active === peer.id && !target.picker) publish(target);
          focus(target, peer);
          activatePane(target.host.state, peer.state, target !== group);
        }
        else openReference(member);
        return;
      }
      if (action === 'pause-restore' && member === group.host && group.slots?.size) {
        group.paused = true;
        publish(group);
        send(member, 'notice', '已暂停恢复，可点未加载的窗格继续');
        return;
      }
    }
    if (action === 'undo' && !busy && !drag) {
      undo(member);
      return;
    }
    if (action === 'solo' && !settling(group) && !group.folded && leaves(group.tree).length > 1) {
      if (group.solo) {
        group.solo = null;
        if (members(group).some(pane => pane.id === group.beforeSolo)) group.active = group.beforeSolo;
      } else {
        group.beforeSolo = group.active;
        group.solo = group.active = member.id;
      }
      publish(group);
      const active = windows.get(group.active);
      if (active?.group === group) activatePane(group.host.state, active.state);
      return;
    }
    if (group.solo && ['split', 'fold', 'detach', 'place-edge', 'drag', 'arm-drag'].includes(action)) {
      if (action === 'drag') send(member, 'drag-finished');
      send(member, 'notice', '请先退出专注视图');
      return;
    }
    if (settling(group) && ['close', 'detach', 'place-edge', 'fold', 'drag', 'arm-drag'].includes(action)) {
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
      publish(group, true);
    } else if (action === 'split') {
      split(member, value);
    } else if (action === 'fold' && member === group.host && leaves(group.tree).length > 1) {
      group.folded = !group.folded;
      group.active = member.id;
      group.picker = null;
      publish(group);
    } else if (action === 'focus' && !group.nativeModals && !group.folded && (!group.solo || group.solo === member.id) &&
        !group.transition && connected(group.host)) {
      if (group.active === member.id && member.mode && leaves(group.tree).length > 1) {
        send(group.host, 'focus-sidebar', member.mode);
      }
      focus(group, member);
      activatePane(group.host.state, state);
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
        resizeLayout(group, divider.path, value.ratio);
      }
    } else if (action === 'divider-hover') {
      watchDividerHover(member, value);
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
      const undoClose = member.undoClose;
      member.undoClose = null;
      if (undoClose && (undoEntry !== undoClose || undoClose.after.some(({ group, tree }) => group.tree !== tree))) {
        send(member, 'notice', '布局已变化，请重新选择撤销');
      } else if (value === true) {
        if (undoClose) {
          undoEntry = null;
          member.group.active = undoClose.before[0].active;
        }
        member.state.win.close();
      }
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
    } else if (action === 'arm-drag' && watchPointer && !busy && !drag) {
      beginDrag(member, false, value);
    } else if (action === 'drag' && !busy && !group.transition && (!drag || (drag.source === member && !drag.resize))) {
      const phase = typeof value === 'object' ? value?.phase : value;
      if (!drag && phase === 'move') beginDrag(member, false, null, value);
      else if (drag) {
        if (phase === 'move') drag.origin = null;
        updateFromRenderer(phase);
      }
    } else if (action === 'cancel-drag' && drag?.source === member) {
      cancelDrag();
    }
  }

  function forget(state) {
    const member = state.workspace;
    if (!member) return;
    if (undoEntry?.before.some(item => item.live.includes(member)) || undoEntry?.extra === member) undoEntry = null;
    clearTimeout(member.slot?.timer);
    if (drag?.source === member || drag?.target?.group === member.group) stopDrag();
    if (placing?.source === member || placing?.group === member.group) finishPlacement();
    if (dividerHover?.member === member) clearDividerHover();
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
    finishPlacement();
    clearDividerHover();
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

  return { ready, command, forget, activated, prepareClose, nativeMove, frameChanged, displaysChanged, cancelFromKeyboard,
    showModal, nativePlaced(state) { if (state.workspace) checkPlacement(state.workspace.group); } };
}

module.exports = { createWorkspaces };

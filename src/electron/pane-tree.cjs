'use strict';

const dividerWidth = 10;
const minimum = { columns: 280, rows: 180 };
const isBranch = node => typeof node === 'object' && node !== null;

function leaves(tree) {
  return isBranch(tree) ? [...leaves(tree.first), ...leaves(tree.second)] : tree === null ? [] : [tree];
}

function replace(tree, target, replacement) {
  if (!isBranch(tree)) return tree === target ? replacement : tree;
  const first = replace(tree.first, target, replacement);
  const second = replace(tree.second, target, replacement);
  if (first === null) return second;
  if (second === null) return first;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

function insert(tree, target, pane, edge) {
  if (tree === null) return pane;
  const first = edge === 'left' || edge === 'top';
  return replace(tree, target, {
    axis: edge === 'left' || edge === 'right' ? 'columns' : 'rows',
    ratio: .5,
    first: first ? pane : target,
    second: first ? target : pane,
  });
}

function exchange(tree, source, target) {
  if (!isBranch(tree)) return tree === source ? target : tree === target ? source : tree;
  return { ...tree, first: exchange(tree.first, source, target), second: exchange(tree.second, source, target) };
}

function resize(tree, path, ratio) {
  if (!isBranch(tree)) return tree;
  if (!path) return { ...tree, ratio: Math.max(0, Math.min(1, ratio)) };
  const branch = path[0] === '0' ? 'first' : 'second';
  return { ...tree, [branch]: resize(tree[branch], path.slice(1), ratio) };
}

function requiredSize(tree, axis) {
  if (!isBranch(tree)) return minimum[axis];
  const first = requiredSize(tree.first, axis);
  const second = requiredSize(tree.second, axis);
  return tree.axis === axis ? first + dividerWidth + second : Math.max(first, second);
}

function layout(tree, bounds) {
  const panes = [];
  const dividers = [];
  function place(node, box, path) {
    if (!isBranch(node)) {
      if (node !== null) panes.push({ id: node, ...box });
      return;
    }
    const columns = node.axis === 'columns';
    const size = box[columns ? 'width' : 'height'];
    const gap = Math.min(dividerWidth, Math.max(0, size - 2));
    const available = size - gap;
    const firstMin = requiredSize(node.first, node.axis);
    const secondMin = requiredSize(node.second, node.axis);
    const scale = Math.min(1, available / (firstMin + secondMin));
    const low = firstMin * scale;
    const high = available - secondMin * scale;
    const first = Math.max(0, Math.min(available, Math.round(Math.max(low, Math.min(high, available * node.ratio)))));
    const second = available - first;
    const gapBox = columns
      ? { ...box, left: box.left + first, width: gap }
      : { ...box, top: box.top + first, height: gap };
    dividers.push({ path, axis: node.axis, ...gapBox, start: columns ? box.left : box.top,
      available, low: Math.round(low), high: Math.round(high), position: first });
    if (columns) {
      place(node.first, { ...box, width: first }, path + '0');
      place(node.second, { ...box, left: gapBox.left + gap, width: second }, path + '1');
    } else {
      place(node.first, { ...box, height: first }, path + '0');
      place(node.second, { ...box, top: gapBox.top + gap, height: second }, path + '1');
    }
  }
  place(tree, bounds, '');
  return { panes, dividers };
}

function contains(box, x, y) {
  return x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;
}

function dropEdge(box, x, y) {
  const horizontal = (x - box.left) / Math.max(1, box.width);
  const vertical = (y - box.top) / Math.max(1, box.height);
  const distances = [['left', horizontal], ['right', 1 - horizontal], ['top', vertical], ['bottom', 1 - vertical]];
  distances.sort((a, b) => a[1] - b[1]);
  return distances[0][1] < .27 ? distances[0][0] : 'center';
}

module.exports = { contains, dropEdge, exchange, insert, layout, leaves, replace, requiredSize, resize };

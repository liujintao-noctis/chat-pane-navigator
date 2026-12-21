"""Translate normalized viewport updates into X11 pane coordinates."""

import json
from math import ceil, floor
from uuid import UUID

MAX_FRAME_BYTES = 1024


def decode(line):
    values = json.loads(line)
    if (not isinstance(values, list) or len(values) not in (7, 8, 9, 10, 11, 12)
            or not all(type(v) in (int, float) and 0 <= v <= 1 for v in values[:7])
            or values[0] + values[5] > 1.000001 or values[1] + values[6] > 1.000001):
        raise ValueError("Invalid pane geometry")
    if len(values) > 7 and (len(values) == 8 or values[7] is not None):
        if not isinstance(values[7], str) or str(UUID(values[7])) != values[7]:
            raise ValueError("Invalid pane move token")
    if len(values) >= 9:
        overlay = values[8]
        if (not isinstance(overlay, list) or len(overlay) != 2 or type(overlay[0]) is not bool
                or not isinstance(overlay[1], list) or len(overlay[1]) > 8):
            raise ValueError("Invalid pane overlay")
        for rect in overlay[1]:
            if (not isinstance(rect, list) or len(rect) != 4
                    or not all(type(v) in (float, int) and 0 <= v <= 1 for v in rect)
                    or rect[0] >= rect[2] or rect[1] >= rect[3]):
                raise ValueError("Invalid overlay rectangle")
    if len(values) >= 10:
        clips = values[9]
        if (not isinstance(clips, list) or len(clips) > 8 or
                not all(type(xid) is int and 0 < xid <= 0xffffffff for xid in clips)):
            raise ValueError("Invalid sibling clip windows")
    if len(values) >= 11:
        placement = values[10]
        if (placement is not None or len(values) == 11) and (
                type(placement) is not int or not 0 < placement < 2**53):
            raise ValueError("Invalid layout placement ticket")
    if len(values) == 12 and (type(values[11]) is not int or not 0 < values[11] < 2**53):
        raise ValueError("Invalid pane focus request")
    return values


class GeometryFrames:
    """Keep the latest valid update from each read of a line-delimited pipe."""

    def __init__(self):
        self.buffer = b""
        self.discarding = False

    def feed(self, data):
        *lines, tail = data.split(b"\n")
        latest = None
        for line in lines:
            if not self.discarding and len(self.buffer) + len(line) <= MAX_FRAME_BYTES:
                try:
                    latest = decode(self.buffer + line)
                except (ValueError, RecursionError):
                    pass
            self.buffer = b""
            self.discarding = False
        if len(self.buffer) + len(tail) > MAX_FRAME_BYTES:
            self.buffer = b""
            self.discarding = True
        if not self.discarding:
            self.buffer += tail
        return latest


def bounds(size, shape, scale=1):
    """Map a pane rectangle to the host window's physical pixels."""
    host_width, host_height = size
    width_fraction, height_fraction, inset_fraction, _, visible, x, y = shape[:7]
    left, top = round(host_width * x), round(host_height * y)
    width = round(host_width * (x + width_fraction)) - left
    height = round(host_height * (y + height_fraction)) - top
    if not visible or min(width, height) < 80 * scale:
        return None
    return left, top, width, height, round(host_height * inset_fraction)


def surface_size(layout):
    """Use the clipped pane width and include the hidden native titlebar."""
    if layout is None:
        return None
    _, _, width, height, inset = layout
    return width, height + inset


def overlay_cutouts(size, layout, rectangles):
    """Intersect host popup bounds with the clip in physical pixels."""
    host_width, host_height = size
    pane_left, pane_top, width, height, _ = layout
    cutouts = []
    for left, top, right, bottom in rectangles:
        x = max(0, floor(left * host_width) - pane_left)
        y = max(0, floor(top * host_height) - pane_top)
        end_x = min(width, ceil(right * host_width) - pane_left)
        end_y = min(height, ceil(bottom * host_height) - pane_top)
        if end_x > x and end_y > y:
            cutouts.append((x, y, end_x - x, end_y - y))
    return tuple(cutouts)

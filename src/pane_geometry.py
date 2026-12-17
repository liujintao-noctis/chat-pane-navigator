"""Translate normalized viewport updates into X11 pane coordinates."""

import json
from uuid import UUID

MAX_FRAME_BYTES = 1024


def decode(line):
    values = json.loads(line)
    if (not isinstance(values, list) or len(values) not in (7, 8)
            or not all(type(v) in (int, float) and 0 <= v <= 1 for v in values[:7])
            or values[0] + values[5] > 1.000001 or values[1] + values[6] > 1.000001):
        raise ValueError("Invalid pane geometry")
    if len(values) == 8 and (not isinstance(values[7], str) or str(UUID(values[7])) != values[7]):
        raise ValueError("Invalid pane move token")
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

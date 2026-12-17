"""Translate normalized viewport updates into X11 pane coordinates."""

import json

MAX_FRAME_BYTES = 1024


def decode(line):
    values = json.loads(line)
    if (not isinstance(values, list) or len(values) != 5
            or not all(type(v) in (int, float) and 0 <= v <= 1 for v in values)):
        raise ValueError("Invalid pane geometry")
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
    """Anchor the pane to the physical bottom and right edges."""
    host_width, host_height = size
    width_fraction, height_fraction, inset_fraction, _, visible = shape
    width = round(host_width * width_fraction)
    height = round(host_height * height_fraction)
    if not visible or min(width, height) < 80 * scale:
        return None
    return host_width - width, host_height - height, width, height, round(host_height * inset_fraction)


def surface_size(layout):
    """Use the clipped pane width and include the hidden native titlebar."""
    if layout is None:
        return None
    _, _, width, height, inset = layout
    return width, height + inset

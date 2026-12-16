"""Translate normalized viewport updates into X11 pane coordinates."""

import json


def decode(line):
    values = json.loads(line)
    if (not isinstance(values, list) or len(values) != 5
            or not all(type(v) in (int, float) and 0 <= v <= 1 for v in values)):
        raise ValueError("Invalid pane geometry")
    return values


def bounds(size, shape):
    """Anchor the pane to the bottom and right in either orientation."""
    host_width, host_height = size
    width_fraction, height_fraction, inset_fraction, _, visible = shape
    width = round(host_width * width_fraction)
    height = round(host_height * height_fraction)
    if not visible or min(width, height) < 80:
        return None
    return host_width - width, host_height - height, width, height, round(host_height * inset_fraction)


def surface_size(layout):
    """Use the clipped pane width and include the hidden native titlebar."""
    if layout is None:
        return None
    _, _, width, height, inset = layout
    return width, height + inset

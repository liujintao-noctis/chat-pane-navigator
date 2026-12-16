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


def surface_size(host_width, layout):
    """Preserve the native width during horizontal adjustments."""
    if layout is None:
        return None
    _, top, width, height, inset = layout
    # A stacked pane uses its native width to keep the editor and scrollbar
    # on the same pixel grid. Both orientations include the cropped titlebar.
    return width if top > inset + 1 else host_width, height + inset

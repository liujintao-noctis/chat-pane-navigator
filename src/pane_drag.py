"""Track a pane drag and draw the input-transparent preview on the X11 desktop."""

from ctypes import CDLL, POINTER, c_char_p, c_int, c_uint, c_ulong, c_void_p
import json
from math import ceil, floor, isfinite, pi
import os
import signal
from time import monotonic

import cairo
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("PangoCairo", "1.0")
from gi.repository import Gdk, GLib, Gtk, Pango, PangoCairo

from x11_pane import bind


def rectangle(context, x, y, width, height, radius):
    radius = min(radius, width / 2, height / 2)
    context.new_sub_path()
    context.arc(x + width - radius, y + radius, radius, -pi / 2, 0)
    context.arc(x + width - radius, y + height - radius, radius, 0, pi / 2)
    context.arc(x + radius, y + height - radius, radius, pi / 2, pi)
    context.arc(x + radius, y + radius, radius, pi, 3 * pi / 2)
    context.close_path()


class Preview:
    def __init__(self):
        window = Gtk.Window(type=Gtk.WindowType.POPUP)
        window.set_title("Chat Pane Navigator Drag Preview")
        window.set_accept_focus(False)
        window.set_type_hint(Gdk.WindowTypeHint.DND)
        window.set_app_paintable(True)
        visual = window.get_screen().get_rgba_visual()
        if visual:
            window.set_visual(visual)
        window.connect("draw", self.draw)
        window.realize()
        window.get_window().set_pass_through(True)
        self.window = window
        self.board = None
        self.timer = None
        self.fade = None
        self.started = 0
        self.dark = True
        self.label = None
        self.window.connect("notify::scale-factor", self.scale_changed)

    def scale_changed(self, *_):
        if self.board is not None:
            self.place()

    def set_frame(self, board, dark, animate):
        old = self.board
        if old == board and self.dark == dark:
            return
        changed = not old or (old["rectangles"], old["label"]) != (board["rectangles"], board["label"])
        self.board = board
        self.dark = dark
        self.fade = None
        if changed:
            self.started = monotonic() if animate else 0
            if self.started and not self.timer:
                self.timer = GLib.timeout_add(16, self.tick)
        self.place()
        self.window.show()

    def label_bounds(self, scale):
        area = self.board["labelBox"]
        if not area:
            return None
        screen = self.board["screen"]
        guide = self.board["rectangles"][0]["kind"] == "guide"
        point = self.board["point"]
        x, y = (point["x"] + 14 * scale, point["y"] + 12 * scale) if guide and point else (
            area["x"] + 10 * scale, area["y"] + 10 * scale)
        available = screen["width"] if guide else min(area["width"], screen["width"])
        if available < 76 * scale:
            return None
        layout = self.window.create_pango_layout(self.board["label"])
        layout.set_font_description(Pango.FontDescription("Sans Semi-Bold 10"))
        layout.set_ellipsize(Pango.EllipsizeMode.END)
        layout.set_width(int(min(215, available / scale - 32)) * Pango.SCALE)
        text_width, text_height = layout.get_pixel_size()
        width, height = (text_width + 18) * scale, (text_height + 10) * scale
        x = max(screen["x"], min(x, screen["x"] + screen["width"] - width))
        y = max(screen["y"], min(y, screen["y"] + screen["height"] - height))
        return x, y, width, height, layout

    def place(self):
        scale = max(1, self.window.get_scale_factor())
        self.label = self.label_bounds(scale)
        areas = [(rect["x"], rect["y"], rect["width"], rect["height"]) for rect in self.board["rectangles"]]
        if self.label:
            areas.append(self.label[:4])
        left = floor(min(x for x, _, _, _ in areas) / scale)
        top = floor(min(y for _, y, _, _ in areas) / scale)
        right = ceil(max(x + width for x, _, width, _ in areas) / scale)
        bottom = ceil(max(y + height for _, y, _, height in areas) / scale)
        bounds = left, top, max(1, right - left), max(1, bottom - top)
        if getattr(self, "bounds", None) != bounds:
            self.bounds = bounds
            self.window.move(left, top)
            self.window.resize(*bounds[2:])
        self.window.queue_draw()

    def tick(self):
        self.window.queue_draw()
        if self.fade is None and monotonic() - self.started >= .12:
            self.timer = None
            return GLib.SOURCE_REMOVE
        return GLib.SOURCE_CONTINUE

    def finish(self):
        self.fade = monotonic()
        if not self.timer:
            self.timer = GLib.timeout_add(16, self.tick)
        self.window.queue_draw()

    def destroy(self):
        if self.timer:
            GLib.source_remove(self.timer)
        self.window.destroy()

    def draw(self, _window, context):
        context.set_operator(cairo.OPERATOR_SOURCE)
        context.set_source_rgba(0, 0, 0, 0)
        context.paint()
        context.set_operator(cairo.OPERATOR_OVER)
        if not self.board:
            return False
        if self.fade is not None:
            context.push_group()
        scale = max(1, self.window.get_scale_factor())
        left, top = self.bounds[:2]
        blue = (.54, .72, 1) if self.dark else (.14, .36, .70)
        neutral = (.76, .82, .93) if self.dark else (.23, .29, .37)
        progress = min(1, (monotonic() - self.started) / .12)
        emphasis = 1 - (1 - progress) ** 3
        for rect in self.board["rectangles"]:
            kind = rect["kind"]
            x, y = rect["x"] / scale - left, rect["y"] / scale - top
            width, height = rect["width"] / scale, rect["height"] / scale
            if kind in ("divider", "guide"):
                if kind == "divider":
                    if width < height:
                        x, width = x + (width - 1) / 2, 1
                    else:
                        y, height = y + (height - 1) / 2, 1
                context.set_source_rgba(*(blue if kind == "guide" else neutral), .95 if kind == "guide" else .50)
                context.rectangle(x, y, width, height)
                context.fill()
                continue
            if min(width, height) < 4:
                continue
            selected = kind in ("selected", "floating")
            stroke = 1.5 if selected else 1
            inset = stroke / 2
            rectangle(context, x + inset, y + inset, width - stroke, height - stroke, 8 if selected else 5)
            if selected:
                opacity = .13 if kind == "floating" else .12 + .09 * emphasis
                context.set_source_rgba(*blue, opacity)
                context.fill_preserve()
            context.set_source_rgba(*(blue if selected else neutral), .98 if selected else .55)
            context.set_line_width(stroke)
            context.stroke()
        if self.label:
            x, y, width, height, layout = self.label
            x, y = x / scale - left, y / scale - top
            rectangle(context, x, y, width / scale, height / scale, 7)
            context.set_source_rgba(*((.12, .14, .18) if self.dark else (.98, .98, .99)), .86 + .13 * emphasis)
            context.fill_preserve()
            context.set_source_rgba(*neutral, .35)
            context.set_line_width(1)
            context.stroke()
            context.set_source_rgb(*((.96, .97, .99) if self.dark else (.11, .14, .18)))
            context.move_to(x + 9, y + 5)
            PangoCairo.show_layout(context, layout)
        if self.fade is not None:
            context.pop_group_to_source()
            context.paint_with_alpha(max(0, 1 - (monotonic() - self.fade) / .08))
        return False


class Drag:
    def __init__(self):
        x11 = CDLL("libX11.so.6")
        self.open_display = bind(x11, "XOpenDisplay", c_void_p, c_char_p)
        self.close_display = bind(x11, "XCloseDisplay", c_int, c_void_p)
        self.root_window = bind(x11, "XDefaultRootWindow", c_ulong, c_void_p)
        self.query = bind(x11, "XQueryPointer", c_int, c_void_p, c_ulong,
                          POINTER(c_ulong), POINTER(c_ulong), POINTER(c_int), POINTER(c_int),
                          POINTER(c_int), POINTER(c_int), POINTER(c_uint))
        self.display = self.open_display(None)
        self.root = self.root_window(self.display) if self.display else None
        self.previews = {}
        self.sequence = 0
        self.reduced = False
        self.gesture = None
        self.sampling = self.deadline = self.fading = None
        self.buffer = b""
        self.previous = None

    def sample(self):
        if not self.display:
            return self.stop()
        root, child = c_ulong(), c_ulong()
        x, y, local_x, local_y, modifiers = c_int(), c_int(), c_int(), c_int(), c_uint()
        if not self.query(self.display, self.root, root, child, x, y, local_x, local_y, modifiers):
            return self.stop()
        released = not modifiers.value & (1 << 8)
        point = (x.value, y.value)
        if released or point != self.previous:
            print(self.gesture, *point, int(released), flush=True)
            self.previous = point
        # Send the last sample once and let the parent commit the drop.
        if released:
            self.sampling = None
        return not released

    def receive(self, fd, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            return self.stop()
        try:
            data = os.read(fd, 8192)
        except OSError:
            return self.stop()
        if not data:
            return self.stop()
        *lines, self.buffer = (self.buffer + data).split(b"\n")
        if len(self.buffer) > 8192:
            return self.stop()
        for line in lines:
            try:
                message = json.loads(line)
            except (ValueError, RecursionError):
                continue
            if not isinstance(message, dict):
                continue
            action, gesture = message.get("action"), message.get("id")
            if action == "start":
                self.start(gesture)
            elif self.gesture is not None and self.gesture == gesture:
                if action == "preview":
                    self.render(message.get("frame"))
                elif action == "finish":
                    self.finish()
                elif action == "stop":
                    self.reset()
        return GLib.SOURCE_CONTINUE

    def start(self, gesture):
        self.reset()
        self.gesture = gesture
        self.sequence = 0
        self.previous = None
        self.deadline = GLib.timeout_add_seconds(60, self.expired)
        if self.sample():
            self.sampling = GLib.timeout_add(10, self.sample)

    def expired(self):
        self.deadline = None
        return self.stop()

    def render(self, frame):
        if frame is None:
            self.clear()
            return
        if not isinstance(frame, dict):
            return
        sequence = frame.get("sequence", 0)
        if isinstance(sequence, bool) or not isinstance(sequence, (int, float)) or not isfinite(sequence) or sequence <= self.sequence:
            return
        boards_list = frame.get("boards")
        if not isinstance(boards_list, list):
            return
        try:
            boards = {}
            for board in boards_list:
                if not isinstance(board, dict) or not board.get("rectangles"):
                    return
                boards[board["id"]] = board
            reduced = bool(frame["reduceMotion"]) or not Gtk.Settings.get_default().get_property("gtk-enable-animations")
            dark = bool(frame["dark"])
            animate = bool(frame["animate"]) and not reduced
        except (KeyError, TypeError, ValueError):
            return
        self.sequence = sequence
        self.reduced = reduced
        for identifier in self.previews.keys() - boards.keys():
            self.previews.pop(identifier).destroy()
        for identifier, board in boards.items():
            preview = self.previews.get(identifier)
            if preview is None:
                preview = self.previews[identifier] = Preview()
            try:
                preview.set_frame(board, dark, animate)
            except (KeyError, TypeError, ValueError, IndexError):
                continue

    def finish(self):
        if self.reduced or not self.previews:
            self.reset()
            return
        for preview in self.previews.values():
            preview.finish()
        self.fading = GLib.timeout_add(80, self.finish_fade)

    def finish_fade(self):
        self.fading = None
        self.reset()
        return GLib.SOURCE_REMOVE

    def clear(self):
        for preview in self.previews.values():
            preview.destroy()
        self.previews.clear()

    def reset(self):
        for attr in ("sampling", "deadline", "fading"):
            timer = getattr(self, attr)
            if timer:
                GLib.source_remove(timer)
                setattr(self, attr, None)
        self.gesture = None
        self.clear()

    def stop(self):
        self.reset()
        Gtk.main_quit()
        return GLib.SOURCE_REMOVE


if __name__ == "__main__":
    drag = Drag()
    try:
        GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, drag.receive)
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, drag.stop)
        Gtk.main()
    except BrokenPipeError:
        pass
    finally:
        if drag.display:
            drag.close_display(drag.display)

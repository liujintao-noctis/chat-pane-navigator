"""Track a pane drag and draw the input-transparent preview on the X11 desktop."""

from ctypes import CDLL, POINTER, c_char_p, c_int, c_uint, c_ulong, c_void_p
import json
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
        self.start = self.current = self.target = None
        self.started = 0
        self.timer = None
        self.label = ""
        self.floating = False
        self.guide = False

    def set_target(self, model):
        if model is None:
            self.window.hide()
            self.current = self.target = None
            return
        target = tuple(model[key] for key in ("x", "y", "width", "height"))
        guide = model.get("guide", False)
        if target == self.target and self.label == model["label"] and self.floating == model["floating"] and self.guide == guide:
            return
        self.label = model["label"]
        self.floating = model["floating"]
        self.guide = guide
        self.start = self.current
        self.target = target
        self.started = monotonic()
        if self.start is None or self.floating or self.guide or abs(self.start[0] - target[0]) > 900:
            self.start = target
            self.place(target)
        if not self.timer:
            self.timer = GLib.timeout_add(16, self.animate)
        self.window.show()

    def place(self, bounds):
        self.current = bounds
        scale = max(1, self.window.get_scale_factor())
        x, y, width, height = (round(value / scale) for value in bounds)
        self.window.move(x, y)
        self.window.resize(max(1, width), max(1, height))
        self.window.queue_draw()

    def animate(self):
        if self.target is None:
            self.timer = None
            return GLib.SOURCE_REMOVE
        progress = min(1, (monotonic() - self.started) / .12)
        eased = 1 - (1 - progress) ** 3
        self.place(tuple(a + (b - a) * eased for a, b in zip(self.start, self.target)))
        if progress < 1:
            return GLib.SOURCE_CONTINUE
        self.timer = None
        return GLib.SOURCE_REMOVE

    def draw(self, window, context):
        width, height = window.get_size()
        context.set_operator(cairo.OPERATOR_SOURCE)
        context.set_source_rgba(0, 0, 0, 0)
        context.paint()
        context.set_operator(cairo.OPERATOR_OVER)
        if self.guide:
            context.set_source_rgba(.38, .76, 1, .95)
            context.rectangle(0, 0, width, height)
            context.fill()
            return False
        context.rectangle(1, 1, max(0, width - 2), max(0, height - 2))
        context.set_source_rgba(.22, .53, .93, .19 if self.floating else .29)
        context.fill_preserve()
        context.set_source_rgba(.38, .68, 1, .95)
        context.set_line_width(2)
        context.stroke()
        if width > 48 and height > 34:
            label = PangoCairo.create_layout(context)
            label.set_font_description(Pango.FontDescription("Sans Semi-Bold 10"))
            label.set_text(self.label, -1)
            label.set_ellipsize(Pango.EllipsizeMode.END)
            label.set_width(min(width - 29, 220) * Pango.SCALE)
            w, h = label.get_pixel_size()
            context.rectangle(10, 10, w + 16, h + 10)
            context.set_source_rgba(.10, .17, .27, .96)
            context.fill()
            context.set_source_rgb(.94, .97, 1)
            context.move_to(18, 15)
            PangoCairo.show_layout(context, label)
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
        self.preview = None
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
            print(*point, int(released), flush=True)
            self.previous = point
        # Send the last sample once and let the parent commit the drop.
        return not released

    def receive(self, fd, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            return self.stop()
        data = os.read(fd, 8192)
        if not data:
            return self.stop()
        *lines, self.buffer = (self.buffer + data).split(b"\n")
        if len(self.buffer) > 8192:
            return self.stop()
        if lines:
            model = json.loads(lines[-1])
            if model is not None and self.preview is None:
                self.preview = Preview()
            if self.preview is not None:
                self.preview.set_target(model)
        return GLib.SOURCE_CONTINUE

    def stop(self):
        if self.preview:
            self.preview.window.destroy()
            self.preview = None
        Gtk.main_quit()
        return GLib.SOURCE_REMOVE


if __name__ == "__main__":
    drag = Drag()
    try:
        GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, drag.receive)
        GLib.timeout_add(12, drag.sample)
        GLib.timeout_add_seconds(60, drag.stop)
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, drag.stop)
        Gtk.main()
    except BrokenPipeError:
        pass
    finally:
        if drag.display:
            drag.close_display(drag.display)

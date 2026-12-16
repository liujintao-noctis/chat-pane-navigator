"""Embed one sibling ChatGPT X11 window. Read five normalized values from the parent process."""

import os
import subprocess
import sys
from time import monotonic

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("GdkX11", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("Wnck", "3.0")
from gi.repository import Gdk, GdkX11, GLib, Gtk, Wnck

from pane_geometry import bounds, decode, surface_size


class SplitView:
    def __init__(self, host, peer):
        self.screen = Wnck.Screen.get_default()
        self.display = Gdk.Display.get_default()
        self.host_id, self.peer_id = host, peer
        self.host = self.clip = None
        self.layout = self.selected = self.shape = self.surface = None
        self.buffer = b""
        self.size_timer = None
        self.deadline = monotonic() + 10
        GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                          self.receive)
        GLib.timeout_add(25, self.attach)

    def receive(self, fd, condition):
        data = os.read(fd, 8192)
        if not data or condition & (GLib.IO_HUP | GLib.IO_ERR):
            Gtk.main_quit()
            return False
        lines = (self.buffer + data).split(b"\n")
        self.buffer = lines.pop()
        if lines:
            self.shape = decode(lines[-1])
            self.place()
        return True

    def attach(self):
        # Both XIDs come from the native window objects in this process family.
        # Wait for the desktop to manage the new window before reparenting it.
        self.screen.force_update()
        host = Wnck.Window.get(self.host_id)
        peer = Wnck.Window.get(self.peer_id)
        if host is None or peer is None or self.shape is None:
            if monotonic() < self.deadline:
                return True
            Gtk.main_quit()
            return False
        if (host.get_pid() != os.getppid() or peer.get_pid() != os.getppid()
                or self.host_id == self.peer_id):
            Gtk.main_quit()
            return False
        self.host = host
        self.outer = GdkX11.X11Window.foreign_new_for_display(self.display, self.host_id)
        self.inner = GdkX11.X11Window.foreign_new_for_display(self.display, self.peer_id)
        if not self.inner or not self.outer:
            Gtk.main_quit()
            return False
        attrs = Gdk.WindowAttr()
        attrs.window_type = Gdk.WindowType.CHILD
        attrs.wclass = Gdk.WindowWindowClass.INPUT_OUTPUT
        attrs.x = attrs.y = 0
        attrs.width = attrs.height = 1
        attrs.event_mask = Gdk.EventMask.STRUCTURE_MASK
        self.clip = Gdk.Window.new(self.outer, attrs, Gdk.WindowAttributesType.X | Gdk.WindowAttributesType.Y)
        self.clip.ensure_native()
        active = host.is_active() or peer.is_active()
        self.inner.reparent(self.clip, 0, 0)
        self.inner.show()
        self.place()
        self.display.sync()
        if active:
            self.host.activate(Gdk.CURRENT_TIME)
        # Some WMs issue a delayed Unmap while withdrawing the old top-level.
        # Map just the embedded child again after the WM has processed Reparent.
        GLib.timeout_add(110, self.ensure_mapped)
        self.host.connect("geometry-changed", self.resized)
        return False

    def ensure_mapped(self):
        if not self.inner.is_destroyed() and not self.clip.is_destroyed():
            subprocess.run(["/usr/bin/xdotool", "windowmap", str(self.peer_id)],
                           stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        return False

    def resized(self, *_):
        if not self.size_timer:
            self.size_timer = GLib.timeout_add(16, self.after_resize)

    def after_resize(self):
        self.size_timer = None
        self.place()
        return False

    def place(self):
        if not self.clip or self.shape is None:
            return
        if self.clip.is_destroyed() or self.inner.is_destroyed() or self.outer.is_destroyed():
            Gtk.main_quit()
            return
        scale = max(1, self.outer.get_scale_factor())
        size = tuple(round(x / scale) for x in self.host.get_client_window_geometry()[2:])
        layout = bounds(size, self.shape)
        surface = surface_size(size[0], layout)
        self.display.error_trap_push()
        try:
            if self.layout != layout or self.surface != surface:
                if layout is None:
                    self.clip.hide()
                else:
                    left, top, width, height, inset = layout
                    self.clip.move_resize(left, top, width, height)
                    # Only horizontal changes use a stable surface width.
                    if self.surface != surface or not self.layout or inset != self.layout[4]:
                        self.inner.move_resize(0, -inset, *surface)
                        self.surface = surface
                    if self.layout is None:
                        self.clip.show()
                        self.clip.raise_()
                self.layout = layout
                self.display.flush()
        finally:
            self.display.error_trap_pop_ignored()
        self.focus(bool(layout and self.shape[3]))

    def focus(self, right):
        # Never raise another application, read editor text or forward keystrokes.
        if self.selected == right:
            return
        if not self.host.is_active():
            result = subprocess.run(["/usr/bin/xdotool", "getwindowfocus", "-f"],
                                    capture_output=True, text=True, check=False)
            if result.stdout.strip() not in (str(self.peer_id), str(self.host_id)):
                return
        if self.selected is not None or right:
            wid = self.peer_id if right else self.host_id
            subprocess.run(["/usr/bin/xdotool", "windowfocus", str(wid)],
                           stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        self.selected = right


if __name__ == "__main__":
    GLib.set_application_name("Chat Pane Navigator")
    SplitView(int(sys.argv[1]), int(sys.argv[2]))
    Gtk.main()

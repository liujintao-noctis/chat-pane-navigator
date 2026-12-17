"""Embed one sibling ChatGPT X11 window. Read five normalized values from the parent process."""

import os
import sys

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("GdkX11", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("Wnck", "3.0")
from gi.repository import Gdk, GdkX11, GLib, Gtk, Wnck

from pane_geometry import bounds, decode, surface_size
from x11_pane import PaneConnection


class SplitView:
    def __init__(self, host, peer):
        self.screen = Wnck.Screen.get_default()
        self.display = Gdk.Display.get_default()
        self.host_id, self.peer_id = host, peer
        self.host = self.clip = None
        self.layout = self.selected = self.shape = self.surface = None
        self.buffer = b""
        self.size_timer = None
        self.x11 = None
        self.restack_timer = None
        self.attach_source = None
        self.window_watch = self.screen.connect("window-opened", self.window_opened)
        GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                          self.receive)
        self.screen.force_update()

    def receive(self, fd, condition):
        data = os.read(fd, 8192)
        if not data or condition & (GLib.IO_HUP | GLib.IO_ERR):
            Gtk.main_quit()
            return False
        lines = (self.buffer + data).split(b"\n")
        self.buffer = lines.pop()
        if lines:
            self.shape = decode(lines[-1])
            if self.clip is None:
                self.schedule_attach()
            else:
                self.resized()
        return True

    def window_opened(self, _screen, window):
        if window.get_xid() in (self.host_id, self.peer_id):
            self.schedule_attach()

    def schedule_attach(self):
        if self.shape is not None and self.attach_source is None:
            self.attach_source = GLib.idle_add(self.attach)

    def attach(self):
        # Both XIDs come from the native window objects in this process family.
        # Wait for the desktop to manage the new window before reparenting it.
        self.attach_source = None
        host = Wnck.Window.get(self.host_id)
        peer = Wnck.Window.get(self.peer_id)
        if host is None or peer is None:
            return False
        self.screen.disconnect(self.window_watch)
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
        self.display.sync()
        try:
            self.x11 = PaneConnection(self.host_id, self.clip.get_xid(), self.peer_id)
        except OSError as error:
            print(f"Chat Pane Navigator: {error}", file=sys.stderr)
            Gtk.main_quit()
            return False
        active = host.is_active() or peer.is_active()
        self.inner.reparent(self.clip, 0, 0)
        self.inner.show()
        self.place()
        self.display.sync()
        GLib.io_add_watch(self.x11.fd, GLib.PRIORITY_DEFAULT,
                          GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.stack_changed)
        self.restack()
        if active:
            self.host.activate(Gdk.CURRENT_TIME)
        self.host.connect("geometry-changed", self.resized)
        return False

    def stack_changed(self, _fd, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            Gtk.main_quit()
            return False
        self.read_stack()
        return True

    def read_stack(self):
        visible = self.layout is not None
        changed, clip_unmapped, peer_unmapped = self.x11.read_events(visible)
        # Mapping the peer cannot make it visible while its clip is unmapped.
        # Leave both windows alone when the user has folded the pane.
        if visible and (clip_unmapped or peer_unmapped) and not (
                self.clip.is_destroyed() or self.inner.is_destroyed()):
            self.x11.remap(clip=clip_unmapped, peer=peer_unmapped)
        if changed and not self.restack_timer:
            self.restack_timer = GLib.idle_add(self.restack)

    def restack(self):
        self.restack_timer = None
        if self.layout and not self.clip.is_destroyed():
            self.x11.keep_on_top()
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
        surface = surface_size(layout)
        self.display.error_trap_push()
        try:
            if self.layout != layout or self.surface != surface:
                revealing = layout is not None and self.layout is None
                if layout is None:
                    self.clip.hide()
                else:
                    left, top, width, height, inset = layout
                    self.clip.move_resize(left, top, width, height)
                    if self.surface != surface or not self.layout or inset != self.layout[4]:
                        self.inner.move_resize(0, -inset, *surface)
                        self.surface = surface
                    if revealing:
                        self.clip.show()
                        self.clip.raise_()
                self.layout = layout
                self.display.flush()
                if revealing:
                    self.x11.remap()
                if layout and not self.restack_timer:
                    self.restack_timer = GLib.idle_add(self.restack)
        finally:
            self.display.error_trap_pop_ignored()
        self.focus(bool(layout and self.shape[3]))

    def focus(self, right):
        # Never raise another application, read editor text or forward keystrokes.
        if self.selected == right:
            return
        if not self.host.is_active():
            focused = self.x11.focused_window()
            # The focus reply can leave stack replies and events in XCB's queue.
            self.read_stack()
            if focused not in (self.peer_id, self.host_id):
                return
        if self.selected is not None or right:
            wid = self.peer_id if right else self.host_id
            self.x11.focus(wid)
        self.selected = right


if __name__ == "__main__":
    GLib.set_application_name("Chat Pane Navigator")
    view = SplitView(int(sys.argv[1]), int(sys.argv[2]))
    try:
        Gtk.main()
    finally:
        if view.x11:
            view.x11.close()

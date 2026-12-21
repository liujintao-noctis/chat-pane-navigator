"""Embed one sibling ChatGPT X11 window using normalized geometry from the parent."""

import json
import os
from time import monotonic
import signal
import sys

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("GdkX11", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("Wnck", "3.0")
from gi.repository import Gdk, GdkX11, GLib, Gtk, Wnck

from pane_geometry import GeometryFrames, bounds, overlay_cutouts, surface_size
from x11_pane import PaneConnection, PaneWindows


class SplitView:
    def __init__(self, host, peer, workspace=False):
        self.screen = Wnck.Screen.get_default()
        self.display = Gdk.Display.get_default()
        self.host_id, self.peer_id = host, peer
        self.workspace = workspace
        self.host = self.clip = None
        self.layout = self.selected = self.shape = self.surface = None
        self.overlay = ((), False, ())
        self.placed_ticket = None
        self.focus_request = None
        self.frames = GeometryFrames()
        self.size_timer = None
        self.x11 = self.pane = None
        self.restack_timer = None
        self.attach_source = None
        self.withdrawn = False
        self.reveal_on_close = True
        self.move_token = self.move_point = None
        self.move_scale = None
        self.move_timer = None
        self.window_watch = self.screen.connect("window-opened", self.window_opened)
        GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                          self.receive)
        self.screen.force_update()

    def receive(self, fd, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            Gtk.main_quit()
            return False
        try:
            data = os.read(fd, 8192)
        except InterruptedError:
            return True
        except OSError:
            data = b""
        if not data:
            Gtk.main_quit()
            return False
        shape = self.frames.feed(data)
        if shape is not None:
            geometry_changed = self.shape is None or self.shape[:7] != shape[:7]
            overlay_changed = (self.shape or [])[8:] != shape[8:]
            self.shape = shape
            self.track_move(shape[7] if len(shape) > 7 else None)
            if self.clip is None:
                self.schedule_attach()
            elif self.x11 and overlay_changed:
                self.place()
            elif self.x11 and geometry_changed:
                self.resized()
            if self.x11 and self.workspace:
                self.update_siblings()
        return True

    def update_siblings(self):
        clips = frozenset(self.shape[9] if len(self.shape) >= 10 else ())
        if clips != self.x11.sibling_clips:
            self.x11.sibling_clips = clips
            if self.layout and not self.restack_timer:
                self.restack_timer = GLib.idle_add(self.restack)

    def track_move(self, token):
        if token == self.move_token:
            return
        if self.move_timer:
            GLib.source_remove(self.move_timer)
            self.move_timer = None
        self.move_token = token
        self.move_point = None
        self.move_scale = None
        if token:
            self.move_timer = GLib.timeout_add(8, self.sample_move)

    def sample_move(self):
        if not self.host or not self.outer:
            return GLib.SOURCE_CONTINUE
        if self.move_scale is None:
            width, height = self.host.get_client_window_geometry()[2:]
            scale = max(1, self.outer.get_scale_factor())
            self.move_scale = (scale / max(1, width), scale / max(1, height))
        pointer = self.display.get_default_seat().get_pointer()
        _, x, y, modifiers = self.outer.get_device_position(pointer)
        released = not bool(modifiers & Gdk.ModifierType.BUTTON1_MASK)
        if released or self.move_point != (x, y):
            self.move_point = (x, y)
            point = [x * self.move_scale[0], y * self.move_scale[1]]
            print(json.dumps([self.move_token, *point, released]), flush=True)
        if released:
            self.move_timer = None
            return GLib.SOURCE_REMOVE
        return GLib.SOURCE_CONTINUE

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
        root = self.outer.get_screen().get_root_window().get_xid()
        self.pane = PaneWindows(self.display, self.clip.get_xid(), self.peer_id, root,
                                peer.get_client_window_geometry())
        self.was_active = host.is_active() or peer.is_active()
        # Wait for the window manager to finish unmanaging the peer before
        # embedding it. Otherwise its pending ReparentWindow can take it back.
        self.withdrawn = True
        self.withdraw_deadline = monotonic() + 1
        self.pane.withdraw()
        GLib.timeout_add(16, self.embed)
        return False

    def embed(self):
        if not self.pane.is_at_root():
            if monotonic() < self.withdraw_deadline:
                return GLib.SOURCE_CONTINUE
            Gtk.main_quit()
            return GLib.SOURCE_REMOVE
        try:
            self.x11 = PaneConnection(self.host_id, self.clip.get_xid(), self.peer_id)
        except OSError as error:
            print(f"Chat Pane Navigator: {error}", file=sys.stderr)
            Gtk.main_quit()
            return False
        if not self.pane.attach():
            Gtk.main_quit()
            return False
        self.withdrawn = False
        self.place()
        print('"embedded"', flush=True)
        if self.workspace:
            self.update_siblings()
            print(json.dumps(["clip", self.clip.get_xid()]), flush=True)
        GLib.io_add_watch(self.x11.fd, GLib.PRIORITY_DEFAULT,
                          GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.stack_changed)
        self.restack()
        if self.was_active:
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
            self.resized()
        if changed and not self.restack_timer:
            self.restack_timer = GLib.idle_add(self.restack)

    def restack(self):
        self.restack_timer = None
        if self.layout and not self.clip.is_destroyed():
            self.x11.keep_on_top()
            self.focus_selected()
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
        size = self.host.get_client_window_geometry()[2:]
        layout = bounds(size, self.shape, scale)
        surface = surface_size(layout)
        ticket = self.shape[10] if self.workspace and len(self.shape) >= 11 else None
        acknowledge = bool(layout and ticket and ticket != self.placed_ticket)
        self.display.error_trap_push()
        try:
            moved = self.layout != layout
            revealing = layout is not None and self.layout is None
            if moved:
                if layout is None:
                    self.clip.hide()
                else:
                    left, top, width, height, inset = layout
                    self.pane.resize_clip(left, top, width, height)
                    if self.surface != surface or not self.layout or inset != self.layout[4]:
                        self.pane.resize_peer(inset, *surface)
                        self.surface = surface
                self.layout = layout
            overlay_changed = False
            if layout:
                modal, rectangles = self.shape[8] if len(self.shape) >= 9 else (False, [])
                cutouts = overlay_cutouts(size, layout, rectangles)
                dimensions = layout[2:4]
                overlay = (cutouts, modal, dimensions if cutouts else ())
                overlay_changed = overlay != self.overlay
                if overlay_changed:
                    self.pane.set_overlay(*dimensions, cutouts, modal)
                    self.overlay = overlay
            if revealing:
                self.clip.show()
                self.clip.raise_()
                self.display.sync()
                self.x11.remap()
            elif moved or overlay_changed:
                self.display.flush()
            if acknowledge:
                self.display.sync()
            if layout and moved and not self.restack_timer:
                self.restack_timer = GLib.idle_add(self.restack)
        finally:
            if acknowledge:
                error = self.display.error_trap_pop()
            else:
                self.display.error_trap_pop_ignored()
        if acknowledge and not error:
            self.placed_ticket = ticket
            print(json.dumps(["placed", ticket]), flush=True)
        self.focus_selected()

    def focus_selected(self):
        modal = len(self.shape) >= 9 and self.shape[8][0]
        self.focus(bool(self.layout and self.shape[3] and not modal))

    def focus(self, right):
        # Never raise another application, read editor text or forward keystrokes.
        request = self.shape[11] if self.workspace and len(self.shape) == 12 else None
        if self.workspace and not right:
            self.selected = False
            self.focus_request = request
            return
        if self.selected == right and (request is None or request == self.focus_request):
            return
        if self.selected is not None or right:
            wid = self.peer_id if right else self.host_id
            focused = self.x11.focused_window()
            # The focus reply can leave stack replies and events in XCB's queue.
            self.read_stack()
            # Wnck can still report the old active window after the user switches apps.
            if not self.pane.contains_window(self.host_id, focused):
                if request is not None:
                    self.selected = right
                    self.focus_request = request
                return
            if not self.pane.contains_window(wid, focused):
                changed = self.x11.focus(wid)
                self.read_stack()
                if not changed:
                    return
        self.selected = right
        self.focus_request = request

    def retire(self):
        self.reveal_on_close = False
        return quit_on_signal()

    def close(self):
        try:
            if self.reveal_on_close and self.withdrawn and self.pane:
                self.pane.reveal_peer()
            if self.clip is not None and (self.pane is None or self.pane.detach(reveal=self.reveal_on_close)):
                if not self.clip.is_destroyed():
                    self.clip.destroy()
                self.clip = None
            return self.clip is None
        finally:
            if self.x11:
                self.x11.close()
                self.x11 = None


def quit_on_signal():
    Gtk.main_quit()
    return GLib.SOURCE_REMOVE


if __name__ == "__main__":
    GLib.set_application_name("Chat Pane Navigator")
    view = SplitView(int(sys.argv[1]), int(sys.argv[2]), "--workspace" in sys.argv[3:])
    try:
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, quit_on_signal)
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, view.retire)
        Gtk.main()
    finally:
        if view.close():
            print('"detached"', flush=True)

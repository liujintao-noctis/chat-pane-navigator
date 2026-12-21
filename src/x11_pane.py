"""Keep the embedded ChatGPT window mapped above the host's drawing surfaces."""

from ctypes import (CDLL, POINTER, Structure, c_char_p, c_int, c_short, c_uint, c_uint8, c_uint16,
                    c_uint32, c_ulong, c_void_p, cast, py_object, pythonapi)


class Cookie(Structure):
    _fields_ = [("sequence", c_uint32)]


class WindowNotify(Structure):
    # Common prefix of X11 map, unmap, reparent and configure notifications.
    _fields_ = [("type", c_uint8), ("pad", c_uint8), ("sequence", c_uint16),
                ("event", c_uint32), ("window", c_uint32)]


class Rectangle(Structure):
    _fields_ = [("x", c_short), ("y", c_short), ("width", c_uint16), ("height", c_uint16)]


def bind(library, name, result, *arguments):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = arguments
    return function


xcb = CDLL("libxcb.so.1")
libc = CDLL(None)
free = bind(libc, "free", None, c_void_p)
connect = bind(xcb, "xcb_connect", c_void_p, c_void_p, c_void_p)
has_error = bind(xcb, "xcb_connection_has_error", c_int, c_void_p)
disconnect = bind(xcb, "xcb_disconnect", None, c_void_p)
file_descriptor = bind(xcb, "xcb_get_file_descriptor", c_int, c_void_p)
change_attributes = bind(xcb, "xcb_change_window_attributes_checked", Cookie,
                         c_void_p, c_uint32, c_uint32, POINTER(c_uint32))
request_error = bind(xcb, "xcb_request_check", c_void_p, c_void_p, Cookie)
poll_event = bind(xcb, "xcb_poll_for_event", c_void_p, c_void_p)
poll_queued_event = bind(xcb, "xcb_poll_for_queued_event", c_void_p, c_void_p)
query_tree = bind(xcb, "xcb_query_tree", Cookie, c_void_p, c_uint32)
poll_reply = bind(xcb, "xcb_poll_for_reply", c_int,
                  c_void_p, c_uint32, POINTER(c_void_p), c_void_p)
children_count = bind(xcb, "xcb_query_tree_children_length", c_int, c_void_p)
children = bind(xcb, "xcb_query_tree_children", POINTER(c_uint32), c_void_p)
configure = bind(xcb, "xcb_configure_window", Cookie,
                 c_void_p, c_uint32, c_uint16, POINTER(c_uint32))
map_window = bind(xcb, "xcb_map_window", Cookie, c_void_p, c_uint32)
get_focus = bind(xcb, "xcb_get_input_focus", Cookie, c_void_p)
focus_reply = bind(xcb, "xcb_get_input_focus_reply", c_void_p, c_void_p, Cookie, c_void_p)
set_focus = bind(xcb, "xcb_set_input_focus_checked", Cookie, c_void_p, c_uint8, c_uint32, c_uint32)
flush = bind(xcb, "xcb_flush", c_int, c_void_p)

xlib = CDLL("libX11.so.6")
add_to_save_set = bind(xlib, "XAddToSaveSet", c_int, c_void_p, c_ulong)
remove_from_save_set = bind(xlib, "XRemoveFromSaveSet", c_int, c_void_p, c_ulong)
reparent_window = bind(xlib, "XReparentWindow", c_int, c_void_p, c_ulong, c_ulong, c_int, c_int)
unmap_window = bind(xlib, "XUnmapWindow", c_int, c_void_p, c_ulong)
map_native_window = bind(xlib, "XMapWindow", c_int, c_void_p, c_ulong)
move_resize_window = bind(xlib, "XMoveResizeWindow", c_int, c_void_p, c_ulong,
                          c_int, c_int, c_uint, c_uint)
window_tree = bind(xlib, "XQueryTree", c_int, c_void_p, c_ulong, POINTER(c_ulong),
                   POINTER(c_ulong), POINTER(POINTER(c_ulong)), POINTER(c_uint))
release_tree = bind(xlib, "XFree", c_int, c_void_p)
xext = CDLL("libXext.so.6")
shape_rectangles = bind(xext, "XShapeCombineRectangles", None, c_void_p, c_ulong, c_int,
                        c_int, c_int, POINTER(Rectangle), c_int, c_int, c_int)
shape_mask = bind(xext, "XShapeCombineMask", None, c_void_p, c_ulong, c_int,
                  c_int, c_int, c_ulong, c_int)

EVENT_MASK = 1 << 11
SUBSTRUCTURE_NOTIFY = 1 << 19
UNMAP_NOTIFY = 18
STACK_MODE = 1 << 6
ABOVE = 0
REVERT_TO_PARENT = 2
CURRENT_TIME = 0
SHAPE_BOUNDING, SHAPE_INPUT = 0, 2
SHAPE_SET, SHAPE_SUBTRACT = 0, 3
UNSORTED = 0


def native_display(display):
    # PyGObject exposes GdkDisplay as a capsule. GDK supplies its own Display*.
    pointer = bind(pythonapi, "PyCapsule_GetPointer", c_void_p, py_object, c_char_p)
    gdk = CDLL("libgdk-3.so.0")
    get_xdisplay = bind(gdk, "gdk_x11_display_get_xdisplay", c_void_p, c_void_p)
    return get_xdisplay(pointer(display.__gpointer__, None))


class PaneWindows:
    def __init__(self, display, clip, peer, root, geometry):
        self.display = display
        self.xdisplay = native_display(display)
        self.clip, self.peer, self.root = clip, peer, root
        self.geometry = geometry
        self.saved = False

    def withdraw(self):
        unmap_window(self.xdisplay, self.peer)
        self.display.flush()

    def parent_of(self, window):
        root, parent, count = c_ulong(), c_ulong(), c_uint()
        subtree = POINTER(c_ulong)()
        self.display.error_trap_push()
        found = window_tree(self.xdisplay, window, root, parent, subtree, count)
        error = self.display.error_trap_pop()
        if subtree:
            release_tree(subtree)
        return parent.value if found and not error else 0

    def is_at_root(self):
        return self.parent_of(self.peer) == self.root

    def contains_window(self, ancestor, window):
        while window and window != self.root:
            if window == ancestor:
                return True
            window = self.parent_of(window)
        return False

    def reveal_peer(self):
        self.display.error_trap_push()
        map_native_window(self.xdisplay, self.peer)
        self.display.error_trap_pop_ignored()

    def attach(self):
        # The save-set belongs to the client that created the clip window.
        self.display.error_trap_push()
        add_to_save_set(self.xdisplay, self.peer)
        if self.display.error_trap_pop():
            return False
        self.saved = True
        self.display.error_trap_push()
        reparent_window(self.xdisplay, self.peer, self.clip, 0, 0)
        return self.display.error_trap_pop() == 0

    def detach(self, *, reveal=True):
        if not self.saved:
            return True
        self.display.error_trap_push()
        unmap_window(self.xdisplay, self.peer)
        reparent_window(self.xdisplay, self.peer, self.root, *self.geometry[:2])
        if self.display.error_trap_pop():
            # The caller leaves the clip to X11's save-set processing.
            return False
        self.display.error_trap_push()
        move_resize_window(self.xdisplay, self.peer, *self.geometry)
        if reveal:
            map_native_window(self.xdisplay, self.peer)
        remove_from_save_set(self.xdisplay, self.peer)
        self.display.error_trap_pop_ignored()
        self.display.sync()
        self.saved = False
        return True

    def resize_clip(self, left, top, width, height):
        move_resize_window(self.xdisplay, self.clip, left, top, width, height)

    def resize_peer(self, inset, width, height):
        move_resize_window(self.xdisplay, self.peer, 0, -inset, width, height)

    def set_overlay(self, width, height, cutouts, modal):
        # Subtract only the host popup pixels from the clip. The sibling
        # renderer remains mapped and continues drawing the rest of the pane.
        if cutouts:
            full = Rectangle(0, 0, width, height)
            missing = (Rectangle * len(cutouts))(*(Rectangle(*rect) for rect in cutouts))
            shape_rectangles(self.xdisplay, self.clip, SHAPE_BOUNDING, 0, 0,
                             full, 1, SHAPE_SET, UNSORTED)
            shape_rectangles(self.xdisplay, self.clip, SHAPE_BOUNDING, 0, 0,
                             missing, len(cutouts), SHAPE_SUBTRACT, UNSORTED)
        else:
            shape_mask(self.xdisplay, self.clip, SHAPE_BOUNDING, 0, 0, 0, SHAPE_SET)
        # The effective X11 input region also respects the bounding cutouts.
        # A modal additionally sends clicks outside its panel to the host.
        if modal:
            shape_rectangles(self.xdisplay, self.clip, SHAPE_INPUT, 0, 0, None, 0, SHAPE_SET, UNSORTED)
        else:
            shape_mask(self.xdisplay, self.clip, SHAPE_INPUT, 0, 0, 0, SHAPE_SET)


class PaneConnection:
    def __init__(self, host, clip, peer):
        self.host = host
        self.clip = clip
        self.peer = peer
        self.stack_sequence = None
        self.stack_dirty = False
        self.sibling_clips = frozenset()
        self.connection = connect(None, None)
        if has_error(self.connection):
            self.close()
            raise OSError("Could not connect to the X11 display")
        # Use a separate X connection so the event mask does not change GTK's.
        for window in (host, clip):
            subscription = change_attributes(self.connection, window, EVENT_MASK,
                                             c_uint32(SUBSTRUCTURE_NOTIFY))
            error = request_error(self.connection, subscription)
            if error:
                free(error)
                self.close()
                raise OSError("Could not observe the ChatGPT pane windows")
        self.fd = file_descriptor(self.connection)

    def close(self):
        if self.connection:
            disconnect(self.connection)
            self.connection = None

    def read_events(self, visible):
        changed, clip_unmapped, peer_unmapped = self.read_notifications(poll_event)
        repeat = self.finish_stack_check(visible)
        # Polling for a reply can read more events from the socket. Drain
        # them from XCB's queue before going back to the GLib socket watch.
        queued_changed, queued_clip, queued_peer = self.read_notifications(poll_queued_event)
        return (changed or repeat or queued_changed,
                clip_unmapped or queued_clip, peer_unmapped or queued_peer)

    def read_notifications(self, poll):
        stack_changed = False
        clip_unmapped = False
        peer_unmapped = False
        while event := poll(self.connection):
            notice = cast(event, POINTER(WindowNotify)).contents
            if notice.type & 0x7f:
                stack_changed |= notice.event == self.host
                if notice.type == UNMAP_NOTIFY:
                    clip_unmapped |= notice.event == self.host and notice.window == self.clip
                    peer_unmapped |= notice.event == self.clip and notice.window == self.peer
            free(event)
        return stack_changed, clip_unmapped, peer_unmapped

    def keep_on_top(self):
        if self.stack_sequence is not None:
            self.stack_dirty = True
            return
        # Let the X11 socket watch consume the reply so a busy X server
        # cannot stall the GTK loop while the pane is resizing.
        self.stack_sequence = query_tree(self.connection, self.host).sequence
        flush(self.connection)

    def finish_stack_check(self, visible):
        if self.stack_sequence is None:
            return False
        reply = c_void_p()
        if not poll_reply(self.connection, self.stack_sequence, reply, None):
            return False
        self.stack_sequence = None
        repeat = visible and self.stack_dirty
        self.stack_dirty = False
        if not reply:
            return repeat
        # A replacement Chromium compositor window can be mapped over the
        # clip. The child list is bottom-to-top. Raising an already-top child
        # would create an unnecessary stream of notifications.
        try:
            if visible:
                siblings = children(reply)[:children_count(reply)]
                if self.clip in siblings and any(
                        window not in self.sibling_clips for window in siblings[siblings.index(self.clip) + 1:]):
                    configure(self.connection, self.clip, STACK_MODE, c_uint32(ABOVE))
                    flush(self.connection)
        finally:
            free(reply)
        return repeat

    def remap(self, *, clip=False, peer=True):
        if peer:
            map_window(self.connection, self.peer)
        if clip:
            map_window(self.connection, self.clip)
        flush(self.connection)

    def focused_window(self):
        reply = focus_reply(self.connection, get_focus(self.connection), None)
        if not reply:
            return 0
        try:
            # xcb_get_input_focus_reply_t stores the focus XID at byte 8.
            return cast(reply, POINTER(c_uint32))[2]
        finally:
            free(reply)

    def focus(self, window):
        cookie = set_focus(self.connection, REVERT_TO_PARENT, window, CURRENT_TIME)
        error = request_error(self.connection, cookie)
        if error:
            free(error)
            return False
        return not has_error(self.connection)

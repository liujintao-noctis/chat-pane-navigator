"""Keep the embedded ChatGPT window mapped above the host's drawing surfaces."""

from ctypes import CDLL, POINTER, Structure, c_int, c_uint8, c_uint16, c_uint32, c_void_p, cast


class Cookie(Structure):
    _fields_ = [("sequence", c_uint32)]


class WindowNotify(Structure):
    # Common prefix of X11 map, unmap, reparent and configure notifications.
    _fields_ = [("type", c_uint8), ("pad", c_uint8), ("sequence", c_uint16),
                ("event", c_uint32), ("window", c_uint32)]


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
set_focus = bind(xcb, "xcb_set_input_focus", Cookie, c_void_p, c_uint8, c_uint32, c_uint32)
flush = bind(xcb, "xcb_flush", c_int, c_void_p)

EVENT_MASK = 1 << 11
SUBSTRUCTURE_NOTIFY = 1 << 19
UNMAP_NOTIFY = 18
STACK_MODE = 1 << 6
ABOVE = 0
REVERT_TO_PARENT = 2
CURRENT_TIME = 0


class PaneConnection:
    def __init__(self, host, clip, peer):
        self.host = host
        self.clip = clip
        self.peer = peer
        self.stack_sequence = None
        self.stack_dirty = False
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
                if siblings and siblings[-1] != self.clip and self.clip in siblings:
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
        set_focus(self.connection, REVERT_TO_PARENT, window, CURRENT_TIME)
        flush(self.connection)

from ctypes import addressof, c_uint32
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import x11_pane as x11


class StackEventTests(unittest.TestCase):
    def test_stack_reply_can_enqueue_clip_and_peer_unmaps_after_reading_the_socket(self):
        connection = x11.PaneConnection.__new__(x11.PaneConnection)
        connection.connection = 1
        connection.host, connection.clip, connection.peer = 10, 20, 30
        connection.stack_sequence = 40
        connection.stack_dirty = False
        unmaps = [
            x11.WindowNotify(x11.UNMAP_NOTIFY, 0, 0, connection.host, connection.clip),
            x11.WindowNotify(x11.UNMAP_NOTIFY, 0, 0, connection.clip, connection.peer),
        ]
        late_events = []

        def poll_reply(*_args):
            late_events.extend(map(addressof, unmaps))
            return True

        def poll_queued(_connection):
            return late_events.pop(0) if late_events else None

        with (patch.object(x11, "poll_event", return_value=None),
              patch.object(x11, "poll_reply", side_effect=poll_reply),
              patch.object(x11, "poll_queued_event", side_effect=poll_queued),
              patch.object(x11, "free")):
            self.assertEqual((True, True, True), connection.read_events(visible=True))
        self.assertIsNone(connection.stack_sequence)

    def test_remap_only_maps_the_requested_windows(self):
        connection = x11.PaneConnection.__new__(x11.PaneConnection)
        connection.connection = 1
        connection.clip, connection.peer = 20, 30

        with (patch.object(x11, "map_window") as map_window,
              patch.object(x11, "flush") as flush):
            connection.remap(clip=True, peer=False)
            connection.remap()
            connection.remap(clip=True)

        self.assertEqual([call(1, 20), call(1, 30), call(1, 30), call(1, 20)],
                         map_window.call_args_list)
        self.assertEqual(3, flush.call_count)

    def test_restack_requests_coalesce_until_the_reply_arrives(self):
        connection = x11.PaneConnection.__new__(x11.PaneConnection)
        connection.connection = 1
        connection.host = 10
        connection.stack_sequence = None
        connection.stack_dirty = False

        with (patch.object(x11, "query_tree", return_value=x11.Cookie(40)) as query,
              patch.object(x11, "flush") as flush,
              patch.object(x11, "poll_reply", side_effect=(False, True))):
            connection.keep_on_top()
            connection.keep_on_top()
            self.assertFalse(connection.finish_stack_check(visible=True))
            self.assertTrue(connection.finish_stack_check(visible=True))
        query.assert_called_once_with(1, 10)
        flush.assert_called_once_with(1)
        self.assertFalse(connection.stack_dirty)

    def test_query_tree_raises_a_clip_covered_by_a_new_drawing_surface(self):
        connection = x11.PaneConnection.__new__(x11.PaneConnection)
        connection.connection = 1
        connection.clip = 20
        connection.stack_dirty = False
        connection.sibling_clips = frozenset({31})

        def poll_reply(_connection, _sequence, reply, _error):
            reply.value = 123
            return True

        with (patch.object(x11, "poll_reply", side_effect=poll_reply),
              patch.object(x11, "children_count", return_value=3),
              patch.object(x11, "children") as read_children,
              patch.object(x11, "configure") as configure,
              patch.object(x11, "flush") as flush, patch.object(x11, "free") as free):
            for visible, siblings in [(True, (15, 20, 30)), (True, (15, 30, 20)), (True, (15, 20, 31)),
                                      (True, (15, 25, 30)), (False, (15, 20, 30))]:
                connection.stack_sequence = 40
                read_children.return_value = (c_uint32 * 3)(*siblings)
                self.assertFalse(connection.finish_stack_check(visible))
                self.assertIsNone(connection.stack_sequence)
        self.assertEqual(1, configure.call_count)
        conn, window, mask, mode = configure.call_args.args
        self.assertEqual((1, 20, x11.STACK_MODE, x11.ABOVE), (conn, window, mask, mode.value))
        flush.assert_called_once_with(1)
        self.assertEqual(5, free.call_count)

    def test_focus_only_succeeds_when_the_server_accepts_the_checked_request(self):
        connection = x11.PaneConnection.__new__(x11.PaneConnection)
        connection.connection = 1
        cookie = x11.Cookie(40)
        with (patch.object(x11, "set_focus", return_value=cookie) as set_focus,
              patch.object(x11, "request_error", side_effect=(42, None, None)) as check,
              patch.object(x11, "has_error", side_effect=(0, 1)),
              patch.object(x11, "free") as free):
            self.assertFalse(connection.focus(30))
            self.assertTrue(connection.focus(30))
            self.assertFalse(connection.focus(30))
        set_focus.assert_called_with(1, x11.REVERT_TO_PARENT, 30, x11.CURRENT_TIME)
        check.assert_called_with(1, cookie)
        free.assert_called_once_with(42)


class SaveSetTests(unittest.TestCase):
    def setUp(self):
        display = Mock()
        self.ops = Mock()
        self.ops.attach_mock(display.error_trap_push, "trap_push")
        self.ops.attach_mock(display.error_trap_pop, "trap_pop")
        self.ops.attach_mock(display.error_trap_pop_ignored, "pop_ignored")
        self.ops.attach_mock(display.sync, "sync")
        self.ops.trap_pop.return_value = 0
        for name in ("add_to_save_set", "remove_from_save_set", "unmap_window",
                     "reparent_window", "move_resize_window", "map_native_window"):
            patcher = patch.object(x11, name)
            self.ops.attach_mock(patcher.start(), name)
            self.addCleanup(patcher.stop)
        with patch.object(x11, "native_display", return_value=56) as get_display:
            self.pane = x11.PaneWindows(display, 20, 30, 10, (21, 23, 1201, 901))
        get_display.assert_called_once_with(display)

    def test_save_set_precedes_reparenting_on_the_clip_owners_display(self):
        self.assertTrue(self.pane.attach())
        self.assertTrue(self.pane.detach())
        self.assertEqual(self.ops.mock_calls, [
            call.trap_push(), call.add_to_save_set(56, 30), call.trap_pop(),
            call.trap_push(), call.reparent_window(56, 30, 20, 0, 0), call.trap_pop(),
            call.trap_push(), call.unmap_window(56, 30),
            call.reparent_window(56, 30, 10, 21, 23), call.trap_pop(),
            call.trap_push(), call.move_resize_window(56, 30, 21, 23, 1201, 901),
            call.map_native_window(56, 30), call.remove_from_save_set(56, 30),
            call.pop_ignored(), call.sync(),
        ])
        self.assertTrue(self.pane.detach())
        self.ops.remove_from_save_set.assert_called_once()

    def test_save_set_failure_prevents_reparenting(self):
        self.ops.trap_pop.return_value = 8
        self.assertFalse(self.pane.attach())
        self.assertTrue(self.pane.detach())
        self.ops.reparent_window.assert_not_called()

    def test_failed_native_detach_keeps_the_save_set(self):
        self.assertTrue(self.pane.attach())
        self.ops.trap_pop.return_value = 3
        self.assertFalse(self.pane.detach())
        self.ops.remove_from_save_set.assert_not_called()

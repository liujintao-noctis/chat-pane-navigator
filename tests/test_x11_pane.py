from ctypes import addressof
from pathlib import Path
import sys
import unittest
from unittest.mock import call, patch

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

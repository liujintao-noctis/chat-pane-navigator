import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SOURCE))


def load_pane_drag():
    spec = importlib.util.spec_from_file_location("pane_drag_fixture", SOURCE / "pane_drag.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PaneDragTests(unittest.TestCase):
    def setUp(self):
        gtk = Mock()
        gtk.Settings.get_default.return_value.get_property.return_value = True
        glib = SimpleNamespace(
            IO_IN=1, IO_HUP=2, IO_ERR=4,
            SOURCE_CONTINUE=True, SOURCE_REMOVE=False,
            timeout_add=Mock(return_value=1),
            timeout_add_seconds=Mock(return_value=2),
            source_remove=Mock(),
        )
        gi = SimpleNamespace(require_version=lambda *_: None)
        repository = SimpleNamespace(
            Gdk=Mock(), GLib=glib, Gtk=gtk, Pango=Mock(), PangoCairo=Mock(),
        )
        with patch.dict(sys.modules, {"gi": gi, "gi.repository": repository, "cairo": Mock()}):
            self.pane_drag = load_pane_drag()
        self.drag = self.pane_drag.Drag.__new__(self.pane_drag.Drag)
        self.drag.display = 1
        self.drag.root = 1
        self.drag.previews = {}
        self.drag.sequence = 0
        self.drag.reduced = False
        self.drag.gesture = 1
        self.drag.sampling = self.drag.deadline = self.drag.fading = None
        self.drag.buffer = b""
        self.drag.previous = None

    def test_malformed_preview_payloads_do_not_break_stdin_watch(self):
        preview = Mock()
        valid_frame = (
            b'{"action":"preview","id":1,"frame":{"sequence":1,"reduceMotion":false,"dark":true,"animate":false,'
            b'"boards":[{"id":1,"rectangles":[{"kind":"selected","x":0,"y":0,"width":100,"height":80}],'
            b'"label":"","labelBox":null,"screen":{"x":0,"y":0,"width":1000,"height":800},"point":null}]}}\n'
        )
        bad_frames = (
            b'{"action":"preview","id":1,"frame":{"sequence":"bad"}}\n'
            b'{"action":"preview","id":1,"frame":{"sequence":true,"boards":[]}}\n'
            b'{"action":"preview","id":1,"frame":{"sequence":1,"boards":[{"id":1,"rectangles":[]}]}}\n'
            b'{"action":"preview","id":1,"frame":{"sequence":1,"boards":"nope"}}\n'
            b'{"action":"preview","id":1,"frame":{"sequence":1,"boards":[{"id":1,"rectangles":[{"x":0}]}]}}\n'
        )
        with patch.object(self.pane_drag, "Preview", return_value=preview), \
                patch.object(self.pane_drag.os, "read", side_effect=(bad_frames, valid_frame, b"")):
            self.assertTrue(self.drag.receive(0, self.pane_drag.GLib.IO_IN))
            self.assertEqual(0, self.drag.sequence)
            preview.set_frame.assert_not_called()

            self.assertTrue(self.drag.receive(0, self.pane_drag.GLib.IO_IN))
            self.assertEqual(1, self.drag.sequence)
            preview.set_frame.assert_called_once()

            self.assertFalse(self.drag.receive(0, self.pane_drag.GLib.IO_IN))
        self.pane_drag.Gtk.main_quit.assert_called_once()

    def test_read_oserror_stops_worker_cleanly(self):
        with patch.object(self.pane_drag.os, "read", side_effect=OSError("broken pipe")):
            self.assertFalse(self.drag.receive(0, self.pane_drag.GLib.IO_IN))
        self.pane_drag.Gtk.main_quit.assert_called_once()


if __name__ == "__main__":
    unittest.main()

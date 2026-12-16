from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from pane_geometry import bounds, decode, surface_size


class PaneGeometryTests(unittest.TestCase):
    def test_side_by_side_matches_visible_clip_without_shrinking_native_width(self):
        shape = [1074 / 2560, 1408 / 1463, 55 / 1463, 0, 1]
        pane = bounds((2560, 1463), shape)
        self.assertEqual((1486, 55, 1074, 1408, 55), pane)
        self.assertEqual((2560, 1463), surface_size(2560, pane))

    def test_stacked_uses_exact_native_dimensions_with_sidebar(self):
        shape = [2160 / 2560, 698 / 1463, 55 / 1463, 1, 1]
        pane = bounds((2560, 1463), shape)
        self.assertEqual((400, 765, 2160, 698, 55), pane)
        self.assertEqual((2160, 753), surface_size(2560, pane))

    def test_folded_or_too_small_clip_is_hidden(self):
        for shape in ([0.5, 0.4, 0.1, 0, 0], [0.01, 0.5, 0.1, 0, 1]):
            self.assertIsNone(bounds((2560, 1463), shape))
        self.assertIsNone(surface_size(2560, None))

    def test_decode_validates_message_shape(self):
        self.assertEqual([0.5, 0.4, 0.1, 0, 1], decode(b"[0.5,0.4,0.1,0,1]"))
        for message in (b"null", b"[]", b"[0.5, 0.4, 0.1, 1, true]",
                        b"[NaN,0.4,0.1,1,1]", b"[2,0.4,0.1,1,1]"):
            with self.subTest(message=message), self.assertRaises(ValueError):
                decode(message)

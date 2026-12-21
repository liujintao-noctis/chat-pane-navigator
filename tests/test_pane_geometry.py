from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from pane_geometry import GeometryFrames, MAX_FRAME_BYTES, bounds, decode, overlay_cutouts, surface_size


class PaneGeometryTests(unittest.TestCase):
    def test_side_by_side_allocation_matches_visible_clip(self):
        shape = [1074 / 2560, 1408 / 1463, 55 / 1463, 0, 1, 1486 / 2560, 55 / 1463]
        pane = bounds((2560, 1463), shape)
        self.assertEqual((1486, 55, 1074, 1408, 55), pane)
        self.assertEqual((1074, 1463), surface_size(pane))

    def test_stacked_uses_exact_native_dimensions_with_sidebar(self):
        shape = [2160 / 2560, 698 / 1463, 55 / 1463, 1, 1, 400 / 2560, 765 / 1463]
        pane = bounds((2560, 1463), shape)
        self.assertEqual((400, 765, 2160, 698, 55), pane)
        self.assertEqual((2160, 753), surface_size(pane))

    def test_folded_or_too_small_clip_is_hidden(self):
        for shape in ([0.5, 0.4, 0.1, 0, 0, .5, .6], [0.01, 0.5, 0.1, 0, 1, .99, .5]):
            self.assertIsNone(bounds((2560, 1463), shape))
        self.assertIsNone(surface_size(None))

    def test_odd_native_edges_at_integer_scale(self):
        for scale, size in ((2, (1601, 1203)), (3, (2401, 1829)), (4, (3203, 2409))):
            for shape in ([.49, .91, .09, 0, 1, .51, .09], [.83, .49, .09, 1, 1, .17, .51]):
                with self.subTest(scale=scale, size=size, shape=shape):
                    left, top, width, height, inset = bounds(size, shape, scale)
                    self.assertEqual((left + width, top + height), size)
                    self.assertEqual(inset, round(size[1] * .09))
            self.assertIsNone(bounds(size, [.07, .5, 0, 0, 1, .93, .5], scale))

    def test_decode_validates_message_shape(self):
        self.assertEqual([0.5, 0.4, 0.1, 0, 1, 0.5, 0.6], decode(b"[0.5,0.4,0.1,0,1,0.5,0.6]"))
        for message in (b"null", b"[]", b"[0.5, 0.4, 0.1, 1, true, 0, 0]",
                        b"[NaN,0.4,0.1,1,1,0,0]", b"[2,0.4,0.1,1,1,0,0]"):
            with self.subTest(message=message), self.assertRaises(ValueError):
                decode(message)

    def test_overlay_intersects_either_axis_without_changing_the_pane_layout(self):
        shape = decode(b'[0.5,1,0,0,1,0.5,0,null,[true,[[0.4,0.2,0.7,0.6]]]]')
        size = (1000, 800)
        self.assertEqual(((0, 160, 200, 320),), overlay_cutouts(size, bounds(size, shape), shape[8][1]))
        bottom = [.9, .5, 0, 0, 1, .1, .5]
        self.assertEqual(((300, 0, 300, 80),), overlay_cutouts(size, bounds(size, bottom), shape[8][1]))
        for invalid in (b'[true,[[0.7,0.2,0.4,0.6]]]', b'[1,[]]', b'[false,[[0,0,2,1]]]'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                decode(b'[0.5,1,0,0,1,0.5,0,null,' + invalid + b']')

    def test_latest_valid_frame_survives_bad_json_and_invalid_utf8(self):
        frames = GeometryFrames()
        self.assertIsNone(frames.feed(b'[0.5,'))
        self.assertEqual([.7, .8, 0, 1, 1, 0, 0], frames.feed(
            b'0.4,0,0,1,0,0]\n{broken\n\xff\n[0.7,0.8,0,1,1,0,0]\n[false]\n'))

    def test_placement_ticket_does_not_change_geometry_and_rejects_invalid_tickets(self):
        shape = b'[0.5,1,0,0,1,0.5,0,null,[false,[]],[100]'
        ordinary = decode(shape + b']')
        ticketed = decode(shape + b',42]')
        self.assertEqual(42, ticketed[10])
        self.assertEqual(ordinary, ticketed[:10])
        self.assertEqual(bounds((1000, 800), ordinary), bounds((1000, 800), ticketed))
        for invalid in (b'null', b'true', b'-1', b'9007199254740992'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                decode(shape + b',' + invalid + b']')

    def test_workspace_focus_request_can_be_sent_with_or_without_placement(self):
        shape = b'[0.5,1,0,1,1,0.5,0,null,[false,[]],[100]'
        self.assertEqual([None, 5], decode(shape + b',null,5]')[10:])
        self.assertEqual([42, 5], decode(shape + b',42,5]')[10:])
        for invalid in (b'null', b'true', b'0', b'9007199254740992'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                decode(shape + b',null,' + invalid + b']')

    def test_oversized_frame_discards_its_tail_and_recovers_at_newline(self):
        frames = GeometryFrames()
        self.assertIsNone(frames.feed(b' ' * MAX_FRAME_BYTES))
        self.assertIsNone(frames.feed(b' ' * MAX_FRAME_BYTES))
        self.assertEqual(b'', frames.buffer)
        self.assertIsNone(frames.feed(b'[1,1,0,0,1,0,0]\n'))
        self.assertEqual([.5, .8, 0, 0, 1, 0, 0], frames.feed(
            b' ' * (MAX_FRAME_BYTES + 1) + b'\n[0.5,0.8,0,0,1,0,0]\n'))

    def test_leading_panes_leave_room_for_sidebar_and_native_titlebar(self):
        self.assertEqual((240, 48, 365, 752, 48), bounds((1000, 800), [.365, .94, .06, 0, 1, .24, .06]))
        self.assertEqual((240, 48, 760, 370, 48), bounds((1000, 800), [.76, .4625, .06, 0, 1, .24, .06]))
        with self.assertRaises(ValueError):
            decode(b"[0.5,0.5,0,0,1,0.6,0]")

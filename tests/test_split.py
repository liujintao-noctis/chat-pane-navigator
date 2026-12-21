import importlib.util
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

SOURCE = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SOURCE))


def load_split():
    spec = importlib.util.spec_from_file_location("split_fixture", SOURCE / "split.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class SplitViewTests(unittest.TestCase):
    def setUp(self):
        gtk = Mock()
        glib = SimpleNamespace(IO_IN=1, IO_HUP=2, IO_ERR=4, SOURCE_REMOVE=False,
                               idle_add=Mock(return_value=1))
        gi = SimpleNamespace(require_version=lambda *_: None)
        repository = SimpleNamespace(Gdk=Mock(), GdkX11=Mock(), GLib=glib, Gtk=gtk, Wnck=Mock())
        with patch.dict(sys.modules, {"gi": gi, "gi.repository": repository}):
            self.split = load_split()
        self.view = self.split.SplitView.__new__(self.split.SplitView)
        self.view.withdrawn = False
        self.view.workspace = False
        self.view.x11 = None
        self.view.focus_request = None
        self.view.reveal_on_close = True
        self.view.overlay = ((), False, ())

    def test_invalid_geometry_does_not_remove_the_stdin_watch_before_eof(self):
        self.view.frames = self.split.GeometryFrames()
        self.view.clip = None
        self.view.shape = None
        self.view.move_token = None
        self.view.schedule_attach = Mock()
        with patch.object(self.split.os, "read", side_effect=(b"\xff\nbad\n", b"[0.5,1,0,0,1,0.5,0]\n", b"")):
            self.assertTrue(self.view.receive(0, self.split.GLib.IO_IN))
            self.assertIsNone(self.view.shape)
            self.assertTrue(self.view.receive(0, self.split.GLib.IO_IN))
            self.assertEqual([.5, 1, 0, 0, 1, .5, 0], self.view.shape)
            self.assertFalse(self.view.receive(0, self.split.GLib.IO_IN))
        self.view.schedule_attach.assert_called_once()
        self.split.Gtk.main_quit.assert_called_once()

    def test_signal_requests_a_normal_gtk_shutdown(self):
        self.assertFalse(self.split.quit_on_signal())
        self.split.Gtk.main_quit.assert_called_once()

    def test_clip_is_destroyed_only_after_a_successful_detach(self):
        ops = Mock()
        self.view.clip, self.view.pane, self.view.x11 = ops.clip, ops.pane, ops.x11
        ops.clip.is_destroyed.return_value = False
        ops.pane.detach.side_effect = (False, True)
        self.view.close()
        self.assertEqual([call.pane.detach(reveal=True), call.x11.close()], ops.mock_calls)
        self.view.close()
        self.assertEqual([call.pane.detach(reveal=True), call.x11.close(), call.pane.detach(reveal=True),
                          call.clip.is_destroyed(), call.clip.destroy()], ops.mock_calls)

    def test_account_switch_detaches_a_hidden_peer_without_revealing_it(self):
        ops = Mock()
        self.view.clip, self.view.pane, self.view.x11 = ops.clip, ops.pane, ops.x11
        self.view.withdrawn = True
        self.view.retire()
        self.view.close()
        self.split.Gtk.main_quit.assert_called_once()
        ops.pane.reveal_peer.assert_not_called()
        ops.pane.detach.assert_called_once_with(reveal=False)

    def test_reveal_uses_physical_pixels_syncs_mapping_and_retries_focus(self):
        ops = Mock()
        self.view.host, self.view.outer, self.view.inner = ops.host, ops.outer, ops.inner
        self.view.clip, self.view.pane, self.view.display = ops.clip, ops.pane, ops.display
        self.view.x11 = ops.x11
        self.view.shape = [.5, .5, .1, 1, 1, .5, .5]
        self.view.selected = self.view.layout = self.view.surface = self.view.restack_timer = None
        self.view.host_id, self.view.peer_id = 20, 30
        self.view.read_stack = Mock()
        for window in (ops.clip, ops.inner, ops.outer):
            window.is_destroyed.return_value = False
        ops.host.is_active.return_value = True
        ops.host.get_client_window_geometry.return_value = (10, 20, 1601, 1203)
        ops.outer.get_scale_factor.return_value = 2
        ops.x11.focused_window.return_value = 20
        ops.pane.contains_window.side_effect = lambda ancestor, window: ancestor == window
        ops.x11.focus.side_effect = (False, True)

        self.view.place()
        self.assertIsNone(self.view.selected)
        left, top, width, height, inset = self.view.layout
        self.assertEqual((left + width, top + height), (1601, 1203))
        ops.pane.resize_clip.assert_called_once_with(left, top, width, height)
        ops.pane.resize_peer.assert_called_once_with(inset, width, height + inset)
        mapping = [ops.mock_calls.index(action) for action in (
            call.clip.show(), call.display.sync(), call.x11.remap(), call.x11.focus(30))]
        self.assertEqual(sorted(mapping), mapping)
        self.view.place()
        self.assertIs(self.view.selected, True)
        self.view.place()
        self.assertEqual(2, ops.x11.focus.call_count)

    def test_reselecting_embedded_pane_repairs_native_focus_without_resetting_a_focused_ime(self):
        ops = Mock()
        view = self.view
        view.workspace = True
        view.host, view.pane, view.x11 = ops.host, ops.pane, ops.x11
        view.host_id, view.peer_id = 20, 30
        view.selected = True
        view.shape = [.5, 1, .1, 1, 1, .5, 0, None, [False, []], [], None, 1]
        view.read_stack = Mock()
        ops.host.is_active.return_value = False
        ops.pane.contains_window.side_effect = lambda ancestor, window: (
            ancestor == window or (ancestor == 20 and window in (30, 31)) or (ancestor == 30 and window == 31))

        ops.x11.focused_window.return_value = 20
        view.focus(True)
        ops.x11.focus.assert_called_once_with(30)
        ops.x11.focus.reset_mock()

        view.shape[11] = 2
        ops.x11.focused_window.return_value = 31
        view.focus(True)
        ops.x11.focus.assert_not_called()
        self.assertEqual(2, view.focus_request)

        view.shape[11] = 3
        # The window manager has not published the new active window yet.
        ops.host.is_active.return_value = True
        ops.x11.focused_window.return_value = 40
        view.focus(True)
        ops.x11.focus.assert_not_called()
        self.assertEqual(3, view.focus_request)

        ops.x11.focused_window.return_value = 20
        view.focus(True)
        ops.x11.focus.assert_not_called()


class IsolatedX11Tests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("Xvfb"), "Xvfb is unavailable")
    def test_peer_survives_clean_and_abrupt_helper_exit(self):
        if subprocess.run([sys.executable, "-B", "-c", "import gi; "
                           "gi.require_version('GdkX11', '3.0'); gi.require_version('Wnck', '3.0')"],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
            self.skipTest("Gtk X11 introspection dependencies are unavailable")
        with tempfile.TemporaryDirectory(prefix="cpn-x11-") as directory:
            env = {**os.environ, "GDK_BACKEND": "x11", "GDK_SCALE": "2", "NO_AT_BRIDGE": "1",
                   "XDG_CACHE_HOME": directory, "XDG_DATA_HOME": directory, "XDG_CONFIG_HOME": directory,
                   "XAUTHORITY": str(Path(directory) / "Xauthority"), "GSETTINGS_BACKEND": "memory",
                   "DBUS_SESSION_BUS_ADDRESS": "disabled:"}
            server = subprocess.Popen(["Xvfb", "-displayfd", "1", "-nolisten", "tcp", "-screen", "0",
                                       "1280x1024x24"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                      env=env)
            try:
                if not select.select([server.stdout], [], [], 5)[0]:
                    self.skipTest("Xvfb could not start an isolated display")
                display = server.stdout.readline().decode().strip()
                if not display.isdecimal():
                    self.skipTest("Xvfb could not allocate an isolated display")
                env["DISPLAY"] = ":" + display
                subprocess.run([sys.executable, "-B", __file__, "xvfb-parent"],
                               env=env, timeout=15, check=True)
            finally:
                server.terminate()
                try:
                    server.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
                server.stdout.close()


def xvfb_case(role, *args):
    from ctypes import POINTER, c_int, c_uint, c_ulong, c_void_p
    import time
    import x11_pane as x11

    split = load_split()
    gdk = split.Gdk
    display = gdk.Display.get_default()
    root = display.get_default_screen().get_root_window()
    native = x11.native_display(display)
    tree = x11.bind(x11.xlib, "XQueryTree", c_int, c_void_p, c_ulong, POINTER(c_ulong),
                    POINTER(c_ulong), POINTER(POINTER(c_ulong)), POINTER(c_uint))

    def parent_of(peer):
        root_id, parent, children, count = c_ulong(), c_ulong(), POINTER(c_ulong)(), c_uint()
        display.error_trap_push()
        ok = tree(native, peer, root_id, parent, children, count)
        error = display.error_trap_pop()
        if children:
            x11.free(children)
        return parent.value if ok and not error else 0

    def window(parent, kind, size):
        attrs = gdk.WindowAttr()
        attrs.window_type, attrs.wclass = kind, gdk.WindowWindowClass.INPUT_OUTPUT
        attrs.width, attrs.height = size
        result = gdk.Window.new(parent, attrs, 0)
        result.ensure_native()
        return result

    if role == "xvfb-worker":
        host_id, peer_id = map(int, args[:2])
        outer = split.GdkX11.X11Window.foreign_new_for_display(display, host_id)
        clip = window(outer, gdk.WindowType.CHILD, (1, 1))
        display.sync()
        pane = x11.PaneWindows(display, clip.get_xid(), peer_id, root.get_xid(), (0, 0, 800, 600))
        assert pane.attach()
        assert parent_of(peer_id) == clip.get_xid()
        assert pane.contains_window(host_id, peer_id)
        assert pane.contains_window(clip.get_xid(), peer_id)
        assert not pane.contains_window(peer_id, host_id)
        if args[2] == "crash":
            os._exit(0)
        view = split.SplitView.__new__(split.SplitView)
        view.withdrawn = False
        view.reveal_on_close = True
        view.clip, view.pane, view.x11 = clip, pane, None
        view.close()
        assert parent_of(peer_id) == root.get_xid()
    else:
        host = window(root, gdk.WindowType.TOPLEVEL, (450, 350))
        peer = window(root, gdk.WindowType.TOPLEVEL, (400, 300))
        host.show()
        peer.show()
        display.sync()
        for mode in ("clean", "crash"):
            subprocess.run([sys.executable, "-B", __file__, "xvfb-worker", str(host.get_xid()),
                            str(peer.get_xid()), mode], timeout=5, check=True)
            # The X11 save-set reparents to the closest surviving ancestor.
            expected_parent = root.get_xid() if mode == "clean" else host.get_xid()
            deadline = time.monotonic() + 1
            while parent_of(peer.get_xid()) != expected_parent and time.monotonic() < deadline:
                time.sleep(.01)
            assert parent_of(peer.get_xid()) == expected_parent, mode
        # A warm pointer helper must accept a new gesture after the old
        # gesture has been discarded, even when a button is already released.
        helper = Path(__file__).resolve().parents[1] / "src" / "pane_drag.py"
        with subprocess.Popen([sys.executable, "-B", str(helper)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as watcher:
            for gesture in (1, 2):
                watcher.stdin.write('{"action":"start","id":%d}\n' % gesture)
                watcher.stdin.flush()
                assert select.select([watcher.stdout], [], [], 3)[0]
                identifier, _, _, released = map(int, watcher.stdout.readline().split())
                assert (identifier, released) == (gesture, 1)
                watcher.stdin.write('{"action":"stop","id":%d}\n' % gesture)
                watcher.stdin.flush()
            watcher.stdin.close()
            assert watcher.wait(timeout=3) == 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1].startswith("xvfb-"):
        xvfb_case(*sys.argv[1:])
    else:
        unittest.main()

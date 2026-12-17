from pathlib import Path
import os
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from scripts.install import (BACKUP_NAME, DESKTOP_NAME, InstallError, LEGACY_FILES, PROFILE_NAME,
                             SOURCE, desktop_argument, install, rollback, write_entry)


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name) / "data with spaces"
        self.profile = self.data / PROFILE_NAME
        self.layout = self.profile / "chat-layout"
        self.backup = self.profile / BACKUP_NAME
        self.desktop = self.data / "applications" / DESKTOP_NAME

    def legacy(self):
        self.layout.mkdir(parents=True)
        for name in LEGACY_FILES:
            (self.layout / name).write_text("previous " + name, encoding="utf-8")
        entry = (
            "[Desktop Entry]\nType=Application\nName=Original launcher\nComment=Old\n"
            "Exec=/usr/bin/env HTTP_PROXY=http://127.0.0.1:7890 "
            + desktop_argument(self.layout / "launch") + "\n"
        )
        write_entry(self.desktop, entry)
        return entry

    def test_fresh_install_and_rollback_leave_profile_data_intact(self):
        marker = self.profile / "desktop" / "test-state"
        marker.parent.mkdir(parents=True)
        marker.write_text("fixture")
        link, backup = install(self.data)
        self.assertIsNone(backup)
        self.assertEqual(SOURCE, link.resolve())
        entry = self.desktop.read_text()
        self.assertIn(f"CODEX_HOME={self.profile / 'codex'}", entry)
        self.assertIn(f"--user-data-dir={self.profile / 'desktop'}", entry)
        self.assertEqual((link, None), install(self.data))
        rollback(self.data)
        self.assertFalse(link.is_symlink())
        self.assertFalse(self.desktop.exists())
        self.assertEqual("fixture", marker.read_text())

    def test_adopt_and_restore_the_exact_previous_launcher(self):
        original = self.legacy()
        link, saved = install(self.data)
        self.assertEqual(SOURCE, link.resolve())
        self.assertEqual(self.backup, saved)
        self.assertIn("HTTP_PROXY=http://127.0.0.1:7890", self.desktop.read_text())
        self.assertIn("Name=Original launcher\n", self.desktop.read_text())
        self.assertEqual(original, (saved / DESKTOP_NAME).read_text())
        self.assertEqual((link, saved), install(self.data))
        rollback(self.data)
        self.assertFalse(link.is_symlink())
        self.assertEqual(original, self.desktop.read_text())
        self.assertEqual("previous launch", (link / "launch").read_text())
        self.assertFalse(self.backup.exists())

    def test_does_not_overwrite_an_unrelated_layout_or_entry(self):
        self.layout.mkdir(parents=True)
        with self.assertRaises(InstallError):
            install(self.data)
        self.assertTrue(self.layout.is_dir())
        self.assertFalse(self.desktop.exists())
        self.layout.rmdir()
        write_entry(self.desktop, "[Desktop Entry]\nExec=/usr/bin/chatgpt\n")
        with self.assertRaises(InstallError):
            install(self.data)
        self.assertFalse(self.layout.is_symlink())

    def test_desktop_write_failure_restores_previous_source(self):
        original = self.legacy()
        real_write = write_entry

        def fail_publish(destination, text):
            if destination == self.desktop:
                raise OSError("test write failure")
            real_write(destination, text)

        with patch("scripts.install.write_entry", side_effect=fail_publish), self.assertRaises(OSError):
            install(self.data)
        self.assertFalse(self.layout.is_symlink())
        self.assertEqual("previous launch", (self.layout / "launch").read_text())
        self.assertEqual(original, self.desktop.read_text())
        self.assertFalse(self.backup.exists())

    def test_launcher_as_an_argument_or_prefix_does_not_make_entry_ours(self):
        launcher = self.layout / "launch"
        for command in (f"/usr/bin/echo {desktop_argument(launcher)}",
                        f"/usr/bin/env {desktop_argument(str(launcher) + '-other')}"):
            entry = f"[Desktop Entry]\nExec={command}\n"
            with self.subTest(command=command):
                write_entry(self.desktop, entry)
                with self.assertRaises(InstallError):
                    install(self.data)
                self.assertEqual(entry, self.desktop.read_text())
                self.assertFalse(self.layout.is_symlink())

    def test_rollback_preserves_a_replacement_launcher(self):
        self.legacy()
        install(self.data)
        unrelated = "[Desktop Entry]\nExec=/usr/bin/chatgpt\n"
        write_entry(self.desktop, unrelated)
        with self.assertRaises(InstallError):
            rollback(self.data)
        self.assertEqual(unrelated, self.desktop.read_text())
        self.assertEqual(SOURCE, self.layout.resolve())
        self.assertTrue((self.backup / "chat-layout").is_dir())

    def test_launcher_with_escaped_characters_can_be_reinstalled_and_removed(self):
        location = self.data / 'space " dollar $ backtick ` slash \\ percent %'
        link, _ = install(location)
        self.assertEqual((link, None), install(location))
        (location / "applications" / DESKTOP_NAME).unlink()
        self.assertEqual(link, rollback(location))
        self.assertFalse(link.is_symlink())

    def test_launch_refuses_to_share_a_mismatched_profile(self):
        env = {"PATH": os.defpath, "XDG_DATA_HOME": str(self.data),
               "CODEX_ELECTRON_USER_DATA_PATH": str(self.profile / "desktop"),
               "CODEX_HOME": str(self.data / "other-config")}
        result = subprocess.run([str(SOURCE / "launch")], env=env, capture_output=True)
        self.assertEqual(2, result.returncode)
        self.assertIn(b"Chat Pane Navigator", result.stderr)

    def test_desktop_argument_rejects_multiline_values(self):
        with self.assertRaises(InstallError):
            desktop_argument("data\npath")

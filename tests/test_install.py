from pathlib import Path
import json
import os
import re
import select
import shlex
import signal
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from scripts.install import (BACKUP_NAME, DESKTOP_NAME, InstallError, LEGACY_FILES, PENDING_NAME,
                             PROFILE_NAME, SOURCE, create_desktop, desktop_argument, install,
                             rollback, write_entry)


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root / "data with spaces"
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
            + desktop_argument(self.layout / "launch") + " --proxy-server=http://127.0.0.1:8123\n"
        )
        write_entry(self.desktop, entry)
        return entry

    def executable(self, path, script):
        path.write_text(script, encoding="utf-8")
        path.chmod(0o700)
        return path

    def mock_launcher(self, *, bwrap=False):
        source = self.root / "source"
        source.mkdir(exist_ok=True)
        demo = self.executable(self.root / "dummy-client", """#!/usr/bin/python3 -B
import json
import os
import sys

keys = (
    "CHAT_PANE_NAVIGATOR_PROFILE", "CHAT_PANE_NAVIGATOR_SOURCE", "CODEX_HOME",
    "CODEX_ELECTRON_USER_DATA_PATH", "CODEX_SQLITE_HOME", "HTTP_PROXY",
    "OPENAI_API_KEY", "XDG_DATA_HOME", "XDG_CACHE_HOME",
)
print(json.dumps({"arguments": sys.argv[1:], "env": {key: os.getenv(key) for key in keys}}))
sys.exit(int(os.getenv("CLIENT_EXIT", "0")))
""")
        launcher = (SOURCE / "launch").read_text().replace("/usr/bin/chatgpt", shlex.quote(str(demo)))
        if bwrap:
            wrapper = self.executable(self.root / "dummy-bwrap", """#!/bin/sh
set -eu
( IFS=' '; printf '%s\\n' "$*" >> "$TEST_LOG" )
while [ "$1" != -- ]; do shift; done
shift
if [ "$1" = /usr/bin/true ]; then
    exit "$PROBE_EXIT"
fi
if /usr/bin/flock -nx "$TEST_CACHE" /usr/bin/true; then
    exit 90
fi
exec "$@"
""")
            preparer = self.executable(self.root / "dummy-prepare", """#!/bin/sh
printf '%s\\n' prepare >> "$TEST_LOG"
printf '%s\\n' "$TEST_CACHE"
""")
            launcher = launcher.replace("/usr/bin/bwrap", shlex.quote(str(wrapper)))
            launcher = launcher.replace("/usr/bin/python3", shlex.quote(str(preparer)))
        return self.executable(source / "launch", launcher)

    def launch_env(self):
        return {
            "HOME": str(self.root / "home"),
            "PATH": os.defpath,
            "XDG_DATA_HOME": str(self.data),
            "CODEX_ELECTRON_USER_DATA_PATH": str(self.profile / "desktop"),
            "CODEX_HOME": str(self.profile / "codex"),
        }

    def run_desktop(self, desktop, **overrides):
        command = re.search(r"(?m)^[ \t]*Exec[ \t]*=[ \t]*(.*)$", desktop.read_text())[1]
        escapes = {"\\": "\\", "s": " ", "n": "\n", "t": "\t", "r": "\r"}
        command = re.sub(r"\\([\\sntr])", lambda item: escapes[item[1]], command)
        args = [re.sub(r"\\([$\x60])", r"\1", arg).replace("%%", "%") for arg in shlex.split(command)]
        self.assertEqual("/usr/bin/env", args[0])
        return subprocess.run(args, env=self.launch_env() | overrides, cwd=self.root,
                              capture_output=True, timeout=5)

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

    def test_migrated_desktop_exec_isolates_profile_and_keeps_proxy(self):
        original = self.legacy().replace("HTTP_PROXY=", "OPENAI_API_KEY=legacy HTTP_PROXY=")
        original = original.rstrip("\n") + " --user-data-dir=/main/account\n"
        write_entry(self.desktop, original)
        launch = self.mock_launcher()
        install(self.data, launch.parent)
        result = self.run_desktop(self.desktop, CODEX_HOME="/main/codex", XDG_DATA_HOME="/unrelated",
                                  OPENAI_API_KEY="inherited", CODEX_SQLITE_HOME="/main/db")
        self.assertEqual(0, result.returncode, result.stderr)
        client = json.loads(result.stdout)
        self.assertEqual("http://127.0.0.1:7890", client["env"]["HTTP_PROXY"])
        self.assertIsNone(client["env"]["OPENAI_API_KEY"])
        self.assertIsNone(client["env"]["CODEX_SQLITE_HOME"])
        self.assertEqual(str(self.profile / "codex"), client["env"]["CODEX_HOME"])
        self.assertEqual(str(self.profile / "desktop"), client["env"]["CODEX_ELECTRON_USER_DATA_PATH"])
        self.assertEqual([f"--user-data-dir={self.profile / 'desktop'}",
                          "--proxy-server=http://127.0.0.1:8123"], client["arguments"])
        rollback(self.data, launch.parent)
        self.assertEqual(original, self.desktop.read_text())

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

    def test_keyboard_interrupt_after_layout_rename_restores_both_legacy_files(self):
        original = self.legacy().replace("\n", "\r\n")
        write_entry(self.desktop, original)
        rename = Path.rename

        def interrupt_after_move(path, destination):
            result = rename(path, destination)
            if path == self.layout:
                self.assertEqual(self.backup / "chat-layout", destination)
                raise KeyboardInterrupt
            return result

        with patch.object(Path, "rename", interrupt_after_move), self.assertRaises(KeyboardInterrupt):
            install(self.data)
        self.assertFalse(self.layout.is_symlink())
        self.assertEqual("previous launch", (self.layout / "launch").read_text())
        self.assertEqual(original.encode(), self.desktop.read_bytes())
        self.assertFalse(self.backup.exists())

    def test_failed_recovery_rename_keeps_legacy_data_for_rollback(self):
        original = self.legacy()
        rename = Path.rename

        def fail_recovery(path, destination):
            if path == self.backup / "chat-layout":
                raise OSError("fixture recovery rename failure")
            return rename(path, destination)

        def interrupt_after_publish(destination, entry):
            write_entry(destination, entry)
            if destination == self.desktop:
                raise KeyboardInterrupt

        with (patch.object(Path, "rename", fail_recovery),
              patch("scripts.install.write_entry", side_effect=interrupt_after_publish),
              self.assertRaisesRegex(OSError, "recovery rename failure")):
            install(self.data)
        self.assertEqual("previous launch", (self.backup / "chat-layout" / "launch").read_text())
        self.assertEqual(original, (self.backup / DESKTOP_NAME).read_text())
        self.assertTrue((self.backup / PENDING_NAME).is_file())
        self.assertEqual(SOURCE, self.layout.resolve())
        rollback(self.data)
        self.assertEqual("previous launch", (self.layout / "launch").read_text())
        self.assertEqual(original, self.desktop.read_text())
        self.assertFalse(self.backup.exists())

    def test_install_can_retry_after_backup_metadata_was_published(self):
        original = self.legacy()
        rename = Path.rename

        def interrupt_after_metadata(path, destination):
            result = rename(path, destination)
            if destination == self.backup:
                raise KeyboardInterrupt
            return result

        with patch.object(Path, "rename", interrupt_after_metadata), self.assertRaises(KeyboardInterrupt):
            install(self.data)
        self.assertEqual("previous launch", (self.layout / "launch").read_text())
        self.assertEqual(original, (self.backup / DESKTOP_NAME).read_text())
        _, backup = install(self.data)
        self.assertEqual(self.backup, backup)
        self.assertEqual("previous launch", (backup / "chat-layout" / "launch").read_text())
        self.assertFalse((backup / PENDING_NAME).exists())

    def test_rollback_can_retry_after_restoring_layout_but_before_restoring_desktop(self):
        original = self.legacy()
        install(self.data)
        with patch("scripts.install.write_entry", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            rollback(self.data)
        self.assertEqual("previous launch", (self.layout / "launch").read_text())
        self.assertEqual(original, (self.backup / DESKTOP_NAME).read_text())
        rollback(self.data)
        self.assertEqual(original, self.desktop.read_text())
        self.assertFalse(self.backup.exists())

    def test_install_and_rollback_refuse_symlinked_backup_directory(self):
        install(self.data)
        original = self.desktop.read_text()
        outside = self.root / "unrelated"
        outside.mkdir()
        (outside / DESKTOP_NAME).write_text("unrelated desktop entry")
        (outside / "chat-layout").mkdir()
        self.backup.symlink_to(outside, target_is_directory=True)
        for action in (install, rollback):
            with self.subTest(action=action.__name__), self.assertRaisesRegex(InstallError, "backup directory"):
                action(self.data)
        self.assertEqual("unrelated desktop entry", (outside / DESKTOP_NAME).read_text())
        self.assertTrue((outside / "chat-layout").is_dir())
        self.assertEqual(original, self.desktop.read_text())
        self.assertEqual(SOURCE, self.layout.resolve())

    def test_install_and_rollback_refuse_symlinked_backup_entries(self):
        self.legacy()
        install(self.data)
        original = self.desktop.read_bytes()
        for relative in ("chat-layout", DESKTOP_NAME, "chat-layout/launch"):
            with self.subTest(relative=relative):
                entry = self.backup / relative
                outside = self.root / "moved-entry"
                entry.rename(outside)
                entry.symlink_to(outside)
                for action in (install, rollback):
                    with self.assertRaisesRegex(InstallError, "contains a symlink"):
                        action(self.data)
                self.assertTrue(entry.is_symlink())
                self.assertTrue(outside.exists())
                self.assertEqual(original, self.desktop.read_bytes())
                self.assertEqual(SOURCE, self.layout.resolve())
                entry.unlink()
                outside.rename(entry)

    def test_exec_key_whitespace_is_accepted_without_counting_other_group_commands(self):
        original = self.legacy().replace("Exec=", " \tExec \t= ")
        original += "\n[Desktop Action Unrelated]\nExec=/usr/bin/echo other\n"
        write_entry(self.desktop, original)
        install(self.data)
        self.assertIn(" \tExec \t= ", self.desktop.read_text())
        self.assertIn("Exec=/usr/bin/echo other", self.desktop.read_text())
        rollback(self.data)
        self.assertEqual(original, self.desktop.read_text())

    def test_duplicate_desktop_groups_and_exec_keys_are_rejected_before_mutation(self):
        original = self.legacy()
        for extra in ("\tExec \t= /usr/bin/echo other\n", "\n[Desktop Entry]\nName=Duplicate\n"):
            with self.subTest(extra=extra):
                write_entry(self.desktop, original + extra)
                with self.assertRaises(InstallError):
                    install(self.data)
                self.assertEqual(original + extra, self.desktop.read_text())
                self.assertFalse(self.layout.is_symlink())
                self.assertFalse(self.backup.exists())
        write_entry(self.desktop, original)
        install(self.data)
        updated = self.desktop.read_text() + "Exec = /usr/bin/echo other\n"
        write_entry(self.desktop, updated)
        with self.assertRaisesRegex(InstallError, "one Exec key"):
            rollback(self.data)
        self.assertEqual(updated, self.desktop.read_text())
        self.assertTrue((self.backup / "chat-layout").is_dir())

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

    def test_desktop_exec_runs_when_data_path_contains_equals_spaces_and_quotes(self):
        location = self.data / 'path=with "quotes" and spaces'
        launch = self.mock_launcher()
        link, _ = install(location, launch.parent)
        desktop = location / "applications" / DESKTOP_NAME
        result = self.run_desktop(desktop)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([f"--user-data-dir={link.parent / 'desktop'}"],
                         json.loads(result.stdout)["arguments"])
        self.assertEqual((link, None), install(location, launch.parent))
        self.assertEqual(link, rollback(location, launch.parent))

    def test_rollback_accepts_a_fresh_shortcut_from_the_previous_version(self):
        install(self.data)
        write_entry(self.desktop, create_desktop(self.profile, self.layout, legacy=True))
        rollback(self.data)
        self.assertFalse(self.desktop.exists())
        self.assertFalse(self.layout.is_symlink())

    def test_launch_refuses_to_share_a_mismatched_profile(self):
        env = self.launch_env() | {"CODEX_HOME": str(self.data / "other-config")}
        result = subprocess.run([self.mock_launcher()], env=env, capture_output=True, timeout=5)
        self.assertEqual(2, result.returncode)
        self.assertIn(b"Chat Pane Navigator", result.stderr)

    def test_launch_refuses_symlinked_profile_and_profile_subdirectories(self):
        launcher = self.mock_launcher()
        outside = self.root / "main-account"
        outside.mkdir()
        for target in (self.profile, self.profile / "desktop", self.profile / "codex"):
            with self.subTest(target=target):
                target.parent.mkdir(parents=True, exist_ok=True)
                target.symlink_to(outside, target_is_directory=True)
                result = subprocess.run([launcher], env=self.launch_env(), capture_output=True, timeout=5)
                self.assertEqual(2, result.returncode, result.stderr)
                self.assertFalse(result.stdout)
                target.unlink()

    def test_launch_normalizes_data_home_and_profile_paths_and_ignores_relative_cache_home(self):
        launcher = self.mock_launcher()
        self.data.mkdir()
        alias = self.root / "data-alias"
        alias.symlink_to(self.data, target_is_directory=True)
        profile = str(alias / PROFILE_NAME)
        env = self.launch_env() | {
            "XDG_DATA_HOME": f"{alias}///",
            "CODEX_ELECTRON_USER_DATA_PATH": profile + "/desktop///",
            "CODEX_HOME": profile + "/codex/",
            "XDG_CACHE_HOME": "relative-cache",
        }
        result = subprocess.run([launcher], env=env, capture_output=True, timeout=5)
        self.assertEqual(0, result.returncode, result.stderr)
        actual = json.loads(result.stdout)["env"]
        self.assertEqual(str(self.data), actual["XDG_DATA_HOME"])
        self.assertEqual(str(self.profile / "desktop"), actual["CODEX_ELECTRON_USER_DATA_PATH"])
        self.assertEqual(str(self.profile / "codex"), actual["CODEX_HOME"])
        self.assertIsNone(actual["XDG_CACHE_HOME"])

    def test_launch_rejects_a_user_data_override_outside_the_profile(self):
        result = subprocess.run([self.mock_launcher(), f"--user-data-dir={self.root / 'main'}"],
                                env=self.launch_env(), capture_output=True, timeout=5)
        self.assertEqual(2, result.returncode, result.stderr)

    def test_launch_probes_bwrap_and_only_falls_back_on_unavailable_namespaces(self):
        launcher = self.mock_launcher(bwrap=True)
        cache = self.root / "overlay cache"
        cache.mkdir()
        log = self.root / "launch.log"
        for probe_exit, client_exit in (("1", "0"), ("0", "27")):
            with self.subTest(probe_exit=probe_exit, client_exit=client_exit):
                env = self.launch_env() | {
                    "DISPLAY": ":99",
                    "TEST_CACHE": str(cache),
                    "TEST_LOG": str(log),
                    "PROBE_EXIT": probe_exit,
                    "CLIENT_EXIT": client_exit,
                }
                log.write_text("")
                result = subprocess.run([launcher, "--test"], env=env, capture_output=True, timeout=5)
                self.assertEqual(int(client_exit), result.returncode, result.stderr)
                actual = json.loads(result.stdout)
                self.assertEqual(["--test"], actual["arguments"])
                calls = log.read_text().splitlines()
                self.assertIn("/usr/bin/true", calls[0])
                if probe_exit == "1":
                    self.assertEqual(1, len(calls))
                    self.assertIsNone(actual["env"]["CHAT_PANE_NAVIGATOR_SOURCE"])
                else:
                    self.assertEqual("prepare", calls[1])
                    self.assertIn("--die-with-parent --sync-fd 9", calls[2])
                    self.assertEqual(3, len(calls))
                    self.assertEqual(str(cache / "runtime"), actual["env"]["CHAT_PANE_NAVIGATOR_SOURCE"])

    def test_sigterm_ends_the_bwrap_client_and_releases_its_cache_lease(self):
        bwrap = Path("/usr/bin/bwrap")
        if not bwrap.is_file():
            self.skipTest("bubblewrap is not installed")
        probe = subprocess.run([bwrap, "--die-with-parent", "--bind", "/", "/", "--dev-bind",
                                "/dev", "/dev", "--", "/usr/bin/true"], capture_output=True, timeout=5)
        if probe.returncode:
            self.skipTest("bubblewrap namespaces are unavailable")

        launcher = self.mock_launcher()
        self.executable(self.root / "dummy-client", "#!/bin/sh\nprintf 'started\\n'\nexec /usr/bin/sleep 10\n")
        cache = self.root / "overlay"
        (cache / "runtime").mkdir(parents=True)
        system = self.root / "system"
        system.mkdir()
        for name in ("app.asar", "webview.asar"):
            (cache / name).touch()
            (system / name).touch()
        preparer = self.executable(self.root / "preparer", f"#!/bin/sh\nprintf '%s\\n' {shlex.quote(str(cache))}\n")
        launcher.write_text(launcher.read_text().replace("/usr/lib/chatgpt/resources", str(system))
                            .replace("/usr/bin/python3", str(preparer)))
        env = self.launch_env() | {"DISPLAY": ":99"}
        with subprocess.Popen([launcher], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              start_new_session=True, text=True) as process:
            try:
                self.assertTrue(select.select([process.stdout], [], [], 5)[0])
                self.assertEqual("started\n", process.stdout.readline())
                process.terminate()
                _, error = process.communicate(timeout=3)
                self.assertEqual(-signal.SIGTERM, process.returncode, error)
            finally:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        lease = subprocess.run(["/usr/bin/flock", "-nx", cache, "/usr/bin/true"], timeout=5)
        self.assertEqual(0, lease.returncode)

    def test_desktop_argument_rejects_multiline_values(self):
        with self.assertRaises(InstallError):
            desktop_argument("data\npath")

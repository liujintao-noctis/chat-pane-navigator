from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import shlex
import stat
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from scripts import install

ROOT = Path(__file__).resolve().parents[1]


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root / "data with spaces"
        self.desktop = install.desktop_entry(self.data)
        self.stock = self.root / "system/applications/chatgpt.desktop"
        self.stock.parent.mkdir(parents=True)
        self.stock.write_text(
            "[Desktop Entry]\nType=Application\nName=ChatGPT\nName[zh_CN]=ChatGPT\n"
            "Exec=chatgpt --example %U\nDBusActivatable=true\n"
            "MimeType=x-scheme-handler/codex;\nActions=Window;\n\n"
            "[Desktop Action Window]\nName=New Window\nExec=/usr/bin/chatgpt --new-window\n"
        )
        env = patch.dict(os.environ, {"XDG_DATA_DIRS": str(self.stock.parents[1])})
        env.start()
        self.addCleanup(env.stop)

    def test_preserves_shell_entry_and_profile_on_install_and_uninstall(self):
        marker = self.root / "config/ChatGPT/ProfileFixture"
        marker.parent.mkdir(parents=True)
        marker.write_text("existing")
        original = self.stock.read_text()
        self.assertEqual(install.read_version(ROOT), install.install(ROOT, self.data))
        managed = install.launcher(self.data / install.PROJECT)
        self.assertTrue(os.access(managed, os.X_OK))
        override = self.desktop.read_text()
        self.assertIn("Name=ChatGPT\n", override)
        self.assertIn("MimeType=x-scheme-handler/codex;", override)
        self.assertIn("Exec=" + install.quote_exec(managed) + " --example %U", override)
        self.assertIn("Exec=" + install.quote_exec(managed) + " --new-window", override)
        self.assertIn("DBusActivatable=false", override)
        install.uninstall(self.data)
        install.uninstall(self.data)
        self.assertFalse(self.desktop.exists())
        self.assertFalse(managed.exists())
        self.assertEqual(original, self.stock.read_text())
        self.assertEqual("existing", marker.read_text())

    def test_user_with_custom_launcher_is_not_overwritten(self):
        self.desktop.parent.mkdir(parents=True)
        text = "[Desktop Entry]\nName=Mine\nExec=chatgpt --local\n"
        self.desktop.write_text(text)
        for action in (lambda: install.install(ROOT, self.data), lambda: install.uninstall(self.data)):
            with self.assertRaises(install.InstallError):
                action()
        self.assertEqual(text, self.desktop.read_text())

    def custom_shortcut(self):
        directory = self.data / "applications"
        directory.mkdir(parents=True)
        shortcut = directory / "profile.desktop"
        shortcut.write_text(
            "[Desktop Entry]\nType=Application\nName=Profile test\nStartupWMClass=ChatGPT-ProfileTest\n"
            'Exec=/usr/bin/env HTTPS_PROXY=http://proxy.invalid:8080 "/test/profile launcher" %U\n'
            "DBusActivatable=true\nActions=Window;\n\n"
            "[Desktop Action Window]\nName=Open\nExec=/test/open\n",
            encoding="utf-8",
        )
        shortcut.chmod(0o600)
        return shortcut

    def test_gnome_refresh_keeps_the_launch_command_and_actions_under_the_new_id(self):
        old = self.custom_shortcut()
        new = old.with_name("profile-gnome.desktop")
        for _ in range(2):
            install.refresh_gnome_shortcut(self.data, old.name, new.name)
        text = new.read_text()
        self.assertIn('Exec=/usr/bin/env HTTPS_PROXY=http://proxy.invalid:8080 "/test/profile launcher" %U\n', text)
        self.assertIn("StartupWMClass=ChatGPT-ProfileTest\n", text)
        self.assertIn("[Desktop Action Window]\nName=Open\nExec=/test/open\n", text)
        self.assertIn("DBusActivatable=false\n", text)
        self.assertIn("NoDisplay=false\n", text)
        self.assertIn("NoDisplay=true\n", old.read_text())
        self.assertIn("DBusActivatable=true\n", old.read_text())
        self.assertEqual(0o600, stat.S_IMODE(old.stat().st_mode))
        self.assertEqual(0o600, stat.S_IMODE(new.stat().st_mode))
        self.assertFalse(self.desktop.exists())

    def test_gnome_refresh_keeps_the_old_menu_entry_on_failure(self):
        old = self.custom_shortcut()
        original = old.read_text()
        new = old.with_name("profile-gnome.desktop")
        publish = install.publish

        def refuse_retiring(path, text, **kwargs):
            if path == old:
                raise PermissionError("cannot hide the old shortcut")
            publish(path, text, **kwargs)

        with patch.object(install, "publish", side_effect=refuse_retiring):
            with self.assertRaises(PermissionError):
                install.refresh_gnome_shortcut(self.data, old.name, new.name)
        self.assertEqual(original, old.read_text())
        self.assertFalse(new.exists())
        new.write_text("another application")
        with self.assertRaises(install.InstallError):
            install.refresh_gnome_shortcut(self.data, old.name, new.name)
        self.assertEqual(original, old.read_text())
        self.assertEqual("another application", new.read_text())
        for invalid in (old.name, "../other.desktop", "chatgpt.desktop"):
            with self.subTest(invalid=invalid), self.assertRaises(install.InstallError):
                install.refresh_gnome_shortcut(self.data, old.name, invalid)

    def test_failed_desktop_install_restores_previous_release(self):
        install.install(ROOT, self.data)
        current = self.data / install.PROJECT / "current"
        old = current.resolve()
        desktop = self.desktop.read_text()
        self.stock.write_text(self.stock.read_text().replace("--example", "--changed"))
        with patch.object(install, "publish", side_effect=PermissionError("read only")):
            with self.assertRaises(PermissionError):
                install.install(ROOT, self.data)
        self.assertEqual(old, current.resolve())
        self.assertEqual(desktop, self.desktop.read_text())
        self.assertEqual(1, len(list(current.parent.glob("release-*"))))

    def test_failed_install_through_symlinked_data_home_rolls_back(self):
        real_data = self.root / "real-data"
        real_data.mkdir()
        linked_data = self.root / "linked-data"
        linked_data.symlink_to(real_data, target_is_directory=True)
        install.install(ROOT, linked_data)
        current = linked_data / install.PROJECT / "current"
        old = current.resolve()
        desktop_file = install.desktop_entry(linked_data)
        desktop = desktop_file.read_text()
        self.stock.write_text(self.stock.read_text().replace("--example", "--changed"))
        with patch.object(install, "publish", side_effect=PermissionError("read only")):
            with self.assertRaises(PermissionError):
                install.install(ROOT, linked_data)
        self.assertEqual(old, current.resolve())
        self.assertTrue((current / "src/launch").is_file())
        self.assertEqual(desktop, desktop_file.read_text())
        self.assertEqual(1, len(list(current.parent.glob("release-*"))))

    def test_default_command_ownership_is_checked_even_when_a_plugin_action_remains(self):
        install.install(ROOT, self.data)
        current = self.data / install.PROJECT / "current"
        old = current.resolve()
        desktop = self.desktop.read_text()
        old_exec = next(line for line in desktop.splitlines() if line.startswith("Exec="))
        custom = desktop.replace(old_exec, "Exec=chatgpt --local %U", 1)
        self.desktop.write_text(custom)
        with self.assertRaises(install.InstallError):
            install.install(ROOT, self.data)
        with self.assertRaises(install.InstallError):
            install.uninstall(self.data)
        self.assertEqual(custom, self.desktop.read_text())
        self.assertEqual(old, current.resolve())

    def test_stock_entry_rejects_a_duplicate_first_action(self):
        stock = self.stock.read_text().replace("Window;", "ChatPaneNavigator;").replace(
            "[Desktop Action Window]", "[Desktop Action ChatPaneNavigator]")
        with self.assertRaises(install.InstallError):
            install.managed_entry(stock, self.data / install.PROJECT)

    def test_interrupted_desktop_publish_leaves_current_version_usable(self):
        install.install(ROOT, self.data)
        current = self.data / install.PROJECT / "current"
        old = current.resolve()
        desktop = self.desktop.read_text()
        self.stock.write_text(self.stock.read_text().replace("--example", "--changed"))
        with patch.object(install, "publish", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                install.install(ROOT, self.data)
        self.assertEqual(old, current.resolve())
        self.assertTrue((current / "src/launch").is_file())
        self.assertEqual(desktop, self.desktop.read_text())

    def test_interrupt_after_publishing_restores_the_old_desktop_entry(self):
        install.install(ROOT, self.data)
        old = self.desktop.read_text()
        self.stock.write_text(self.stock.read_text().replace("--example", "--changed"))
        publish = install.publish

        def interrupt_after_write(path, text):
            publish(path, text)
            if text != old:
                raise KeyboardInterrupt

        with patch.object(install, "publish", side_effect=interrupt_after_write):
            with self.assertRaises(KeyboardInterrupt):
                install.install(ROOT, self.data)
        self.assertEqual(old, self.desktop.read_text())

    def test_metadata_must_be_a_json_object(self):
        (self.root / "package.json").write_text("[]")
        with self.assertRaises(install.InstallError):
            install.read_version(self.root)
        with patch.object(install, "fetch", return_value=b"null"):
            with self.assertRaises(install.InstallError):
                install.newer_release("0.2.3")

    def bundle(self, tag, extra=None):
        buffer = BytesIO()
        package_prefix = install.PROJECT + "-" + tag
        with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
            for path in sorted((ROOT / "src").rglob("*")) + [ROOT / "scripts/install.py"]:
                if path.is_file() and "__pycache__" not in path.parts:
                    archive.add(path, arcname=f"{package_prefix}/{path.relative_to(ROOT)}")
            content = json.dumps({"name": install.PROJECT, "version": tag[1:]}).encode()
            info = tarfile.TarInfo(package_prefix + "/package.json")
            info.size = len(content)
            archive.addfile(info, BytesIO(content))
            if extra:
                archive.addfile(extra)
        return buffer.getvalue()

    def test_release_update_uses_versions_and_sha256_and_uninstalls(self):
        before = install.install(ROOT, self.data)
        tag = "v11.2.3"
        package = self.bundle(tag)
        asset = install.package_name(tag)
        checksum = f"{sha256(package).hexdigest()}  {asset}\n".encode()
        with patch.object(install, "fetch", return_value=json.dumps({"tag_name": tag}).encode()):
            self.assertEqual(tag, install.newer_release(before))
            self.assertIsNone(install.newer_release("11.20.0"))
        with patch.object(install, "fetch", side_effect=(checksum, b"corrupt package")):
            with self.assertRaisesRegex(install.InstallError, "SHA-256"):
                install.update(self.data, before, tag)
        self.assertEqual(before, install.installed_version(self.data))
        with patch.object(install, "fetch", side_effect=(checksum, package)):
            self.assertEqual(tag[1:], install.update(self.data, before, tag))
        self.assertEqual(tag[1:], install.installed_version(self.data))
        with patch.object(install, "fetch", side_effect=(checksum, package)):
            with self.assertRaisesRegex(install.InstallError, "版本在下载期间"):
                install.update(self.data, before, tag)
        install.uninstall(self.data)
        self.assertIsNone(install.installed_version(self.data))

    def test_release_package_rejects_escape_and_symlink(self):
        tag = "v9.2.3"
        link = tarfile.TarInfo(install.PROJECT + "-" + tag + "/src/symlink")
        link.type = tarfile.SYMTYPE
        link.linkname = "/tmp"
        for bad in (tarfile.TarInfo(install.PROJECT + "-" + tag + "/../outside"), link):
            with self.subTest(bad=bad.name), tempfile.TemporaryDirectory(dir=self.root) as temp:
                unpack = Path(temp)
                archive = unpack / "payload.tar.gz"
                archive.write_bytes(self.bundle(tag, extra=bad))
                with self.assertRaises(install.InstallError):
                    install.unpack_release(archive, unpack, tag)

    def test_fallback_keeps_original_launcher_arguments_and_environment(self):
        command = self.root / "fixture"
        command.write_text("#!/bin/sh\nprintf '%s\\n' \"$CODEX_HOME\" \"$CODEX_ELECTRON_USER_DATA_PATH\" \"$@\"\n")
        command.chmod(0o755)
        launcher = self.root / "launch"
        launcher.write_text((ROOT / "src/launch").read_text().replace("/usr/bin/chatgpt", shlex.quote(str(command))))
        env = {**os.environ, "XDG_SESSION_TYPE": "wayland",
               "CODEX_HOME": "/fixture/cli", "CODEX_ELECTRON_USER_DATA_PATH": "/fixture/profile"}
        result = subprocess.check_output(["sh", str(launcher), "codex://example"], env=env, text=True)
        self.assertEqual(["/fixture/cli", "/fixture/profile", "codex://example"], result.splitlines())

    def test_shared_launch_fallback_preserves_only_the_independent_login(self):
        home, independent = self.root / "home", self.root / "independent"
        main = home / ".codex"
        main.mkdir(mode=0o700, parents=True)
        independent.mkdir(mode=0o700)
        desktop = independent / "desktop"
        desktop.mkdir(mode=0o700)
        codex = independent / "codex"
        codex.mkdir(mode=0o700)
        command = self.root / "fixture"
        command.write_text("#!/bin/sh\nprintf '%s\\n' \"$CODEX_HOME\" \"${CODEX_SQLITE_HOME-unset}\"\n")
        command.chmod(0o755)
        launcher = self.root / "launch"
        launcher.write_text((ROOT / "src/launch").read_text().replace("/usr/bin/chatgpt", shlex.quote(str(command))))
        env = {**os.environ,
               "HOME": str(home), "XDG_SESSION_TYPE": "wayland",
               "CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT": str(independent),
               "CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME": str(main), "CODEX_HOME": str(codex),
               "CODEX_ELECTRON_USER_DATA_PATH": str(desktop), "CODEX_SQLITE_HOME": str(main),
               "CODEX_APP_SERVER_FORCE_CLI": "1"}
        result = subprocess.check_output(["sh", str(launcher)], env=env, text=True)
        self.assertEqual([str(codex), "unset"], result.splitlines())
        codex.rmdir()
        codex.symlink_to(main, target_is_directory=True)
        result = subprocess.run(["sh", str(launcher)], env=env, text=True, capture_output=True)
        self.assertNotEqual(0, result.returncode)
        self.assertEqual("", result.stdout)

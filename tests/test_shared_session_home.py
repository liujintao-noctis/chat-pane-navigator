import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from src import shared_session_home as sharing


class SharedSessionHomeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.account = root / "account"
        self.account.mkdir(mode=0o700)
        self.cli = root / "main"
        self.private, self.desktop = (self.account / name for name in ("codex", "desktop"))
        for directory in (self.cli, self.private, self.desktop):
            directory.mkdir(mode=0o700)
        self.database = self.cli / "state_5.sqlite"
        self.database.touch(mode=0o600)
        with sqlite3.connect(self.database) as connection:
            connection.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)")

    def test_migration_keeps_private_history_and_repairs_only_matching_shared_rollouts(self):
        for home in (self.cli, self.private):
            (home / "sessions").mkdir()
        private = self.private / "sessions/rollout-private.jsonl"
        private.write_text("private conversation")
        relative = Path("sessions/rollout-shared.jsonl")
        (self.cli / relative).write_text("shared conversation")
        ambiguous = Path("sessions/rollout-ambiguous.jsonl")
        (self.cli / ambiguous).write_text("shared copy")
        (self.private / ambiguous).write_text("private copy")
        with sqlite3.connect(self.database) as connection:
            connection.executemany("INSERT INTO threads VALUES (?, ?)", [
                ("shared", str(self.private / relative)),
                ("missing", str(self.private / "sessions/rollout-missing.jsonl")),
                ("ambiguous", str(self.private / ambiguous)),
                ("original", str(self.cli / "sessions/rollout-original.jsonl")),
            ])
        for _ in range(2):
            self.assertTrue(sharing.prepare(self.cli, self.private, self.desktop))
        self.assertEqual(private.read_text(), "private conversation")
        self.assertTrue(private.samefile(self.private / sharing.STORAGE / private.relative_to(self.private)))
        self.assertFalse((self.private / relative).exists())
        self.assertTrue((self.cli / sharing.STORAGE / relative).samefile(self.cli / relative))
        with sqlite3.connect(self.database) as connection:
            self.assertEqual(dict(connection.execute("SELECT id, rollout_path FROM threads")), {
                "shared": str(self.cli / relative),
                "missing": str(self.private / "sessions/rollout-missing.jsonl"),
                "ambiguous": str(self.private / ambiguous),
                "original": str(self.cli / "sessions/rollout-original.jsonl"),
            })

    def test_running_desktop_keeps_existing_mountpoints_for_single_instance_launch(self):
        sessions = self.private / "sessions"
        sessions.mkdir()
        with patch.object(sharing, "profile_running", return_value=True):
            self.assertFalse(sharing.prepare(self.cli, self.private, self.desktop))
        self.assertFalse(sessions.is_symlink())
        self.assertFalse((self.private / sharing.STORAGE).exists())

    def test_stale_singleton_socket_does_not_bypass_shared_startup(self):
        socket_path = self.desktop / "SingletonSocket"
        (self.desktop / "SingletonLock").symlink_to(f"fixture-{os.getpid()}")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
            listener.bind(str(socket_path))
            listener.listen()
            self.assertFalse(sharing.prepare(self.cli, self.private, self.desktop))
        self.assertTrue(sharing.prepare(self.cli, self.private, self.desktop))

    def test_migration_skips_a_symlink_loop_and_continues_with_valid_history(self):
        sessions = self.cli / "sessions"
        sessions.mkdir()
        invalid = sessions / "rollout-loop.jsonl"
        invalid.symlink_to(invalid.name)
        valid = sessions / "rollout-valid.jsonl"
        valid.write_text("shared conversation")
        records = {
            name: str(self.private / "sessions" / filename)
            for name, filename in (("loop", invalid.name), ("valid", valid.name))
        }
        with sqlite3.connect(self.database) as connection:
            connection.executemany("INSERT INTO threads VALUES (?, ?)", records.items())
        self.assertTrue(sharing.prepare(self.cli, self.private, self.desktop))
        with sqlite3.connect(self.database) as connection:
            self.assertEqual(dict(connection.execute("SELECT id, rollout_path FROM threads")), {
                "loop": records["loop"], "valid": str(valid),
            })

    def test_another_profile_can_create_the_same_cli_alias_during_startup(self):
        alias = self.cli / sharing.STORAGE / "sessions"
        symlink_to = Path.symlink_to

        def create_link(destination, target, **kwargs):
            if destination == alias:
                symlink_to(destination, target, **kwargs)
            symlink_to(destination, target, **kwargs)

        with patch.object(Path, "symlink_to", create_link):
            self.assertTrue(sharing.prepare(self.cli, self.private, self.desktop))
        self.assertTrue(alias.samefile(self.cli / "sessions"))

    def test_shared_startup_removes_only_archived_local_catalog_rows(self):
        with sqlite3.connect(self.database) as connection:
            connection.execute("ALTER TABLE threads ADD COLUMN archived INTEGER NOT NULL DEFAULT 0")
            connection.executemany("INSERT INTO threads VALUES (?, ?, ?)", [
                ("archived", str(self.cli / "archived_sessions/rollout-archived.jsonl"), 1),
                ("active", str(self.cli / "sessions/rollout-active.jsonl"), 0),
            ])
        catalog = self.private / "sqlite/codex.db"
        catalog.parent.mkdir()
        with sqlite3.connect(catalog) as connection:
            connection.execute("CREATE TABLE local_thread_catalog (host_id TEXT, thread_id TEXT)")
            connection.execute("CREATE TABLE local_thread_catalog_metadata (id INTEGER, catalog_revision INTEGER)")
            connection.execute("INSERT INTO local_thread_catalog_metadata VALUES (1, 5)")
            connection.executemany("INSERT INTO local_thread_catalog VALUES (?, ?)", [
                ("local", "archived"), ("local", "active"), ("local", "uncataloged"), ("chatgpt", "archived"),
            ])
        self.assertTrue(sharing.prepare(self.cli, self.private, self.desktop))
        self.assertTrue(sharing.prepare(self.cli, self.private, self.desktop))
        with sqlite3.connect(catalog) as connection:
            self.assertEqual(set(connection.execute("SELECT * FROM local_thread_catalog")), {
                ("local", "active"), ("local", "uncataloged"), ("chatgpt", "archived"),
            })
            self.assertEqual(connection.execute("SELECT catalog_revision FROM local_thread_catalog_metadata").fetchone(), (6,))
        with sqlite3.connect(self.database) as connection:
            self.assertEqual(dict(connection.execute("SELECT id, archived FROM threads")), {"archived": 1, "active": 0})

    def test_bubblewrap_uses_cli_paths_for_history_and_keeps_credential_files_separate(self):
        bwrap = shutil.which("bwrap")
        if not bwrap:
            self.skipTest("bubblewrap is unavailable")
        base = [bwrap, "--die-with-parent", "--bind", "/", "/", "--dev-bind", "/dev", "/dev"]
        probe = subprocess.run([*base, "--", "/usr/bin/true"], capture_output=True)
        if probe.returncode:
            self.skipTest("bubblewrap cannot create a mount namespace")

        sharing.prepare(self.cli, self.private, self.desktop)
        (self.cli / "auth.json").write_text("CLI fixture")
        (self.private / "auth.json").write_text("desktop fixture")
        (self.cli / "sessions/original.jsonl").write_text("CLI history")
        projection = self.cli / sharing.STORAGE
        helper = Path(__file__).resolve().parents[1] / "src/electron/shared-session-home.cjs"
        command = [*base, "--bind", str(self.private), str(self.cli),
                   "--bind", str(self.cli), str(projection),
                   "--ro-bind", str(self.cli / "auth.json"), str(projection / "auth.json"),
                   "--setenv", "CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT", str(self.account),
                   "--setenv", "CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME", str(self.cli),
                   "--setenv", "CODEX_HOME", str(self.cli), "--setenv", "CODEX_SQLITE_HOME", str(projection),
                   "--", sys.executable, "-c", """
from pathlib import Path
import errno
import subprocess
import sys
home, data, private, helper = map(Path, sys.argv[1:])
source = home / 'sessions/original.jsonl'
archive = home / 'archived_sessions/original.jsonl'
assert source.resolve().is_relative_to(home)
assert source.read_text() == 'CLI history'
source.rename(archive)
(home / 'sessions/desktop.jsonl').write_text('desktop history')
assert (home / 'sessions/desktop.jsonl').resolve() == data / 'sessions/desktop.jsonl'
assert (home / 'auth.json').read_text() == 'desktop fixture'
assert (data / 'auth.json').read_text() == 'CLI fixture'
try:
    (data / 'auth.json').write_text('unexpected')
except OSError as error:
    assert error.errno == errno.EROFS
else:
    raise AssertionError('CLI credential mount is writable')
replacement = home / 'new-auth.json'
replacement.write_text('updated desktop fixture')
replacement.replace(home / 'auth.json')
worktrees = Path(subprocess.check_output(
    ['node', '-p', 'require(process.argv[1]).desktopWorktreeRoot(process.env)', str(helper)], text=True,
).strip())
assert worktrees == private / 'worktrees'
worktrees.mkdir()
(worktrees / 'created-inside').touch()
""", str(self.cli), str(projection), str(self.private), str(helper)]
        subprocess.run(command, check=True)
        self.assertEqual((self.cli / "archived_sessions/original.jsonl").read_text(), "CLI history")
        self.assertEqual((projection / "sessions/desktop.jsonl").read_text(), "desktop history")
        self.assertEqual((self.cli / "auth.json").read_text(), "CLI fixture")
        self.assertEqual((self.private / "auth.json").read_text(), "updated desktop fixture")
        self.assertFalse((self.private / "sessions/desktop.jsonl").exists())
        self.assertTrue((self.private / "worktrees/created-inside").is_file())

"""Prepare the desktop profile for the shared Codex session mount namespace."""

from contextlib import closing
import fcntl
import os
from pathlib import Path
import socket
import sqlite3
import stat
import struct
import sys


STORAGE = ".chat-pane-navigator-session-storage"
SESSION_DIRS = ("sessions", "archived_sessions", "thread-writer-locks")


def require_directory(path, *, private=False):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
            or (private and info.st_mode & 0o077)):
        raise ValueError(f"会话目录的所有者或权限不正确：{path}")


def profile_running(desktop):
    try:
        _, pid = os.readlink(desktop / "SingletonLock").rsplit("-", 1)
        if not pid.isdecimal() or not Path(f"/proc/{pid}").exists():
            return False
        # A dead listener can leave its socket and a lock pointing at a reused PID.
        address = (desktop / "SingletonSocket").resolve(strict=True)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(0.25)
            connection.connect(str(address))
            identity = connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
            peer_pid, peer_uid, _ = struct.unpack("3i", identity)
            return peer_pid == int(pid) and peer_uid == os.getuid()
    except TimeoutError:
        return True
    except (OSError, RuntimeError, ValueError):
        return False


def preserve_private_sessions(private_home, storage):
    storage.mkdir(mode=0o700, exist_ok=True)
    require_directory(storage, private=True)
    for name in SESSION_DIRS:
        original = private_home / name
        backup = storage / name
        link = Path(STORAGE) / name
        if original.is_symlink():
            if os.readlink(original) != str(link):
                raise ValueError(f"无法识别独立账号的会话目录链接：{original}")
        elif original.exists():
            require_directory(original)
            if os.path.lexists(backup):
                raise ValueError(f"独立账号已有同名会话目录，无法保留两份数据：{backup}")
            original.rename(backup)
        backup.mkdir(mode=0o700, exist_ok=True)
        require_directory(backup)
        if not original.is_symlink():
            original.symlink_to(link, target_is_directory=True)


def provide_cli_aliases(primary_home):
    # Native resume may save a resolved rollout path in the shared database.
    # The desktop sees a mount here. Outside it, the CLI resolves these links.
    directory = primary_home / STORAGE
    directory.mkdir(mode=0o700, exist_ok=True)
    require_directory(directory, private=True)
    for name in SESSION_DIRS[:2]:
        alias = directory / name
        target = Path("..") / name
        try:
            alias.symlink_to(target, target_is_directory=True)
        except FileExistsError:
            if not alias.is_symlink() or os.readlink(alias) != str(target):
                raise ValueError(f"无法识别主 CLI 的会话目录链接：{alias}")


def restore_shared_paths(primary_home, private_home):
    """Rewrite old mount aliases only when the corresponding CLI rollout exists."""
    database = (primary_home / "state_5.sqlite").as_uri() + "?mode=rw"
    with closing(sqlite3.connect(database, uri=True, timeout=5)) as connection:
        with connection:
            prefix = str(private_home) + "/"
            aliases = connection.execute(
                "SELECT id, rollout_path FROM threads WHERE substr(rollout_path, 1, ?) = ?",
                (len(prefix), prefix),
            ).fetchall()
            for thread_id, old_path in aliases:
                relative = Path(old_path).relative_to(private_home)
                if (len(relative.parts) < 2 or relative.parts[0] not in SESSION_DIRS[:2]
                        or ".." in relative.parts):
                    continue
                canonical = primary_home / relative
                try:
                    rollout = canonical.resolve(strict=True)
                    if (not rollout.is_relative_to(primary_home / relative.parts[0])
                            or not rollout.is_file()
                            or not rollout.name.endswith((f"-{thread_id}.jsonl", f"-{thread_id}.jsonl.zst"))):
                        continue
                    previous = private_home / relative
                    if os.path.lexists(previous) and not previous.samefile(rollout):
                        continue
                except (OSError, RuntimeError):
                    # An unreadable alias must not prevent recovering other conversations.
                    continue
                connection.execute(
                    "UPDATE threads SET rollout_path = ? WHERE id = ? AND rollout_path = ?",
                    (str(canonical), thread_id, old_path),
                )


def sync_archived_catalog(primary_home, private_home):
    """Drop stale desktop catalog rows for sessions archived by the CLI."""
    catalog = private_home / "sqlite/codex.db"
    if not catalog.is_file() or catalog.resolve() != catalog or catalog.stat().st_nlink != 1:
        return 0
    database = (primary_home / "state_5.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(catalog.as_uri() + "?mode=rw", uri=True, timeout=1)) as connection:
        connection.execute("ATTACH DATABASE ? AS shared", (database,))
        with connection:
            removed = connection.execute(
                "DELETE FROM main.local_thread_catalog WHERE host_id = 'local' AND thread_id IN "
                "(SELECT id FROM shared.threads WHERE archived = 1)"
            ).rowcount
            if removed:
                connection.execute("UPDATE main.local_thread_catalog_metadata SET catalog_revision = catalog_revision + 1")
            return removed


def prepare(primary_home, private_home, desktop):
    storage = private_home / STORAGE
    lock = os.open(private_home / f"{STORAGE}.lock",
                   os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if profile_running(desktop):
            return False
        for name in SESSION_DIRS:
            directory = primary_home / name
            directory.mkdir(mode=0o700, exist_ok=True)
            require_directory(directory)
        provide_cli_aliases(primary_home)
        preserve_private_sessions(private_home, storage)
        restore_shared_paths(primary_home, private_home)
        try:
            sync_archived_catalog(primary_home, private_home)
        except (OSError, sqlite3.Error) as error:
            print(f"Chat Pane Navigator: 无法同步桌面会话索引。{error}", file=sys.stderr)
        return True
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        ready = prepare(*map(Path, sys.argv[1:]))
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f"Chat Pane Navigator: 无法准备共用会话目录。{error}", file=sys.stderr)
        sys.exit(1)
    if not ready:
        sys.exit(3)  # The original desktop will handle the single-instance request.
    print(STORAGE)

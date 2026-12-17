#!/usr/bin/env python3
"""Install or restore the Chat Pane Navigator desktop entry for one user."""

import argparse
import fcntl
import os
from pathlib import Path
import re
import shlex
import shutil
import sys
import tempfile


SOURCE = Path(__file__).resolve().parents[1] / "src"
PROFILE_NAME = "chatgpt-app-secondary"
DESKTOP_NAME = "chatgpt-secondary.desktop"
BACKUP_NAME = "chat-pane-navigator-backup"
COMMENT = "Chat Pane Navigator · 对话目录、全宽阅读与分屏"
LEGACY_FILES = {
    "launch", "prepare.py", "split.py", "panes.js", "secondary-layout.js",
    "secondary-layout.css", "secondary-window.cjs", "secondary-observer.cjs",
}


class InstallError(ValueError):
    """Installing here would overwrite something outside this project."""


def data_home():
    configured = os.environ.get("XDG_DATA_HOME")
    return Path(configured) if configured else Path.home() / ".local" / "share"


def desktop_argument(argument):
    # Desktop Entry string escaping happens before Exec argument unquoting.
    value = str(argument)
    if any(char in value for char in ("\0", "\n", "\r")):
        raise InstallError("A desktop entry cannot contain a newline in an argument")
    escaped = re.sub(r'([\\\"$`])', r'\\\1', value)
    return '"' + escaped.replace("\\", "\\\\").replace("%", "%%") + '"'


def create_desktop(profile, link):
    args = ["/usr/bin/env"]
    for key in ("CODEX_APP_SERVER_WS_URL", "CODEX_SQLITE_HOME", "CODEX_CLI_PATH",
                "CODEX_APP_RUNTIME_CLI_PATH", "OPENAI_API_KEY", "CODEX_API_KEY"):
        args.extend(("-u", key))
    args.extend((
        f"CODEX_HOME={profile / 'codex'}",
        f"CODEX_ELECTRON_USER_DATA_PATH={profile / 'desktop'}",
        "CODEX_APP_SERVER_FORCE_CLI=1",
        str(link / "launch"),
        f"--user-data-dir={profile / 'desktop'}",
    ))
    exec_line = " ".join(desktop_argument(arg) for arg in args)
    return (
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=ChatGPT（独立账号）\n"
        f"Comment={COMMENT}\n"
        f"Exec={exec_line}\n"
        "Icon=chatgpt\n"
        "Terminal=false\n"
        "Categories=Utility;\n"
    )


def owned_entry(original, link):
    group = re.search(r"(?ms)^\[Desktop Entry\]\n.*?(?=^\[|\Z)", original)
    match = re.search(r"(?m)^Exec=(.+)$", group[0]) if group else None
    if not match:
        raise InstallError(f"{DESKTOP_NAME} has no desktop launch command")
    escapes = {"\\": "\\", "s": " ", "n": "\n", "t": "\t", "r": "\r"}
    command = re.sub(r"\\([\\sntr])", lambda item: escapes[item[1]], match[1])
    try:
        args = iter(shlex.split(command))
    except ValueError as error:
        raise InstallError(f"Invalid Exec in {DESKTOP_NAME}") from error
    program = next(args, "")
    if program in ("/usr/bin/env", "env"):
        program = next(args, "")
        while program:
            if program == "--":
                program = next(args, "")
                break
            if program in ("-u", "--unset"):
                next(args, None)
            elif not (program.startswith("--unset=") or program in ("-i", "--ignore-environment")
                      or re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", program)):
                break
            program = next(args, "")
    # shlex decodes quoted backslashes and quotes. Exec also escapes dollars,
    # backticks and literal percent signs in quoted paths.
    program = re.sub(r"\\([$`])", r"\1", program)
    if "%" in program.replace("%%", "") or program.replace("%%", "%") != str(link / "launch"):
        raise InstallError(f"{DESKTOP_NAME} points to an unrelated launcher")
    return group


def update_desktop(original, profile, link):
    """Retain the installed shortcut's name, profile and network settings."""
    if original is None:
        return create_desktop(profile, link)
    group = owned_entry(original, link)
    if re.search(r"(?m)^Comment=", group[0]):
        updated = re.sub(r"(?m)^Comment=.*$", f"Comment={COMMENT}", group[0], count=1)
    else:
        updated = re.sub(r"(?m)^Exec=", f"Comment={COMMENT}\nExec=", group[0], count=1)
    return original[:group.start()] + updated + original[group.end():]


def write_entry(destination, text):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".chat-pane-navigator-") as temp:
        staged = Path(temp) / DESKTOP_NAME
        staged.write_text(text, encoding="utf-8")
        staged.chmod(0o600)
        staged.replace(destination)


def install(data_dir, source=SOURCE):
    data_dir = Path(data_dir)
    source = Path(source).resolve()
    if not os.access(source / "launch", os.X_OK):
        raise InstallError("The source checkout is missing its executable launcher")
    profile = data_dir / PROFILE_NAME
    profile.mkdir(mode=0o700, parents=True, exist_ok=True)
    link = profile / "chat-layout"
    backup = profile / BACKUP_NAME
    desktop = data_dir / "applications" / DESKTOP_NAME
    with (profile / ".chat-pane-navigator.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if desktop.is_symlink():
            raise InstallError(f"Existing desktop entry is a symlink: {desktop}")
        original = desktop.read_text(encoding="utf-8") if desktop.exists() else None
        updated = update_desktop(original, profile, link)
        if link.is_symlink():
            if link.resolve() != source:
                raise InstallError(f"Existing layout link points to a different checkout: {link}")
            if updated != original:
                write_entry(desktop, updated)
            return link, backup if backup.is_dir() else None

        if link.exists() and (not link.is_dir() or not LEGACY_FILES.issubset(
                {item.name for item in link.iterdir()})):
            raise InstallError(f"Existing layout does not match the previous plugin: {link}")

        # Stage the new link first. Restore the previous layout if publishing
        # the desktop entry fails.
        with tempfile.TemporaryDirectory(dir=profile, prefix=".install-") as temp:
            staged_link = Path(temp) / "chat-layout"
            staged_link.symlink_to(source, target_is_directory=True)
            has_legacy = link.exists()
            saved = None
            if has_legacy:
                if backup.exists():
                    raise InstallError(f"A previous migration backup already exists: {backup}")
                saved = Path(temp) / "previous"
                saved.mkdir(mode=0o700)
                if original is not None:
                    write_entry(saved / DESKTOP_NAME, original)
                link.rename(saved / "chat-layout")
                try:
                    saved.rename(backup)
                except OSError:
                    (saved / "chat-layout").rename(link)
                    raise
            try:
                staged_link.replace(link)
                if updated != original:
                    write_entry(desktop, updated)
            except OSError:
                if link.is_symlink() and link.resolve() == source:
                    link.unlink()
                if has_legacy:
                    (backup / "chat-layout").rename(link)
                    backup.rename(saved)
                raise
    return link, backup if has_legacy else None


def rollback(data_dir, source=SOURCE):
    data_dir = Path(data_dir)
    source = Path(source).resolve()
    profile = data_dir / PROFILE_NAME
    link = profile / "chat-layout"
    backup = profile / BACKUP_NAME
    desktop = data_dir / "applications" / DESKTOP_NAME
    with (profile / ".chat-pane-navigator.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not link.is_symlink() or link.resolve() != source:
            raise InstallError("The current installation does not belong to this checkout")
        if desktop.is_symlink():
            raise InstallError(f"Existing desktop entry is a symlink: {desktop}")
        current = desktop.read_text(encoding="utf-8") if desktop.exists() else None
        if current is not None:
            owned_entry(current, link)
        old_layout = backup / "chat-layout"
        old_entry = backup / DESKTOP_NAME
        if not old_layout.is_dir():
            if current is not None and current != create_desktop(profile, link):
                raise InstallError("The desktop entry has local edits")
            desktop.unlink(missing_ok=True)
            link.unlink()
            return link
        previous = old_entry.read_text(encoding="utf-8") if old_entry.is_file() else None
        with tempfile.TemporaryDirectory(dir=profile, prefix=".rollback-") as temp:
            saved_link = Path(temp) / "chat-layout"
            link.rename(saved_link)
            try:
                old_layout.rename(link)
                if previous is None:
                    desktop.unlink(missing_ok=True)
                else:
                    write_entry(desktop, previous)
            except OSError:
                if link.exists():
                    link.rename(old_layout)
                saved_link.rename(link)
                raise
        old_entry.unlink(missing_ok=True)
        backup.rmdir()
    return link


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", choices=("install", "status", "rollback"), default="install")
    args = parser.parse_args()
    try:
        location = data_home()
        if not location.is_absolute():
            raise InstallError("XDG_DATA_HOME must be an absolute path")
        if args.action == "install":
            link, backup = install(location)
            print(f"Chat Pane Navigator: {link} -> {link.resolve()}")
            if backup:
                print(f"Previous layout: {backup}")
        elif args.action == "rollback":
            print(f"Restored previous installation: {rollback(location)}")
        else:
            link = location / PROFILE_NAME / "chat-layout"
            if not link.is_symlink() or link.resolve() != SOURCE:
                print("Chat Pane Navigator is not installed from this checkout")
                return 1
            print(f"Chat Pane Navigator: {link} -> {link.resolve()}")
    except (InstallError, OSError, UnicodeError) as error:
        print(f"Chat Pane Navigator: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

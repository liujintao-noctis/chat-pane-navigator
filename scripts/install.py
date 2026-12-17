#!/usr/bin/env python3
"""Install or restore the Chat Pane Navigator desktop entry for one user."""

import argparse
import fcntl
import os
from pathlib import Path
import re
import shlex
import stat
import sys
import tempfile


SOURCE = Path(__file__).resolve().parents[1] / "src"
PROFILE_NAME = "chatgpt-app-secondary"
DESKTOP_NAME = "chatgpt-secondary.desktop"
BACKUP_NAME = "chat-pane-navigator-backup"
PENDING_NAME = ".pending"
COMMENT = "Chat Pane Navigator · 对话目录、全宽阅读与分屏"
CLEARED_ENV = (
    "CODEX_APP_SERVER_WS_URL", "CODEX_SQLITE_HOME", "CODEX_CLI_PATH",
    "CODEX_APP_RUNTIME_CLI_PATH", "OPENAI_API_KEY", "CODEX_API_KEY",
)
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
    return quote_exec(str(argument).replace("%", "%%"))


def quote_exec(value):
    # Desktop Entry string escaping happens before Exec argument unquoting.
    if value in ("%f", "%F", "%u", "%U", "%i", "%c", "%k"):
        return value
    if any(char in value for char in ("\0", "\n", "\r")):
        raise InstallError("A desktop entry cannot contain a newline in an argument")
    escaped = re.sub(r'([\\\"$`])', r'\\\1', value)
    return '"' + escaped.replace("\\", "\\\\") + '"'


def desktop_command(profile, link, options=(), assignments=(), arguments=(), *, legacy=False):
    settings = {
        "CODEX_HOME": profile / "codex",
        "CODEX_ELECTRON_USER_DATA_PATH": profile / "desktop",
        "CODEX_APP_SERVER_FORCE_CLI": 1,
    }
    command = [desktop_argument("/usr/bin/env"), *map(quote_exec, options)]
    for key in CLEARED_ENV:
        command.extend(map(desktop_argument, ("-u", key)))
    if not legacy:
        settings["XDG_DATA_HOME"] = profile.parent
    for assignment in assignments:
        key = assignment.split("=", 1)[0]
        if key not in settings and key not in CLEARED_ENV:
            command.append(quote_exec(assignment))
    command.extend(desktop_argument(f"{key}={value}") for key, value in settings.items())
    if not legacy:
        # GNU env accepts any operand containing '=' as an assignment.
        command.append(desktop_argument("/bin/sh"))
    command.extend(map(desktop_argument, (link / "launch", f"--user-data-dir={profile / 'desktop'}")))
    arguments = iter(arguments)
    skip_profile_value = False
    for argument in arguments:
        if skip_profile_value:
            skip_profile_value = False
            if not argument.startswith("-"):
                continue
        if argument == "--":
            command.append(argument)
            command.extend(map(quote_exec, arguments))
            break
        if argument == "--user-data-dir":
            skip_profile_value = True
        elif not argument.startswith("--user-data-dir="):
            command.append(quote_exec(argument))
    return " ".join(command)


def create_desktop(profile, link, *, legacy=False):
    return (
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=ChatGPT（独立账号）\n"
        f"Comment={COMMENT}\n"
        f"Exec={desktop_command(profile, link, legacy=legacy)}\n"
        "Icon=chatgpt\n"
        "Terminal=false\n"
        "Categories=Utility;\n"
    )


def owned_entry(original, link):
    groups = list(re.finditer(r"(?m)^[ \t]*\[([^\]\r\n]+)\][ \t]*\r?$", original))
    entries = [index for index, header in enumerate(groups) if header[1] == "Desktop Entry"]
    if len(entries) != 1:
        raise InstallError(f"{DESKTOP_NAME} must have exactly one Desktop Entry group")
    index = entries[0]
    start = groups[index].start()
    end = groups[index + 1].start() if index + 1 < len(groups) else len(original)
    commands = list(re.finditer(r"(?m)^[ \t]*Exec[ \t]*=[ \t]*([^\r\n]*)", original[start:end]))
    if len(commands) != 1:
        raise InstallError(f"{DESKTOP_NAME} must have exactly one Exec key")
    match = commands[0]
    escapes = {"\\": "\\", "s": " ", "n": "\n", "t": "\t", "r": "\r"}
    command = re.sub(r"\\([\\sntr])", lambda item: escapes[item[1]], match[1])
    try:
        args = iter(re.sub(r"\\([$`])", r"\1", arg) for arg in shlex.split(command))
    except ValueError as error:
        raise InstallError(f"Invalid Exec in {DESKTOP_NAME}") from error
    options, assignments = [], []
    program = next(args, "")
    if program in ("/usr/bin/env", "env"):
        program = next(args, "")
        while program:
            if program == "--":
                program = next(args, "")
                break
            if program in ("-u", "--unset"):
                key = next(args, "")
                if key not in CLEARED_ENV:
                    options.extend((program, key))
            elif program.startswith("--unset="):
                if program.split("=", 1)[1] not in CLEARED_ENV:
                    options.append(program)
            elif program in ("-i", "--ignore-environment"):
                options.append(program)
            else:
                break
            program = next(args, "")
        while re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", program):
            assignments.append(program)
            program = next(args, "")
    if program in ("/bin/sh", "/usr/bin/sh"):
        program = next(args, "")
    if "%" in program.replace("%%", "") or program.replace("%%", "%") != str(link / "launch"):
        raise InstallError(f"{DESKTOP_NAME} points to an unrelated launcher")
    return start, end, match, options, assignments, args


def update_desktop(original, profile, link):
    """Retain the installed shortcut's name, profile and network settings."""
    if original is None:
        return create_desktop(profile, link)
    start, end, match, options, assignments, arguments = owned_entry(original, link)
    group = original[start:end]
    command = desktop_command(profile, link, options, assignments, arguments)
    updated = group[:match.start(1)] + command + group[match.end(1):]
    comment = r"(?m)^([ \t]*Comment[ \t]*=[ \t]*)[^\r\n]*"
    if re.search(comment, updated):
        updated = re.sub(comment, lambda match: match[1] + COMMENT, updated, count=1)
    else:
        newline = "\r\n" if "\r\n" in group else "\n"
        updated = updated[:match.start()] + f"Comment={COMMENT}{newline}" + updated[match.start():]
    return original[:start] + updated + original[end:]


def write_entry(destination, text):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".chat-pane-navigator-") as temp:
        staged = Path(temp) / DESKTOP_NAME
        staged.write_text(text, encoding="utf-8")
        staged.chmod(0o600)
        staged.replace(destination)


def read_desktop(path):
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise InstallError(f"Expected a regular desktop entry: {path}")
    return path.read_bytes().decode("utf-8") if path.exists() else None


def validate_backup(backup):
    if backup.is_symlink() or (backup.exists() and not backup.is_dir()):
        raise InstallError(f"Expected a real backup directory: {backup}")
    if not backup.exists():
        return
    for entry in backup.iterdir():
        if entry.is_symlink():
            raise InstallError(f"Migration backup contains a symlink: {entry}")
        if entry.name == "chat-layout" and entry.is_dir():
            check_layout_links(entry)
        elif entry.name not in (DESKTOP_NAME, PENDING_NAME) or not entry.is_file():
            raise InstallError(f"Unexpected migration backup entry: {entry}")


def check_layout_links(directory):
    for entry in directory.iterdir():
        if entry.is_symlink():
            raise InstallError(f"Legacy layout contains a symlink: {entry}")
        if entry.is_dir():
            check_layout_links(entry)


def legacy_layout(link):
    return not link.is_symlink() and link.is_dir() and all((link / name).exists() for name in LEGACY_FILES)


def profile_lock(profile):
    if profile.is_symlink():
        raise InstallError(f"Expected a real profile directory: {profile}")
    fd = os.open(profile / ".chat-pane-navigator.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    lock = os.fdopen(fd, "r+")
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        lock.close()
        raise InstallError(f"Expected a regular lock file in {profile}")
    return lock


def restore_backup(link, backup, desktop, current, source):
    old_layout = backup / "chat-layout"
    if old_layout.is_dir():
        if link.is_symlink():
            if link.resolve() != source:
                raise InstallError(f"Existing layout link points to a different checkout: {link}")
        elif link.exists():
            raise InstallError(f"Existing layout prevents recovery: {link}")
    elif not legacy_layout(link):
        raise InstallError(f"Missing legacy layout for recovery: {backup}")

    previous = read_desktop(backup / DESKTOP_NAME)
    (backup / PENDING_NAME).touch(mode=0o600)
    with tempfile.TemporaryDirectory(dir=link.parent, prefix=".rollback-") as temp:
        if old_layout.is_dir():
            staged_link = Path(temp) / "chat-layout"
            if link.is_symlink():
                link.rename(staged_link)
            try:
                old_layout.rename(link)
            except BaseException:
                if staged_link.is_symlink() and not link.exists() and not link.is_symlink():
                    staged_link.rename(link)
                raise
        if current != previous:
            if previous is None:
                desktop.unlink(missing_ok=True)
            else:
                write_entry(desktop, previous)
        # Retire the metadata as a unit, after the layout and desktop entry are live.
        backup.rename(Path(temp) / "restored")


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
    with profile_lock(profile) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        validate_backup(backup)
        original = read_desktop(desktop)
        updated = update_desktop(original, profile, link)
        if (backup / PENDING_NAME).is_file():
            restore_backup(link, backup, desktop, original, source)
            original = read_desktop(desktop)
            updated = update_desktop(original, profile, link)
        if link.is_symlink():
            if link.resolve() != source:
                raise InstallError(f"Existing layout link points to a different checkout: {link}")
            if updated != original:
                write_entry(desktop, updated)
            return link, backup if backup.is_dir() else None

        if link.exists() and not legacy_layout(link):
            raise InstallError(f"Existing layout does not match the previous plugin: {link}")
        if backup.exists():
            raise InstallError(f"A previous migration backup already exists: {backup}")

        with tempfile.TemporaryDirectory(dir=profile, prefix=".install-") as temp:
            staged_link = Path(temp) / "chat-layout"
            staged_link.symlink_to(source, target_is_directory=True)
            has_legacy = link.exists()
            if has_legacy:
                check_layout_links(link)
                metadata = Path(temp) / "previous"
                metadata.mkdir(mode=0o700)
                if original is not None:
                    write_entry(metadata / DESKTOP_NAME, original)
                (metadata / PENDING_NAME).touch(mode=0o600)
                metadata.rename(backup)
            try:
                if has_legacy:
                    link.rename(backup / "chat-layout")
                staged_link.replace(link)
                if updated != original:
                    write_entry(desktop, updated)
                if has_legacy:
                    (backup / PENDING_NAME).unlink()
            except BaseException:
                if has_legacy:
                    restore_backup(link, backup, desktop, read_desktop(desktop), source)
                elif link.is_symlink() and link.resolve() == source:
                    if read_desktop(desktop) == updated and updated != original:
                        if original is None:
                            desktop.unlink()
                        else:
                            write_entry(desktop, original)
                    link.unlink()
                raise
    return link, backup if has_legacy else None


def rollback(data_dir, source=SOURCE):
    data_dir = Path(data_dir)
    source = Path(source).resolve()
    profile = data_dir / PROFILE_NAME
    link = profile / "chat-layout"
    backup = profile / BACKUP_NAME
    desktop = data_dir / "applications" / DESKTOP_NAME
    with profile_lock(profile) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        validate_backup(backup)
        pending = (backup / PENDING_NAME).is_file()
        if not pending and (not link.is_symlink() or link.resolve() != source):
            raise InstallError("The current installation does not belong to this checkout")
        current = read_desktop(desktop)
        if current is not None:
            owned_entry(current, link)
        if backup.exists():
            restore_backup(link, backup, desktop, current, source)
        else:
            if current is not None and current not in (
                create_desktop(profile, link), create_desktop(profile, link, legacy=True),
            ):
                raise InstallError("The desktop entry has local edits")
            desktop.unlink(missing_ok=True)
            link.unlink()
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

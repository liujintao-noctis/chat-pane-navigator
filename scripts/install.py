#!/usr/bin/env python3
"""Install and manage Chat Pane Navigator for the current Linux desktop user."""

import argparse
from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tarfile
import tempfile
from threading import Thread
from urllib.request import urlopen

PROJECT = "chat-pane-navigator"
REPOSITORY = "liujintao-noctis/chat-pane-navigator"
DESKTOP = "chatgpt.desktop"
DESKTOP_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\.desktop")
MARKER = "X-Chat-Pane-Navigator=true"
VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
EXEC = re.compile(
    r'(?m)^Exec=(?:chatgpt|/usr/bin/chatgpt|/usr/lib/chatgpt/codex-launcher|"/usr/bin/chatgpt")(?=[ \t\r\n]|$)'
)
MAX_PACKAGE = 16 * 1024 * 1024


class InstallError(ValueError):
    pass


def data_home():
    configured = Path(os.environ.get("XDG_DATA_HOME", ""))
    return configured if configured.is_absolute() else Path.home() / ".local/share"


def read_version(source):
    metadata = json.loads((source / "package.json").read_text(encoding="utf-8"))
    if not isinstance(metadata, dict):
        raise InstallError("插件包缺少有效版本号。")
    release = metadata.get("version")
    if metadata.get("name") != PROJECT or not isinstance(release, str) or not VERSION.fullmatch(release):
        raise InstallError("插件包缺少有效版本号。")
    return release


def installed_version(location):
    current = location / PROJECT / "current"
    return read_version(current) if current.is_symlink() else None


@contextmanager
def locked_install(location):
    root = location / PROJECT
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if root.is_symlink() or root.stat().st_uid != os.getuid():
        raise InstallError("插件安装目录必须属于当前用户。")
    fd = os.open(root / ".install-lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield root


def publish(path, text, *, exclusive=False, mode=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".cpn-") as temp:
        temp_file = Path(temp) / path.name
        temp_file.write_text(text, encoding="utf-8")
        if mode is not None:
            temp_file.chmod(mode)
        if exclusive:
            os.link(temp_file, path)
        else:
            temp_file.replace(path)


def desktop_entry(location):
    return location / "applications" / DESKTOP


def launcher(root):
    return root / "current/src/launch"


def quote_exec(path):
    argument = str(path)
    if any(c in argument for c in "\r\n\0"):
        raise InstallError("桌面入口路径包含无效字符。")
    argument = argument.replace("%", "%%")
    argument = re.sub(r'([\\"$`])', r'\\\1', argument)
    return '"' + argument.replace("\\", "\\\\") + '"'


def desktop_sections(text):
    groups = list(re.finditer(r"(?m)^\[Desktop Entry\][ \t]*$", text))
    if len(groups) != 1:
        raise InstallError("ChatGPT 桌面入口必须有一个 Desktop Entry 段。")
    end = groups[0].end()
    entry, boundary, actions = text[end:].partition("\n[")
    return text[:end] + "\n", entry.strip("\n"), (("[" + actions) if boundary else "").rstrip()


def refresh_gnome_shortcut(location, old_id, new_id):
    """Give an existing custom launcher a fresh application ID."""
    if old_id == new_id or any(name == DESKTOP or not DESKTOP_ID.fullmatch(name) for name in (old_id, new_id)):
        raise InstallError("请提供两个不同的自定义 .desktop 文件名。")
    directory = location / "applications"
    old, new = directory / old_id, directory / new_id
    with locked_install(location):
        if old.is_symlink() or not old.is_file():
            raise InstallError(f"找不到普通桌面入口文件 {old}。")
        mode = stat.S_IMODE(old.stat().st_mode)
        original = old.read_text(encoding="utf-8")
        header, entry, actions = desktop_sections(original)
        lines = entry.splitlines()
        command = [line for line in lines if re.match(r"^Exec[ \t]*=", line)]
        if "Type=Application" not in lines or len(command) != 1 or not command[0].partition("=")[2].strip():
            raise InstallError("自定义桌面入口必须包含一个有效的应用启动命令。")

        def with_fields(fields):
            kept = [line for line in lines if line.partition("=")[0].strip() not in fields]
            kept.extend(f"{key}={value}" for key, value in fields.items())
            suffix = f"\n\n{actions}" if actions else ""
            return header + "\n".join(kept) + suffix + "\n"

        # A fresh ID bypasses the desktop shell's cached Exec. Keep both the
        # existing command and its window class so profiles stay isolated.
        refreshed = with_fields({"NoDisplay": "false", "Hidden": "false", "DBusActivatable": "false"})
        retired = with_fields({"NoDisplay": "true"})
        created = not new.exists() and not new.is_symlink()
        if not created and (new.is_symlink() or not new.is_file() or new.read_text(encoding="utf-8") != refreshed):
            raise InstallError(f"桌面入口 {new} 已被其他配置占用。")
        if created:
            publish(new, refreshed, exclusive=True, mode=mode)
        try:
            if retired != original:
                publish(old, retired, mode=mode)
        except BaseException:
            if (created and old.read_text(encoding="utf-8") == original and not new.is_symlink()
                    and new.is_file() and new.read_text(encoding="utf-8") == refreshed):
                new.unlink()
            raise


def is_managed(text, root):
    _, entry, _ = desktop_sections(text)
    lines = entry.splitlines()
    command = "Exec=" + quote_exec(launcher(root))
    exec_lines = [line for line in lines if re.match(r"^Exec[ \t]*=", line)]
    return (MARKER in lines and len(exec_lines) == 1
            and (exec_lines[0] == command or exec_lines[0].startswith((command + " ", command + "\t"))))


def stock_entry(location):
    candidates = os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share"
    for directory in candidates.split(":"):
        base = Path(directory)
        candidate = base / "applications" / DESKTOP
        if base.is_absolute() and base != location and candidate.is_file():
            return candidate.read_text(encoding="utf-8")
    raise InstallError("未找到受支持的 ChatGPT 桌面入口。")


def managed_entry(stock, root):
    header, entry, actions = desktop_sections(stock)
    entry, count = EXEC.subn(lambda _: "Exec=" + quote_exec(launcher(root)), entry)
    if count != 1:
        raise InstallError("ChatGPT 桌面入口的启动命令不受支持。")
    entry = re.sub(r"(?m)^DBusActivatable=true$", "DBusActivatable=false", entry)
    action_id = "ChatPaneNavigator"
    if re.search(rf"(?m)^\[Desktop Action {action_id}\][ \t]*$", actions):
        raise InstallError("ChatGPT 桌面入口已使用插件管理操作名。")
    if re.search(r"(?m)^Actions=", entry):
        entry = re.sub(r"(?m)^(Actions=[^\r\n]*?);?$", lambda match: match[1].rstrip(";") + ";" + action_id + ";", entry)
    else:
        entry += "\nActions=" + action_id + ";"
    actions = EXEC.sub(lambda _: "Exec=" + quote_exec(launcher(root)), actions)
    if actions:
        entry += "\n\n" + actions
    return (header + MARKER + "\n" + entry + f"\n\n[Desktop Action {action_id}]\nName=Chat Pane Navigator\n"
            f"Name[zh_CN]=插件管理\nExec={quote_exec(launcher(root))} --cpn-manage\n")


def existing_desktop(location, root):
    desktop = desktop_entry(location)
    if desktop.is_symlink() or (desktop.exists() and not desktop.is_file()):
        raise InstallError("现有 ChatGPT 入口不是普通文件。")
    if not desktop.exists():
        return None
    text = desktop.read_text(encoding="utf-8")
    if not is_managed(text, root):
        raise InstallError(f"桌面入口已有本地配置，请先处理 {desktop}。")
    return text


def copy_release(source, destination):
    destination.mkdir()
    shutil.copy2(source / "package.json", destination)
    shutil.copytree(source / "src", destination / "src", ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    (destination / "scripts").mkdir()
    shutil.copy2(source / "scripts/install.py", destination / "scripts/install.py")
    if not os.access(destination / "src/launch", os.X_OK):
        raise InstallError("插件包缺少可执行的启动脚本。")


def install(source, location, *, updating_from=None):
    source = Path(source).resolve()
    release = read_version(source)
    with locked_install(location) as root:
        desktop = desktop_entry(location)
        original = existing_desktop(location, root)
        current = root / "current"
        if current.exists() and not current.is_symlink():
            raise InstallError("当前版本路径已被占用。")
        previous = os.readlink(current) if current.is_symlink() else None
        if updating_from is not None and installed_version(location) != updating_from:
            raise InstallError("已安装版本在下载期间发生变化，请重新检查。")
        if previous and current.resolve() == source:
            if original is None:
                publish(desktop, managed_entry(stock_entry(location), root))
            return release
        updated = managed_entry(stock_entry(location), root)
        release_dir = Path(tempfile.mkdtemp(prefix=f"release-{release}-", dir=root))
        payload = release_dir / "payload"
        payload_real = payload.resolve()
        try:
            copy_release(source, payload)
            with tempfile.TemporaryDirectory(dir=root, prefix=".switch-") as temp:
                pointer = Path(temp) / "current"
                pointer.symlink_to(payload, target_is_directory=True)
                try:
                    pointer.replace(current)
                    if updated != original:
                        publish(desktop, updated)
                except BaseException:
                    if current.is_symlink() and current.resolve() == payload_real:
                        if previous is None:
                            current.unlink()
                        else:
                            pointer.symlink_to(previous)
                            pointer.replace(current)
                    if (updated != original and desktop.is_file() and not desktop.is_symlink()
                            and desktop.read_text(encoding="utf-8") == updated):
                        if original is None:
                            desktop.unlink()
                        else:
                            publish(desktop, original)
                    raise
        except BaseException:
            if not current.is_symlink() or current.resolve() != payload_real:
                shutil.rmtree(release_dir)
            raise
    return release


def uninstall(location):
    with locked_install(location) as root:
        desktop = desktop_entry(location)
        original = existing_desktop(location, root)
        current = root / "current"
        if not current.is_symlink() and original is None:
            return
        with tempfile.TemporaryDirectory(dir=root, prefix=".remove-") as temp:
            staged = Path(temp) / "current"
            if current.is_symlink():
                current.rename(staged)
            try:
                if original is not None:
                    desktop.unlink()
            except OSError:
                if staged.is_symlink():
                    staged.rename(current)
                raise
            for release in root.glob("release-*"):
                if release.is_dir() and not release.is_symlink() and (release / "payload/package.json").is_file():
                    shutil.rmtree(release)


def fetch(url, limit):
    with urlopen(url, timeout=20) as response:
        if not response.geturl().startswith("https://"):
            raise InstallError("下载链接发生了无效重定向。")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise InstallError("发布文件超出大小限制。")
        return data


def newer_release(installed):
    url = f"https://api.github.com/repos/{REPOSITORY}/releases/latest"
    info = json.loads(fetch(url, 128 * 1024))
    if not isinstance(info, dict):
        raise InstallError("发布信息格式无效。")
    tag = info.get("tag_name", "")
    if not isinstance(tag, str) or not tag.startswith("v") or not VERSION.fullmatch(tag[1:]):
        raise InstallError("发布版本号无效。")
    if tuple(map(int, tag[1:].split("."))) <= tuple(map(int, installed.split("."))):
        return None
    return tag


def package_name(tag):
    return f"{PROJECT}-{tag}-linux-x11.tar.gz"


def unpack_release(path, directory, tag):
    package_prefix = f"{PROJECT}-{tag}"
    unpacked = 0
    with tarfile.open(path, "r:gz") as archive:
        for member in archive:
            components = PurePosixPath(member.name).parts
            if not components or components[0] != package_prefix or ".." in components:
                raise InstallError("插件包包含无效路径。")
            relative = components[1:]
            if member.isdir():
                continue
            if not member.isfile():
                raise InstallError("插件包包含未支持的文件类型。")
            if relative not in (("package.json",), ("scripts", "install.py")) and relative[:1] != ("src",):
                continue
            unpacked += member.size
            if unpacked > MAX_PACKAGE:
                raise InstallError("解包大小超出限制。")
            destination = directory.joinpath(*relative)
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, destination.open("xb") as output:
                shutil.copyfileobj(source, output)
            if relative == ("src", "launch"):
                destination.chmod(0o755)
    if read_version(directory) != tag[1:]:
        raise InstallError("插件包版本与发布版本不一致。")


def update(location, installed, tag):
    asset = package_name(tag)
    base = f"https://github.com/{REPOSITORY}/releases/download/{tag}/{asset}"
    checksum = fetch(base + ".sha256", 1024).decode("ascii").split()
    if len(checksum) != 2 or checksum[1] != asset or not re.fullmatch(r"[0-9a-f]{64}", checksum[0]):
        raise InstallError("发布包校验文件无效。")
    package = fetch(base, MAX_PACKAGE)
    if sha256(package).hexdigest() != checksum[0]:
        raise InstallError("发布包 SHA-256 校验失败。")
    with tempfile.TemporaryDirectory(prefix="cpn-update-") as temp:
        directory = Path(temp)
        archive = directory / asset
        archive.write_bytes(package)
        unpack_release(archive, directory, tag)
        return install(directory, location, updating_from=installed)


def manage_graphically(location, running_version):
    import gi

    gi.require_version("Gtk", "3.0")
    from gi.repository import GLib, Gtk

    version = installed_version(location)
    if not version:
        raise InstallError("未安装插件。")
    dialog = Gtk.Dialog(title="Chat Pane Navigator")
    dialog.set_default_size(420, -1)
    dialog.add_button("关闭", Gtk.ResponseType.CLOSE)
    dialog.add_button("检查更新", 1)
    dialog.add_button("更新", 2)
    dialog.add_button("卸载", 3)
    dialog.set_response_sensitive(2, False)
    version_label = Gtk.Label(label=f"已安装 v{version}", xalign=0)
    notice = Gtk.Label(xalign=0, wrap=True, max_width_chars=44)
    if running_version and version != running_version:
        notice.set_text(f"当前运行 v{running_version}。重新启动 ChatGPT 后加载 v{version}。")
    content = dialog.get_content_area()
    content.set_border_width(16)
    content.set_spacing(12)
    content.add(version_label)
    content.add(notice)
    tag = None
    busy = False

    def finish(response, result, error):
        nonlocal busy, version, tag
        busy = False
        if error:
            notice.set_text(str(error))
        elif response == 1:
            tag = result
            notice.set_text(f"发现 {tag}。" if tag else "已是最新版本。")
        elif response == 2:
            version = result
            tag = None
            version_label.set_text(f"已安装 v{version}")
            notice.set_text("更新完成，退出并重新打开 ChatGPT 后生效。")
        elif response == 3:
            version = None
            version_label.set_text("插件已卸载")
            notice.set_text("退出 ChatGPT 后重新打开，恢复原有桌面入口。")
        dialog.set_response_sensitive(1, bool(version))
        dialog.set_response_sensitive(2, bool(version and tag))
        dialog.set_response_sensitive(3, bool(version))

    def run(response, action):
        try:
            result = action()
        except (OSError, ValueError, tarfile.TarError) as error:
            GLib.idle_add(finish, response, None, error)
        else:
            GLib.idle_add(finish, response, result, None)

    def respond(_dialog, response):
        nonlocal busy
        if response < 0:
            if not busy:
                Gtk.main_quit()
            return
        if busy:
            return
        if response == 3:
            confirm = Gtk.MessageDialog(transient_for=dialog, modal=True, message_type=Gtk.MessageType.QUESTION,
                                        buttons=Gtk.ButtonsType.OK_CANCEL, text="卸载 Chat Pane Navigator？")
            answer = confirm.run()
            confirm.destroy()
            if answer != Gtk.ResponseType.OK:
                return
        actions = {1: lambda: newer_release(version), 2: lambda: update(location, version, tag),
                   3: lambda: uninstall(location)}
        busy = True
        for button in (1, 2, 3):
            dialog.set_response_sensitive(button, False)
        notice.set_text("正在处理…")
        Thread(target=run, args=(response, actions[response]), daemon=True).start()

    dialog.connect("response", respond)
    dialog.show_all()
    Gtk.main()
    dialog.destroy()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", default="install", choices=(
        "install", "status", "check", "update", "uninstall", "rollback", "gui", "refresh-gnome-shortcut",
    ))
    parser.add_argument("desktop_ids", nargs="*", metavar="DESKTOP_ID")
    parser.add_argument("--running-version")
    args = parser.parse_args()
    if args.action == "refresh-gnome-shortcut":
        if len(args.desktop_ids) != 2:
            parser.error("refresh-gnome-shortcut 需要旧、新两个 .desktop 文件名")
    elif args.desktop_ids:
        parser.error("只有 refresh-gnome-shortcut 接受桌面入口文件名")
    location = data_home()
    try:
        if args.action == "install":
            print(f"已安装 {PROJECT} v{install(Path(__file__).resolve().parents[1], location)}。重新启动 ChatGPT 后生效。")
        elif args.action in ("uninstall", "rollback"):
            uninstall(location)
            print("插件已卸载。重新启动 ChatGPT 后生效。")
        elif args.action == "gui":
            manage_graphically(location, args.running_version)
        elif args.action == "refresh-gnome-shortcut":
            refresh_gnome_shortcut(location, *args.desktop_ids)
            print(f"已注册 {args.desktop_ids[1]}。完全退出客户端后，从应用菜单重新打开。")
        else:
            version = installed_version(location)
            if not version:
                raise InstallError("未安装插件。")
            print(f"{PROJECT} v{version}")
            if args.action in ("check", "update"):
                tag = newer_release(version)
                if tag and args.action == "update":
                    print(f"已更新到 v{update(location, version, tag)}。重新启动 ChatGPT 后生效。")
                else:
                    print(f"发现 {tag}。" if tag else "已是最新版本。")
    except (OSError, ValueError, tarfile.TarError) as error:
        print(f"{PROJECT}: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

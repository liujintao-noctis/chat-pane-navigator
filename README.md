# Chat Pane Navigator

Chat Pane Navigator 为 ChatGPT 桌面端添加对话目录、全宽阅读和双对话分屏。安装后继续从系统应用菜单打开 **ChatGPT**，并沿用客户端的登录状态和配置。

## 功能

- 目录支持搜索提问和回复标题、折叠子标题、定位章节。可调整目录字号、文字颜色和行距。
- 两条对话可在同一窗口左右或上下排列，各自滚动和输入。可以从会话列表的右键菜单打开第二栏。
- 拖动聊天标题或其所在顶栏的空白区域可移动任一窗格。拖动时会显示标题浮标和目标区域，松手后才调整布局。拖到另一栏的标题区可交换位置，拖到正文边缘可改为左右或上下分屏。按 Esc 取消，工具栏上的手柄也支持鼠标和方向键。
- 两个窗格都提供关闭按钮。关闭其中一栏后，剩下的对话占满窗口。含草稿、附件或正在生成回复的窗格会保留并提示。
- 分界线悬停时显示。拖动时用预览线指示新位置，松手后调整大小，双击恢复均分。「收起分屏」保留两栏的草稿和阅读位置。

## 安装

当前支持安装在系统路径 `/usr/lib/chatgpt` 的 ChatGPT Linux deb 和 X11 会话。测试环境为 Ubuntu 22.04，客户端版本为 `26.1212.42035`。Windows、macOS、原生 Wayland 和其他安装格式暂时没有适配。

1. 从 [GitHub Releases](https://github.com/liujintao-noctis/chat-pane-navigator/releases/latest) 下载 `chat-pane-navigator-v*-linux-x11.tar.gz` 及其 `.sha256` 文件。
2. 安装依赖并解压。在解压后的目录运行安装脚本。

   ```sh
   sudo apt install bubblewrap libxcb1 python3 python3-gi gir1.2-gtk-3.0 gir1.2-wnck-3.0
   sha256sum -c chat-pane-navigator-v0.2.0-linux-x11.tar.gz.sha256
   tar -xzf chat-pane-navigator-v0.2.0-linux-x11.tar.gz
   cd chat-pane-navigator-v0.2.0
   python3 scripts/install.py
   ```

3. 退出 ChatGPT 后，从系统应用菜单重新打开 **ChatGPT**。

安装为当前用户设置桌面入口。在终端直接运行 `/usr/bin/chatgpt` 会按系统包的原有路径启动。如果客户端升级后资源结构超出当前支持范围，应用菜单会回到标准界面。客户端已有自定义的用户级 `chatgpt.desktop` 时，安装器会提示冲突。

### GNOME 自定义快捷方式

如果终端能用更新后的启动脚本正常打开客户端，但 GNOME 应用菜单仍按旧命令启动，可以给已配置的自定义快捷方式注册一个新的桌面 ID。两个参数都是用户应用目录下的文件名，通常位于 `~/.local/share/applications`。

```sh
python3 scripts/install.py refresh-gnome-shortcut chatgpt-profile.desktop chatgpt-profile-gnome.desktop
```

新快捷方式沿用原有名称、`Exec` 命令、代理参数和窗口标识，并隐藏旧的菜单项。完全退出客户端后，再从应用菜单点击原名称即可使用新入口。

## 查看版本、更新和卸载

在对话工具栏打开「分屏 → 插件管理」。也可在支持桌面操作的桌面环境中，右键应用菜单中的 **ChatGPT**，打开「插件管理」。窗口显示已安装版本，可检查更新、安装更新和卸载。操作完成后重新启动 ChatGPT 生效。

命令行也可执行同样的操作。自定义了 `XDG_DATA_HOME` 时，使用该路径下的安装目录。

```sh
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/chat-pane-navigator/current/scripts/install.py" status
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/chat-pane-navigator/current/scripts/install.py" update
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/chat-pane-navigator/current/scripts/install.py" uninstall
```

发布包只包含项目代码和文档。安装器在本机读取客户端资源，运行时按客户端原有设置加载用户资料。卸载时撤回用户级启动入口，删除已安装的插件版本。

## 开发与验证

需要 Python 3.10+ 和 Node.js 22+。运行时无需 npm 依赖。

```sh
npm run check
npm test
```

| 路径 | 职责 |
| --- | --- |
| `src/renderer/` | 目录、全宽、窗格交互和样式 |
| `src/electron/` | 窗口配对、几何消息、草稿检查和关闭 |
| `src/split.py`、`src/pane_geometry.py`、`src/x11_pane.py` | X11 裁剪、焦点和窗口层级 |
| `src/launch`、`src/prepare.py` | 启动和构建客户端资源缓存 |
| `scripts/install.py`、`tests/` | 安装维护和回归测试 |

[架构与实机验收](docs/architecture.md) · [贡献指南](CONTRIBUTING.md) · [版本记录](CHANGELOG.md)

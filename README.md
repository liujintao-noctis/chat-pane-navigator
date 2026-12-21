# Chat Pane Navigator

Chat Pane Navigator 为 ChatGPT 桌面端添加对话目录、全宽阅读和多窗格分屏。安装后继续从系统应用菜单打开 **ChatGPT**，并沿用客户端的登录状态和配置。

## 功能

- 目录支持搜索提问和回复标题、折叠子标题、定位章节。可调整目录字号、文字颜色和行距。
- 每个窗口最多可排列八个窗格，各自滚动和输入。可以从会话列表右键向右或向下打开。空间收窄后，目录、分屏、字号和 Codex 额度入口收进标题栏的「⋯」。
- 拖动聊天标题、顶栏空白或手柄可移动窗格。目标边缘显示停靠后的整组布局，同一窗口的中央显示交换预览，拖到桌面时显示独立窗的边界。松手应用，按 Esc 取消。手柄也支持用方向键移动窗格。
- 两个窗格都提供关闭按钮。关闭其中一栏后，剩下的对话占满窗口。含草稿、附件或正在生成回复的窗格会保留并提示。
- 分界线常态为细线，悬停时显示手柄。拖动时预览新位置和比例，松手后调整大小，双击恢复均分。「收起分屏」保留草稿和阅读位置。
- 「分屏」菜单提供专注当前窗格和撤销最近一次布局操作。撤销拆分沿用草稿、附件和运行任务的关闭保护。
- 已接入项目的独立账号可从「分屏 → 工作区」保存命名布局。恢复时打开新窗口，只先打开活动会话，其余会话点开加载。原窗口和草稿保留。
- 阅读功能包括代码换行、展开宽内容、查找当前窗格已加载正文和会话书签。Codex 的「回复优先」只折叠受支持的已成功工具输出，活动任务和审批仍会显示。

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

### 独立桌面账号切换

ChatGPT Linux `26.1212.42035` 的独立启动入口可启用左下角个人资料菜单中的「切换账户」。已有独立启动器可设置 `CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT` 为其专用目录。该目录及其 `codex`、`desktop` 子目录必须为当前用户所有的私有目录。启动器分别使用它们作为 `CODEX_HOME` 和 `CODEX_ELECTRON_USER_DATA_PATH`，并设置 `CODEX_APP_SERVER_FORCE_CLI=1`。默认桌面入口继续使用原有登录流程。

切换器通过 GNOME Secret Service 加密保存登录，需要 `secret-tool`（Ubuntu 对应 `libsecret-tools`）。点击「添加账户」会在专用 Chrome 或 Chromium 资料目录中打开官方登录页。登录后可从同一菜单切换已保存的账号。本地工作区跟随桌面资料目录，云端聊天跟随当前账号。

要轮流接手原会话，独立启动器可配置 `CHAT_PANE_NAVIGATOR_CLI_PROJECT` 为一个本地项目的绝对路径，并配置 `CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME` 为主 CLI 的 `~/.codex` 绝对路径。独立桌面端继续使用自己的登录目录。共用存储包含主 CLI 的 SQLite 会话数据库、会话文件和原生写入锁。原生「最近」和「搜索」可能显示其他项目的会话，额度切换按配置的项目路径限定。

共用模式下，一端新建或分出的 Codex 会话，在另一端可沿用该会话的 ID 打开。消息、归档和恢复写入同一存储。由 CLI 更新的会话可能需要刷新桌面侧栏或重新搜索。更新后首次启动会保留独立桌面原有的本地会话目录，并修正可确认指向主 CLI 会话文件的旧路径。

从桌面「在新工作树中创建聊天分支」时，默认工作树目录位于独立桌面资料中，桌面和主 CLI 均可访问。已配置自定义工作树目录时，客户端沿用原设置。

退出 CLI 中打开的那条会话后，从桌面端的最近会话或搜索直接打开原话题。桌面端切走后，配置的项目目录及其关联 Git 工作树里的空闲会话会自动释放写入锁，几秒后可从 CLI 继续。仍在其他窗口打开或任务尚未结束的会话会继续保留。两端续聊都写入同一个会话 ID，并使用当前端的账号和额度。

在独立桌面端打开已接入项目的 Codex 会话后，可从个人资料菜单的「Codex 额度来源」在独立桌面账号和主 CLI 账号之间切换。默认使用独立桌面账号。切换适用于当前会话，通过原生写入锁交接同一个会话 ID。使用主 CLI 额度时，主 CLI 的本地 App Server 需要已运行且已登录。完成当前任务，并离开同一会话的其他视图后再切换。普通 Chat 与桌面个人资料继续使用独立登录。

主 CLI 后端断开时，仍可手动将会话切回独立桌面账号。重新打开会话时，客户端会按原有流程等待写入锁。

标题旁显示当前会话的额度来源。选择保存在本机独立桌面资料中，从「最近」或「搜索」重新打开同一会话时会恢复。输入框的「状态」命令显示当前来源的额度和重置时间，额度窗口以对应后端返回的信息为准。

主 CLI 会话的斜杠菜单提供「主 CLI 用量」。发布聊天快照、反馈、导入 ChatGPT 记忆以及新建页面、演示文稿等桌面账号服务出现在独立账号模式。模型、推理、速度、MCP 和会话操作按当前执行后端提供，菜单可随模型与会话状态变化。

### 桌面与 CLI 编辑接力

打开共用会话即可阅读历史。开始在桌面输入或点击「接手编辑」时取得编辑权。任务运行时，另一端仍可查看进度。桌面保留输入框里的草稿，点击「交还编辑权」可以在空闲时把编辑权交给另一端。

CLI 接力连接关闭后，已经提交的任务可在后台继续运行。桌面可以立即写草稿，待任务结束后发送。

如果桌面显示「已在另一个应用中打开」，CLI 退出并释放原生写锁后，当前可见的桌面会话会自动重试，恢复输入框。

需要在 CLI 侧也校验发送权限时，从运行中的独立桌面端连接本地接力入口。Linux 需要安装 `node-ws`。在本仓库运行下列命令打开新的 CLI 会话。

```sh
./src/codex-handoff resume <会话ID>
```

CLI 仍使用原有 TUI，提交时由接力入口检查编辑权。已经运行的主 CLI 连接可以继续使用。只有通过接力入口连接的 CLI 会话参与这项校验。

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

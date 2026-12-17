# Chat Pane Navigator

**对话分屏导航**为 Linux X11 上的 ChatGPT 桌面端提供目录、全宽阅读与双对话分屏。它使用独立桌面入口和本机生成的显示资源层。

## 功能

- 从对话提问和回复标题生成目录，支持搜索、按提问查看、展开子标题及定位。
- 在目录右上角打开「外观」，可调整目录字号、文字颜色和行距，也可恢复默认设置。选项保存在独立客户端中，并同步到两个分屏的目录。
- 切换正文全宽或标准宽度。
- 把两个独立对话放在同一窗口内，可左右或上下分屏。两栏各自可以滚动和输入。
- 从主侧栏右键打开对话，或用第二栏的「选择对话」指定目标。
- 分界线平时隐藏，悬停时显示。拖动显示预览，松手后排版。按 Esc 取消，双击恢复均分。
- 「收起分屏」会保留副窗和阅读位置。分屏菜单里的「关闭副窗并释放内存」会关闭副窗，副窗存在待发送内容或正在生成回复时会提示保留。已保存的对话可以从侧栏再次打开。

## 安装

当前已验证 Ubuntu 22.04、GNOME X11、ChatGPT Linux deb `26.1212.42035`。需要已安装的 ChatGPT 桌面端及以下系统依赖。

```sh
sudo apt install bubblewrap libxcb1 python3 python3-gi gir1.2-gtk-3.0 gir1.2-wnck-3.0
python3 scripts/install.py
```

安装后从应用菜单启动 **ChatGPT（独立账号）**。运行中的窗口会在下次启动时加载新版本。初次启动独立入口后，按客户端提示登录所需账号。

已有独立入口时，安装器保留原启动参数，将旧插件保存到应用数据目录的 `chat-pane-navigator-backup/`，并把安装入口指向本仓库的 `src/`。独立账号的客户端配置与 CLI 配置分别位于 `chatgpt-app-secondary/desktop/` 和 `chatgpt-app-secondary/codex/`，以 `$XDG_DATA_HOME` 或默认的 `~/.local/share/` 为根目录。

```sh
python3 scripts/install.py status
python3 scripts/install.py rollback
```

`rollback` 恢复迁移前的插件和入口。全新安装时，它移除本项目生成的目录链接与桌面入口，保留账号数据。执行回滚后重新打开桌面端。

## 开发与验证

Python 3.10+ 和 Node.js 22+ 即可运行本地检查。测试使用临时目录、合成 ASAR 和窗口消息，运行时无需 npm 依赖。

```sh
npm run check
npm test
```

| 路径 | 职责 |
| --- | --- |
| `src/renderer/` | 对话目录、工具栏、双栏交互和视觉样式 |
| `src/electron/` | 独立窗口配对、几何消息和焦点同步 |
| `src/split.py`、`src/pane_geometry.py`、`src/x11_pane.py` | X11 子窗口、裁剪区域、焦点与窗口层级 |
| `src/launch`、`src/prepare.py` | 启动、检测资源结构和生成本机缓存 |
| `scripts/`、`tests/` | 安装、回滚、语法检查和回归测试 |

客户端版本升级后，会根据新安装包重新构建资源。资源格式暂时无法识别时，独立入口会启动标准界面。缓存默认位于 `~/.cache/chat-pane-navigator/`，配置了 `XDG_CACHE_HOME` 时以该路径为根目录。Windows、macOS 和原生 Wayland 未纳入当前支持范围。

仓库仅包含本项目的源码、文档和测试。安装和运行所需的 ChatGPT 资源由已安装客户端提供。项目暂未选定开源许可证。

[架构与实机验收](docs/architecture.md) · [贡献指南](CONTRIBUTING.md) · [版本记录](CHANGELOG.md)

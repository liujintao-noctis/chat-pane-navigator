# 贡献指南

从 `main` 开发分支，每次提交围绕一项改动。提交信息建议使用 `[area] 简要描述`，例如 `[layout] 修复上下分屏输入框定位`。

提交前执行 `npm run check` 和 `npm test`。与客户端 DOM、窗口生命周期或 X11 相关的修改，请按 [实机验收](docs/architecture.md) 复测，并在 PR 中记录客户端版本和结果。

接口、依赖、安装或回滚流程发生变化时，同步更新文档。发布版本时更新 `package.json`、`package-lock.json` 和 `CHANGELOG.md`，通过 CI 后使用 `v主版本.次版本.补丁版本` 标签。

发布包以已验收的 Git 标签生成。将下面的 `tag` 改为要发布的版本，上传压缩包和校验文件到对应 GitHub Release。

```sh
tag=v0.2.0
git archive --prefix="chat-pane-navigator-$tag/" "$tag" | gzip -n > "chat-pane-navigator-$tag-linux-x11.tar.gz"
sha256sum "chat-pane-navigator-$tag-linux-x11.tar.gz" > "chat-pane-navigator-$tag-linux-x11.tar.gz.sha256"
```

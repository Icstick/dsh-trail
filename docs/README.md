# docs 索引

> **代码与测试永远压过文档**；对不上时以源码和测试为准，然后同步修正文档。

## 文档清单

| 文档 | 内容说明 |
|---|---|
| [../README.md](../README.md) | 用户使用指南：安装、独立可执行文件、连接方式、TUI 快捷键与命令、配置参考与安全边界 |
| [../CHANGELOG.md](../CHANGELOG.md) | 各版本变更记录与发布说明 |
| [state.md](state.md) | 当前实现现状：功能清单、模块结构、离线/集成测试覆盖与已知边界 |
| [daemon-plan.md](daemon-plan.md) | `serve` 常驻缓存与多端设计：排他锁、`Named Pipe`/`UDS` + `nonce` 控制端点、流式缓存压缩与 `deploy/` 托管模板 |
| [review-20261202-workbench-polish.md](review-20261202-workbench-polish.md) | `feat/workbench-polish` 的验收指引：六个 commit、一分钟自验三项、已知尾巴与合并命令 |
| [gemini-blueprint-review-20261202.md](gemini-blueprint-review-20261202.md) | 对灯那边 Gemini 升级蓝图的核对：它读的是旧快照、哪些诊断仍成立、哪三条判断我用实测推翻、并进 backlog 的增量 |
| [plan-20261202-backlog.md](plan-20261202-backlog.md) | 待做清单：底座（行差分 / 同步输出 / 动画时钟 / Kitty / OSC 11）、美术规则与四处动效、文件与 git 面板三期、债与排序 |
| [tui-research-review-20261202.md](tui-research-review-20261202.md) | 对照 2026 TUI 生态调研报告的阅读结论：哪些能拿（同步输出 / Kitty 键盘 / 行差分 / 表面层级）、哪些不适用（换框架）、实测帧字节数 |

## 分支约定

`master` 是共享基线，两边都在上面推进；**每个任务开一个短分支**，做完合回来、合完删掉。

```bash
git switch -c fix/<一句话>        # 短分支
# ... 改、测、提交 ...
git switch master && git merge --ff-only <分支>
git branch -d <分支>
```

- 分支名用 `feat/` `fix/` `docs/` `chore/` 前缀，后面跟一句能看懂的话。
- 合并前先 `npm test` 全绿；跨平台改动在 Windows 和 Linux 都跑一次。
- **不要把已推送的历史改写掉**（`rebase` / `amend` 之后别 `push --force`）——另一台机器可能已经拉到旧的了。
- 本地和远端分叉时，先 `git fetch` 看清是谁推了什么，再决定合还是退。

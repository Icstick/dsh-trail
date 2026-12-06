# docs 索引

> **代码与测试永远压过文档**；对不上时以源码和测试为准，然后同步修正文档。

## 文档清单

| 文档 | 内容说明 |
|---|---|
| [../README.md](../README.md) | 用户使用指南：安装、独立可执行文件、连接方式、TUI 快捷键与命令、MCP 服务端、配置参考与安全边界 |
| [../CHANGELOG.md](../CHANGELOG.md) | 各版本变更记录与发布说明 |
| [state.md](state.md) | 当前实现现状：0.4.0 新增、模块结构、测试覆盖与已知边界 |
| [visual-rules.md](visual-rules.md) | TUI 六条视觉规则：三级表面、焦点边框、强调色三用、符号单格宽度、四级色彩降级与预设体系 |
| [backlog.md](backlog.md) | 待做清单：渲染底座（帧预算 / 滚动区域）、视觉规则、文件与 git 面板三期、债、不做清单 |
| [roadmap-v0.5.md](roadmap-v0.5.md) | v0.5.0 全线详尽实施计划：Phase 1–6 分阶段拆分、文件落点、风险与验收判据 |
| [daemon-plan.md](daemon-plan.md) | `serve` 常驻缓存与多端设计：排他锁、`Named Pipe`/`UDS` + `nonce` 控制端点、流式缓存压缩与 `deploy/` 托管模板 |
| [../CONTEXT.md](../CONTEXT.md) | 领域词汇表、核心概念关系与术语消歧 |
| [adr/](adr/) | 架构决策记录（ADR-0001 起：渲染底座、无头核心接缝、只读面板与 Pane 接缝、三档净化器、256 色手写色表） |
| [../plan/plan.md](../plan/plan.md) | v0.5.5 → v0.6.0 全仓审计、缺陷清单、8 项架构深化蓝图与分阶段排期计划 |

2026-12-02 那一批一次性文档（TUI 调研对照、Gemini 蓝图核对、workbench-polish 验收指引、W 机通读记录、旧 backlog）在 0.4.0 发版时清掉了，结论并入 `state.md` 与 `backlog.md`；原文见 `git show 61758ab:docs/<文件名>`。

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

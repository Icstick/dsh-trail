# 待做清单（2026-12-04 收敛）

> 来源：2026-12-02 的一次性文档（TUI 生态调研对照、灯那边 Gemini 蓝图核对、`feat/workbench-polish` 验收指引、W 机通读记录）与 `plan-20261202-backlog.md`。那批文档已完成使命，内容在这里收口，原文留在 git 历史里（`git show 61758ab:docs/tui-research-review-20261202.md` 等）。

## 0.4.0 已收口（不必再做）

| 项 | 落点 |
|---|---|
| A1 行级差分 / A2 `DECSET 2026` / A3 动画时钟 / A4 Kitty 键盘 / A5 `theme = "auto"` | 0.3.0 |
| B2 状态栏 / B4 模态遮罩 / B5 `OSC 9;4` / C4 diff 渲染 | 0.3.0 |
| 顶栏 `B`/`C` 布局、过程事件三档、统一会话索引、真彩色分级 | 0.4.0 |
| D1 `state.md` 数字 / D3 MCP 写进 README / D11 审批卡提示 | 0.3.x–0.4.0 |

## v0.5 分支已收口（2026-12-04 · Phases 1–5，待 Phase 6 发版验收）

| 项 | 分支 / 落点 |
|---|---|
| **D7 / D8 / D12 / D13 / D14 / B1** | `feat/v0.5-phase1-cleanup`（`docs/visual-rules.md`、`README.md`、`width.mjs`、`theme.mjs`、`status-bar.mjs`、`cmd-view.mjs`） |
| **A6** 帧预算合并器 / **A7** 硬件滚动区域 | `feat/v0.5-phase2-render`（`frame-scheduler.mjs`、`screen.mjs`、`session-view.mjs`、`VirtualScreen`） |
| **B3** Toast 淡入淡出 & 流式呼吸游标 / **B6** `contrast` 旋钮 | `feat/v0.5-phase3-visual`（`toast.mjs`、`spin.mjs`、`view.mjs`、`config.mjs`、`theme.mjs`、`/contrast`） |
| **C 期一/二/三** 只读 `/files`、`pane.kind` 分屏、`/git` 面板 | `feat/v0.5-phase4-panels`（`file-browser.mjs`、`file-pane.mjs`、`git-panel.mjs`、`git-pane.mjs`、`pane.mjs`、`session-split.mjs`） |
| **D2** 五大文件模块化拆分 | `feat/v0.5-phase5-refactor`（`view-*`、`render-*`、`screen-*`、`home-*` 共 9 个同级子模块，0 循环依赖） |
| **H1** `dsh-trail/core` 库入口与纯函数抽取 | `refactor/core-and-prompt`（`src/core/client.mjs` 承担客户端核心，`event-stream.mjs`、`session/frames`、`session/prompt`、`session/turn-events`、`session/turn-recorder`、`predicates.mjs` 为可单测纯函数；`api.mjs` 退为 71 行门面） |

> 只读面板边界（C 线已按此实现）：本机回环可执行全量目录/文件/只读 git 预览；远程 Host 自动降级为 browse-only（标题标注「· 远端（只列不读）」，不执行写操作或远端命令）。

## 待做

| # | 项 | 现状与前置依赖 |
|---|---|---|
| **D4** | 六平台 CI 真跑 | 对应 [roadmap-v0.5.md](roadmap-v0.5.md) Phase 6；待切出 `v0.5.0-rc.1` / `v0.5.0` release tag 时由 `.github/workflows/release.yml` 跨平台实跑 |
| **D5** | 会话搜索是客户端过滤 | 外部依赖：Host 侧 `session/search` 被禁用 |
| **D6** | 不能删会话 | 外部依赖：Host 没暴露删除 RPC |
| **D9** | 集成测试依赖真 Host | 外部依赖：CI 环境无运行中 Host，只能本地联调 |

### F 不做

- 换框架（Ink / OpenTUI / Ratatui）：OpenTUI 要 Bun + Zig 原生插件，与 SEA 单二进制冲突；Ink 把 2.9 MB 源码依赖带进现在 960 KB 的单文件；Ratatui 等于重写。
- 单元格级渲染管线：行模型够用；只在「同一行反复局部更新」成为主要场景时再谈。
- 树状数组视口：实测 6,000 行单帧 p50 0.2 ms，问题不存在。
- 主题编辑器 / 插件系统 / 自定义布局 DSL。
- 远端任意命令执行与只读面板写操作。

### G 已定与实施路线图

- **2026-12-04 确认并执行**：Phases 1–5 已在堆叠开发分支 `feat/v0.5-phase1-cleanup` → `feat/v0.5-phase5-refactor` 上完成落地并验证；仅剩 Phase 6（发版验收与 D4 六平台 CI）及外部 Host 依赖项（D5 / D6 / D9）。
- 分阶段文件落点、设计边界与验收判据见详细计划：[roadmap-v0.5.md](roadmap-v0.5.md)。

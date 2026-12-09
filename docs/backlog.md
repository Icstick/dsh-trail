# 待做清单（2026-12-09 收口）

> 来源：2026-12-02 的一次性文档与 `plan/plan.md` 第 1–5 波架构深化/收口。早期历史计划归档在 git 历史中；截至 2026-12-09 `dev`（`v0.5.6` 第 5 波收口），除依赖外部 Host RPC 的 `D5` / `D6` / `D9` 外，既定 Backlog 与深化路线均已完成。

## 0.4.0 已收口

| 项 | 落点 |
|---|---|
| A1 行级差分 / A2 `DECSET 2026` / A3 动画时钟 / A4 Kitty 键盘 / A5 `theme = "auto"` | 0.3.0 |
| B2 状态栏 / B4 模态遮罩 / B5 `OSC 9;4` / C4 diff 渲染 | 0.3.0 |
| 顶栏 `B`/`C` 布局、过程事件三档、统一会话索引、真彩色分级 | 0.4.0 |
| D1 `state.md` 数字 / D3 MCP 写进 README / D11 审批卡提示 | 0.3.x–0.4.0 |

## v0.5.0 – v0.5.6 已收口（Phases 1–6 + 架构深化 Wave 1–5）

| 项 | 落点 |
|---|---|
| **D7 / D8 / D12 / D13 / D14 / B1** | `feat/v0.5-phase1-cleanup`（`docs/visual-rules.md`、`README.md`、`width.mjs`、`theme.mjs`、`status-bar.mjs`、`cmd-view.mjs`） |
| **A6** 帧预算合并器 / **A7** 硬件滚动区域 | `feat/v0.5-phase2-render`（`frame-scheduler.mjs`、`screen.mjs`、`session-view.mjs`、`VirtualScreen`） |
| **B3** Toast 淡入淡出 & 流式呼吸游标 / **B6** `contrast` 旋钮 | `feat/v0.5-phase3-visual`（`toast.mjs`、`spin.mjs`、`view.mjs`、`config.mjs`、`theme.mjs`、`/contrast`） |
| **C 期一/二/三** 只读 `/files`、`pane.kind` 分屏、`/git` 面板 | `feat/v0.5-phase4-panels`（`file-browser.mjs`、`git-panel.mjs`、`pane.mjs`、`session-split.mjs`） |
| **D2** 模块化拆分 | `feat/v0.5-phase5-refactor`（`view-*`、`render-*`、`screen-*`、`home-*` 同级子模块） |
| **Phase 0 (`v0.5.5`)** P0/P1 缺陷止血与 `tsc --noEmit` | `fix/p0-*` / `fix/p1-*`（`5926828`：NSIS PATH、`types/core.d.ts`、`export_markdown` 定时器、SSH `--detach`、`relay`、`TurnTracker` 前身修复等） |
| **候选项 1** `dsh-trail/core` 零越层传递闭包 | `a6c9f33` / `638b767`（`core-entry.test.mjs` 越层上限锁为 `0`，`dist/core.mjs` 剥离 UI/daemon/`smol-toml`） |
| **候选项 2** `TurnTracker` 状态机与 `$events` 自洽封装 | `e378a18`（`src/session/turn-tracker.mjs` 吸收 `prompt`/`turn-events`/`turn-recorder`；`event-stream.mjs` 隐藏内部容器与活跃订阅重连） |
| **候选项 8** 守护拆分、MCP `TOOL_SPECS`/`annotations` 与 `doctor` 5 域 | `8b3573e`（`daemon/{pid,lock,ipc}.mjs`、`cli/doctor/{runtime,config-daemon,auth,tools,hosts}.mjs`、`cli/{serve-cmd,mcp-cmd}.mjs`、`mcp/tools.mjs` Schema 校验与断线重连） |
| **候选项 3 / 4** `AppearanceStore`、`PaneManager`、`Pane` 接缝与 `panel-base` | `dd238c3` / `ad5b40a`（共享外观存储、独占分格管理、删除 `file-pane`/`git-pane`、`/git` 对齐 `i`/`/`/复制校验） |
| **候选项 5 / 7** `FoldState`、`session-metrics`、`ansi.mjs` 与共享输入/列表原语 | `1094c09` / `3b3bb7c`（去 5 张 `WeakMap`、异步 `resolveGitBranch`、`input-editor`/`raw-screen`/`list-layer /` 过滤、删 `home-menu.mjs`） |
| **视觉与工作台扩展** Logo B、宽屏 `/sidebar` 抽屉、OKLab+Bayer 抖动 | `2ee035d` / `6fa97e6` / `746b01b`（`sidepanel-drawer.mjs` 三页签抽屉、`ansi.mjs` OKLab+Bayer 4×4 抖动、主题联动 Logo B、惰性 `getDuoSceneSprite()`） |
| **传输与热点优化** `/api/remote.mux` 多路复用、`AbortSignal` 与热点加速 | `7950008` / `0ee0d6c`（单连接 WS 多路复用、全链路 `AbortSignal`、异步 `probe.mjs`、`syntax.mjs /y`、`width.mjs` 快路、`cache.mjs` 减 syscall） |
| **收口（第 5 波）** CI/测试补强、文档对齐与 **R9** 双语语言包 | 第 5 波：`args`/`daemon-control`/`doctor-domains`/`mcp-tools-schema` 单测、慢 runner 去脆化、CI 纳入 `harness.self` + `tier3/4`、`zh-CN`/`en` 语言包与 `/lang` 切换 |

> 只读面板边界（C 线与 `/sidebar` 抽屉均按此实现）：本机回环可执行全量目录/文件/只读 git 预览；远程 Host 自动降级为 browse-only（不执行写操作或远端命令）。

## 外部依赖项（边界之外，暂不纳入）

| # | 项 | 现状与前置依赖 |
|---|---|---|
| **D5** | 会话搜索是客户端过滤 | 外部依赖：Host 侧 `session/search` 被禁用 |
| **D6** | 不能删会话 | 外部依赖：Host 没暴露删除 RPC |
| **D9** | 集成测试依赖真 Host | 外部依赖：CI 环境无运行中 Host，只能本地联调 |

### v0.5.1 之后审查项（R1–R9 全部收口）

| # | 项 | 现状与落点 |
|---|---|---|
| ~~**R1 / R2**~~ | ~~折行缓存上限 / 审批 settle 超时~~ | `v0.5.1` 已收口 |
| ~~**R3**~~ | ~~`.nsi` 语法与 PATH 写入缺陷~~ | `v0.5.5` 已收口（`P0-1`，NSIS 3.13 编译 exit 0） |
| ~~**R4**~~ | ~~`install.ps1` 动态测试在 ubuntu 上 skip~~ | `64c9886` 已收口（全平台 PATH 与校验和实跑） |
| ~~**R5**~~ | ~~`release.yml` Actions 未锁 SHA~~ | `26e1967` / `086c2c2` 已收口（全部 17 处锁 SHA + `persist-credentials: false`） |
| ~~**R6**~~ | ~~安装脚本不校验 `SHA256SUMS.txt`~~ | `v0.5.4` 已收口 |
| ~~**R7**~~ | ~~净化器单档毁 Tab / 统一提取~~ | `173c237` / `760888e` / `525536a` / `f0545f8` 已收口（三档 `SanitizeTier` + `fence.mjs` + `rawTextOf` + 删 `ui/sanitize.mjs`） |
| ~~**R8**~~ | ~~`durationMs >= 0` 恒真断言~~ | `0f3a73a` 已收口（收紧为区分上界） |
| ~~**R9**~~ | ~~界面文案散落、缺语言解耦与双语包~~ | `6053d87` 完成全仓 `LABELS` 表收口；第 5 波清除 `prefixPlainW=13` / `SECTION_ICONS` 中文键 / 混排单位耦合，落地零越层双语引擎（`zh-CN` / `en`）与 `/lang` 切换 |

### F 不做

- 换框架（Ink / OpenTUI / Ratatui）：OpenTUI 要 Bun + Zig 原生插件，与 SEA 单二进制冲突；Ink 把 2.9 MB 源码依赖带进单文件；Ratatui 等于重写。
- 单元格级渲染管线：行模型够用；只在「同一行反复局部更新」成为主要场景时再谈。
- 树状数组视口：实测 6,000 行单帧 p50 0.2 ms，问题不存在。
- 主题编辑器 / 插件系统 / 自定义布局 DSL。
- 远端任意命令执行与只读面板写操作。

### G 路线图归档

- Phases 1–6 与 `plan/plan.md` 第 1–5 波演进已全部落地；架构决策记录见 [adr/](adr/)，详细历史见 [../CHANGELOG.md](../CHANGELOG.md) 与 [state.md](state.md)。

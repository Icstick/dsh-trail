# dsh-trail 代码库深度分析、架构深化与演进计划（v0.5.5 → v0.6.0）

> 本文档综合 2026-12-06 对 `dsh-trail`（`v0.5.4`）全仓 115 个源码模块、类型声明、构建分发脚本、安装器、CI/Release 工作流与测试套件的深度审计结果，以及经逐项论证定型的 8 项架构深化方案（`1A–8D`）。相关领域词汇见 [CONTEXT.md](../CONTEXT.md)，首批不可逆或易被误改的架构决定见 [docs/adr/](../docs/adr/)。
>
> **2026-12-09 进展更新（`v0.5.6` · `dev @ a6c9f33` · `master @ 638b767` · 122 个 `.mjs` 模块）**：Phase 0（`v0.5.5`，`5926828`）、`R4`（`64c9886`）、`R5`、`R7` 三档净化与导出统一（`173c237`/`760888e`/`525536a`/`f0545f8`）、`R8`（`0f3a73a`）、`R9` 全仓文案表收口（`6053d87`）、候选项 1 `dsh-trail/core` 零越层（`a6c9f33`/`638b767`/`7da3074`，`dist/core.mjs` 降至 ~264 KB），以及视觉升级（`ade877e` 弹窗下侧栏变暗、`2ee035d` 10px Quadrant Logo B + 新 Q 版鲸鱼/猫娘立绘与 `maxRows` 高度适配）均已落地；同步新增宽屏侧边栏工作台抽屉、256 色抖动与主题联动 Logo、双语语言包等后续扩展规划。

---

## 一、代码库全景分析与基线（v0.5.4 · 2026-12-06）

### 1.1 现状快照与工程优势

| 维度 | 实测基线 |
|---|---|
| 源码规模 | **115 个 `.mjs` 模块 / 35,373 行**（2026-12-06 实测）（`src/ui/` 占 ~59%，`src/cli/` 占 ~13%，`src/core/` + `connect/` + `daemon/` + `mcp/` + `session/` + `render/` 占 ~28%） |
| 离线单测基线 | `npm test`：**1152 / 1152 通过**（耗时 15.6s；其中 `test/mcp-server.test.mjs` 因下文 `P0-3` 定时器泄漏单独占用 ~15s） |
| 交付产物 | `dist/dsh-trail.mjs`（1.25 MB）、`dist/dsh-trail.cjs`、`dist/api.mjs`（1.04 MB）、`dist/core.mjs`（278 KB）、6 平台 Node SEA 与 Windows NSIS |
| 已有核心优势 | Grapheme/CJK 避头尾排版、4 级色彩降级与 37 语义角色、行级差分 + `DECSET 2026` + `DECSTBM` 硬件滚动区、非回环明文阻断、全链路控制符净化、SHA-pinned CI 与 `SHA256SUMS.txt` 强校验 |
| 核心结构张力 | ① `v0.5` 阶段为降单文件行数或免开真实流写单测，留下了若干**浅模块**、50 字段级可变上下文袋与隐式 `WeakMap` 副作用；② `dsh-trail/core` 的**接缝**存在 2 跳泄漏，实测拖入 `31.5 KB src/ui/* + 4.7 KB src/daemon/* + smol-toml`；③ 若干新引入路径存在现有测试未拦截的**运行期实锤缺陷** |

### 1.2 当前模块拓扑与泄漏接缝图

```mermaid
flowchart TD
  subgraph Entry["入口与适配器"]
    MAIN["src/main.mjs (766L)"]
    API["src/api.mjs (69L 门面 + 15条死导入)"]
    MCP["src/mcp/* (1639L)"]
    CLI["src/cli/home* + picker + doctor"]
  end

  subgraph Core["预期无头核心 (dsh-trail/core)"]
    CLIENT["src/core/client.mjs (1175L)"]
    EVS["src/event-stream.mjs (206L)"]
    SESS["src/session/* (store + pending + 4个浅辅助模块)"]
    CONN["src/connect/* (attach + rpc + stream + tunnel + boot + probe)"]
  end

  subgraph TUI["TUI 渲染与交互"]
    SV["session-view / screen / keys / actions / cmd-*"]
    PANES["pane + file-browser/file-pane + git-panel/git-pane"]
    VIEW["view / view-cache / view-folding / view-grouping"]
    REND["render-events / render-tools / render-process-group / screen*"]
    THEME["theme (989L) + art-pack + ascii-* + width + background + export-md"]
  end

  subgraph Daemon["常驻缓存守护"]
    DAEM["serve + relay + cache + replay + digest + control + service (853L)"]
  end

  CFG["src/config.mjs (613L)"]
  SAN["src/render/sanitize.mjs (单档净化)"]

  CLIENT --> CONN
  CLIENT --> EVS
  CLIENT --> SESS
  CLIENT -. "泄漏1: 经 export-md→background→width" .-> THEME
  CONN -. "泄漏2: attach→config→theme/keymap/detail/art-pack" .-> CFG
  CFG -. "拖入 17.7KB 色板与 smol-toml" .-> THEME
  CONN -. "泄漏3: attach→workspaces/session-index + replay→daemon" .-> THEME
  CONN -. "泄漏3" .-> DAEM
  SESS -. "pending.mjs 拖入 render/*" .-> SAN
  MCP -. "经 api.mjs 而非 core/client.mjs" .-> API
  MAIN --> CLI
  MAIN --> SV
  MAIN --> DAEM
  SV --> PANES
  SV --> VIEW
  VIEW --> REND
```

### 1.3 既有 Backlog（R3–R9）与文档漂移核对

| 编号 | 原 [docs/backlog.md](../docs/backlog.md) 状态 | 代码实测结论 |
|---|---|---|
| **R3**（`.nsi` 语法未本机验） | 已关闭 | **已随 `v0.5.5` 修复（`P0-1`）**：修复 `deploy/windows/dsh-trail.nsi` 子键与寄存器大小写问题 |
| **R4**（`install.ps1` ubuntu skip） | 已关闭 | **已实际完成**（2026-12-08，`64c9886`）：三处 `t.skip` 换成解释器查找，非 Windows 走 `pwsh`，PATH 探测与两条校验和用例在 ubuntu / macos 上真跑；`RegistryValueKind` 随 .NET 运行时各平台可用（Linux pwsh 实测），写回类型那半条一并覆盖。只有两种解释器都缺的机器才 skip，且写明理由 |
| **R5**（Actions 未锁 SHA） | 已关闭 | **已实际完成**（提交 `26e1967` / `086c2c2` 已锁定全部 17 处 Action SHA 并加 `persist-credentials: false`） |
| **R7**（净化器单档毁掉 Tab） | 已关闭 | **已完成**（`173c237` / `760888e` / `525536a` / `f0545f8`）：落地 `transport` / `display` / `archive` 三档净化、统一 `src/render/fence.mjs` 与 `rawTextOf`，并删除 `src/ui/sanitize.mjs` |
| **R8**（`durationMs >= 0` 恒真） | 已关闭 | **已完成**（`0f3a73a`）：已收紧原 3 处 `durationMs >= 0` 恒真断言 |
| **R9**（界面文案散落无 i18n） | 第一阶段完成 | **全仓 `LABELS` 文案收口已完成**（`6053d87`，覆盖 40+ 模块），`background.mjs:paintCollapsed` 已参数化；剩余 2 处结构耦合（`render-process-group.mjs:68` `prefixPlainW = 13`、`sidepanel.mjs:23-29` `SECTION_ICONS` 中文键）与双语包切换归入 Phase 3 §5.3 |
| **文档漂移** | — | ✅ **已随第 5 波收口同步**：[docs/state.md](../docs/state.md)、[docs/backlog.md](../docs/backlog.md)、[spike/README.md](../spike/README.md) 与本里程碑表已按 2026-12-09 `dev` 真实架构与脚本状态对齐 |

---

## 二、已定型架构决策矩阵（1A–8D）

| 编号 | 决策主题 | 已锁定方案 | 关联 ADR |
|---|---|---|---|
| **1A** | `dsh-trail/core` 离线回放接缝 | `withReplay` 改为可选适配器注入；`core` 不静态依赖 `daemon/*` | [ADR-0002](../docs/adr/0002-headless-core-zero-ui-zero-daemon-seam.md) |
| **1B** | `attach.mjs:checkStatus` 接缝 | 协议与纯索引迁出 `src/ui/`；`attach` 返回结构化状态与原始数据，中文 hint/`sourceLabel`/`shortPath` 归回 CLI/TUI 适配层 | [ADR-0002](../docs/adr/0002-headless-core-zero-ui-zero-daemon-seam.md) |
| **1C** | `client.exportMarkdown` 归属 | 保留在 `dsh-trail/core` 上；纯事件分类与 Markdown 导出移出 `src/ui/` | [ADR-0002](../docs/adr/0002-headless-core-zero-ui-zero-daemon-seam.md) |
| **2A** | `session/*` 浅模块整合 | **TurnTracker** 吸收 `prompt` / `turn-events` / `turn-recorder` 并升格其单测；`frames.mjs` 保留给 `watchSession` 共用 | — |
| **2B** | **TurnTracker** 接缝定位 | 保持纯同步确定性状态机（只吃 **Journal** 帧与生命周期事件，零 I/O、零定时器、零待答 RPC） | — |
| **2C** | `$events`（`event-stream.mjs`）深化 | 封装内部状态、断线清理过期 `clientId` **PendingRequest**，且仅在有活跃订阅者时按退避自动重连 | — |
| **3A** | **AppearanceStore** 复用范围 | Home 主菜单与会话 TUI 共享同一套 **AppearanceStore** 实例与 `config.toml` 持久化 | — |
| **3B** | **PaneManager** 局部性约束 | 独占全部 **Pane** 增删/切焦/换位/关格操作，并在统一切换/关闭回调内清理 `ui.editing`/锚点/toast | — |
| **3C** | 内部接口迁移策略 | 干净迁移内部模块与内部单测，不留 40 字段旧平铺兼容壳（对外 `openSession` 100% 兼容） | — |
| **4A** | **Pane** 接缝设计 | 保持 `src/ui/pane.mjs` 无渲染纯度，在 **Pane** 接缝统一 `scrollBy` / 可重入 `start`/`stop` / 能力标记，消除 `kind === 'git'` 伪造按键 | [ADR-0003](../docs/adr/0003-read-only-panels-and-rendering-free-session-pane.md) |
| **4B** | 面板底座与浅包装处置 | 抽取共用面板底座（`realpathSync` 预览护栏 + 可滚动列表骨架 + `keymap` 归一），删除 `file-pane.mjs` / `git-pane.mjs` 浅包装 | [ADR-0003](../docs/adr/0003-read-only-panels-and-rendering-free-session-pane.md) |
| **4C** | `/git` 交互对齐 | 随共用面板底座一并补齐 `/git` `i` 插入 `@路径`、`/` 内联过滤与复制状态修复（`P1-4`） | [ADR-0003](../docs/adr/0003-read-only-panels-and-rendering-free-session-pane.md) |
| **5A** | 折叠状态模型 | 引入显式 **FoldState** 值对象（单一 Map，零 `WeakMap`、零渲染期副作用），干净迁移内部调用与单测 | — |
| **5B** | 会话遥测与 Git 分支读取 | 收敛为单一记忆化会话指标选择器（统一顶栏 Layout B/C 口径），`resolveGitBranch` 改后台异步刷新（渲染零同步磁盘 I/O） | — |
| **5C** | SGR 收口与 256 色表 | SGR 解析、能力嗅探与 O(1) `rgbToAnsi256` 收口到 `src/ui/ansi.mjs`；保留 `theme.mjs`/`art-pack.mjs` 手写 `ansi256` 表 | [ADR-0005](../docs/adr/0005-preserve-hand-tuned-ansi256-tables.md) |
| **6A** | 三档 **SanitizeTier** 分流（R7） | `transport`（单行折叠空白）、`display`（保留换行+Tab 转两空格）、`archive`（导出、`/copy` 与 CLI `copy`，保留 Tab 与换行） | [ADR-0004](../docs/adr/0004-three-tier-sanitizer-with-bidi-stripping-in-archive.md) |
| **6B** | `archive` 档安全边界 | 仍剥离 ECMA-48、危险 C0/C1 与 Unicode Bidi 双向控制符，保留 `\t`/`\n`/ZWJ/VS15/VS16/组合符 | [ADR-0004](../docs/adr/0004-three-tier-sanitizer-with-bidi-stripping-in-archive.md) |
| **6C** | 导出完整性与死兼容层 | 导出补齐 `tool/result` & `tool/ptc-dispatch` `isError` + 人类回声去重，并删除零源码引用的 `src/ui/sanitize.mjs` | [ADR-0004](../docs/adr/0004-three-tier-sanitizer-with-bidi-stripping-in-archive.md) |
| **7A** | 输入与编辑原语收口 | Grapheme 编辑原语与终端分帧/粘贴状态机双层收口共用，并消除 `session-keys.mjs` 内部重复 SGR 鼠标/`Tab` 逻辑 | — |
| **7B** | `home-menu.mjs` 与卡片复用 | 删除 `src/cli/home-menu.mjs`（12L 透传壳），Home 卡片统一复用 `src/ui/card.mjs:renderCard` | — |
| **7C** | 列表过滤与全屏原语 | `list-layer.mjs` 增加可选 `filterable`（`/` 实时过滤 + `paintMatch`），抽 `withRawScreen`/`clampViewport`，修 `picker` `Tab` 冲突 | — |
| **8A** | 守护基础设施拆分 | 拆 `daemon/service.mjs` 为 `fs-private.mjs`（`config.mjs` 复用）+ `daemon/lock`（含只读探针）+ `daemon/ipc` + `daemon/pid`；合并 `cache.mjs` 扫描/压缩并加 Windows 重命名重试 | — |
| **8B** | MCP 工具注册与校验深化 | JSON Schema 驱动通用校验器 + 单一工具元数据（含写摘要与 MCP `annotations`）+ 解耦 `transport` 超时码 + `server` 断线重连 + 修 `export_markdown` 15s 泄漏 | — |
| **8C** | `doctor`/`main` 瘦身 + WS 多路复用 | 拆 `doctor.mjs`（5 域）与 `main.mjs`（`serve-cmd`/`mcp-cmd`）；`v0.5.5` 先修 `stream.mjs` 背压心跳误杀，`v0.6.0` 实施单连接 `/api/remote.mux` 多路复用 | — |
| **8D** | 总排期与文档落盘 | 先 `v0.5.5` 止血 → 架构深化（Wave 1 & 2）→ `v0.6.0` 演进；主计划落盘 `plan/plan.md`，同步沉淀 `CONTEXT.md` 与 `docs/adr/` | 全部 ADR |

---

## 三、Phase 0（`v0.5.5`）：P0/P1 实锤缺陷止血、类型门禁与文档对齐

> 状态：✅ 已随 `v0.5.5`（`5926828`）完成合入与发版，当前版本 `v0.5.6`。

本阶段目标：**只修已验证缺陷、类型断口与文档漂移，不做大范围结构重组**，使桌面安装包、SDK 类型、MCP、守护与核心体验立即处于可靠基线。

### 3.1 P0 — 生产阻断与严重运行期缺陷

| ID | 涉及文件与行号 | 实锤根因 | 具体修复方案与回归锚点 |
|---|---|---|---|
| **P0-1** | [deploy/windows/dsh-trail.nsi](../deploy/windows/dsh-trail.nsi#L73-L106) | `ReadUserPathRaw` 两处致命错：① `RegQueryValueExW` 直接传 `HKEY_CURRENT_USER`（`0x80000001`）查 `HKCU\Path`，未打开 `Environment` 子键；② 第 81 行把 `$R0/$R1/$R2/$R3` 写成小写 `r0..r3`（NSIS System 插件中指向 `$0..$3`），导致每次都跳过 PATH 更新。第 102 行 `${StrStr}` 子串匹配易误判 `...\dsh-trail-old` | 改用 `ADVAPI32::RegGetValueW`（或 `RegOpenKeyExW` + `RegQueryValueExW` + `RegCloseKey`）显式读 `HKCU\Environment\Path`，全部寄存器改大写 `R0..R3`；路径匹配改为前后补 `;` 的完整段精确匹配；`prod-dist.test.mjs` 增补 `.nsi` 寄存器与子键防回归断言，并通过 `workflow_dispatch` 在 Windows runner 实测 |
| **P0-2** | [types/core.d.ts](../types/core.d.ts#L6-L21) / [types/index.d.ts](../types/index.d.ts#L20-L98) | 导出 3 个 `index.d.ts` 不存在的类型（`TrailClientResult` / `PendingBehavior` / `WatchFrame`），误导出 UI 类型 `PendingItem`（非 `PendingRequest`）；`ThemeName` 缺 `'auto'` 与 `'default'\|'dark'\|'light'`，且未运行 `tsc` | 修正 `types/core.d.ts`（`PromptAndWaitResult`、`PromptAndWaitPendingBehavior`、`SessionWatchEvent`、`PendingRequest`、`RespondPendingResult`、`ListPendingOptions`、`ExportMarkdownOptions`）；补齐 `index.d.ts` 主题与必选字段；`api-types.test.mjs` 与 CI 增加真实 `tsc --noEmit` 语义校验 |
| **P0-3** | [src/mcp/tools.mjs](../src/mcp/tools.mjs#L386-L394) | `export_markdown` 调 `linkTimeoutSignal(signal, 15000)` 漏接与未调 `clear()`，每次调用泄漏 15s ref'd 定时器（`mcp-server.test.mjs` 从 0.33s 拖至 15.33s） | 解构 `{ combinedSignal, timeoutSignal, clear }`，在 `try { ... } finally { clear() }` 清理，并对齐 `read_session` 的超时错误标签映射；新增耗时与未决句柄回归检查 |
| **P0-4** | [src/main.mjs](../src/main.mjs#L401) / [L563-L569](../src/main.mjs#L563-L569) + [tunnel.mjs](../src/connect/tunnel.mjs#L151-L154) | `serve --detach` 对 SSH 隧道 **Host** 100% 失败：父进程占住 `ssh_local_port` 未释放就等子进程拉起同端口隧道 | `--detach` 分支在拉出子进程前先显式 `await conn.cleanup()` 释放隧道，并把已解析的 `--session <id>` 列表传给子进程，由子进程独立建隧 |
| **P0-5** | [src/daemon/relay.mjs](../src/daemon/relay.mjs#L116-L128) | 未区分永久协议错与瞬态网络错，5 次 `ECONNREFUSED`（共 3.75s）即 `gaveUp = true` 永久退出 **Relay** | 区分错误类别：仅永久协议错（`NOT_FOUND` / `UNAUTHORIZED` / `INVALID_ARGUMENT`）计入 `repeated >= 4` 放弃；传输/网络错持续按带抖动指数退避重连至 `maxBackoff` |
| **P0-6** | [src/connect/attach.mjs](../src/connect/attach.mjs#L209-L214) | 库代码在 `startTunnelFor` 注册 `process.on('SIGINT'/'SIGTERM', () => process.exit(130))`，强杀嵌入式 SDK / MCP 宿主进程 | 移除 `process.exit(130)`；隧道回收只绑 `cleanup()` 与调用方 `AbortSignal`，进程级信号退回 `src/main.mjs` 管理 |
| **P0-7** | [src/core/client.mjs](../src/core/client.mjs#L315-L316) / [L653-L670](../src/core/client.mjs#L653-L670) / [L823-L830](../src/core/client.mjs#L823-L830) / [L1102-L1176](../src/core/client.mjs#L1102-L1176) | ① `Promise.resolve(cancelSession(...))` 在与 `close()` 竞态时同步抛 `assertOpen()` 未捕获异常；② 全新会话 `preCursor == null` 时 `claimsOwnTurn(1, 'none')` 死锁丢弃首轮全部事件；③ `await streamTask` 绕过 `.catch` 丢弃已结算 `outcome` 与 `pendingQueuePromise` | 把取消调用包进 `async`/微任务防御；修正 `preCursor == null && preTurn == null && foreignTurnFloor == null` 时首轮合法认领；`streamTask` 统一走保护后的等待分支确保不丢 `outcome`（Phase 1.2 将以 `TurnTracker` 彻底根治） |
| **P0-8** | [src/ui/git-panel.mjs](../src/ui/git-panel.mjs#L439-L452) | `loadUntrackedDiff` 仅做词法 `path.resolve` 前缀检查，未跟踪符号链接可逃逸读取仓库外文件 | 补齐 `fs.realpathSync` 根路径越界校验（与 `file-browser.mjs` 一致），并增补符号链接越界拒读单测 |

### 3.2 P1 — 明确功能回归与边界隐患

| ID | 涉及文件与行号 | 问题与修复摘要 |
|---|---|---|
| **P1-1** | [art-pack.mjs](../src/ui/art-pack.mjs#L447-L466) / [view-cache.mjs](../src/ui/view-cache.mjs#L149-L151) | `applyArtPackTokens` 映射 `'default'`/`'dark'` → `'midnight'`、`'light'` → `'paper-light'`；`buildThemeSig` 显式纳入 `palette.artPack` |
| **P1-2** | [markdown.mjs](../src/ui/markdown.mjs#L458-L459) / [diff.mjs](../src/ui/diff.mjs#L419) | `artPack` 标题前缀后立即补回 `hCol` 而非裸重置；`renderInlineEditDiff` 保留 `indent` 上的 Style 2 树轨 SGR 颜色 |
| **P1-3** | [file-browser.mjs](../src/ui/file-browser.mjs#L1008-L1018) / [git-pane.mjs](../src/ui/git-pane.mjs#L50-L63) | 修复 `/files` 列表模式滚轮写入 `listScroll` 后被 `clampListScroll` 弹回的问题（显式支持自由视口滚动并在键盘移动光标时贴回）；补齐 `git-pane.stop()` 清理与可重入重启 |
| **P1-4** | [clipboard.mjs](../src/ui/clipboard.mjs#L286-L295) / [session-view.mjs](../src/ui/session-view.mjs#L682) / [cmd-view.mjs](../src/ui/cmd-view.mjs#L113) | `copyWithFallback` 透传 `opts.stream` 到 `copyText`；`createActions` 注入 `stream`；`/git` 复制检查 `{ ok }` 后再 Toast |
| **P1-5** | [picker.mjs](../src/cli/picker.mjs#L308-L312) | `Tab` 固定按提示循环 `全部 / 运行中 / 当前目录`，`Ctrl+A` 固定切换子代理，消除矛盾 |
| **P1-6** | [args.mjs](../src/cli/args.mjs#L4-L17) / [main.mjs](../src/main.mjs#L676-L688) / [L771](../src/main.mjs#L771) | `args.mjs` 增加 `--format` 值参数并接入 `export` 命令；Home 启动 `serve` 透传当前 `--config`、`--host`、`--cookie-file` |
| **P1-7** | [daemon/control.mjs](../src/daemon/control.mjs#L48-L56) | `isServeLockHeld()` 改为非破坏性只读探测，不再抢占/删除 `serve.lock` |
| **P1-8** | [connect/stream.mjs](../src/connect/stream.mjs#L81-L99) | 背压暂停底层 socket 时跳过或重置心跳死亡倒计时（`resume()` 后刷新 `alive = true`），防止 20s 误杀健康流；给 `open` 时的 `socket.send` 加 `try/catch` |
| **P1-9** | [export-md.mjs](../src/ui/export-md.mjs#L32-L58) / [store.mjs](../src/session/store.mjs#L171) / [L204-L220](../src/session/store.mjs#L204-L220) | 导出捕获 `tool/result` (`isError`) 与 `tool/ptc-dispatch` (`isError`) 并接入人类回声去重；`store.mjs` 裁剪后重收 snapshot 保持 `trimmedMaxSeq` 过滤不乱序追加，且对 `turn/cancelled`/`turn/canceled`/`agent/error`/`assistant/error` 关闭流式条 |
| **P1-10** | [install.sh](../install.sh#L197-L250) / [install.ps1](../install.ps1#L290) / [dsh-trail-serve.service](../deploy/systemd/dsh-trail-serve.service#L12-L13) / [show-failures.sh](../scripts/show-failures.sh#L9) | 统一剥离显式 `-Version`/`v` 前缀避免 `vv0.5.4`；`install.sh` 不往 `$PREFIX/bin` 散落 `LICENSE`/`config.example.toml`、区分 HTTP 404 与 403/500、校验 `need install`；systemd `StartLimit*` 移入 `[Unit]`；修复 `show-failures.sh` 硬编码 `/tmp/x1` |
| **P1-11** | [config.mjs](../src/config.mjs#L521-L611) / [home.mjs](../src/cli/home.mjs#L68) / [session-keys.mjs](../src/ui/session-keys.mjs#L145-L174) / [session-actions.mjs](../src/ui/session-actions.mjs#L106-L153) | 统一 `outerBorder` 默认值（`true`）；`saveUserPreferences` 改写临时文件原子 `rename`、保留全量 `details.*`、正确处理 `[theme]` 表；`Ctrl+B x` 关格清理 `ui.editing` 与 `toast.clearForPane`；斜杠命令透传 `paneIndex` |
| **P1-12** | [attach.mjs](../src/connect/attach.mjs#L263-L401) / [event-stream.mjs](../src/event-stream.mjs#L107-L115) / [tunnel.mjs](../src/connect/tunnel.mjs#L35-L59) / [boot.mjs](../src/connect/boot.mjs#L101) / [rpc.mjs](../src/connect/rpc.mjs#L164-L172) / [home-actions.mjs](../src/cli/home-actions.mjs#L476-L486) | `init()` 中途抛错自动清理已启 `tunnel`；`checkStatus()` 把 `1200ms` 超时直接传给 `readWorkspaces` 不泄露 WS 与定时器；`$events` 断线清过期 `events` 源待答项；`waitForPort` 加总截止定时器；`bootHost` 用安全 stdio 避免 `SIGPIPE`；`rpc.mjs` 保留非标准信封的 HTTP 状态码；`boot-custom` 校验端口与非空 profile |
| **Phase 0 清理** | [src/api.mjs](../src/api.mjs#L5-L25) / [src/core/client.mjs](../src/core/client.mjs#L7-L9) / `test/` / `docs/` | 清理 `api.mjs` 12 条与 `client.mjs` 3 条死导入；修复 R8 全部 3 处 `durationMs >= 0` 恒真断言；更新 `docs/state.md`、`docs/backlog.md`（划掉 R5 与 D4）、`docs/README.md`、`spike/README.md` |

---

## 四、Phase 1 & Phase 2：8 项架构深化实施蓝图

> 本节严格以 **Module / Interface / Depth / Seam / Adapter / Leverage / Locality** 组织设计，遵循「对外公开导出面（`src/api.mjs`、`dsh-trail/core`、`types/*.d.ts`）100% 向后兼容」。

### 4.1 Phase 1：无头核心、回合状态机、净化导出、守护与 MCP（波次一）

#### 1.1 候选项 1：收紧 `dsh-trail/core` 的无头接缝（ADR-0002） `[✅ 已完成 · a6c9f33]`
- **目标模块与接缝**：`src/core/client.mjs`、`src/api.mjs`、`src/connect/attach.mjs`、`src/connect/probe.mjs`、`src/config.mjs`、`src/session/pending.mjs`、`src/ui/workspaces.mjs`、`src/ui/session-index.mjs`、`src/ui/export-md.mjs`、`src/ui/background.mjs`、`src/ui/theme.mjs`、`src/mcp/server.mjs`、`scripts/build-bundle.mjs`。
- **改动落点**：
  1. **Host 配置与探测分离**：将 `probeHost` 移回 `connect/probe.mjs`；将 `resolveHost` / `cookiePathFor` / `hostKey` 拆到无依赖的 `src/connect/host-config.mjs`（`config.mjs` 原样重导出保兼容），使 `attach.mjs` 不再引入 `smol-toml`、`theme.mjs`、`art-pack.mjs`、`detail.mjs`、`keymap.mjs`。
  2. **主题元数据与色板分离**：将 `PRESET_NAMES`、`SEMANTIC_ROLES`、`normalizeCapability`、`CONTRAST_LEVELS`、`normalizeContrast` 从 `src/ui/theme.mjs` 拆至轻元数据模块（避免 17.7 KB 色板表被非 UI 模块间接拖入）。
  3. **回放与状态文案接缝**：`attach.mjs` 默认 `withReplay` 改由 `options.withReplay` 适配器注入（`api.mjs` 与 `main.mjs` 传入默认 `daemon/replay.mjs`）；`workspaces.mjs` 与纯 `session-index.mjs`（剥离 `paintMatch` 到 UI 渲染辅助）迁入 `src/session/`；`attach.mjs:checkStatus()` 返回结构化状态码与原始工作区/会话字段，中文 `hint`/`sourceLabel`/`shortPath` 在 CLI/TUI 适配层映射（`attach.test.mjs` 同步迁移）。
  4. **纯导出与谓词剥离**：`isApproval` / `isQuestion` 移出带 `render/*` 的 `pending.mjs` 放入纯协议谓词模块（`pending.mjs` 重导出）；将 `classifyInboxOrUserEvent` 与 `formatSessionMarkdown` / `extractSessionExportData` 从 `src/ui/` 迁入 `src/session/`，保持 `client.exportMarkdown()` 留在 `dsh-trail/core`。
  5. **MCP 与 Bundle**：`src/mcp/server.mjs` 改为从 `../core/client.mjs` 导入；`scripts/build-bundle.mjs` 屏蔽未用的 `ws/lib/websocket-server.js`；`test/core-entry.test.mjs` 升级为解析 esbuild metafile 的**传递闭包守卫**（断言 `src/ui/*`、`src/daemon/*`、`smol-toml` 计数为 `0`）。
- **收益**：`dist/core.mjs` 彻底剥离 ~36 KB `ui`/`daemon` + `smol-toml` + ~14.6 KB `ws` 服务端代码；**Locality** 提升，UI 改动永不污染核心库；**测试面**在核心接缝上形成自动化静态防线。
- **实际落地映射（`60c716b` / `d662f6a` / `7da3074` / `638b767` / `a6c9f33`）**：已实际拆出 `src/paths.mjs`、`src/connect/host.mjs`、`src/cache.mjs`、`src/replay.mjs`、`src/private-fs.mjs` 及 `src/session/{classify,session-index,workspaces}.mjs`，`test/core-entry.test.mjs` 越层上限已锁死为 `0`，`dist/core.mjs` 从 `276 KB` 降至 `264 KB`（`1206/1206` 通过）。

#### 1.2 候选项 2：深模块 `TurnTracker` 与 `$events` 自洽模块
- **目标模块与接缝**：`src/core/client.mjs`、`src/session/turn-tracker.mjs`（新）、`src/session/prompt.mjs`、`src/session/turn-events.mjs`、`src/session/turn-recorder.mjs`、`src/session/frames.mjs`、`src/event-stream.mjs`。
- **改动落点**：
  1. **TurnTracker 状态机**：吸收 `prompt.mjs`、`turn-events.mjs`、`turn-recorder.mjs` 三枚浅辅助模块，接管全部 **Turn** 归属判定（`preCursor` / `wasRunning` / `excludedTurns` / `foreignTurnFloor` / `requestId` 匹配）、事件累加与终态裁决。暴露纯同步接口 `createTurnTracker(options)` + `feed(frame)` / `notePromptSent()` / `verdict()` / `result()`，零 I/O、零定时器、零待答 RPC。
  2. **`promptAndWait` 瘦身**：`client.mjs` 中 `promptAndWait` 缩减为连接流、转发 **PendingRequest**、把帧喂给 `TurnTracker` 的薄驱动器（削减 ~450 行闭包代码）。
  3. **`$events` 封装深化**：`event-stream.mjs` 彻底隐藏 `pending` Map 与 `listeners` Set（改为 `listPending()` / `subscribe()` / `clearPendingFor(id)` 方法），精简 10 回调袋，断线立即清理关联旧 `clientId` 的过期 **PendingRequest**，并在**仅当存在活跃订阅者时**按退避自动重连（无订阅者时不挂后台循环）。
- **收益**：**Locality** 把回合语义与并发竞态收于一处；**Leverage** 为 SDK/MCP/CLI 提供同一确定性引擎；**测试面**直接喂帧单测全部复杂场景，不再依赖 mock WebSocket。

#### 1.3 候选项 6：三档 **SanitizeTier**（R7）与统一导出提取（ADR-0004） `[✅ 核心已完成 · 173c237 / 760888e / 525536a]`
- **目标模块与接缝**：`src/render/sanitize.mjs`、`src/ui/sanitize.mjs`（删）、`src/render/text.mjs`、`src/session/export-md.mjs`（自 `ui/` 迁来）、`src/ui/export-format.mjs`、`src/ui/background.mjs`、`src/ui/markdown.mjs`、`src/ui/cmd-view.mjs`。
- **改动落点**：
  1. 在 `sanitize.mjs` 显式建立 `tier: 'transport' | 'display' | 'archive'`（兼容旧 `preserveNewlines` 过渡参数）：`transport` 折叠空白为单行；`display` 保留 `\n` 并把 `\t` 展成两空格；`archive` **保留 `\t` 与 `\n`**，三档均剥离 ECMA-48、危险 C0/C1 与 Unicode Bidi。加入干净 ASCII 快速通道（跳过 7 闭包状态机分配）。
  2. 将导出（MD/HTML/JSON）、`/copy`（含 `/copy code`）与 `dsh-trail copy` 全量切至 `archive`；清除内部 2–3 次重复净化（`export-md`、`render-events`、`render-tools`、`render-process-group`、`diff`）；删除死文件 `src/ui/sanitize.mjs`（迁移 `test/typography.test.mjs`）。
  3. 统一 `titleOf`、`rawTextOf`（消除 4 份 `agent/inbox/spliced` 提取）与 `markdown.mjs`/`export-format.mjs` 共用围栏代码块扫描。
- **收益**：彻底解决 R7（Makefile/Go/TSV 导出与复制不再毁缩进），大幅削减热点字符串扫描分配，三档行为各有独立测试锚点。
- **当前状态**：三档 `SanitizeTier` 落地（`173c237`）、统一 `src/render/fence.mjs`（`760888e`）、`rawTextOf` 收口（`525536a`）、`/copy code` Tab 端到端测试（`f0545f8`）与 `src/ui/sanitize.mjs` 删除均已完成；仅剩可选的 `sanitize.mjs` 干净 ASCII 快速通道与重复净化热点清理可并入 Phase 3 性能波次。

#### 1.4 候选项 8：守护基础设施拆分、MCP 工具深化与诊断/入口瘦身
- **目标模块与接缝**：`src/daemon/service.mjs` → `src/private-fs.mjs`（已落地）+ `src/daemon/{lock,ipc,pid}.mjs`；`src/cache.mjs`（自 `daemon/cache.mjs` 迁出）；`src/mcp/{tools,confirm,server,transport}.mjs`；`src/cli/doctor.mjs`；`src/main.mjs` → `src/cli/{serve-cmd,mcp-cmd}.mjs`。
- **改动落点**：
  1. **守护与权限底层**：`ensurePrivateDir` / `ensurePrivateFile` 已在 `a6c9f33` 迁至 `src/private-fs.mjs`、帧缓存格式已迁至顶层 `src/cache.mjs`（`config.mjs` 与 `daemon/*` 复用）；后续只需拆 `daemon/service.mjs` 为 `lock.mjs`（含非破坏性只读 `isServeLockHeld`）、`ipc.mjs`（Named Pipe / UDS + post-listen error 处理）、`pid.mjs`，并合并 `src/cache.mjs` 同步/异步行扫描器与压缩核心及补齐 Windows 重命名重试。
  2. **MCP 工具与自愈**：`mcp/tools.mjs` 引入 Schema 驱动的通用校验器（仅留 `create_session` 互斥字段与 `answer_pending` `oneOf` 钩子）；合并 `confirm.mjs` 写工具表与摘要模板进单一 `TOOL_SPECS`（同时补全 MCP `annotations`: `readOnlyHint`/`destructiveHint`）；移除 `transport.mjs:205` 硬编码的 `ERR_ELICITATION_TIMEOUT`；`mcp/server.mjs` 在连接或 RPC 报传输断线时复位连接状态支持自动重连；建立在 `TOOL_SPECS` 之上后可按需扩展只读工具（见 §5.5）。
  3. **`doctor.mjs` 与 `main.mjs`**：将 `runDoctor` 拆为 5 个纯/可注入域模块（`runtime` / `config-daemon` / `auth` / `tools` / `hosts`），复用 `config.mjs` `DEFAULT_CONFIG`、`connect/credentials.mjs` 导出的 `mintCookieFromSecret` 与 `connect/probe.mjs`；将 `runServe` 与 `runMcp` 迁出 `main.mjs`，集中 `init`/`where` 与连接配置构建。
- **收益**：新增 MCP 工具只声明一处即可同步 Schema/权限/审批摘要/注解；`doctor` 消除与 `config` 漂移并支持按域单测。

---

### 4.2 Phase 2：TUI 状态、**Pane** 接缝、渲染视图与输入交互原语（波次二）

#### 2.1 候选项 3：共享 **AppearanceStore** 与独占式 **PaneManager**
- **目标模块与接缝**：`src/config.mjs`、`src/ui/appearance-store.mjs`（新）、`src/ui/pane-manager.mjs`（新）、`src/ui/session-{view,screen,actions,keys,split}.mjs`、`src/ui/commands*.mjs`、`src/ui/cmd-*.mjs`、`src/cli/home*.mjs`。
- **改动落点**：
  1. `config.mjs` 导出唯一 `DEFAULT_CONFIG` 与选项元数据表；抽出纯文本 `extractCodeBlocks` 离开 `cmd-view.mjs`；统一 `formatNoteError`/`notifyNote` 为单一命令助手模块。
  2. 建立共享 **AppearanceStore**：Home 与会话页共用同一 store 实例管理全部外观项、theme 重建、`config.toml` 持久化与变更订阅通知（替代 `session-view.mjs` 10 个重复 setter 闭包与 `createScreenView` 的 20 个初值+getter 对）。
  3. 建立独占式 **PaneManager**：独家持有 `panes`、`focus`、`split`、`orientation`、`splitRatio`、`activePanel`、`mru`，所有增删/切换/关格通过它执行并触发集中清理回调（彻底消灭 `Ctrl+B x` 漏清 `ui.editing`/toast 与 `isSessionPane` 6 份复制）；所有分屏/最近会话列表统一调用 `session-index.mjs`。
  4. 干净迁移内部模块与内部测试（`createScreenView`、`createActions`、`attachKeys`、`runCommand` 直接收 `{ appearance, panes, ... }`，不留 40 字段旧平铺兼容壳，对外 `openSession` 签名 100% 不变）。

#### 2.2 候选项 4：闭合 **Pane** 接缝（3 适配器）与共用面板底座（ADR-0003）
- **目标模块与接缝**：`src/ui/pane.mjs`、`src/ui/panel-base.mjs`（新）、`src/ui/file-browser.mjs`、`src/ui/git-panel.mjs`、`src/ui/file-pane.mjs`（删）、`src/ui/git-pane.mjs`（删）、`src/ui/session-{view,keys,screen}.mjs`。
- **改动落点**：
  1. **Pane** 接缝统一 `kind`、`id`、`title`、`scrollBy(delta)`、`start()`（可重入重启）、`stop()`、`acceptsPrompt` 等契约，同时保持 `pane.mjs` 无渲染纯度；消除 `session-view`/`session-keys`/`session-screen` 内所有 `kind === 'git'` 伪造方向键与 `isToolPane` 特判。
  2. 抽取 `panel-base.mjs` 收敛可滚动列表视口/高亮框架、页头/分割线/页脚绘制、二进制/体积/`realpathSync` 路径安全护栏与 `keymap.normalizeKey`；`file-browser.mjs` 与 `git-panel.mjs` 直接满足 **Pane** 接缝，删除 `file-pane.mjs`/`git-pane.mjs` 浅包装；一并为 `/git` 补齐 `i` 插入 `@路径`、`/` 内联过滤与复制 Toast 校验。

#### 2.3 候选项 5：重聚渲染视图层（**FoldState**、记忆化指标、`ansi.mjs`）
- **目标模块与接缝**：`src/ui/view*.mjs`、`src/ui/render-*.mjs`、`src/ui/session-metrics.mjs`（新）、`src/ui/ansi.mjs`（新）、`src/ui/status-bar.mjs`、`src/ui/sidepanel.mjs`、`src/ui/width.mjs`、`src/ui/dim.mjs`、`src/ui/markdown.mjs`、`src/ui/syntax.mjs`、`src/ui/ascii-art.mjs`、`src/ui/theme.mjs`、`src/ui/art-pack.mjs`。
- **改动落点**：
  1. **FoldState 值对象**：用单一显式 Map（`collapse` / `expand` 标签）替换 `view-folding.mjs` 的 5 张 `WeakMap`，移除渲染期 `buildUnits()` 对折叠状态的静默突变与三份重复切换分支，消除 `view.mjs` 1 行 DI 透传；清理死状态 `collapsedHintShown`/`toolCalls`；把 `completionLines` 移回 `completion-layer.mjs`；把 Style 2 缓存检查前置到 `buildProcessSteps()` 之前。
  2. **记忆化会话指标**：`session-metrics.mjs` 整合 `resolveContextPressure`、`resolveTimingStats`、`countActiveBackground`、`hasActiveToolCall`，按 `state.events` 水位单次扫描并统一 Layout B/C「工具执行中」口径；`resolveGitBranch` 改后台异步刷新（stale-while-revalidate），渲染热路径零同步磁盘 I/O。
  3. **SGR 与色彩共享底层**：`src/ui/ansi.mjs` 统一 SGR 解析、调色板能力嗅探（修正 `mono` 判定歧义）与 O(1) `rgbToAnsi256`，依 [ADR-0005](../docs/adr/0005-preserve-hand-tuned-ansi256-tables.md) 保留手写 `ansi256` 表；消除 `render-events.mjs` 22 字段参数袋与重复 `isFiniteNumber`/时间漂移守卫。

#### 2.4 候选项 7：合并终端输入编辑、卡片与列表交互原语
- **目标模块与接缝**：`src/cli/home-menu.mjs`（删）、`src/cli/home-{input,render,actions}.mjs`、`src/cli/picker.mjs`、`src/ui/input-editor.mjs`（新）、`src/ui/bottom.mjs`、`src/ui/session-keys.mjs`、`src/ui/card.mjs`、`src/ui/list-layer.mjs`。
- **改动落点**：
  1. 提取 Grapheme 光标编辑核心与终端转义/粘贴看门狗分帧状态机供 `home-input.mjs`、`bottom.mjs`、`session-keys.mjs` 共用；消除 `session-keys.mjs` 内部重复 SGR 鼠标解析与闭合浮层 `Tab` 补全。
  2. 删除 `src/cli/home-menu.mjs`；扩展 `card.mjs:renderCard` 支持居中徽标/副标题，替代 `home-render.mjs:buildRoundedCard`。
  3. 为 `list-layer.mjs` 增加可选 `filterable: true`（`/` 实时过滤 + `paintMatch` 高亮），赋能 `/sessions`、`/model`、`/help`、`/trajectory`、`/split`；抽出共享 `withRawScreen` 与 `clampViewport` 供 `picker.mjs`/`home.mjs`/`list-layer.mjs` 复用。

---

## 五、Phase 3（`v0.6.0`）：传输多路复用、性能热点、i18n 解耦与质量演进

### 5.1 单连接 `/api/remote.mux` WebSocket 多路复用与全链路 `AbortSignal`
- 在 `ConnectionManager` 内实现单条托管 WebSocket 多路复用通道，复用 `followSession`、`$events` 与 `workspace/follow`：
  - **收益**：SSH 隧道并发连接数与握手延迟降至 1 条连接；背压在逻辑流层独立控制（流级窗口/队列暂停），不再暂停底层 TCP socket，彻底根除心跳 `pong` 饥饿（`P1-8` 的最终架构解）。
- 打通 `client.connect(signal)` → `conn.init(signal)` → `probeHost` / `createTunnel` / `bootHost` / `checkStatus` 端到端取消信号传播。

### 5.2 渲染与启动热点优化（在 ADR-0001 行级差分底座内加速）
- [src/ui/syntax.mjs](../src/ui/syntax.mjs#L148-L154)：`raw.slice(i).match(...)`（`O(L²)`）改用粘性正则 `/y` + `lastIndex`（`O(L)` 零拷贝）。
- [src/ui/width.mjs](../src/ui/width.mjs)：`visibleWidth` 加纯可打印 ASCII 快速路径；移除 `wrap()` 给数组挂 `_pendingTokens` 引起的 V8 elements-kind 反优化；修复 `highlightAnsi` 切分 `\u2699\uFE0E` 变体选择符的 bug；限制 `applySgrToState` 增量 SGR 无界拼接；`charWidth` 对 CJK 常用区做高频分支前置。
- 循环内正则预编译：`width.mjs:484`（搜索高亮）、`markdown.mjs:383`、`export-format.mjs:63` 移出逐行循环。
- [src/ui/ascii-sprites.mjs](../src/ui/ascii-sprites.mjs#L476)：将 `MASCOT_DUO_SCENE_SPRITE` 改为惰性求值 `getDuoSceneSprite()`，减少启动冷加载开销。
- [src/connect/probe.mjs](../src/connect/probe.mjs#L27-L76)：`listenerPorts` 改异步 `execFile` + 超时与足够 `maxBuffer`，消除 Windows 启动/`reprobe()` 时 `tasklist` 阻塞事件循环 300–800ms。
- [src/daemon/cache.mjs](../src/daemon/cache.mjs#L251-L263)：`appendFrame` 缓存目录/文件权限确认态与流位置，减少每帧 6–8 次同步 syscall。

### 5.3 i18n 剩余结构解耦与双语语言包（Backlog R9 续篇）
- `6053d87` 已完成全仓 40+ 模块的 `LABELS` 文案表收口，且 `background.mjs:paintCollapsed` 已完成参数化；在此基础上清理剩余结构耦合，并正式提供中/英语言包切换：
  1. [src/ui/render-process-group.mjs](../src/ui/render-process-group.mjs#L68) 硬编码 `prefixPlainW = 13` 改用 `visibleWidth(...)` 动态计算；
  2. [src/ui/sidepanel.mjs](../src/ui/sidepanel.mjs#L23-L29) `SECTION_ICONS` 改用英文语义键（`'context'` / `'model'` / `'session'` / `'progress'` / `'mascot'`）而非中文标题文本；
  3. 统一残余中英混排单位片段（如 `lines`/`行`、`finished`/`完成`、`+N more`/`行未显示`）；
  4. 新增语言包切换机制（`/lang` 命令或 `config.toml` 配置项，内置 `zh-CN` / `en` 两套完整文案包）。

### 5.4 工程质量、CI 门禁与测试补强
- **TypeScript 真实编译门禁**：在 `package.json` / CI 中接入 `tsc --noEmit`，同时校验 `types/index.d.ts`、`types/core.d.ts` 与最小消费者示例。
- **测试去脆化与盲区补齐**：
  - 放宽/重设计 `test/background-source.test.mjs`、`test/session-events.test.mjs`、`test/workspaces.test.mjs`、`test/verify.test.mjs` 的紧时间断言，防止 `darwin-x64` 等慢 runner 误红；
  - 为当前零直测的 19 个核心子模块补齐单测（重点：`TurnTracker`、`AppearanceStore`、`PaneManager`、`panel-base`、`FoldState`、`session-metrics`、`daemon/control`、`cli/args`、`doctor` 5 域、`mcp/tools` Schema 校验与定时器释放）；
  - 修复 `test/prod-dist.test.mjs` 仅查 `.nsi` 文本与漏测 `dist/core.mjs` / `import 'dsh-trail/core'` 的盲区；为 R4 补齐非 Windows 下安装脚本纯函数用例；
  - `npm run check` 扩展为检查全仓 `src/**/*.mjs`；将 `harness.self.test.mjs` 与 `tier3-*`/`tier4-*` 纳入 CI；在 `.github/workflows/release.yml` 评估补齐 `win32-arm64` 安装器产物。

### 5.5 体验、视觉与生态扩展（2026-12-09 新增规划）
1. **宽屏侧边栏工作台抽屉化（Sidepanel Drawer / Tabs）**：在 `>=120` 列宽屏将 [src/ui/sidepanel.mjs](../src/ui/sidepanel.mjs) 升级为可切换 Tab 的工作台抽屉（`进展/看板娘` · `Files` · `Git`），复用 Phase 2.2 落地的 **Pane** / `panel-base` 接缝，在会话内无需切出全屏或手动 `/split` 即可侧览目录与 Git diff（前置依赖：`refactor/pane-seam-and-panels`）。
2. **像素画与 Logo 视觉精修（延续 `2ee035d`）**：
   - 在 [src/ui/ascii-art.mjs](../src/ui/ascii-art.mjs)（与 `2.3` `src/ui/ansi.mjs` 协同）为 `ansi256` 降级路径补齐有序 Bayer 抖动与感知均匀色差（如 OKLab），缓解 256 色 SSH 终端上的立绘与渐变色带（依 [ADR-0005](../docs/adr/0005-preserve-hand-tuned-ansi256-tables.md) 保持 `theme.mjs`/`art-pack.mjs` 手写表不动）；
   - Logo B 渐变色随 `theme` / `artPack` 自适应联动（`engineering` 冷青/钢蓝、`atelier` 鲸蓝→星紫粉、`paper-light` 浅色主题自动切深色字阶防发白）。
3. **MCP 只读生态工具按需扩展**：在 `8B` 完成 `TOOL_SPECS` 单一元数据、MCP `annotations`（`readOnlyHint` / `destructiveHint`）与断线自动重连后，按需新增只读工作区文件/Git 变更摘要、队列查询等 MCP 工具。
4. **克制边界重申**：继续不纳入依赖 Host 未开放 RPC 的 `D5`（服务端全文搜索）与 `D6`（删除会话），也不突破 [ADR-0001](../docs/adr/0001-zero-runtime-dependency-row-renderer.md) 与 [docs/backlog.md](../docs/backlog.md) §F 红线（不换 Ink/Ratatui 等重框架、不上 Kitty/Sixel 原生图片协议、`/files` 与 `/git` 维持只读边界）。

---

## 六、总排期路线图与短分支切分建议

遵循 [docs/README.md](../docs/README.md) 的短分支约定（`fix/*`、`refactor/*`、`feat/*`、`chore/*`），按以下依赖顺序推进：

```mermaid
flowchart LR
  P0A["fix/p0-installer-types-mcp\n(P0-1, P0-2, P0-3 + tsc)"]
  P0B["fix/p0-connect-daemon-core\n(P0-4, P0-5, P0-6, P0-7, P0-8)"]
  P0C["fix/p1-tui-export-docs\n(P1-1~P1-12 + 死导入 + R8 + 文档对齐)"]

  P1A["refactor/core-headless-seam\n(候选项 1: core 零 UI/daemon + ws 裁剪)"]
  P1B["refactor/turn-tracker-and-events\n(候选项 2: TurnTracker + $events)"]
  P1C["refactor/sanitize-tiers-and-export\n(候选项 6: 三档净化 R7 + 统一导出)"]
  P1D["refactor/daemon-mcp-doctor\n(候选项 8: service/cache + MCP + doctor/main)"]

  P2A["refactor/appearance-and-pane-manager\n(候选项 3: AppearanceStore + PaneManager)"]
  P2B["refactor/pane-seam-and-panels\n(候选项 4: Pane 接缝 + 共用面板 + /git 对齐)"]
  P2C["refactor/view-fold-metrics-ansi\n(候选项 5: FoldState + 指标 + ansi.mjs)"]
  P2D["refactor/shared-input-cards-lists\n(候选项 7: 编辑/分帧 + card + list-layer /)"]
  P2E["feat/sidepanel-workbench-drawer\n(侧边栏 Tab 抽屉: 看板娘/Files/Git)"]
  P2F["feat/pixel-art-dither-and-logo-theme\n(256 色 Bayer+OKLab 抖动 + 主题联动 Logo B)"]

  P3A["feat/ws-mux-and-abort-flow\n(v0.6: 单连接 remote.mux + AbortSignal)"]
  P3B["perf/hotpaths-and-async-probe\n(v0.6: syntax/y + width + 异步 probe)"]
  P3C["refactor/i18n-prep-and-ci-gates\n(v0.6: R9 剩余解耦 + 全仓测试/CI 补强)"]
  P3D["feat/i18n-locale-pack\n(R9 续篇: 双语语言包 zh-CN/en)"]

  P0A --> P0B --> P0C
  P0C --> P1A --> P1B
  P0C --> P1C
  P1A --> P1D
  P1C --> P2C
  P1B --> P2A
  P2A --> P2B --> P2D
  P2B --> P2E
  P2A --> P2C --> P2F
  P1D --> P3A
  P2C --> P3B
  P2D --> P3C
  P3A --> P3C
  P3B --> P3C --> P3D
```

### 短分支里程碑清单

| 阶段 / 版本 | 建议短分支 | 状态 | 核心交付物 | 合入退出门禁 |
|---|---|---|---|---|
| **Phase 0 (`v0.5.5`)** | `fix/p0-installer-types-mcp` | ✅ 已完成 (`v0.5.5`) | `P0-1`（NSIS）、`P0-2`（`types/core.d.ts` + `tsc`）、`P0-3`（`export_markdown` 15s 泄漏） | `npm test`（`mcp-server` < 2s）+ `tsc --noEmit` + `workflow_dispatch` NSIS |
| **Phase 0 (`v0.5.5`)** | `fix/p0-connect-daemon-core` | ✅ 已完成 (`v0.5.5`) | `P0-4`（`serve --detach` SSH）、`P0-5`（`relay` 错误分级）、`P0-6`（去 `process.exit`）、`P0-7`（首轮与竞态）、`P0-8`（git symlink） | 全套单测 + 新增回归锚点全绿 |
| **Phase 0 (`v0.5.5`)** | `fix/p1-tui-export-docs` | ✅ 已完成 (`5926828`) | `P1-1`–`P1-12` + 死导入清理 + R8 3 处断言 + `state`/`backlog`/`spike` 文档对齐 | `npm test` + `NO_COLOR=1 npm test` + E2E `tier1`–`tier4` + 发 `v0.5.5` |
| **Phase 1 (深化 I)** | `refactor/core-headless-seam` | ✅ 已完成 (`a6c9f33`) | 候选项 1：`core` 零 `ui`/`daemon`/`smol-toml`，回放注入，`attach` 状态结构化，`ws` 服务端裁剪 | `dist/core.mjs` 传递闭包零 UI/daemon + `tsc` + `prod-dist` |
| **Phase 1 (深化 I)** | `refactor/turn-tracker-and-events` | ✅ 已完成 (`e378a18`) | 候选项 2：`TurnTracker` 深模块吸收 3 浅模块 + `$events` 封装与活跃重连 | `TurnTracker` 纯喂帧全场景单测 + E2E SDK 全绿 |
| **Phase 1 (深化 I)** | `refactor/sanitize-tiers-and-export` | ✅ 已完成 (`173c237` / `7950008`) | 候选项 6：三档 **SanitizeTier**（R7）+ ASCII 快路 + 导出统一 + 删 `ui/sanitize.mjs` | 三档对抗测试 + Makefile Tab 导出/复制测试 |
| **Phase 1 (深化 I)** | `refactor/daemon-mcp-doctor` | ✅ 已完成 (`8b3573e`) | 候选项 8：`service` 拆 `pid`/`lock`/`ipc`/`control` + `cache` 去重与 Win 重试 + MCP Schema 校验/注解/重连 + `doctor`/`main` 拆分 | `service`/`cache`/`mcp`/`doctor` 单测 + `tier1/2-mcp` E2E |
| **Phase 2 (深化 II)** | `refactor/appearance-and-pane-manager` | ✅ 已完成 (`dd238c3`) | 候选项 3：共享 **AppearanceStore** + 独占 **PaneManager** + 去 40 字段兼容壳 | `session-*`/`home`/`commands` + `tier1/2-appearance` E2E |
| **Phase 2 (深化 II)** | `refactor/pane-seam-and-panels` | ✅ 已完成 (`ad5b40a`) | 候选项 4：统一 **Pane** 接缝 + `panel-base` + 删 `file-pane`/`git-pane` + `/git` `i` 与 `/` | **Pane** 三适配器契约测试 + `tier2-panels` E2E |
| **Phase 2 (深化 II)** | `refactor/view-fold-metrics-ansi` | ✅ 已完成 (`1094c09`) | 候选项 5：**FoldState**（去 5 `WeakMap`）+ `session-metrics` 记忆化/异步 git + `ansi.mjs` + 缓存前置 | `golden-frames` 逐字节对比 + `view`/`status-bar`/`sidepanel` 全绿 |
| **Phase 2 (深化 II)** | `refactor/shared-input-cards-lists` | ✅ 已完成 (`3b3bb7c`) | 候选项 7：共享编辑/分帧 + 删 `home-menu` + 复用 `card.mjs` + `list-layer` `/` 过滤 | `bottom`/`home`/`list-layer`/`picker` + `tier1/2-tui` E2E |
| **Phase 2 (体验扩展)** | `feat/sidepanel-workbench-drawer` | ✅ 已完成 (`6fa97e6`) | 宽屏 `sidepanel` Tab 抽屉化（`进展/看板娘` · `Files` · `Git`），复用 **Pane** / `panel-base` | `sidepanel` / `session-screen` 单测 + `tier1/2-tui` 断点/切 Tab E2E |
| **Phase 2 (视觉精修)** | `feat/pixel-art-dither-and-logo-theme` | ✅ 已完成 (`746b01b`) | `ascii-art.mjs` 256 色 Bayer 有序抖动 + OKLab 感知色差，Logo B 随 `theme`/`artPack` 自适应联动 | `ascii-art` / `theme` 单测 + `tier1/2-artpack` E2E（含 `NO_COLOR`/`ansi256`） |
| **Phase 3 (`v0.6.0`)** | `feat/ws-mux-and-abort-flow` | ✅ 已完成 (`0ee0d6c`) | 单连接 `/api/remote.mux` 多路复用 + 端到端 `AbortSignal` 传播 | `stream`/`rpc`/`attach`/live 测试 + 断流/背压压测 |
| **Phase 3 (`v0.6.0`)** | `perf/hotpaths-and-async-probe` | ✅ 已完成 (`7950008` / `0ee0d6c`) | `syntax /y` + `width` 快路 + 异步 `probe` + `ascii-sprites` 惰性 + `cache` 减 syscall | `npm run test:pressure` + 基准对比验证 |
| **Phase 3 (`v0.6.0`)** | `refactor/i18n-prep-and-ci-gates` | ✅ 已完成（第 5 波） | 慢 runner 去脆化 + 补齐 `args`/`daemon-control`/`doctor-domains`/`mcp-tools-schema` 盲区 + CI `tier3/4` & `harness.self` + 文档同步 | 全量单测 + `NO_COLOR=1` + E2E `harness.self`/`tier3`/`tier4` + CI |
| **Phase 3 (双语扩展)** | `feat/i18n-locale-pack` | ✅ 已落地（第 5 波） | R9 剩余结构解耦 + 基于 `LABELS` 表的零越层动态双语引擎与 `/lang`、`config.toml` 双语切换（`zh-CN` / `en`） | 全量英文文案单测 + `core-entry` 零越层 + `golden-frames` / `tier1-tui` 双语回归 |

---

## 七、全阶段验证计划

> **门禁口径（2026-12-06 实测修正）**：本仓库当前有 2 条已知环境红（另一条线在修 `test/prod-dist.test.mjs`，勿并发改动），所以「`npm test` 全绿」在执行层面写作「除这两条已知红外全绿」，它们修掉后恢复字面口径。
> 类型门禁 `npm run check:types` 已接入（`tsconfig.json` + CI 一步），`.nsi` 也已在本机用 NSIS 3.13 真编译通过（`makensis` exit 0）。
> 但安装器的**运行时**行为（`HKCU\Environment\Path` 的实际写入）在本机沙箱里验不了——NSIS 安装器在此环境一律 exit 2,连只建目录的最简探针都跑不起来——只能由 CI `workflow_dispatch` 或真机安装验证。

### 7.1 自动化验证命令（每条短分支合入 `master` 前必跑）

```powershell
# 1. 语法检查（Phase 3 后覆盖全仓 src/**/*.mjs）
npm run check

# 2. 离线单元测试（含无色环境）
npm test
$env:NO_COLOR='1'; npm test; Remove-Item Env:NO_COLOR

# 3. 压力基准与构建 4 份 Bundle
npm run test:pressure
npm run build

# 4. 分层 E2E 全套件
node --test test/e2e/harness/harness.self.test.mjs test/e2e/tier1-*.test.mjs test/e2e/tier2-*.test.mjs test/e2e/tier3-*.test.mjs test/e2e/tier4-*.test.mjs

# 5. 新增类型与核心门禁（Phase 0 / Phase 1 落地后纳入）
npx tsc --noEmit
node --test test/mcp-server.test.mjs   # 校验总耗时 < 2s，无 15s 定时器泄漏
node --test test/core-entry.test.mjs   # 校验 dist/core.mjs 传递依赖零 ui/daemon/smol-toml
```

### 7.2 跨平台与人工验证清单

1. **Windows NSIS PATH 保型（`P0-1`）**：通过 `workflow_dispatch` 触发 `.github/workflows/release.yml` 编译 `dsh-trail-win32-x64-setup.exe`，在包含 `REG_EXPAND_SZ` 型 `HKCU\Environment\Path`（如含 `%USERPROFILE%\bin` 与相似名 `dsh-trail-old`）的 Windows 环境静默安装 `/S` 并卸载，验证：
   - 注册表类型仍为 `REG_EXPAND_SZ`；
   - `%USERPROFILE%\bin` 与 `dsh-trail-old` 完整保留，安装路径精确增删。
2. **SSH 隧道 `serve --detach`（`P0-4`）**：对配置了 `ssh` 的远程 `[[hosts]]` 执行 `dsh-trail serve --detach --recent 1` → `dsh-trail serve --status` → `dsh-trail serve --stop`，确认无端口占用冲突且可从断网恢复。
3. **TUI 与 CLI 手测项**：
   - `theme = "default"` 下切 `/artpack engineering` 与 `/artpack atelier`，验证配色生效且标题文字不被 `\x1b[0m` 洗白；
   - `/files` 目录浏览模式下验证鼠标滚轮自由滚动；`/git` 验证 `i` 插入 `@路径`、`/` 实时过滤、符号链接越界拒读；
   - `dsh-trail resume`（存在子代理时）验证 `Tab` 正常循环 `全部/运行中/当前目录`、`Ctrl+A` 切换子代理；
   - `dsh-trail export <id> --format json` 与 `/copy code` 含 `\t` 的 Makefile 代码块，验证 Tab 完整保留且控制台无转义注入。

### 7.3 执行勘误（2026-12-06 落地时逐条核对）

计划写完后按源码核对，下面几条与代码不符，落地时按勘误执行（不要照原文改）：

- **P1-12 (b) `boot.mjs` 安全 stdio：不成立。** `boot.mjs:101` 的 stdio 已经是 `ignore/pipe/pipe`——stdin 早就 ignore，父进程不持有写端，拿不到 EPIPE/SIGPIPE（Windows 上更没有 SIGPIPE）。stdout 的 `pipe` 是 `e82f324` 特意改的，`--boot` 要靠它从 web profile 的输出里取 launch URL 换会话 cookie，改成 ignore/inherit 等于废掉这个能力。真正的隐患在反方向（客户端退出后 Host 再写 stdout/stderr 会 EPIPE），正解是让 Host 把 URL 落到文件、客户端读文件（参照 `daemon/control.mjs:183` 的 logFd 做法），属设计改动。
- **P1-1 措辞：不是「映射错了」，是「没有映射」。** `ART_PACK_TOKEN_OVERRIDES` 的 preset 键只有 mono/midnight/nord-mist/catppuccin-mocha/paper-light/violet-frost 六个规范名；`default`/`dark`/`light` 三个别名预设查不到对应表，切 artPack 静默 no-op。修法是补别名表。
- **P1-2 取色归属：`renderInlineEditDiff` 不自己取色。** 树轨颜色由调用方（`render-process-group.mjs`）预上色后作为 `indent` 传进来，被 `stripTerminalControls` 整段剥掉。修法是在 indent 上保留 SGR，而不是去改取色逻辑。
- **量化基线：模块数与总行数实测准确（115 个 / 35,373 行），单文件行数系统性偏高。** 实测：`main.mjs` 766（计划写 818）、`client.mjs` 1175（1270）、`theme.mjs` 989（1037）、`service.mjs` 853（915）、`api.mjs` 69（71）。引用行数时以实测为准。
- **死导入数量：`api.mjs` 实际 15 条（计划写 12），`client.mjs` 实际 1 条（计划写 3）。**


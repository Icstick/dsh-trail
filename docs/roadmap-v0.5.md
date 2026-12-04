# v0.5.0 分阶段实施路线图（2026-12-04）

> 本文档把 [backlog.md](backlog.md) 中剩余的全部待做项（A / B / C / D 全线，含 A7 滚动区域与 C 线三期面板）拆成 **6 个可独立合入、独立验收的阶段**。
> 基线：`v0.4.0`（`master` @ `d9e29c5`）；前置决策已在 [backlog.md](backlog.md) 确认：**全线纳入、C 线按期一 → 期二 → 期三顺序推进、渲染底座同时落地 A6 与 A7**。

---

## 全局依赖与推进顺序

```mermaid
flowchart LR
  P1["Phase 1: 小债与文档收口\n(D13/D12/D7/D8/B1/D14 + 清分支)"]
  P2["Phase 2: 渲染底座\n(A6 帧预算 → A7 滚动区域)"]
  P3["Phase 3: 视觉精修\n(B3 动效 + B6 contrast)"]
  P4A["Phase 4.1: C 期一\n(/files 全屏浏览与预览)"]
  P4B["Phase 4.2: C 期二\n(pane.kind 泛化进分屏)"]
  P4C["Phase 4.3: C 期三\n(git 只读面板)"]
  P5["Phase 5: D2 大文件拆解\n(逐文件无行为变更重构)"]
  P6["Phase 6: D4 六平台发版验收\n(v0.5.0 预发布/正式发布)"]

  P1 --> P2
  P2 --> P3
  P2 --> P4A
  P4A --> P4B
  P4B --> P4C
  P3 --> P5
  P4C --> P5
  P5 --> P6
```

> **为什么把 D2 大文件拆解放在 Phase 5？**
> Phase 2（`screen.mjs`）、Phase 3（`view.mjs` / `theme.mjs`）、Phase 4（`session-screen.mjs` / `pane.mjs`）会改动核心渲染与视图路径；若先大规模拆文件再做特性开发，合并与排查成本都会成倍放大。如果在 Phase 4 前想先清理某个单文件（如 `view.mjs`），可把 Phase 5 对应条目单独前置。

---

## Phase 1：清债与基线收口（预计 1.5 小时 · 风险低）

清空低风险、立即可见的问题与文档债，保证全套单测在任何环境变量下零噪音全绿。

### 1.1 D13：显式 `colorMode` 优先于环境 `NO_COLOR`
- **涉及文件**：
  - [src/ui/theme.mjs](../src/ui/theme.mjs)（`detectColorCapability`）
  - [test/theme.test.mjs](../test/theme.test.mjs)
- **改动方案**：
  - 调整 `detectColorCapability(env, stream, colorMode)` 优先级为：
    1. `FORCE_COLOR`（非空最高优先）
    2. **显式 `colorMode`**（非空且 `!== 'auto'`，如 `'truecolor'` / `'ansi256'` / `'basic16'` / `'none'`）
    3. `NO_COLOR`（非空且 `colorMode === 'auto'` 时返回 `'none'`）
    4. `TERM === 'dumb'` → `!stream?.isTTY` → 终端深度探测
  - 同步更新 [test/theme.test.mjs](../test/theme.test.mjs) 中原断言 `detectColorCapability({ NO_COLOR: '1' }, tty, 'truecolor') === 'none'` 的用例，改为验证显式 `colorMode` 优先、`'auto'` 模式仍严格遵守 `NO_COLOR`。
- **判据**：在 `NO_COLOR=1` 环境下运行 `npm test` 全部通过，消除 3 条颜色探测误红。

### 1.2 D12：`clipTailTo()` 保留 ANSI / OSC 8 色彩样式
- **涉及文件**：
  - [src/ui/width.mjs](../src/ui/width.mjs)（`clipTailTo`）
  - [test/width.test.mjs](../test/width.test.mjs)
- **改动方案**：
  - 当前 `clipTailTo` 先 `stripAnsi(str)` 再截尾部，导致彩色路径或状态后缀掉色。
  - 改为使用 `tokenizeAnsi(str)` + 懒字素扫描定位保留起点，追踪起点前累计活跃样式 `{ sgr, osc8 }`，在省略号 `ell` 之后重新激活该样式并在行末闭合未关闭的 OSC 8 / SGR；同时保证 `visibleWidth(out) <= maxCols` 且不截断宽字符 / ZWJ。
- **判据**：新增单色/多段嵌套 SGR、OSC 8 链接与 CJK 混合的 `clipTailTo` 断言，确保尾部样式不丢失、宽度不越界。

### 1.3 D7：`/copy` 无 OSC 52 终端兜底提示
- **涉及文件**：
  - [src/ui/cmd-view.mjs](../src/ui/cmd-view.mjs)
  - [test/commands-run.test.mjs](../test/commands-run.test.mjs)
- **改动方案**：
  - 当 `result.reason === 'unavailable' || result.reason === 'write-failed'` 时，提示给出可执行兜底命令：`复制失败：剪贴板不可用，可改用 dsh-trail copy <短id>`。
  - 在 `/help` 的 `/copy` 说明补一句终端不支持 OSC 52 时可用 `dsh-trail copy` 输出到标准输出。保持现有 `(OSC52)` / `(系统剪贴板)` 成功提示不变，以免破坏既有 E2E 断言。

### 1.4 D8：窄屏（`<120` 列）后台任务摘要兜底
- **涉及文件**：
  - [src/ui/status-bar.mjs](../src/ui/status-bar.mjs)、[src/ui/session-screen.mjs](../src/ui/session-screen.mjs)
  - [test/status-bar.test.mjs](../test/status-bar.test.mjs)
- **改动方案**：
  - 侧栏在 `<120` 列自动隐藏；检查当 `activeJobs > 0 || activeSubagents > 0` 时，Layout B（Row 1）与 Layout C（60–119 列中宽档）顶栏稳定保留紧凑活跃计数徽标（如 `⚙ 1  ◈ 2`），避免在摘要阶段被其他低优先级片段挤掉，并补充 80/100 列单测覆盖。

### 1.5 B1 + D14 + 旧分支清理
- **B1**：新增 `docs/visual-rules.md`，沉淀六条视觉规则（三级表面 `canvas / panel / raised`、焦点只改边框色、强调色三用、符号单格宽度约束、4 级色彩降级阶梯、对比度档位），并在 [state.md](state.md) 与 [docs/README.md](README.md) 互链。
- **D14**：在 [../README.md](../README.md) 的「作为 MCP 服务端」章节新增「安全与权限边界」小节，明确默认 `read-only` / `ask` 审批链、`mcpPermission` 校验、`stdio` 纯净输出与禁止任意 shell 执行约束。
- **分支清理**：删除本地已合入的 `release/v0.4.0-rc.1`，并确认清理远端历史分支 `feat/workbench-polish`（停在 `v0.3.0`）。

---

## Phase 2：渲染底座升级（A6 + A7 · 预计 4–6 小时 · 风险中高）

先打牢流式限频合并，再引入严格的滚动区增量输出。

### 2.1 A6：帧预算合并器（Frame-Budget Coalescer）
- **涉及文件**：
  - 新建 `src/ui/frame-scheduler.mjs`（纯调度器，支持注入时钟以便单测）
  - 改造 [src/ui/session-view.mjs](../src/ui/session-view.mjs) 中的 `requestRedraw`
  - 新增 `test/frame-scheduler.test.mjs`
- **设计要点**：
  - 提供 `createFrameScheduler(drawFn, { budgetMs = 16, now, setTimer, clearTimer })`：
    - `request({ urgent = false } = {})`：
      - **`urgent: true`**（键盘输入、光标移动、resize、弹窗/层切换）：走 `setImmediate` 立即出帧，保持零输入延迟并刷新 `lastDrawAt`。
      - **`urgent: false`**（流式 delta、动画 tick、projection 刷新）：距上次绘制 ≥ `budgetMs` 时同 tick 合并后立即出帧；不足 `budgetMs` 时合并到剩余窗口末端的单个 trailing 定时器。
    - 提供 `flush()`（强制落盘一帧）与 `dispose()`（退出前彻底清理定时器）。
- **踩坑预警**：键盘回显与导航必须标为 `urgent: true`，否则真实打字手感与 E2E `waitForScreenFrame` 时序会变迟钝。
- **判据**：连续 10 次高频流式 `request()` 在 16ms 预算内仅触发 1 次（+ 窗口末最多 1 次 trailing）重绘；全量 E2E 331/331 零超时退化。

### 2.2 A7：滚动区域（`DECSTBM` + `CSI S` / `CSI T`）
- **涉及文件**：
  - [src/ui/screen.mjs](../src/ui/screen.mjs)（`Screen` 差分引擎）
  - [test/e2e/harness/tui-runner.mjs](../test/e2e/harness/tui-runner.mjs)（升级 `VirtualScreen` 状态机支持 `CSI r` / `S` / `T` / `L` / `M`）
  - [test/screen.test.mjs](../test/screen.test.mjs)、[test/e2e/harness/harness.self.test.mjs](../test/e2e/harness/harness.self.test.mjs)
- **严格启用前提（任一不满足立即回退现有行差分）**：
  1. `orientation === 'single'`（非分屏）
  2. `!showSide`（无右侧栏，因为 `DECSTBM` 按整行硬件滚屏，带侧栏会把右侧栏一起卷走）
  3. `!borderOn`（无外框，或确保外框左右列不参与错误滚动；一期先限定 `!borderOn`，稳定后再扩展到带框增量重绘左右边框/滚动条）
  4. 视口几何尺寸、`bodyStartRow..bodyEndRow`、浮层行数与上一帧一致，且未处于 `modalDim` / `fullRepaint` 状态。
- **核心流程**：
  - 检测上一帧 `body` 行数组与本帧 `body` 行数组之间的纯上移或纯下移偏移量 `delta`（`1 <= delta <= Math.floor(bodyRows / 2)`）。
  - 输出：`ESC[<top>;<bottom>r` → 定位底/顶行执行 `ESC[<delta>S`（上卷）或 `ESC[<delta>T`（下卷）→ 立即恢复 `ESC[r` → 仅用绝对定位重绘新露出的 `delta` 行 → 同步移动 `this.rowCache` 缓存切片。
  - 在 `Screen.exit()` 追加 `ESC[r` 重置终端滚动区，防止异常退出残留。
- **踩坑预警**：VT100 规范中 `ESC[<top>;<bottom>r` 会隐式归位光标到 `(1,1)`，必须成对包裹并用绝对光标定位写入露出行；禁止用 `\n` 隐式触发滚屏，以保证 Windows ConPTY 与 xterm/kitty 一致。
- **判据**：`screen.test.mjs` 构造 200×60 终端每追加一行滚动时，单帧写出 **≤ 500 B**；`VirtualScreen` 逐格比对与整屏重绘完全一致。

---

## Phase 3：视觉精修（B3 + B6 · 预计 2 小时 · 风险低）

### 3.1 B3：Toast 淡入淡出 + 流式游标两帧呼吸
- **涉及文件**：
  - [src/ui/toast.mjs](../src/ui/toast.mjs)
  - [src/ui/spin.mjs](../src/ui/spin.mjs)
  - [src/ui/view.mjs](../src/ui/view.mjs)、[src/ui/session-view.mjs](../src/ui/session-view.mjs)
  - [test/tui-overlays.test.mjs](../test/tui-overlays.test.mjs)、[test/spin.test.mjs](../test/spin.test.mjs)
- **改动方案**：
  - **Toast 生命周期样式**：记录 `shownAt`，`render(width, palette, now)` 划分三段：
    - 淡入（前 150ms）：truecolor 向背景混色 ~65% 亮度，256/16 色降级使用 `palette.dim`。
    - 常亮（中间段）：正常 `statusPillBg + level fg`。
    - 淡出（最后 250ms）：切回柔和 `dim` 过渡；`none` / `NO_COLOR` 静态纯文本展示。
    - 仅调度「淡入结束（150ms）」与「淡出开始（`durationMs - 250ms`）」两次 `.unref?.()` 精准重绘定时器，避免空转轮询；`clear()` / `dispose()` 全量清理。
  - **流式游标两帧呼吸**：在 `spin.mjs` 新增 `breathPhase(now)` / `breathStyle`，在 `animated === true` 时以 ~500ms 周期在实心 `▍` 与柔和暗态 `▍` 间切换（单格宽度严格不变），静止输出（`tail`、导出、单测）维持静态样式。

### 3.2 B6：`contrast` 对比度旋钮（`0.9 / 1.0 / 1.15`）
- **涉及文件**：
  - [src/ui/theme.mjs](../src/ui/theme.mjs)（`createTheme` 接收 `contrast`，truecolor / ansi256 下对前景与装饰色相对 `canvasBg` 做比例缩放并夹紧至 `[0, 255]`；`basic16` / `none` 透传）
  - [src/config.mjs](../src/config.mjs)（新增 `contrast` 校验与默认 `1.0`）
  - [src/cli/home-menu.mjs](../src/cli/home-menu.mjs)（外观设置子菜单新增对比度切换并持久化）
  - [src/ui/cmd-view.mjs](../src/ui/cmd-view.mjs)（新增 `/contrast 0.9|1.0|1.15` 与补全）
  - [deploy/config.example.toml](../deploy/config.example.toml)、[types/index.d.ts](../types/index.d.ts)、[test/theme.test.mjs](../test/theme.test.mjs)、[test/config.test.mjs](../test/config.test.mjs)、[test/api-types.test.mjs](../test/api-types.test.mjs)
- **判据**：`contrast === 1.0` 与现有色板字节一致；`0.9` 与 `1.15` 在 6 套主题下可分辨且无溢出/截断问题。

---

## Phase 4：文件与 Git 面板全三期（C 期一 → 期二 → 期三 · 预计 8–10 小时 · 风险中）

严格遵守只读边界：**零文件/git 写操作、不在远端执行命令、显式区分「本机 full / 远端 browse-only」**。

### 4.1 Phase 4.1 · C 期一：`/files` 全屏文件浏览与只读预览（预计 2.5–3.5 小时）
- **新建与改动文件**：
  - 新建 `src/ui/file-browser.mjs`：维护当前浏览路径、目录项（目录优先 + 名称排序、隐藏 `.git`/`node_modules` 开关）、关键字过滤、预览行数与滚动位置、扩展名语言识别并复用 [src/ui/syntax.mjs](../src/ui/syntax.mjs) `highlightCodeLine`、超 2000 行/512 KiB 截断提示、二进制检测、路径逃逸（`path.relative` 禁止超出根目录）校验。
  - 接入 [src/ui/cmd-view.mjs](../src/ui/cmd-view.mjs) & [src/ui/commands.mjs](../src/ui/commands.mjs)：注册 `/files [子路径]` 命令与补全。
  - 接入 [src/ui/session-view.mjs](../src/ui/session-view.mjs)：当全屏文件浏览器打开时切换主视图与键盘捕获；支持 `Esc` / `q` 返回会话、`i` 插入 `@路径`（含空格自动引号）回输入框、`y` 复制相对路径。
  - 远端模式复用 [src/ui/file-reference.mjs](../src/ui/file-reference.mjs) 的 `fileReferences/list`：标题后缀明示 `· 远端（只列不读）`，`Enter` 预览时诚实提示「远端会话仅支持列出与引用路径，无法读取文件内容」。
  - 新增 `test/file-browser.test.mjs` 及 E2E 交互用例。

### 4.2 Phase 4.2 · C 期二：泛化 `pane.kind`，让 `/files` 作为第二种 Pane 进分屏（预计 3–4 小时）
- **涉及文件**：
  - [src/ui/pane.mjs](../src/ui/pane.mjs)：显式标注 `kind: 'session'`。
  - 新建 `src/ui/file-pane.mjs`：实现 `kind: 'files'` 的 Pane 适配器（拥有独立 `id`、`title`、`cwd`、`scroll`、`start()`、`stop()`、`buildLines(width, pal)`、`handleKey(rawKey)`）。
  - [src/ui/session-split.mjs](../src/ui/session-split.mjs)：支持 `openFilesSplit(cwd)` 与 `/split files`、焦点切换与 `swapPanes` 兼容非会话格。
  - [src/ui/session-screen.mjs](../src/ui/session-screen.mjs)：渲染分屏时按 `pane.kind` 分流渲染，保持会话格既有 `buildUnits` / `buildLines` 契约不动。
  - [src/ui/session-view.mjs](../src/ui/session-view.mjs) & [src/ui/session-keys.mjs](../src/ui/session-keys.mjs)：抽离 `activeSessionPane()`，使焦点停留在文件格时，发消息 / `/model` / 顶栏会话指标仍安全指向最近活跃会话格而不报空指针；按 `i` 可直接把文件格选中的 `@路径` 插入另一侧会话输入框并切回焦点。
- **判据**：一格实时跟流 + 一格浏览高亮文件，双格各自滚动互不干扰，`Ctrl+B` 切换焦点与比例调整工作正常。

### 4.3 Phase 4.3 · C 期三：Git 只读面板（`/git` 与分屏 `kind: 'git'` · 预计 2.5–3.5 小时）
- **新建与改动文件**：
  - 新建 `src/ui/git-panel.mjs`（仅本机回环工作区启用；使用 `execFile('git', args, { cwd, timeout: 3000, maxBuffer: 2 * 1024 * 1024 })` 杜绝命令注入）：
    - 状态页：当前分支、ahead/behind、`git status --porcelain=v2 --branch` 分组列出 Staged / Unstaged / Untracked。
    - 提交页：最近 20 条提交（`git log -n 20` 短哈希 / 相对时间 / 作者 / 标题）。
    - Diff 预览：选中变更文件或提交按 `Enter` 查看彩色 diff，直接复用 [src/ui/diff.mjs](../src/ui/diff.mjs) 双栏行号与增删着色。
    - `r` 键刷新工作区状态；非回环远端明确提示「git 面板仅支持本机回环工作区」。
  - 注册 `/git` 与 `/split git`，直接复用 Phase 4.2 的 `pane.kind` 分屏机制。
  - 新增 `test/git-panel.test.mjs`（构建临时 git 仓库验证分支、status、log 与 diff 渲染）。

---

## Phase 5：D2 大文件安全拆解（预计 8–10 小时 · 一文件一提交）

所有拆解严格保证 **公共导出签名与类型声明（`src/api.mjs`、30 个公开模块面、`types/index.d.ts`）100% 向后兼容**，每拆完一个文件即跑全量测试 + E2E + 构建。

| 顺序 | 目标文件（当前行数） | 建议拆出模块（目标 300–600 行/文件） |
|---|---|---|
| 1 | [src/ui/view.mjs](../src/ui/view.mjs)（1939 行） | `view-cache.mjs`（单元缓存与驱逐）、`view-grouping.mjs`（Style 2 过程事件配对与分组状态机）、`view-folding.mjs`（`findToggleTarget`/`toggleUnitFold`/`toggleThinkingFold`）、`view.mjs` 留装配与重导出 |
| 2 | [src/ui/render-events.mjs](../src/ui/render-events.mjs)（1397 行） | `render-tools.mjs`（工具目标提取、`conciseToolAction`、`buildPill`）、`render-process-group.mjs`（`renderProcessGroup`、`renderThinkingBlock`）、`render-events.mjs` 留事件主分发 |
| 3 | [src/api.mjs](../src/api.mjs)（1514 行） | `api-watch.mjs`（`watchSession` 流消费与去重）、`api-turn.mjs`（`promptAndWait` 队列隔离与结算）、`api-pending.mjs`（`listPending`/`respondPending`）、`api.mjs` 留 `createClient` 与导出兼容层 |
| 4 | [src/ui/screen.mjs](../src/ui/screen.mjs)（1269 行） | `screen-layout.mjs`（分屏几何/标题栏/滚动条边缘计算）、`screen-composer.mjs`（输入框测量与绘制）、`screen.mjs` 留 `Screen` 核心帧写入/差分/滚动区 |
| 5 | [src/cli/home-menu.mjs](../src/cli/home-menu.mjs)（1142 行） | `home-pages.mjs`（多级菜单数据构建）与 `home-render.mjs`（卡片画布排版渲染），`home-menu.mjs` 维持原导出 |

---

## Phase 6：D4 六平台发版验收 & 外部边界跟踪

1. **D4 六平台真实打包与回归（`.github/workflows/release.yml`）**：
   - 阶段合入完成后，通过 `workflow_dispatch` 或打 pre-release tag（如 `v0.5.0-rc.1`）在 `win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64` 全矩阵验证单测、SEA 二进制与安装包产出。
   - 同步更新 [state.md](state.md) 与 [backlog.md](backlog.md)。
2. **依赖 Host 能力项（保持跟踪，不做客户端越界 hack）**：
   - **D5**：Host 侧 `session/search` 禁用 → 继续依赖本地 `session-index.mjs` 索引与高亮。
   - **D6**：Host 暂未暴露删除会话 RPC → 待 Host 开放后补 `/delete`。
   - **D9**：真 Host 集成测试继续通过本地 `npm run test:live` 执行，CI 以 loopback E2E 完整覆盖协议契约。

---

## 每个 Phase 结束后的标准验收清单

```powershell
npm run check
npm test
npm run test:pressure
node --test test/e2e/harness/harness.self.test.mjs test/e2e/tier1-*.test.mjs test/e2e/tier2-*.test.mjs test/e2e/tier3-*.test.mjs test/e2e/tier4-*.test.mjs
npm run build
```

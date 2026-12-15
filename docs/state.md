# 当前状态（2026-12-15 · v0.8.0 发布准备）

`dsh-trail` —— 连到**正在运行**的 DSH Host 的终端客户端，
和桌面版 / Web 看到的是同一批会话、同一份 journal。

当前源码版本为 `0.8.0`，尚未发布。变更范围见 [CHANGELOG](../CHANGELOG.md)。

## v0.8.0 · 工作现场、搜索和任务管理

- [工作现场恢复](../README.md#恢复工作现场) 通过 `restoreWorkspace` 显式启用。跨进程验证覆盖分屏、焦点和草稿回填，确认不会自动发出 prompt。
- 重连后，Host 重新下发的待答请求替换同 ID 的过期卡。监控回归检查 Host 端实际订阅数、主会话切换和退出清理。
- [命令面板](../README.md#命令面板) 已接入会话视图，支持命令、会话和文件查询。输入 `?关键词` 可跨会话搜索已加载和本地缓存的消息，按 Enter 跳到原文。
- [并行任务中心](../README.md#并行任务中心) 通过 `/tasks` 打开，共用监控订阅，优先展示待答和报错，支持筛选和跳转。
- [用量统计](../README.md#用量统计) 通过 `/usage` 打开，按筛选结果分别汇总输入、输出 Token 和数据覆盖范围，可查看上下文占用与最近使用的模型。

### Windows x64 本地验收

- 使用隔离的 `DSH_HOME` 和真实 web Host 创建两个测试会话，运行构建后的 CLI。验证了分屏焦点和草稿跨进程恢复，复查 Host 快照确认没有提交草稿。命令面板可按标题找会话，从真实快照写入的缓存能命中用户消息并跳回原会话。
- 隔离环境未配置模型密钥。通过真实失败回合确认 `/tasks` 在打开的分屏中显示报错及原因。未跟踪的空闲会话没有回合详情，重新启动客户端后不会自动补查其历史结果。
- `/usage` 识别两个会话的零用量及覆盖数，并可打开详情。非零分项求和、成功回复预览由离线回归覆盖，未验证真实付费模型调用。
- 真实 Host 集成测试 8/8 通过，压力测试 4/4 通过。Windows x64 SEA 构建及版本检查通过。跨平台 CI 和发布矩阵结果待确认。

## v0.7.0 – TUI 工作台扩展（2026-12-11）

- **跨会话响应**：`/inbox` 汇总非焦点 Pane 的审批与提问，支持原地批准/拒绝、丢弃和跳转；终端失焦时可按配置发桌面通知，恢复焦点即静音。
- **并行监控**：`/monitor` 与 `/split monitor` 展示活跃会话、子代理关系、当前工具、待答与上下文水位。旁路追踪有 `<= 8` 路上限且只读。
- **侧栏工作台**：`/sidebar` 增加 Monitor 页签、近期文件活动、并行与待答摘要，并按 `maxRows` 优先级裁剪。
- **工作流快捷功能**：`Ctrl+X Ctrl+E` 外置编辑，`/code` 与 `/changes` 查询本会话内容，`/pin` 固定并轮切常用会话。
- **已知外部依赖**：D5 服务端会话搜索、D6 删除会话 RPC、D9 真 Host 集成测试均等待 DSH Host 能力或环境支持，见 [backlog.md](backlog.md)。
- **验证收口重点**：v0.7 已有专属 `test/e2e/tier4-v07.test.mjs`，现纳入 CI E2E；本机与跨平台执行结果以本轮记录和 CI 为准。

---

## 0.5.6 – 第 5 波架构演进与收口（2026-12-09）

在 `v0.5.0`–`v0.5.5` 基线之上，`dev` 至第 5 波收口完成了以下结构性升级（对应 [../plan/plan.md](../plan/plan.md) 第 1–5 波）：

- **无头核心与回合引擎（Wave 1）**：
  - `dsh-trail/core` 零越层（`a6c9f33` / `638b767`）：拆分 `src/paths.mjs`、`src/connect/host.mjs`、`src/cache.mjs`、`src/replay.mjs`、`src/private-fs.mjs` 与 `src/session/{classify,session-index,workspaces}.mjs`，`test/core-entry.test.mjs` 传递闭包守卫锁死 `ui`/`daemon`/`smol-toml` 越层为 `0`。
  - **`TurnTracker` + `$events` 封装**（`e378a18`）：`src/session/turn-tracker.mjs` 吸收原 `prompt`/`turn-events`/`turn-recorder` 三枚浅模块，纯同步确定性裁决回合归属与终态；`src/event-stream.mjs` 封装内部集合、清理过期 `clientId` 待答项，并仅在有活跃订阅者时按退避重连。
  - **三档净化与统一提取（R7）**（`173c237` / `760888e` / `525536a` / `f0545f8`）：`src/render/sanitize.mjs` 提供 `transport` / `display` / `archive` 三档（`archive` 保留 `\t`/`\n` 并剥离控制符与 Bidi）；`src/render/fence.mjs` 与 `rawTextOf` 统一提取，删除 `src/ui/sanitize.mjs`。
  - **守护拆分、MCP 深化与 `doctor` 五域**（`8b3573e`）：`daemon/service.mjs` 拆出 `src/daemon/{pid,lock,ipc,control}.mjs`（含非破坏性只读锁探测与 Named Pipe/UDS `nonce` 握手）；`src/cli/doctor/{runtime,config-daemon,auth,tools,hosts}.mjs` 按 5 个可注入域独立；`src/cli/{serve-cmd,mcp-cmd}.mjs` 从 `main.mjs` 剥离；`src/mcp/tools.mjs` 引入 `TOOL_SPECS`（含 `readOnlyHint`/`destructiveHint` `annotations`）、JSON Schema 通用校验器与断线重连。
- **TUI 状态、接缝、工作台与渲染（Wave 2 & 视觉/工作台扩展）**：
  - **`AppearanceStore` + `PaneManager`**（`dd238c3`）：Home 与会话 TUI 共享 `src/ui/appearance-store.mjs` 管理外观选项、`config.toml` 持久化与订阅；`src/ui/pane-manager.mjs` 独占分格增删、焦点切换与关闭清理回调。
  - **`Pane` 接缝 + `panel-base` + `/git` 对齐**（`ad5b40a`）：抽取 `src/ui/panel-base.mjs`（列表视口、`realpathSync` 护栏、`keymap` 归一），删除浅包装 `file-pane.mjs`/`git-pane.mjs`，`/git` 对齐 `i` 插入 `@路径`、`/` 实时过滤与复制状态校验。
  - **`FoldState` + `session-metrics` + `ansi.mjs`**（`1094c09`）：`view-folding.mjs` 用显式 `FoldState` Map 取代 5 张 `WeakMap`；`src/ui/session-metrics.mjs` 记忆化指标并改 `resolveGitBranch` 为后台异步刷新；`src/ui/ansi.mjs` 统一 SGR 解析、能力嗅探与 O(1) `rgbToAnsi256`。
  - **共享输入、卡片与可过滤列表**（`3b3bb7c`）：抽取 `src/ui/input-editor.mjs`、`src/ui/raw-screen.mjs`，复用 `card.mjs`，为 `list-layer.mjs` 增加 `/` 实时过滤与高亮，删除 `src/cli/home-menu.mjs`。
  - **宽屏 `/sidebar` 三页签抽屉**（`6fa97e6`）：`src/ui/sidepanel-drawer.mjs` 在 `>=120` 列支持 `进展/看板娘` · `Files` · `Git` 侧栏工作台抽屉。
  - **OKLab+Bayer 抖动与主题联动 Logo B**（`2ee035d` / `746b01b`）：首页升级 10px Quadrant Logo B 与 Q 版鲸鱼/猫娘立绘（含 `maxRows` 适配与惰性 `getDuoSceneSprite()`），`ansi.mjs`/`ascii-art.mjs` 落地 4×4 Bayer 有序抖动与 OKLab 感知色差，Logo B 随 `theme`/`artPack` 自适应配色。
- **传输多路复用与热点优化（Wave 3 & 4）**：
  - **单连接 `/api/remote.mux` 与 `AbortSignal`**（`0ee0d6c`）：`ConnectionManager` 复用单条 WebSocket 通道承载 `session/follow`、`$events` 与 `workspace/follow`，全链路透传 `AbortSignal`，`probe.mjs` 改为异步端口探测。
  - **热点优化**（`7950008`）：`syntax.mjs` `/y` 粘性正则零拷贝、`width.mjs` ASCII 快速路径与高亮正则缓存、`sanitize.mjs` 干净 ASCII 快路、`cache.mjs` 减少每帧 syscall。
- **收口（Wave 5）**：
  - **R9 双语语言包**：清除 `render-process-group.mjs` `prefixPlainW=13` 与 `sidepanel.mjs` `SECTION_ICONS` 中文键等结构耦合，提供零越层动态双语引擎（`zh-CN` / `en`）与 `/lang` 切换、`config.toml` `locale` 持久化。
  - **测试补盲与 CI 门禁**：补齐 `args`、`daemon-control`、`doctor-domains`、`mcp-tools-schema` 单测，去脆化慢 runner 时间阈值与竞态等待，修复 Windows `createTempArtPackWorkspace` `core.autocrlf=false`，并在 `.github/workflows/ci.yml` 纳入 `harness.self.test.mjs`、`tier3-*.test.mjs` 与 `tier4-*.test.mjs`。

---

## 0.4.0 新增（2026-12-03）

预发布分支 `release/v0.4.0-rc.1` 上验过，正式版由它合入 `master` 后发布。逐条变更见 [../CHANGELOG.md](../CHANGELOG.md)，这里只记结构性的东西。

- **顶栏**：`status-bar.mjs` 接管顶部。`statusBarLayout = "B" | "C"`——`B` 是双层工作台（身份 + 本轮状态 + 配额条），`C` 是单行静态身份 + 输入分割线瞬态（默认）。`showSessionId` / `showBranch` / `showSparkline` 三个附加开关，`/layout` 里一并切。（0.3.0 记的「状态栏留在输入框下面」是旧形态：身份与本轮状态现在在顶部，底部只留输入分割线的瞬态。）
- **过程事件三档**：`render-events.mjs` 与 `view.mjs` 按 `processStyle` 出图——`1` 左轨、`2` 聚合步骤树（把 job / subagent / approval / tool 配对成组）、`3` 语义微胶囊。`/style` 与 `/events` 同义；切换时单元缓存按 style 失效，折叠状态跨风格保留。
- **会话索引**：`session-index.mjs` 收口 `list` / `picker` / `/sessions` / Home 分屏选择——归档集与子代理过滤、按工作区分组、`paintMatch` 标题高亮都走同一份索引。归档集读不到时带 `known=false`，不把「不知道」当成「没有」。
- **diff 渲染**：`diff.mjs` 专用渲染器，双栏行号槽、删红增绿、成对行只强调改动的片段；`syntax.mjs` 语言表 9 → 16。
- **渲染管线**：`screen.mjs` / `width.mjs` 改真彩色分级；`clipTo` 改成 O(列) 的惰性 grapheme 扫描——大观测下的 CI 超时由此而来。
- **CI**：`ci.yml` 覆盖 `feat/**`、`fix/**`、`release/**`，Ubuntu 上跑压力套件；`release.yml` 对带 `-` 的 tag 标 Prerelease。

### v0.5.0 开发进展（Phases 1–5 已收口，待 Phase 6 发版验收）

- **Phase 1（`feat/v0.5-phase1-cleanup`）**：完成 **B1**（[visual-rules.md](visual-rules.md)）、**D14**（[../README.md](../README.md) MCP 安全与权限边界）、**D13**（显式 `colorMode` 优先于 `NO_COLOR`）、**D12**（`clipTailTo()` 保留 ANSI SGR 与 OSC 8 样式）、**D7**（`/copy` 兜底提示 `dsh-trail copy <shortId>`）与 **D8**（`<120` 列窄屏在顶栏 Layout B 与 Layout C 底部分割线保留紧凑后台任务计数）。
- **Phase 2（`feat/v0.5-phase2-render`）**：完成 **A6**（`frame-scheduler.mjs` 16ms 帧预算合并器，区分 `urgent` 交互帧与流式高频节流）与 **A7**（`screen.mjs` 受守卫保护的 `DECSTBM` + `CSI S/T` 硬件滚动区域，200×60 单行追加滚动输出 **127 B ≤ 500 B**；E2E `VirtualScreen` 同步支持滚动序列）。
- **Phase 3（`feat/v0.5-phase3-visual`）**：完成 **B3**（Toast 150ms 淡入 / 250ms 淡出与流式正文呼吸游标 `▍`）与 **B6**（`contrast` 旋钮 `0.9 / 1.0 / 1.15`、`/contrast` 命令与首页外观持久化）。
- **Phase 4（`feat/v0.5-phase4-panels`）**：完成 **C 期一/二/三** 只读 `/files` 文件浏览器（本机多级目录导航 + `syntax.mjs` 预览 + 二进制/体积/越界护栏，远端只列不读）、`pane.kind` 泛化分屏（`s` 升格分屏、`/split files`、`/split git`、`i` 插入 `@路径`）及 `/git` 只读面板（分支、`status --porcelain=v2`、最近 20 条提交与 `diff.mjs` 红绿预览）。
- **Phase 5（`feat/v0.5-phase5-refactor`）**：完成 **D2** 模块化拆分（`view.mjs` / `render-events.mjs` / `screen.mjs` / `home-menu.mjs` 拆出 `view-*` / `render-*` / `screen-*` / `home-*` 共 9 个同级子模块，零循环依赖，导出与 `types/index.d.ts` 完全兼容）。
- **H1（`refactor/core-and-prompt`，2026-12-05 合入 `dev`）**：新增 **`dsh-trail/core` 库入口**——`src/core/client.mjs` 承载不带 TUI 的客户端核心（`dist/core.mjs` 284 KB），`api.mjs` 退为 71 行门面；纯函数抽成 `event-stream.mjs`、`predicates.mjs`、`session/frames.mjs`、`session/prompt.mjs`、`session/turn-events.mjs`、`session/turn-recorder.mjs`，各有独立单测。
  - 两条线都拆过 `api.mjs`：Phase 5 的 `api-watch` / `api-turn` / `api-pending` 三件是靠一个 30 字段 `ctx` 共享的闭包切片，文件变小、耦合未降，且无独立测试；H1 这条路抽的是纯函数并给了 core 入口。**合并时保留 H1，三个 helper 已删除**——同一份客户端逻辑只留一套实现。
- **验证基线**：
  - Phase 5 收口时（v0.5 分支）：`npm run check`、`npm test` **1061/1061**、`NO_COLOR=1 npm test` **1061/1061**、`npm run test:pressure` **4/4**、`npm run build` 全通过。
  - 2026-12-05 合并 H1 后（`dev`）：只跑受影响套件——api / api-types / core-entry / session-frames / session-prompt / session-turn-events / session-turn-recorder / prod-dist / mcp / commands-run **176/176**，session-view / session-keys / session-screen / session-split / home / commands / view / view-units / render-events / run / cli **312/312**，`npm run build` 产出 `dsh-trail.mjs` / `dsh-trail.cjs` / `api.mjs` / `core.mjs`；全量整卷以 CI 三平台结果为准。
  - 2026-12-05 审查批次（`fix/review-batch`）：六条轨 + 三道验证门。受影响面 278/278、e2e（tier1-appearance + tier1-sdk + harness.self）**95/95** 全绿，`npm run build` 产出四个 bundle。修复见 [../CHANGELOG.md](../CHANGELOG.md) 的「审查批次修复」；三道门挖出的漏修（回放只修了一半、粘贴跨块回归、测试阈值过紧）已在第二轮补齐。
  - **E2E 平台差异（2026-12-05 实测）**：Windows 本机 `332/334`，两条红——`T1-F9.2` 水平分屏 pane header 缺 `[焦点]`、`harness.self` 的 tui-runner 临时工作区留 `M README.md`（本机 `core.autocrlf=true`）。两条在 `v0.4.0` 基线（`d9e29c5`）上**同样红**，不是 v0.5 引入的回归；此前「334/334」的记法缺平台限定。
- **剩余**：Phase 6 发版与六平台 CI（D4）、外部 Host 依赖项（D5 / D6 / D9）。

## 0.3.0 新增（2026-12-02）

分支 `feat/workbench-polish`：先做验收反馈的六件，再照真实屏幕的几何修了四处显示问题，最后精修状态栏、侧栏与动效。根因与判据见 [../CHANGELOG.md](../CHANGELOG.md)。

- **帧写入**：行级差分 + `DECSET 2026` 同步输出；**每行先清再画**——行尾 `ESC[K` 落在一整行写满之后的待折行位上，会把顶边 `╮` 和底边 `╯` 一起擦掉，这就是「缺角」的来历。
- **阅读体验**：同一条消息不再画两遍（按客户端盖的 `rpcId` 去重，不依赖到达顺序）；注入按 `data.source` 分类且默认收起；相邻不同类型之间留空行；同一轮里 reasoning 与正文之间也留空行。
- **外框与状态栏**：顶边是标题栏（产品名 + 会话标题 + 运行标记），状态栏留在输入框下面那一行，分三段（身份 / 本轮在做什么 / 上下文预算）。右边缘兼作滚动条与每轮刻度。
- **动效**：`spin.mjs` 六帧圆弧 + 100ms 动画时钟，只在有回合在跑时走动，一次只重绘一行；静止渲染（`tail` / 导出 / 测试）仍是静态 `⟳`。
- **侧栏**：分类带标（`▤ ◈ ▣ ◎`）、值按固定 7 列对齐、计数压成 `190.6k / 1M`。

## v0.2.0 汇总（2026-11-28）

### 看与交互（含 Phase 2 `M-TUI`）
- **多级菜单首页与启动自动挂钩（方案 A）**：默认端口改为 WebUI `127.0.0.1:3080`；无参启动在默认本地端口未应答时自动执行 `probeHost()`（先试 `3080 / 2830 / 19387 / 38080`，再扫本机 Host 进程端口）并重签 `authority` cookie，同时经由 `attach.mjs` 真凭据预检后才渲染首页——顶部状态胶囊诚实标出 `● 已挂钩` / `◐ 待鉴权` / `○ 未挂钩`，杜绝假挂钩错觉。`home.mjs` / `home-menu.mjs` / `home-input.mjs` 实现 3 级圆角卡片菜单（最近会话、新建会话编辑器、会话工作台含双格分屏、Host 切换/重扫/`--boot`、`serve` 控台、主题与详情实时切换、内嵌可滚动 `doctor`/`cache`/`where` 视图）。
- **后台噪声折叠**：`background.mjs` 识别 `[work-state]` / `[acp:observation]` 等后台系统注入；可通过 `[details] system` 或 `/details system hidden|collapsed|full`（默认 `collapsed`）即时切换，宽屏侧栏受 `sidepanelWorkState`（默认 `true`）控制展示进展摘要。
- **消息单元与导航**：每条消息有 id，可 `Ctrl+P` / `Ctrl+N` 游走（正文标 `▸`，视口跟随）、`/fold` 折叠、`/copy` 或 `/copy code [序号]` 复制；`/trajectory` 轮次面板 `Enter` 跳到那一轮。
- **排版与宽度引擎**：`width.mjs` 使用 `Intl.Segmenter` 按 Grapheme 字素簇计算宽度（正确处理 EAW、ZWJ、VS15/VS16、肤色修饰符与 Tab），支持 CJK 避头尾禁则（`NO_START` / `NO_END`）与软折行、ANSI/OSC 8 安全裁剪与对齐（`clipTo` / `padTo`），修复 `00m` SGR 重置匹配；`home-input.mjs` / `picker.mjs` / `bottom.mjs` 编辑光标全面 Grapheme 化，中文输入不撑裂边框。
- **色彩能力与主题预设**：`palette.mjs` 与 `theme.mjs` 支持 **4 级色彩自动检测**（`truecolor` / `ansi256` / `basic16` / `none`，遵守 `FORCE_COLOR`、`colorMode`、`NO_COLOR`、`COLORTERM`、`WT_SESSION`），提供 **6 套现代预设**（`midnight`、`nord-mist`、`catppuccin-mocha`、`paper-light`、`violet-frost`、`mono`）及旧预设名兼容（`default` / `dark` / `light` / `mono`），覆盖 37 个语义角色；`screen.mjs` 零硬编码 SGR。设计约束见 [visual-rules.md](visual-rules.md)。
- **统一 Markdown 与复制友好代码块**：`markdown.mjs` 实现流式与已落盘消息统一渲染（标题、嵌套列表、引用块、水平线、CJK 对齐表格、仅允许 `http:`/`https:` 的安全 OSC 8 链接）；代码着色拆分为独立可选模块 `src/ui/syntax.mjs`（受 `syntaxHighlight` 控制，零改动源码字符）；代码块采用无右/底框的复制友好样式（受 `codeBlockPrefix` 控制，可切换零前缀纯净复制）。
- **克制卡片与浮层路由**：`layers.mjs` 统一键盘分发；`list-layer.mjs` 支持有界滚动视窗与上下溢出计数；`card.mjs` 与 `pending-layer.mjs` 仅在模态 `pending` 审批/提问卡与 `list-layer` 面板使用圆角卡片框 `╭─ … ─╮`，`completion` 与 `toast.mjs` 保持紧凑轻量；`screen.mjs` 为分屏 `│` 与侧栏增加边距隔离并保持每格独立滚动与度量。
- **行首符号与多端独立视图**：`symbols.mjs` 为 `⚙ ⚖ ✦ ✖` 固定 U+FE0E；两客户端同看一会话时，折叠（`ui.folded`）、光标（`ui.anchor`）、滚动（`pane.scroll`）全在本地，0 次 RPC。

### 改与控
- **会话与工作区**：`/rename`、`/fork`、`/new [工作区序号|目录]`（首页菜单与 `/new` 均支持选择已注册工作区并以 `workspaceId` 创建并挂载会话）、`/archive` / `/unarchive`；`/workspace` 支持 `new` / `rename` / `up` / `down` / `delete yes`（只取消分组，会话与文件保留）；`@路径` / `@"含空格路径"` 文件与目录引用支持 Host `fileReferences/list` 与本地工作区双路补全（目录可下钻或插入 `./` 引用）。
- **模型与队列**：`/model` 切当前会话、`/model global` 改全局默认；`/queue` 支持面板 `d` 删 / `s` 转插话 / `e` 借输入框改写。**插话的语义是「排到队尾、这一轮结束后注入」**，不是插到下一个。

### 连、安全与资源护栏（含 Phase 2 `M-SEC`）
- **终端控制序列净化**：`src/render/sanitize.mjs` 提供流式 `createControlStripper` 与 `stripTerminalControls`（三档 `transport` / `display` / `archive`，`preserveNewlines` 为旧写法），在渲染、纯文本 CLI、待答卡、缓存摘要与 `doctor` 路径统一剥离 ECMA-48 CSI / OSC / DCS / PM / SOS / APC 与危险 C0/C1 序列，防分片逃逸与终端注入。
- **严格传输策略**：`assertTransportPolicy` 默认**严禁向非回环地址的明文 `http:`/`ws:` 发送 Cookie**（含局域网与 Tailscale/WireGuard IP；仅 `127.0.0.1`、`127.0.0.0/8`、`::1`、`localhost` 视为回环），阻断时给出可执行修复指引（`ssh` 隧道、`https:` 或在 `[[hosts]]` 显式配置 `allow_insecure = true`）。
- **RPC / WS 流 / 启动 / 隧道 / 探针护栏**：
  - `rpc.mjs`：超时限制（`15_000ms`）、响应上限（`16 MiB`）、`authority` 透传。
  - `stream.mjs`：`authority` 与 `allowInsecure` 透传、`maxPayload = 16 MiB`、`maxInbox = 4096` 高低水位背压（`socket.pause/resume`）、`20_000ms` `ping/pong` 心跳；`session-events.mjs` 补齐 `$events` `250ms..10s` 指数退避重连及 `eventsAbort` 清理。
  - `boot.mjs`：`cookieFromLaunch` 校验 `http:`/`https:`、回环、同源 `expectedBase`、`redirect: 'manual'`、主动取消响应体与 `5000ms` 超时；`bootHost` 校验 profile 名、`--no-open`、可执行文件元字符及 `cmd.exe /d /s /c` 安全引号。
  - `tunnel.mjs`：校验 `ssh` 非 `-` 开头且无控制符、端口范围 `1..65535`、`--` 防参数注入、端口占用预检与异常子进程清理。
  - `probe.mjs`：`redirect: 'manual'`、响应体 `1024 B` 截断、仅 loopback，并补齐 macOS（`darwin`）`lsof` 分支。
  - `credentials.mjs`：严格解析 `browser-session` 段、拒绝 `\r`/`\n` 头注入、`Buffer.fill(0)` 清零密钥缓冲、POSIX `0o600` 权限提示。
- **守护缓存、锁与本地控制端点**：`daemon/service.mjs` 使用 `0o700`/`0o600` 权限、`serve.lock` OS 排他锁（进程异常退出由内核释放）、Windows Named Pipe（`\\.\pipe\dsh-trail-serve-<sha256_16>`）或 POSIX UDS（`serve.sock`）+ `serve.pid` 随机 `nonce` 握手，彻底取消慢速 PowerShell 查询与 Windows `node.exe` PID 复用误杀；`darwin` 补齐 `ps -p <pid> -o command=`；`cache.mjs` 使用 `64 KiB` 流式扫描、`16 MiB` 单行上限、延迟打开写者与 `O(1)` 内存 `compactAsync`；`main.mjs` 对 `--detach` 日志做 `5 MiB` 轮转（`serve.log.1`），并修复 `running.done` `anyGaveUp` 退出码 `1`。
- **会话内存滑窗与生命周期**：`store.mjs` 在 `events.length > 3000 && scroll === 0` 时裁剪头部旧事件、同步清理 `seen` 并将 `hasMore` 置回 `true`，确保上滚 `loadOlder()` 无缝衔接；实时 `event` 帧同步推进 `cursor`；限制 `streaming` 条目（20）与字符上限（`512 KiB`）；`home.mjs` 退出路径清理 50ms 定时器，`session-view.mjs` 清理 `noteTimer` 与信号监听。

### 产品化与分发（含 Phase 2 `M-PROD`）
- **配置校验与运行期探测**：`src/config.mjs` 校验全部配置字段（含 `256 KiB` 体积上限与安全的 `~` 展开）；`src/runtime.mjs` 统一探测 `sea` / `bundle` / `source` 模式、读取编译期版本/commit/构建时间与 SEA 资产。
- **只读诊断命令**：`src/cli/doctor.mjs` 实现 `dsh-trail doctor [--host <name>] [--all-hosts] [--json] [--verbose]`，覆盖 `runtime`、`config`、`auth`、`tools`、`host` 五个域，严格只读且通过 `redactSecrets` + `stripTerminalControls` 杜绝秘密与转义符泄露，退出码遵循 `0`（健康）/ `1`（失败）/ `2`（仅警告）。
- **单文件 Bundle、SEA 与部署模板**：`scripts/build-bundle.mjs` 产出零运行时外部依赖的 `dist/dsh-trail.mjs`（ESM）与 `dist/dsh-trail.cjs`（CJS）；`sea-config.json` 与 `scripts/build-sea.mjs` 生成脱离 Node 运行环境的独立 SEA 可执行文件；`.github/workflows/release.yml` 定义 6 平台矩阵（`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64` + `SHA256SUMS.txt`）；`deploy/` 提供通用 `dsh-trail.sh`、`config.example.toml`、`systemd` / `launchd` / Windows Task Scheduler 前台模板（个人配置完整迁至 `.gitignore` 与 `"files"` 双重隔离的 `deploy/local/` 保留）。

**验过的平台与边界**：
- **Windows（`win32-x64`）本机实测通过**：隔离 `DSH_HOME` 下离线单测（`0.4.0`：1021 用例，本机带 `NO_COLOR=1` 时 1018 通过 / 3 条颜色探测用例受环境左右，去掉 `NO_COLOR` 即全绿；CI 绿）、`npm run build` 与 `npm pack --dry-run`（严格 5 文件白名单）通过、`npm run build:sea` 生成 `dist/dsh-trail.exe` 并在移除 `node` 路径的离线沙箱完成 `--version` / `--help` / `where` / `init` / `doctor --json` / `serve` 闭环冒烟；此前基线亦在 Windows 与 Linux（`script(1)` 造 pty 驱动）通过真 PTY 与守护集成测试。
- **Linux（`linux-x64`，cloud-server）实测 e4d7cf5**：离线单测 **767/767 全绿**（6.8 s）。真 TUI 用 tmux 3.6 造 pty、`tmux capture-pane` 读渲染后的屏（不是输出流），逐项验过：`Ctrl+P` 选中（正文 `▸` ＋输入框上方「选中 e1549」提示）、`/fold`（「已折叠选中的那条」＋`▎`）、`/quit` 切回主屏；断点实测 76 列与 50 列均无侧栏、120 列侧栏出现；**运行中 resize（`tmux resize-window`）触发 SIGWINCH 重排**——侧栏随断点进出、正文重新折行。
  - 读数手法：在 DSH 的 terminal 里 `ssh -tt` 跑全屏 TUI 时，`terminal_read` 会把备用屏（`\x1b[?1049h`）的内容叠进主屏缓冲，画面混叠、不能用来判断「侧栏在不在」「有没有 `▸`」；要截图就交给 tmux（`capture-pane -p`），要证据就把输出存文件再 grep。
- **待 CI 实跑项**：物理 `win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64` 实机 `lsof`/`ps`/UDS/`launchd`/`systemd` 与 SEA 打包运行由 `.github/workflows/release.yml` 跨平台 runner 实跑验收（当前在源码与离线单测中已完整覆盖分支与边界逻辑）。

---

## 核心能力与历史验证

| 能力 | 证据 |
|---|---|
| 打包与脱离 Node 运行 | `npm pack --dry-run` 严格 5 文件；`dist/dsh-trail.exe`（SEA）脱离 `node` 路径离线冒烟通过 |
| 无参数进新建界面 | 真 PTY：居中输入框 + 提示行（Grapheme 编辑器修复中文撑裂） |
| 回车建会话并发首条消息 | 真 PTY：`▎ ❯ accept probe` + 回复 |
| 流式输出 | `verify/stream2.mjs`：流式文本与落盘消息逐字节一致 |
| 工具调用渲染 | 真 PTY：`⚙ run_code · …` |
| **审批卡片 + y/n** | 真 PTY：3 条 `approval/asked`，按 `y` → journal 三条 `allowed-once` |
| **问题卡片 + 数字选择** | 真 PTY：卡片弹出，按 `1` → Enter → agent 收到 `selected:["出发"]` |
| 两格分屏 | 真 PTY：`│` 分隔（带边距隔离）+ `[ctrl+B 前缀]` |
| `/sessions` / `resume` | 真 PTY：列出已有会话，选中后打开 |
| 无效会话 id | `dsh-trail: 没有这个会话：…` + 退出码非零 |
| journal 与 Web 一致 | J1：两条独立连接 1595 条事件 seq/hash/cursor 全同 |
| 撤销 / Ctrl+C / `/quit` / 补全回车 | 真 PTY 逐项验过 |

## `--probe` 与启动自动探测的安全边界

`--probe`（及默认本地启动时的自动探测）现在先试 `3080` / `2830` / `19387` / `38080`，再枚举本机 loopback 上**由 Host 类进程持有**的监听端口
（`node` / `dsh` / `DeepSeek Harness`；Windows 用 `netstat`/`tasklist`，macOS 用 `lsof`，Linux 用 `ss`），逐个发一次 `GET /api/session/list`，判据是「401 且 body 恰好是
`unauthorized`」。桌面版用随机端口（例如某次实测随机端口），这是唯一的发现方式。

**三条硬约束**（写在 `src/connect/probe.mjs` 顶部）：探针不带任何 cookie、只发 GET（`redirect: 'manual'`、响应体上限 `1024 B`）、只连 loopback。

存在的风险，**已注明、暂不解决**：

| 风险 | 现状 | 为什么先不解决 |
|---|---|---|
| 误判：陌生服务也返回 401 + `unauthorized` | 已用进程过滤 + 严格判据压到很低，但理论上仍非零 | 彻底解决要 Host 提供可鉴别的握手，客户端单方面做不到 |
| 探测行为本身像端口扫描 | 过滤后候选极少；每波 8 个并发、每个 800ms 超时 | 属于「发现 Host」这件事的固有成本；本机 loopback 上通常不拦 |
| TOCTOU：探测通过到真正连接之间端口易主 | 窗口在毫秒级 | 要消除得靠连接时的双向校验，代价大于收益 |

凭据本身不在这条链路上：cookie 只在确定 Host 之后、连那个地址时才签，探针阶段一个字节都不发。

## 已知缺口与外部边界

| 项 | 影响 | 备注 |
|---|---|---|
| 跨平台六平台发版验证 | `v0.5.6` 已跑通 | `release.yml` 6 平台 `Build & Smoke` + `Windows installer` + `Checksums & Publish Release` 全绿 |
| 集成测试依赖真实 Host | 需要 `DSH_TRAIL_BASE` | 不设就跳过，离线单测仍可跑 |
| 会话搜索受限于部署 | `/sessions` 是客户端过滤 | Host 侧 `session/search` 被禁用 |
| 不能删会话 | — | Host 没暴露删除 RPC |
| 复制依赖终端支持 OSC52 | 不支持的终端里 OSC52 不可用 | Phase 1（D7）已补充失败提示，引导改用 `dsh-trail copy <id> [seq]` 输出到 stdout 接 `clip` / `pbcopy` / `xclip` |
| 文件 / git 面板与侧栏抽屉 | 已落地 | `/files` 只读文件浏览器、`/git` 只读面板（支持 `i` 插入 `@路径`、`/` 过滤）及 `>=120` 列 `/sidebar` 三页签抽屉均已上线 |

## 测试

```bash
npm run check         # 全仓 src/**/*.mjs 语法检查（scripts/check-syntax.mjs）
npm run check:types   # TypeScript 声明与消费者校验（tsc -p tsconfig.json）
npm test              # 离线单元测试（test/*.test.mjs）
npm run test:pressure # 200 MB 缓存扫描 & 10 万帧压力基准
npm run test:live     # 8 个集成测试（live.test.mjs 6 + daemon.test.mjs 2），需要 DSH_TRAIL_BASE
```

### 历史测试套件清单（2026-12-09）

`test/` 顶层 102 个 `.test.mjs`（含第 5 波新增 `args`、`daemon-control`、`doctor-domains`、`mcp-tools-schema`；`feat/i18n-locale-pack` 另含 `i18n.test.mjs`）、`test/e2e/` 15 个分层套件、`test/e2e/harness/` 1 个自检套件，合计 118 个测试文件（2026-12-09 实测）。`.github/workflows/ci.yml` 的 `e2e` job 已显式纳入 `harness.self.test.mjs` 及 `tier1`–`tier4` 全部分层套件。

| 套件 | 覆盖 |
|---|---|
| `ansi` | SGR 解析/合并、`rgbToAnsi256`、OKLab 感知映射与 4×4 Bayer 抖动 |
| `appearance-store` | 共享 `AppearanceStore` 默认值、归一化、订阅通知与 `config.toml` 持久化 |
| `args` | `cli/args.mjs` 全部值参数/布尔开关/位置参数、`--` 界限、错误边界与 `formatUsage` |
| `art-packs` | `default`/`engineering`/`atelier` 元数据与 `buildThemeSig` 缓存键 |
| `ascii-art` | Logo B 渲染、256 色抖动降级与 `getDuoSceneSprite` 惰性构建 |
| `attach` | 自动探测触发规则、随机端口发现后重签 `authority` cookie、真实 `connected`/`auth_failed`/`disconnected` 预检、热切节点与 `--boot` |
| `boot` | `cookieFromLaunch` 源/回环/跳转/超时与 body 取消、`bootHost` profile 校验与 `cmd.exe` 引号防注入 |
| `bottom` | Grapheme 光标移动、撤销分组、退格、清空、层优先、粘贴节流 |
| `cache` | 64 KiB 流式扫描、16 MiB 单行上限、半截尾行、压缩到最后一个 snapshot、`O(1)` `compactAsync` 原子替换 |
| `cache-cli` | 缓存目录不存在 / 空 / 有内容 / 半截行 / 过滤 |
| `cli` | 非 TTY 回落、坏配置下 `cache`/`serve --status/--stop` 仍可用、未知 host、`--help`/`--version`、参数解析边界 |
| `clipboard` | OSC52 写法、长度上限与空文本拒绝 |
| `commands` | `/` 补全、9 类 `/details` 参数补全、`applyCompletion` |
| `commands-run` | `/model` `/trajectory` `/details` `/sessions` `/copy code` `/quit` 与 Toast 提示 |
| `config` | 配置路径、环境变量、`MAX_CONFIG_BYTES`、TOML 校验（`allow_insecure`/`theme`/`colorMode`/`details`/`~` 展开） |
| `core-entry` | `dist/core.mjs` 传递闭包守卫（零 `ui/`、`daemon/`、`smol-toml` 越层） |
| `credentials` | `.credentials.yaml` `browser-session` 严格解析、CRLF 拒绝、密钥清零与 POSIX `0600` 警告 |
| `daemon-control` | `daemon/control.mjs` 只读锁探针、日志截尾、状态探测、`nonce` 鉴权停止与 `--detach` 生命周期 |
| `detail` | 9 个类别（含 `system`/`job`/`approval`）与档位、拒绝非法档位 |
| `diff` | 双栏行号 diff 渲染与内联 SGR 树轨保留 |
| `digest` | `cacheDigest` O(1) 扫描与 `digestLine` 离开摘要格式 |
| `doctor` | `--host`/`--all-hosts`/`--json`/`--verbose`、5 域只读诊断、`0/1/2` 退出码、零密文与控制符泄露 |
| `doctor-domains` | `doctor/{runtime,config-daemon,auth,tools,hosts}.mjs` 5 域纯/可注入直测 |
| `edge` | 空会话、超长行、一列终端、畸形帧 |
| `event-text` | 复制出去的是文字（含去控制符），不是画面 |
| `golden-frames` | `145/100/66` 列典型场景与浮层黄金帧快照回归 |
| `home` | 新会话居中输入框、Grapheme 编辑与退出时 50ms 定时器清理 |
| `input-editor` | 共享 Grapheme 光标编辑与终端分帧/粘贴状态机 |
| `keymap` | 规格解析、平台修饰键标签、每个默认绑定 |
| `layers` | 浮层替换、优先级顺序、`handleKey` 顶层优先分发 |
| `list-layer` | 可操作面板的移动、`/` 实时过滤、滚动窗口溢出提示、执行、`Esc` |
| `markdown` | 流式与落盘统一、标题/嵌套列表/引用/水平线/CJK 表格、安全 OSC 8、无右框代码块 |
| `mcp-server` / `mcp-stdio` / `mcp-transport` / `mcp-tools-schema` | stdio MCP 协议、重连自愈、`TOOL_SPECS`/`annotations`、JSON Schema 校验、`create_session`/`answer_pending` 约束及定时器零泄漏 |
| `pane` / `pane-manager` / `panel-base` | 断流重连与 `throughSeq` 续传、`PaneManager` 独占格控制、`panel-base` 安全护栏与 `/git` 对齐 |
| `pending` | 问题卡与审批卡、去重、上限、`stripTerminalControls` 净化 |
| `picker` | 会话选择器宽度计算、CJK 不错位与 bracketed paste 净化 |
| `plain` | `list`/`tail`/`copy` 非 TTY 输出、`createControlStripper` 分片净化与后台事件格式 |
| `probe` | 仅保留 Host 类进程端口、特权端口与非 loopback 丢弃、401+`unauthorized`、1 KiB 截断与异步探测 |
| `prod-dist` | `package.json` 白名单（8 文件）、`.gitignore`、`deploy/local/` 隔离、`deploy/*` 模板、Bundle 与 `sea-config.json` |
| `relay` | 续传点、退避封顶、永久协议错放弃、瞬态网络/磁盘错误重试、可中断 `sleep` |
| `render-events` | 13+ 类事件各自渲染、3 档详细度与后台消息折叠 |
| `replay` | 回放顺序、窗口从最后 snapshot 起、missing 时纯透传、不破坏 seq 去重 |
| `responsive` | 断点、侧栏宽度、窄屏状态栏 |
| `rpc` | `isLoopbackHost`、`assertTransportPolicy` 非回环明文阻断、`authority`、16 MiB 上限与超时 |
| `runtime` | `isSea` / `isBundle` / `runtimeMode`、编译期版本注入与 SEA 资产回退 |
| `sanitize` / `sanitize-tiers` | ECMA-48 CSI/OSC/DCS/PM/SOS/APC/C0/C1/Bidi 剥离与 `transport`/`display`/`archive` 三档净化 |
| `screen` | 尺寸下限、每格独立滚动钳制、`│` 边距、无硬编码 SGR、侧栏拼接 |
| `scrolling` | 上下滚动偏移边界与重置 |
| `serve` / `serve-lock-readonly` / `service` | 一会话一 relay、只读锁探针、Named Pipe/UDS + `nonce` 握手、Windows 零盲杀与 `darwin` `ps` |
| `session-actions` | `/quit` 还原终端并退出、发送失败还原草稿 |
| `session-completions` | `@` 路径、`/` 命令、索引复位 |
| `session-events` | `ready` 取 `clientId`、提问/审批进待答栈、`$events` 退避重连与中止清理 |
| `session-keys` | 前缀键与滚动键走键位表、配置覆盖生效、Ctrl+C 三级 |
| `session-metrics` | 记忆化会话指标、上下文压力与后台异步 `resolveGitBranch` |
| `session-screen` | 全屏渲染管线、浮层合成与分屏行隔离 |
| `session-turn-tracker` | `TurnTracker` 纯喂帧回合归属、排他与终态裁决 |
| `session-view` | 装配 `AppearanceStore`/`PaneManager`/`FoldState` 与清理回调 |
| `sidepanel` / `sidepanel-drawer` | 面板内容、宽度、宽屏 `/sidebar` 三页签抽屉与正文拼接 |
| `store` | snapshot/event/stream 归约、去重、前插、`>3000 && scroll===0` 裁剪重置 `hasMore=true`、实时推进 `cursor` |
| `stream` | `openStream` `/api/remote.mux` 多路复用、`authority`/非回环阻断/`maxPayload`/`maxInbox` 背压与心跳 |
| `symbols` | 行首符号带 U+FE0E、宽度不变、源码里没有裸符号（反例守卫） |
| `syntax` | `highlightCodeLine` 多语言着色、`/y` 粘性词法扫描、零改动源码字符 |
| `theme` | 6 套现代预设 + 旧别名兼容、4 级 `detectColorCapability`（含 `NO_COLOR`/`COLORTERM`）、自定义覆盖 |
| `tui-background` | `[work-state]`/`[acp:observation]` 识别与 `/details system` 三档折叠展开 |
| `tui-overlays` | `card` 圆角框、`toast` 胶囊、紧凑 `completion` 与 `pending-layer`/`list-layer` 交互 |
| `tunnel` | SSH `--` 防注入、前导 `-` 拒绝、端口校验、占用检查与异常子进程回收 |
| `typography` | CJK 避头尾禁则、软折行、连续 `▎` 竖轨与悬挂缩进 |
| `verify` | `verify/{j1,stream,stream2}` 配置解析、`DSH_TRAIL_CWD`、timer/abort 清理 |
| `view` / `view-units` | `FoldState`、消息/工具单元缓存、状态栏与折叠状态 |
| `width` | `Intl.Segmenter` Grapheme/ZWJ/VS16/Tab 宽度、ASCII 快路、CJK 换行、`clipTo`/`padTo` |
| `workspaces` | 工作区排序/重命名/删除与多格切换 |

### 集成测试清单（2 个文件 / 8 个用例，需 `DSH_TRAIL_BASE`）

### CI（`.github/workflows/ci.yml`）

每次推 `master` 和每个 PR 在 `ubuntu-latest` / `windows-latest` 上跑离线单测，状态隔离；
`release.yml` 只在打 tag 或手动触发时构建六平台产物。

### 2026-12-02 修掉的四个问题（CI 首跑暴露的）

| 现象 | 根因 | 修法 |
|---|---|---|
| `mcp-server` 8 个里 7 个 cancelled | `AbortSignal.timeout()` 的 timer 是 unref 的，而 `for await` 等的 pending promise 不算 handle，没有别的 ref 时进程直接退出 | 超时守卫改用自己 ref 的 timer，调用方 `finally` 里 clear |
| `mcp-transport` 7 个里 4 个 cancelled | 同一形状：`sendRequest` 的 `entry.timer.unref()` | 去掉 unref（成功路径本来就会 clear） |
| `serve --detach` 报「已起来」但查不到 pid | 等 pid 文件 1.5s 后无条件 `return child.pid`，超时静默 | 等到 10s，超时抛错并指向日志 |
| `stream` 的背压用例溢出 | 测试用 `setImmediate` 分批，100 条全落在 32 条的窗口里，`socket.pause()` 只停下一次读取 | 批次间隔改成 1ms，让消费者排空 |

`attach.test.mjs` 那条在本机 WSL 下仍慢（1.5s vs 700ms 断言），但**不是代码问题**：
WSL 访问 `/mnt/d` 走 9p，`import('src/api.mjs')` 从 Windows 的 117ms 涨到 1562ms。
同一测试在 CI 的原生 Linux 上通过。

| 套件 | 用例数 | 覆盖 |
|---|---|---|
| `integration/live.test.mjs` | 6 | `session/list`、404、follow snapshot、`$events` ready、无效 cookie 拒绝等 |
| `integration/daemon.test.mjs` | 2 | `serve` 真写缓存、缓存回放+续传无重复 |

---

## 环境依赖

- **Node ≥ 22.19.0**（或直接使用针对目标平台编译好的原生 SEA 可执行文件，无需目标机安装 Node）
- Host 地址：`~/.dsh-trail/config.toml`，或 `--host`，或 `--probe` 自动探测
- 凭据：`<DSH_HOME>/.credentials.yaml` 的 `client-connection/browser-session` 密钥**离线自签** cookie，或通过 `--cookie-file` 传入对端签发的会话 cookie 文件

### `workspace-write` 机器的前置条件

DSH 的 `workspace-write` 沙箱要给工作区加临时 ACL。如果工作区属主不是当前用户、
且当前用户只有 `Authenticated Users:(M)`（有 Modify 无 WRITE_DAC），沙箱会在**命令执行前**失败：

```
sandbox-local: windows-acl workspace grant failed:
  Win32Error: SetNamedSecurityInfoW failed (Win32 5)
```

修法（管理员 PowerShell）：

```powershell
icacls "<WORKSPACE_PATH>" /setowner "<USERNAME>"
icacls "<WORKSPACE_PATH>" /grant "<USERNAME>:(OI)(CI)F"
```

---

## 代码结构

共 **138 个 `.mjs` 文件 / 42,518 行**（截至 2026-12-09 `dev` 实测；`feat/i18n-locale-pack` 另增 `src/i18n.mjs`、`src/i18n/en.mjs`）。

| 目录 | 文件 | 行数 | 管什么 |
|---|---|---|---|
| 根 (`src/`) | 10 | 2,820 | `main.mjs`（CLI 装配）、`config.mjs`（TOML 校验与配置模板）、`runtime.mjs`、`api.mjs`（门面与 `createClient`）、`event-stream.mjs`（`$events` 自洽封装）、`predicates.mjs`、`paths.mjs`、`private-fs.mjs`、`cache.mjs`、`replay.mjs`（另有 `i18n.mjs` + `i18n/en.mjs` 双语引擎） |
| `src/core/` | 1 | 824 | `client.mjs`：**零越层无头客户端核心**（连接生命周期、RPC、follow/watch、待答、回合执行、Markdown 导出），`dsh-trail/core` 打的就是它 |
| `src/cli/` | 19 | 4,887 | `doctor.mjs` + `doctor/{runtime,config-daemon,auth,tools,hosts}.mjs`（5 域可注入自检）、`serve-cmd.mjs`、`mcp-cmd.mjs`、`home*.mjs`、`picker.mjs`、`plain.mjs`、`cache.mjs`、`commands.mjs`、`args.mjs` |
| `src/connect/` | 9 | 2,664 | `attach.mjs`、`host.mjs`、`stream.mjs`（单连接 `/api/remote.mux` 多路复用）、`tunnel.mjs`、`rpc.mjs`、`boot.mjs`、`probe.mjs`（异步探测）、`credentials.mjs`、`sleep.mjs` |
| `src/daemon/` | 10 | 1,465 | `pid.mjs`、`lock.mjs`、`ipc.mjs`、`control.mjs`、`service.mjs`（兼容转出）、`cache.mjs`、`relay.mjs`、`digest.mjs`、`replay.mjs`、`serve.mjs` |
| `src/mcp/` | 4 | 1,648 | `server.mjs`（stdio 服务端 + 断线重连）、`tools.mjs`（`TOOL_SPECS` + Schema 校验 + `annotations`）、`transport.mjs`、`confirm.mjs` |
| `src/render/` | 6 | 783 | `sanitize.mjs`（三档 ECMA-48/Bidi 净化 + ASCII 快路）、`text.mjs`（`rawTextOf`）、`fence.mjs`、`code-blocks.mjs`、`text-utils.mjs`、`symbols.mjs` |
| `src/session/` | 7 | 1,678 | `turn-tracker.mjs`（同步回合状态机）、`store.mjs`、`pending.mjs`、`frames.mjs`、`classify.mjs`、`session-index.mjs`、`workspaces.mjs` |
| `src/ui/` | 69 | 25,345 | `appearance-store.mjs`、`pane-manager.mjs`、`panel-base.mjs`、`sidepanel-drawer.mjs`、`session-metrics.mjs`、`ansi.mjs`、`input-editor.mjs`、`raw-screen.mjs`、`view*.mjs`、`render-*.mjs`、`screen*.mjs`、文件/Git 只读面板、OKLab+Bayer 抖动、主题与浮层 |
| `src/verify/` | 3 | 404 | `stream2.mjs`、`stream.mjs`、`j1.mjs` |

---

## 排查记录（早期基线）

### 问题卡片：一度误判为「接不了」
**最终结论**：`ask_user_question` 通过 `$events` 流的 waterfall 广播（`frame.event === 'user-questions/request'`），dsh-trail 能收、能显示、能应答。
**教训**：验证「某个事件会不会广播」时，必须**同时**监听流和触发条件，窗口要覆盖触发之后的完整过程。

### 新会话首屏「空白」：其实是顶部对齐
短内容画在视口顶部，下面几十行空白，而读屏读的是末尾。改成底部对齐（81892d2）。

### 审批历史不渲染
`approval/asked` / `approval/decided` 原本没有渲染分支，整段历史被静默丢弃。现在会显示，且决定带工具名（0b577c5 / a050475）。

## 变更与索引

版本变更见 [../CHANGELOG.md](../CHANGELOG.md)，文档总览见 [README.md](README.md)。

# Changelog

All notable changes to `dsh-trail` are documented in this file.

## [0.8.0] - Unreleased

### 新增

- **工作现场恢复**。设置 `restoreWorkspace = true` 后，无参启动可恢复上次分屏、焦点、侧栏和未发送草稿。默认关闭，显式打开会话优先。
- **命令面板**。在输入末尾按 `Ctrl+K`，或按 `Ctrl+B k`，通过 `/` 查命令、`#` 找会话、`@` 查文件。光标后有文字时保留原有的删除至行尾操作。
- **本地跨会话搜索**。面板内输入 `?关键词` 搜索已加载和缓存的对话，按 Enter 跳到原文。显示可搜索的会话数，最多返回 100 条。
- **并行任务中心**。`/tasks` 按待答、报错、运行中、刚完成排序，支持筛选、跳转、分屏和结果预览，复用现有监控订阅。
- **用量统计**。`/usage` 分别汇总有数据的输入和输出 Token，支持筛选、查看上下文占用和模型详情，兼容总数和缓存分项两种输入格式。

### 修复

- 重连时用 Host 重发的待答内容更新同 ID 的旧卡片。
- 任务中心和后台监控识别 `turn/end` 中的嵌套错误和取消原因，避免误报成功。

## [0.7.0] - 2026-12-11

0.6.0 之后的重大体验升级：「重度 TUI + 并行监控 + 右侧状态栏增强」，完整交付 Wave 1–3 与宽屏右侧状态栏增强。对外 `openSession` / SDK / `types/*.d.ts` 保持向后兼容，仅新增可选失焦通知配置字段。

### 用户可见

- **Wave 1 · 全局待答收件箱（`/inbox` / `Ctrl+B i`）**：不再丢弃非当前 Pane 的 `$events` `waterfall` 审批/提问帧，汇总进跨会话待答队列（不抢当前焦点，收到 `cancel` 自动销账），并在顶栏/底栏显示 `⚖︎ N` 角标。`/inbox` 浮层展示来源会话、子代理父子关系、工具名与原因，支持审批原地 `y`/`n`、超时/失败本地丢弃 `x`，以及 `Enter` 跳转 / `s` 分屏打开。
- **Wave 1 · 失焦桌面通知（`DECSET 1004` + `OSC 9` / `OSC 777`）**：启用终端焦点追踪，仅在终端失焦时对新待答、超过阈值（默认 `10000ms`）的长回合完成以及报错中断发送原生桌面通知，切回终端后立即静音。新增可选配置 `notifyOnBlur`、`notifyTurnThresholdMs` 与 `notifyProtocol`（`auto` / `osc9` / `osc777` / `both` / `off`）。
- **Wave 2 · 并行监控雷达（`/monitor` / `/split monitor` / `Ctrl+B m`）**：新增只读并行监控面板，基于活跃会话与子代理父子树展示运行态、当前工具、待答、完成/报错、上下文水位与最近活跃时间，支持 Master-Detail 联动（`Enter` 切主会话格、`s` 分屏跟流、`p` 置顶、`/` 实时过滤）。
- **右侧宽屏状态栏增强（`/sidebar` 四页签）**：
  - 顶栏常驻 1 行高四页签 `◎总览 · ◉并行 · 📁文件 · ⎇Git`（有跨会话待答时在 `◉并行` 挂提示）。
  - 中段新增动态 `⚖︎ 待答 / ◉ 并行`（有待答时置顶高亮并提示 `/inbox`，无并发自动折叠隐藏）与零额外 RPC 的 `✎ 近期改动 / 活动`（从 `state.events` 增量提取 Top 4–5 修改文件与最近 3–4 次工具终态 `✓`/`✖︎`）；`▣ 会话` 区异步探测并展示 Git 分支脏状态（如 `dev (M3 ?1)`）。
  - 按 `maxRows` 严格优先级弹性裁剪（`待答告警` > `上下文/模型/会话核心` > `并行活跃` > `近期改动` > `当前进展` > `看板娘`），高度充裕时看板娘自然沉底锚定。
- **Wave 3 · 外置编辑器（`Ctrl+X Ctrl+E`）**：挂起终端并调用 `$VISUAL`/`$EDITOR` 编辑临时 `.md` 文件，保存退出后清洗控制符并回填输入框。
- **Wave 3 · 会话代码块与改动索引（`/code` / `/changes`）**：带 `/` 过滤的浮层列出本会话代码块（语言 + 首行预览 + 轮次，`Enter` 复制、`g` 跳转）与 Agent 修改过的文件（`Enter`/`d` 一键联动 `/git` 看 Diff、`s` 分屏 Diff、`i` 插入 `@路径`）。
- **Wave 3 · 会话 Pin 与快速轮切（`/pin` / `/pins` / `Ctrl+B p` / `P` / `[` / `]`）**：支持置顶最多 8 个核心会话并在 `/sessions`、`/recent`、`/monitor` 中置顶优先显示与快速前后轮切。

### 内部与工程

- **新增模块**：`src/ui/pending-inbox.mjs`、`src/ui/desktop-notify.mjs`、`src/session/monitor-tree.mjs`、`src/ui/monitor-store.mjs`、`src/ui/monitor-panel.mjs`、`src/ui/external-editor.mjs`、`src/ui/cmd-code-changes.mjs`、`src/ui/pin-store.mjs`；`src/ui/pane.mjs` 新增 `onError` 钩子以捕获 `turn/error` / `agent/error` 中断；`src/ui/raw-screen.mjs` 新增 `withSuspendedScreen`；`src/ui/git-panel.mjs` 新增 `openDiffForPath`。
- **流量克制与只读边界**：`/monitor` 严格只读且复用现有 `Pane` / `panel-base` / `PaneManager` 接缝（无 4 宫格/无限分屏）；`monitor-store` 对非当前 Pane 的轻量 `/api/remote.mux` 摘要追踪受控上限 `<= 8` 路，走实时流绕过 daemon 缓存回放污染；`selectRecentActivity` 沿用 `WeakMap` 水位缓存，Git 状态采用异步 stale-while-revalidate 探测。
- **红线与双语一致性**：`dsh-trail/core` 及 `src/session/monitor-tree.mjs`、`src/render/code-blocks.mjs` 保持零 UI/daemon/`smol-toml` 依赖；高风险符号统一携带 `U+FE0E`；所有新增文案完整覆盖 `zh-CN` / `en` 双语 `i18n` 与 4 级色彩 / `NO_COLOR` / 窄屏降级。

### 兼容性

- `openSession` / SDK / `types/*.d.ts` 保持兼容，仅在 `TrailConfig`、`OpenSessionOptions` 与 `config.toml` 新增可选 `notifyOnBlur`、`notifyTurnThresholdMs`、`notifyProtocol`（`NotifyProtocol`）。
- Bundle 体积（`npm run build`）：`dist/core.mjs` 364668 字节（约 356 KB，零越层）、`dist/dsh-trail.mjs` 1638766 字节、`dist/dsh-trail.cjs` 1649216 字节、`dist/api.mjs` 1415254 字节。

## [0.6.0] - 2026-12-11

0.5.6 之后的第一个功能版本，合入 `plan/plan.md` 第 6 波之前已落在 `dev` 上的全部内容：宽屏抽屉、双语界面、列表过滤、256 色抖动，外加连接层与内部结构的一轮重构。对外 `openSession` / SDK / `types/*.d.ts` 保持兼容，不需要改调用方。

### 用户可见

- **宽屏侧边栏抽屉（`a5f5f85`）**：宽屏下 `/sidebar`（别名 `/drawer`）打开三页签抽屉——进展 / Files / Git，`/sidebar [status|files|git|next|focus|close]` 切页与焦点。
- **双语界面（`0dd2e83`）**：`/lang`（别名 `/locale`）在 `zh-CN` 与 `en` 之间切换。默认 `zh-CN`，**不读宿主的 `LANG`**——终端环境是英文不代表用户想要英文界面；要改就用环境变量 `DSH_TRAIL_LANG` / `DSH_TRAIL_LOCALE`（优先于配置）、`config.toml` 的 `locale`，或 Home 偏好里切。新增可选 `locale` 字段，缺省行为不变。
- **列表按 `/` 实时过滤**：`/sessions`、`/model`、`/help`、`/trajectory`、`/split` 共用同一个可过滤列表层（`0755cc0`）。`/git` 面板补 `i` 把选中项作为 `@路径` 插入输入框、`/` 过滤（`a391288`）。
- **256 色终端的立绘与 Logo（`d50a985`）**：不再硬量化到最近的 256 色格，改用 OKLab 空间 + Bayer 抖动；Logo B 的渐变随主题与 artPack 配色。立绘改为 Q 版，Logo B 为 10px（`2ee035d`）。

### 连接与性能

- **单连接多路复用（`0c32293`）**：`/api/remote.mux` 把多个会话流合到一条连接上。背压按逻辑流隔离，一个慢流不再暂停共享 socket、拖住其他流。
- **端到端 `AbortSignal`**：取消信号从调用方一路传到底层请求，不再停在中间层。
- **异步 `probe`**：端口探测不再同步阻塞，消除 Windows 上的启动卡顿。
- **`--boot` 的 Host 输出改写文件（`e8d624c`）**：Host 原先把输出写到管道，客户端一退出管道断开，Host 就吃 `EPIPE` 死掉；写文件后两者生命周期解耦。
- **热点优化（`d563ac5`）**：`syntax`、`width`、`markdown`、`export`、`sanitize`、`cache`。

### 内部与工程

- **回合与事件**：`TurnTracker` 状态机取代 `promptAndWait` 里散落的竞态判断（0.5.5 已点名要留给它做结构性根治）；事件流 `$events` 封装（`1d3de2a`）。
- **daemon / doctor / MCP（`5999f1c`）**：`daemon` 拆成 `pid` / `lock` / `ipc`；`doctor` 分 5 个检查域；MCP 以 `TOOL_SPECS` 单表声明工具，带 `annotations`，并支持断线重连。
- **UI 结构**：`AppearanceStore`、`PaneManager`（`6dfda2b`）、`panel-base` 与封闭的 Pane 接缝（`a391288`）、显式 `FoldState`、带缓存的 `session-metrics`、共享 `ansi.mjs`（`3fe2052`）、共享 `input-editor` / raw-screen / card（`0755cc0`）。
- **净化与文案**：R7 三档净化并保留 `Tab`；R9 文案表收口，布局与文案解耦（`0dd2e83`）。`dsh-trail/core` 零越层（`a6c9f33`），由 `test/core-entry.test.mjs` 传递闭包守卫。
- **缺陷修复（`1c921e0`）**：状态栏分支异步查到后没有重绘，顶栏停在旧值；Linux 上临时仓里的 `node_modules` 符号链接被当成工作区内容，已排除。
- **测试与 CI**：测试 1302 条（本机 1300 通过、2 skip）；CI 纳入 harness 与 tier3/4。`checkout` 升到 v7.0.1、`setup-node` 升到 v7.2.0。

### 兼容性

- `openSession` / SDK / `types/*.d.ts` 不变，仅新增可选 `locale`。
- `dist/core.mjs`：`npm run build` 实际输出 357309 字节（约 349 KB），0.5.6 计划文档里记的是约 264 KB，增加主要是新进核心闭包的内容，没有越层。`dist/dsh-trail.mjs` 1481667、`dist/dsh-trail.cjs` 1491208、`dist/api.mjs` 1258148 字节。
- 内部模块已删除：`src/cli/home-menu.mjs`、`src/ui/file-pane.mjs`、`src/ui/git-pane.mjs`、`src/session/{prompt,turn-events,turn-recorder}.mjs`，对应单测一并移除。直接深引这些路径的代码需要改；公开入口不受影响。
## [0.5.6] - 2026-12-07

0.5.5 没发出来：release 在六个平台的单元测试上全红。红的是测试自己的假设，不是产品代码——修的是三条断言，产品行为一行没动。

两处把实现细节钉死了：`installer-nsis.test.mjs` 要求用 `RegOpenKeyExW` 打开 `Environment` 子键、`prod-dist.test.mjs` 要求用 `RegQueryValueExW` 问值类型，而 `.nsi` 早已改成 `RegGetValueW(hkey, "Environment", "Path", ...)`——一条调用既能带子键、又能同时报出类型，两种写法功能等价。断言改成守不变量：必须走 `Environment` 子键、不许直接读 HKCU 根，用哪个 API 不限。

第三处是平台假设：`install-checksum.test.mjs` 的 fixture 里只写了 `win32-x64.zip`，而 arm64 runner 上脚本按真实的 `PROCESSOR_ARCHITECTURE` 推导出 `win32-arm64.zip`，于是走到「不在清单里」分支，而不是这条测试要守的「校验和不匹配」。夹具改成同时列两个平台名，断言接受任一——守的是 mismatch 那条路，不是哪一个 zip 名。

0.5.6 = 0.5.5 的全部内容 + 这三处测试修正。

## [0.5.5] - 2026-12-07

Phase 0 收口（`plan/plan.md` 的 P0-1..P0-8、P1-1..P1-12）：只修已验证的缺陷、类型断口与文档漂移，不做结构重组。没有新功能，换来的是安装包、类型、MCP 与连接层回到可靠基线。

### 安全与分发

- **Windows 安装器 PATH 保型（P0-1）**：`ReadUserPathRaw` 原先直接拿 `HKEY_CURRENT_USER` 去查 `HKCU\Path`（漏了 `Environment` 子键），又把 `$R0..$R3` 写成小写（NSIS System 插件里那是指 `$0..$3`），结果每次安装都静默跳过 PATH 更新。改成 `RegGetValueW` 显式读 `HKCU\Environment\Path`、寄存器全大写、路径按补 `;` 的完整段精确匹配；再按 `RegGetValueW` 返回的类型码决定写回 `REG_EXPAND_SZ` 还是 `REG_SZ`——此前用 `WriteRegStr` 会把可扩展串降级成字面量，装一次就让所有 `%VAR%` 条目失效。卸载侧的期望值按安装时追加的同样方式构造，不再自造一份。
- **安装器 PATH 往返进 CI**：新增 `installer-path-check.yml`，在真实 Windows runner 上装一遍再卸一遍，断言类型保持、`%VAR%` 完好、相似路径（`dsh-trail-old`）不被误判、安装路径精确增删、卸载恢复原值。它抓出并修掉四个此前被当成「已修」的真缺陷：`*i` 输出参数不落变量、`RRF_RT_REG_SZ` 连带接受可扩展串、缺 `RRF_NOEXPAND`、卸载侧分号处理不一致。
- **供应链（R5/R6）**：17 处 GitHub Action 全部锁到 commit SHA 并加 `persist-credentials: false`（`26e1967`）；两个安装脚本解压前比对 `SHA256SUMS.txt`，失败 `exit 1` 且不留半装目录，缺校验文件默认硬失败、`--allow-unverified` 显式绕过（`086c2c2`）。

### 核心与连接

- **`promptAndWait` 四处竞态（P0-7）**：取消调用与 `close()` 竞态时的同步 `assertOpen()` 异常未捕获；全新会话 `preCursor == null` 时 `claimsOwnTurn(1, 'none')` 把首轮事件全丢掉；`await streamTask` 绕过 `.catch` 丢弃已结算的 `outcome`。三处都补了；结构性的根治留给 Phase 1 的 `TurnTracker`。
- **`serve --detach` 对 SSH 隧道 Host 100% 失败（P0-4）**：父进程占着 `ssh_local_port` 就等子进程拉同端口，必然撞。改为拉子进程前先 `await conn.cleanup()`，并把已解析的 `--session <id>` 传给子进程让它独立建隧。
- **缓存 relay 被一次网络抖动杀死（P0-5）**：`ECONNREFUSED` 连撞 5 次（3.75 秒）就 `gaveUp = true` 永久退出。改为只有永久协议错（`NOT_FOUND` / `UNAUTHORIZED` / `INVALID_ARGUMENT`）计入放弃，传输错按带抖动的指数退避一直重连。
- **库代码接管进程信号（P0-6）**：`startTunnelFor` 里注册 `SIGINT`/`SIGTERM` 并 `process.exit(130)`，会把嵌入它的 SDK / MCP 宿主一起杀掉。移除，隧道回收只绑 `cleanup()` 与调用方 `AbortSignal`。
- **健康流被误杀（P1-8）**：背压暂停 socket 时心跳死亡倒计时仍在走，20 秒后杀掉一条活着的流；`resume()` 现在刷新存活标记。
- **`checkStatus()` / 隧道 / boot 的收尾（P1-12）**：`init()` 中途抛错自动清理已建隧道；`1200ms` 超时直传 `readWorkspaces` 不再泄露 WS 与定时器；`waitForPort` 加总截止；`bootHost` 用安全 stdio 避免 `SIGPIPE`；`rpc.mjs` 保留非标准信封的 HTTP 状态码。
- **Home 启动的 `serve` 隧道（`396bbb4`）**：缓存进程改用自己的空闲端口建隧，不再复用父进程那条。

### 界面与交互

- **git 面板符号链接逃逸（P0-8）**：`loadUntrackedDiff` 只做词法 `path.resolve` 前缀检查，未跟踪的符号链接能读到仓库外。补 `fs.realpathSync` 根路径校验。
- **主题（P1-1/P1-2）**：`'default'`/`'dark'` → `'midnight'`、`'light'` → `'paper-light'` 的 art pack 别名真正生效，`buildThemeSig` 纳入 `palette.artPack`；两处裸 `reset` 改成补回原前景色，不再把后面整行吃掉。
- **面板（P1-3/P1-4）**：`/files` 列表模式的滚轮不再被 `clampListScroll` 弹回；`git-pane.stop()` 可重入重启；`copyWithFallback` 透传 `stream`，`/git` 复制失败不再报成功。
- **CLI 与偏好（P1-5/P1-6/P1-11）**：`Tab` 按提示循环、`Ctrl+A` 切子代理不再互相矛盾；`--format` 接进 `export`；Home 启动 `serve` 透传 `--config` / `--host` / `--cookie-file`；`saveUserPreferences` 改原子 `rename`、保留全量 `details.*`、正确读写 `[theme]` 表；`outerBorder` 默认值统一。
- **`theme = { ... }` 行内表（`f5e9fb7`）**：配置解析不再和行内表撞车。

### 工具与门禁

- **类型门禁（P0-2）**：`types/core.d.ts` 与 `index.d.ts` 对齐（此前导出三个 `index.d.ts` 里不存在的类型，`ThemeName` 还缺 `'auto'`），CI 增加真实 `tsc --noEmit`。
- **MCP 定时器泄漏（P0-3）**：`export_markdown` 的 15 秒 `linkTimeoutSignal` 没接 `clear()`，每次调用泄漏一个 ref 定时器，`mcp-server.test.mjs` 从 0.33 秒被拖到 15.33 秒。改 `try/finally` 清理。
- **导出与 store（P1-9）**：导出捕获 `tool/result` 与 `tool/ptc-dispatch` 的错误；裁剪后重收快照不再打乱 `trimmedMaxSeq` 顺序；`turn/cancelled`、`agent/error` 等终态关闭流式条。
- **安装脚本与 systemd（P1-10）**：版本号统一剥 `v` 前缀（不再 `vv0.5.4`）；`install.sh` 不往 `$PREFIX/bin` 散落 `LICENSE`、区分 404 与 403/500；`StartLimit*` 移进 `[Unit]`；`show-failures.sh` 不再硬编码 `/tmp/x1`。
- **断言与死导入**：R8 的三处 `durationMs >= 0` 恒真断言换成有区分力的上界；`api.mjs` 12 条、`client.mjs` 3 条死导入清掉；`npm run check` 覆盖到全部源码模块。
- **文档**：新增 `CONTEXT.md` 领域词汇表、四份 ADR（渲染底座、无头核心接缝、只读面板与 Pane 接缝、三档净化器）与 `plan/plan.md`（v0.5.5 → v0.6.0 排期）。

### 已知边界

- 本机 NSIS 安装器跑不起来（任何 NSIS exe 在 C 盘 TEMP 下都以写临时文件失败退出，最简探针同样），属机器环境；安装器 PATH 往返只在 CI 的 Windows runner 上验过。
- `install.ps1` 的动态测试在 ubuntu 上 skip（R4 未做）。

## [0.5.4] - 2026-12-06

第三次卡在同一条测试上：`two panes alternating widths re-wrap nothing`。`darwin-x64` 两次跑出 5.18 倍和 15.0 倍——**同一条断言给出两个完全不同的比例**，说明「交替 ≈ 单宽」这个前提不成立：两个桶、12 MB 的表，在慢 CPU 上比一个桶、6 MB 贵得多，这个比值根本没在测「缓存有没有生效」。

判据换成同机器自比：拿「每帧 `memo.clear()`」的退化版当标尺，要求缓存路径快 5 倍以上。缓存坏了这比值退化成 1:1，机器快慢不影响结论。

0.5.4 = 0.5.1 + 0.5.2 + 0.5.3 的全部内容 + 这一处。
## [0.5.3] - 2026-12-06

0.5.1 和 0.5.2 的产物都没发出来，两次都死在**测试自身的时序假设**上，不是产品代码：

- 0.5.1：`darwin-x64` 上交替宽度 5.18 倍，卡在 5 倍阈值（那条断言守的是 ~185 倍的退化，放宽到 12 倍）。
- 0.5.2：`darwin-arm64`/`x64` 上 `attach` 的子进程用例跑了 760–767ms，越了 700ms 线——那 700ms 里混着 node 启动成本，而它要守的是 1200ms 的定时器泄漏。改成 1200（泄漏会叠加在启动成本之上，仍然抓得住）。

顺带发现 `mcp-stdio` 那条 `assert.ok(elapsed < 950)` 是**恒真断言**：它前面的 `Promise.race` 已经保证了这个上界，断言永远为真。合并成一个 1500ms 的 deadline。

所以 0.5.3 = 0.5.1 + 0.5.2 的全部内容 + 三处测试时序修正。
## [0.5.2] - 2026-12-06

0.5.1 的产物没发出来：release 在 `darwin-x64` 上红在一条**性能相对基准**上——单宽度 37.77ms、交替 195.54ms，5.18 倍，卡在 5 倍阈值上。那台 runner 的 CPU 慢到让 Map 查找成了主成本，而这条断言真正要守的是「整表清空」那种 ~185 倍的退化。阈值放宽到 12 倍，判别力不减。

所以 0.5.2 = 0.5.1 的全部内容 + 这一处测试阈值。
## [0.5.1] - 2026-12-06

0.5.0 之后补的两处**无上限的等待与无上限的缓存**——都是同一个形状：平时看不出，一旦越界就不会自己回来。

### 修
- **折行缓存加全局预算（R1）**：`WrapMemo` 之前有宽度分桶和两代淘汰，但没有总量上限（最坏 4 宽 × 2 代 × 32768 条）。现在按**字节**封 32 MiB——按条数封不住内存，因为一条目可能是 3 字符状态行，也可能是折成 20 行的工具输出。超预算时跨所有桶淘汰最老的一代（O(1)/代），正在写的那一代不淘汰；单条超过预算的 1/8 不入缓存。
- **审批卡 settle 加超时（R2）**：`settlePending` 的 in-flight 锁之前没有期限，Host 挂住时卡片停在「提交中」，y/n/Esc 被吞、x 也拿不到。现在每次尝试 10 秒（底层 Host rpc 是 15 秒，视图先说话并通过 `AbortSignal` 取消请求）。超时**不设 stale**，只记一次失败；累计三次解锁本地丢弃。

### 验证
- 受影响面 261/261、build 四个 bundle；两条轨各自留了反向对照——把基线版本的实现换回去，新用例会红。
## [0.5.0] - 2026-12-05

### 新增与改进
- **渲染底座（A6 / A7）**：新增 16ms 帧预算合并器 `frame-scheduler.mjs`（区分交互/resize `urgent` 帧与流式高频节流）；`screen.mjs` 实现受守卫保护的硬件滚动区域（`DECSTBM` + `CSI S/T`，200×60 单行追加滚动输出 127 B ≤ 500 B），并升级 E2E `VirtualScreen` 支持滚动指令。
- **视觉精修（B1 / B3 / B6）**：沉淀 `docs/visual-rules.md` 视觉规范；Toast 支持 150ms 淡入 / 250ms 淡出与流式正文呼吸游标 `▍`；新增 `contrast` 对比度旋钮（`0.9 / 1.0 / 1.15`）、`/contrast` 命令与首页外观持久化。
- **只读文件与 Git 面板（C 期一/二/三）**：新增 `/files [subpath]` 文件浏览器（本机多级目录导航 + `syntax.mjs` 预览 + 二进制/体积/越界护栏，远端自动降级为「· 远端（只列不读）」）、`pane.kind` 泛化分屏（`s` 升格分屏、`/split files`、`/split git`、`i` 插入 `@路径`）、`/git` 只读面板（分支、`status --porcelain=v2`、最近 20 条提交与 `diff.mjs` 红绿预览）。
- **`dsh-trail/core` 库入口（H1）**：客户端核心从 `api.mjs` 抽到 `src/core/client.mjs`，`package.json` 新增 `./core` 导出与 `types/core.d.ts`，`build-bundle` 多产一个 `dist/core.mjs`（284 KB，不含 TUI）。只想驱动会话、不想拖进整个终端界面的调用方用这个；`api.mjs` 退为 71 行门面。顺带把纯函数抽成可单测模块：`event-stream.mjs`、`predicates.mjs`、`session/frames.mjs`、`session/prompt.mjs`、`session/turn-events.mjs`、`session/turn-recorder.mjs`，并清掉 `shortToolVerb` / `renderReasoningBlock` 两个无人引用的别名导出。

### 重构与修复
- **小债清理（D7 / D8 / D12 / D13 / D14）**：显式 `colorMode` 优先于环境 `NO_COLOR`；`clipTailTo()` 保留 ANSI SGR 与 OSC 8 样式；`/copy` 不可用时提示 `dsh-trail copy <shortId>` 兜底命令；`<120` 列窄屏保留紧凑后台任务计数；`README.md` 增补 MCP「安全与权限边界」。
- **大文件拆分（D2）**：将 `view.mjs`、`render-events.mjs`、`screen.mjs`、`home-menu.mjs` 拆成 9 个同级子模块（零循环依赖，对外导出与 `types/index.d.ts` 零破坏）；`api.mjs` 的客户端核心改由 H1 的 `src/core/client.mjs` 承担，Phase 5 拆出的 `api-watch` / `api-turn` / `api-pending` 三件与它重复，已删除只留一套。

### 审查批次修复（2026-12-05，`fix/review-batch`）

一轮独立审查（六路并行 + Critic/Challenger/Auditor 三道验证门）挖出的缺陷，逐条修在自己的文件里：

- **缓存回放污染（P0）**：`promptAndWait` 曾把 daemon 缓存里上一轮的 `turn/end` 当成本轮结束，2ms 内返回历史答案。现在 `follow` 带显式 `replay` 选项，`promptAndWait` 与四条一次性读（`exportMarkdown`、MCP `read_session`、CLI `copy` / `export`）一律走 live；结算从「只看 seq」升级为「seq + 轮次归属」，`session/state` 读不到 cursor 时不再拿快照游标顶替。`replay:false` 是硬要求，连接没有 live 通道时抛 `ERR_REPLAY_UNAVAILABLE` 而不是静默退化。
- **分屏 memo 抖动与两万行悬崖**：折行缓存改为按宽度分桶 + 两代容量淘汰。6000 行左右分屏交替从 57.2ms/帧降到 0.2ms；越过两万逻辑行不再整表清空（那条路径会让每帧重折全文且永不恢复，实测 214ms/帧）。
- **净化器**：剥离 Unicode 双向控制符与行/段分隔符（U+202A–202E、2066–2069、200E/200F、061C、2028/2029），ZWJ / VS15 / VS16 / 组合符一律保留——审批摘要与工具输出里的视觉重排不再可能。
- **Windows 安装器 PATH 保型**：`ReadRegStr` 读原始串 + `RegQueryValueExW` 探类型 + 按原类型写回；写后复检不符即回滚。旧版用 `WriteRegStr` 会把 `REG_EXPAND_SZ` 降级成字面量，装一次就让 `%VAR%` 条目从 PATH 里消失。长 PATH 超过 NSIS 定长上限时放弃修改并提示，不截断。
- **交互五条**：审批卡的 `in-flight` 锁（连按不再重复提交）、层栈按「最后打开的先拿」、粘贴卡死的逃生口与看门狗（尾随 ESC 不再被误判成真 Esc，跨块关标记不再发包）、`ui.editing` 带上会话归属、审批卡失败累计后的本地放弃路径。
- **测试与 CI**：`T1-F9.2` 的窗格头匹配从宽松子串收紧为 `[●○]\s+#id`；`harness.self` 在受控 `core.autocrlf=false` 下建仓；`ci.yml` 新增 e2e job；`test/e2e/run.mjs` 前置 dist 新鲜度检查；20k 耗时判据改成相对基准（冷帧比例）而不是绝对毫秒。

## [0.4.0] - 2026-12-03

正式版：把 0.3.x 之后的会话索引、顶置状态栏、过程事件风格、diff 渲染与真彩色收口到一处。预发布在 `release/v0.4.0-rc.1` 分支上验过（未打 tag），正式版由该分支合入 `master` 后发布。

合并内容：`master`（`v0.3.1`）、`feat/session-lists`、本地协议/分屏修复（`fix/v031-protocol-and-split`）及状态栏/外观/流式投影升级（`feat/bottom-status-bar`）。

### 新增与改进
- **顶置/底置状态栏与过程风格可配**：新增布局方案 `B`（顶部全信息双行状态栏）与 `C`（顶部单行+底部轻量状态栏）及旧版 `legacy` 兼容，支持 `statusBarLayout` 配置、`/layout` 命令与外观菜单切换；新增 3 种过程处理展示风格（`style 1/2/3`）与 `/style`、`/events` 实时切换。
- **Truecolor 与丰富配色体系**：重构 `theme` / `palette` / `markdown` / `render-events` / `diff` 色彩分级与 Truecolor 支持，修正 PowerShell / Windows Terminal 色彩与侧栏实时投影更新。
- **流式加载、协议与投影修复**：修复流式树与 `projections`（兼容 `projections.values.*` 与扁平 `projections.*`）实时更新、侧栏指标缺失、滚动与折叠状态同步等 11 项问题。
- **统一会话索引与工作区分组（`feat/session-lists`）**：新增 `session-index.mjs`，统一 `list`、`picker`、`/sessions`、Home 分屏选择的归档/子代理过滤、工作区折叠分组、`paintMatch` 标题高亮、CLI smoke 与压力基准测试。
- **CI 与 Pre-release 工作流**：CI 支持 `feat/**`、`fix/**`、`release/**` 及 Ubuntu 压力测试，`release.yml` 支持带 `-` 后缀 tag 自动标记 GitHub Prerelease。

## [0.3.1] - 2026-12-02

0.3.0 是在 CI 红着的时候打出去的 tag，一个二进制都没构建出来。这一版修掉让它变红的两个原因。

### 修
- **`theme = "auto"` 的底色探测会挂住**：`detectTerminalBackground` 把唯一的超时定时器 `unref()` 了，调用方 await 的那个 promise 在事件循环排空时永远不 settle。Node 22 上表现为 `Promise resolution is still pending but the event loop has already resolved`，`terminal-query` 整个测试文件在六个平台全红。定时器不再 unref——等待本来就被 `timeoutMs` 封住，`finish` 里也会清。
- **发布测试不再写死版本号**：`prod-dist.test.mjs` 里三处 `0.2.0` 改成从 `package.json` 读。改了版本号、测试还在等旧号，这也是 0.3.0 的 CI 红掉的主因。
- **CI 的发行说明取自标题匹配 tag 的那一节**：原来取的是 CHANGELOG 里第一个 `## [...]`——而它现在是空的 `[Unreleased]`，每版的 Release 正文都会是空白。

## [0.3.0] - 2026-12-02

### 阅读体验（2026-12-02 验收后反馈）
- **用户消息不再重复**：Host 会把每条用户消息同时回灌到 agent inbox，客户端两边都画了一遍。现在按这一轮自己的身份去重——客户端盖的 `rpcId`，没有就退回文本——所以回声先到还是后到都只留一条。注入也走同一条规则——一份内容同时以 splice 和 user/message 出现时只画一次（之前一张附图会同时冒出 `系统注入` 和 `ptc-mode` 两行）。
- **思考和回答之间留空行**：同一条 assistant 消息里 `reasoning` 和正文是一起到的，之前直接接在一起，看不出回答从哪开始。现在块类型一变就空一行；流式那侧也把顺序改成"先想、再说"并补上这条空行。
- **注入不再冒充用户输入**：按 `data.source`（`plugin:deja` / `runtime-context` / `agent-instructions` / `goal` …）分类，`<system-reminder>`、`<deja-recall>` 这类无元数据的块按尖括号标签兜底；折叠行标出来源。每轮必到且没有新信息的注入（deja / 时间 / adaptive-context / 技能表）默认隐藏，`/details system full` 仍可展开。
- **不再挤成一坨**：相邻的不同类型之间留空行（工具调用不再贴着上面的正文，结果仍粘着自己的调用）。
- **顶边有标题栏，状态栏留在底部**：有外框时顶边左段是产品名、右段是会话标题（运行中前置 `⟳`）；状态栏仍在输入框下面那一行。无外框时行为不变。
- **右边缘变成滚动条**：可见窗口画成滑块，每轮起点画成刻度；内容不满一屏时两者都不出现。分屏时跟随焦点格。
- **外框最后一格不再被吃掉**：行尾清屏（`ESC[K`）落在一整行写满之后的待折行位上，会把顶边 `╮` 和底边 `╯` 一起擦掉；改成每行先清、再画。
- **输入框上方那条线接进边框**：全宽分隔线两端改成 `├` / `┤`，不再像一行游离的横线。
- **嵌套工具调用显示参数**：`tool/ptc-dispatch` 的参数在 `data.arguments` 里（`content` 是结果块数组），此前只认字符串形式的 `content`，于是每次嵌套调用都只剩一个 `· read`。现在取 `description / command / file_path / pattern / path / query` 里最有信息量的一项，配色从最暗的 `dim` 提到 `systemMuted`。

### 状态栏与动效（2026-12-02 精修）
- **状态栏分成三段**：左边身份（连接点 + 预设 + 模型），中间本轮在做什么（`◝ 运行中 · 7.7s · 152c/s`），右边预算（`ctx 18% ▓░░░░░░░`）。只有中间随回合出现和消失，两端不动。
- **身份改认预设**：`● · dd6f592… · deepseek-flash · yuki` 里的会话 id 是噪声——同一屏里已经知道是哪个会话——换成 `● yuki · deepseek-flash`；没有预设时才回落到短 id。连接点后面的分隔符也去掉了（`● yuki`，不是 `● · yuki`）。
- **运行标记会转**：`⟳` 换成六帧圆弧 `◜ ◠ ◝ ◞ ◡ ◟`，由 100ms 的动画时钟驱动；静止渲染（`tail`、导出、测试）仍是静态 `⟳`。会话空闲时定时器不做事，跑起来时一行差分只重绘那一行。

### 侧栏（2026-12-02 精修）
- **分类带标**：`▤ 上下文` `◈ 模型` `▣ 会话` `◎ 当前进展`——几何符号而不是图形符号，在等宽字体里稳定占一格，和状态栏的 `● ◇ ▓` 是同一套。
- **数值成列**：标签按固定 7 列补齐，值不再随标签长短一进一出（`name    deepseek-flash` / `cwd     D:/DSH_workspace` / `events  1946`）。
- **计数压到能扫的量级**：`190572 / 1048576` → `190.6k / 1M`，`392427` → `392.4k`。

### 交互：审批卡、模态遮罩、终端进度、键盘协议
- **审批卡不再说谎**：输入框有内容时卡片改提示 `Alt+Y`/`Alt+N`，这两个键也真的接上了；提问卡不补 Alt，提示直说「清空后可选」。
- **模态层遮罩**：命令面板 / 审批卡 / 轨迹面板打开时，正文用向暗面混色 45% 的调色板重绘一遍，卡片与输入框保持全亮；补全提示这类非模态层不遮。
- **OSC 9;4 进度**：一轮开始时终端标签页/任务栏显示转圈，结束或退出时清零。
- **Kitty 键盘协议**：进备用屏 `CSI > 1 u`、退出 `CSI < u`，`Shift+Enter` 换行终于能触发；同时把 `CSI u` 全量翻译回既有键位（Ctrl 控制字节、Alt ESC 前缀）。
- **`theme = "auto"`**：启动时查终端底色（OSC 11，120ms 窗口），亮底走 `paper-light`；窗口内敲的字会回注，不会被探测吞掉。

### 渲染：diff 块与语法高亮
- 围栏 `diff` 走专用渲染器：删除行着 error 色、新增行着 success 色、`@@` 头部压暗，成对的删/增行会算出「共同前缀/后缀」并只强调真正改动的片段。
- `syntax.mjs` 语言表从 9 种扩到 yaml / css / html / c / cpp / zig / md。

### 渲染：行级差分 + 同步输出
- 帧写入选段改为**行级差分**：每行都是绝对定位，内容与上一帧逐字节相同的行直接跳过。200×60 实测一帧从 `8,580 B` 降到：一模一样 `33 B`、流式追加一行 `209 B`、敲一个键 `266 B`（`spike/measure-frame.mjs`）。
- 每帧包进 `DECSET 2026`（`CSI ? 2026 h/l`）同步输出，终端支持时整帧原子提交，消掉撕裂与光标跳动；不支持的终端忽略该私有模式，无需探测。光标定位留在同步块之外，帧仍以「CUP + 显示光标」结尾。
- 行缓存按几何（列×行×是否有外框）作键，进入/退出备用屏与任何缩放都会失效；`frame.fullRepaint` 可强制整屏重绘。

## [0.2.0] - 2026-11-28

首个公开发布的独立版本：面向任何终端与 SSH 环境的 DSH Host 伴生客户端（TUI + CLI + 常驻守护 + 原生单二进制）。

### 连接与自动挂钩
- 默认端口切换为 WebUI 端口 `127.0.0.1:3080`；无参启动在默认本地端口未应答时自动扫描 `3080 / 2830 / 19387 / 38080` 及本机由 `node` / `dsh` / `DeepSeek Harness` 持有的 loopback 端口，并自动重签对应 `authority` 凭据。
- 进入首页前执行真实凭据预检，诚实区分「`● 已挂钩`」「`◐ 待鉴权 (401/缺凭据)`」「`○ 未挂钩 Host`」三种状态，杜绝假连接状态。
- 支持 `--boot <profile>` 一次性启动令牌 `redirect: 'manual'` 换取会话 Cookie、SSH 隧道参数安全隔离与托管、按 `[[hosts]]` 节点热切换。

### 方案 A 多级菜单工作台与全屏多窗格 TUI
- 新增 3 级居中圆角卡片菜单首页：一站直达继续最近会话、新建会话、会话工作台、Host 扫描/切换/启动、后台 `serve` 守护控台、6 套主题实时切换与内嵌 `doctor` / `where` / `cache` 视图。
- 新增新建会话工作区选择器：主菜单 `新建对话…`（快捷键 `n`）与会话内 `/new` 命令均支持从已注册的 DSH 工作区列表选择并绑定 `workspaceId` 创建会话，支持直接按 `Enter` 创建空白会话或注册新工作区。
- 会话内支持左右 / 上下分屏（默认 `Ctrl+B` 前缀，可选 `alt`）、每格独立滚动与单元折叠、宽屏（`≥120` 列）右侧状态栏（行列硬锚定与 DirectWrite 宽符号边距隔离，防止折行滚动错位）、流式审批/提问卡片与交互式悬浮列表面板。

### `@` 文件与目录引用补全
- 支持 `@路径`、`@目录/` 与带空格路径 `@"含空格路径"` 语法，邮箱地址（如 `user@example.com`）不误触发。
- 会话内异步对接 Host RPC `fileReferences/list`（基于会话真实工作目录，跨 SSH 远程 Host 同样可用）并配以本地工作区兜底；主菜单新建对话输入框同步支持 `@` 工作区本地补全。
- 在目录候选项按 `Tab` 或 `Enter` 可继续向下钻取下级目录，进入目录后首项提供 `./（引用此目录）` 直接插入完整目录引用，选中文件后插回输入框而不提前误发送。

### Unicode / CJK 排版与主题美化
- 基于 `Intl.Segmenter` 实现 Grapheme 字素簇宽度计算（支持 EAW、ZWJ、VS15/VS16、肤色修饰符与 Tab）、CJK 避头尾禁则折行、连续 `▎` 竖轨保留及 Grapheme 光标撤销/粘贴编辑。
- 内置 `truecolor` / `ansi256` / `basic16` / `none` 四级色彩能力检测（尊重 `NO_COLOR` / `FORCE_COLOR`）与 6 套现代配色预设（`midnight`、`nord-mist`、`catppuccin-mocha`、`paper-light`、`violet-frost`、`mono`）。
- 流式与已落盘消息共享统一 Markdown 管线（标题、列表、引用块、CJK 对齐表格、安全 OSC 8 超链接），支持可选代码高亮（`syntaxHighlight`）与无右/底框复制友好代码块（`codeBlockPrefix`）。

### 常驻离线缓存与安全护栏
- `dsh-trail serve` 使用 OS 排他锁（`serve.lock`）、Windows Named Pipe / POSIX UDS 与随机 `nonce` 握手实现毫秒级 `--status` / `--stop`、`O(1)` 内存异步帧压缩与 `5 MiB` 日志轮转；会话事件流超 3000 条自动滑窗裁剪并保持 `hasMore` 向上无缝回翻。
- 默认严格阻断向非回环地址（含局域网与 Tailscale/WireGuard IP）通过明文 `http:`/`ws:` 发送 Cookie（仅显式配置 `allow_insecure = true` 时放行并警告）；ECMA-48 / C0 / C1 控制序列在渲染、流式 `tail`、错误与通知路径全链路净化；敏感目录/文件在 POSIX 下锁定 `0o700` / `0o600` 权限。
- 内置 5 域只读诊断命令 `dsh-trail doctor`（退出码 `0` / `1` / `2`）。

### 独立产品化与 6 平台分发
- 运行期零外部依赖的单文件 ESM Bundle（`dist/dsh-trail.mjs`），同步打包 `smol-toml` 与纯 JS 版 `ws`。
- 通过 Node.js 22+ SEA 与 GitHub Actions 自动构建并离线沙箱冒烟验证 6 个目标平台独立二进制（`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64`），附带 `SHA256SUMS.txt` 与 `systemd` / `launchd` / Windows 任务计划程序服务模板。

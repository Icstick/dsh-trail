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

> **H1 收口（2026-12-08）**：`./core` 子路径的承诺从「看起来成立」变成结构断言。`test/core-entry.test.mjs` 从 `src/core/client.mjs` 算静态 import 传递闭包，越界文件当棘轮锁着，从 7 降到 0。断的只有一条边：`connect/attach.mjs` 为了 Host 查找去 import `config.mjs`，而 `config.mjs` 为了校验 UI 默认值 import 了 `ui/theme`、`ui/art-pack`、`ui/detail`、`ui/keymap`。落点：Host 查找搬进 `src/connect/host.mjs`（`config.mjs` re-export 保持调用方不变）；帧缓存与回放读取从 `daemon/` 搬到 `src/cache.mjs`、`src/replay.mjs`（`daemon/` 留 re-export 垫片）；私有文件权限助手搬进 `src/private-fs.mjs`；路径常量搬进 `src/paths.mjs`，但写成函数——`config.mjs` 仍按模块加载重算 `CONFIG_*`，config 测试靠这个让环境变量生效。`dist/core.mjs` 276 → 264 KB。全量 1206/1206。

> 只读面板边界（C 线已按此实现）：本机回环可执行全量目录/文件/只读 git 预览；远程 Host 自动降级为 browse-only（标题标注「· 远端（只列不读）」，不执行写操作或远端命令）。

## 待做

| # | 项 | 现状与前置依赖 |
|---|---|---|
| ~~**D4**~~ | ~~六平台 CI 真跑~~ | 2026-12-07 已验：`v0.5.6` 走 `release.yml` 跨平台实跑，六平台 `Build & Smoke` + `Windows installer` + `Checksums & Publish Release` 全绿，9 个产物 |
| **D5** | 会话搜索是客户端过滤 | 外部依赖：Host 侧 `session/search` 被禁用 |
| **D6** | 不能删会话 | 外部依赖：Host 没暴露删除 RPC |
| **D9** | 集成测试依赖真 Host | 外部依赖：CI 环境无运行中 Host，只能本地联调 |

### v0.5.1 之后（审查批次遗留）

> R1 / R2 已在 0.5.1 收口：折行缓存按字节封 32 MiB、审批 settle 10 秒超时。剩下这些。

| # | 项 | 现状与判据 |
|---|---|---|
| ~~**R3**~~ | ~~`.nsi` 的语法未在本机验过~~ | 2026-12-06 已验：本机装 NSIS 3.13，`makensis` 编译 `deploy/windows/dsh-trail.nsi` exit 0。同一轮修掉了它的 PATH 写入缺陷（HKCU 根 vs `Environment` 子键、System 插件寄存器大小写），见 `plan/plan.md` P0-1 |
| ~~**R4**~~ | ~~`install.ps1` 的动态测试在 ubuntu 上 skip~~ | 2026-12-08 已收口，选的是**补不碰注册表的纯函数用例**这条路（不是标注平台限制）。三处 `t.skip` 换成解释器查找：Windows 优先 Windows PowerShell 5.1、没有就退到 `pwsh`，非 Windows 一律 `pwsh`，两种都查不到才 skip 并写明理由。`test/prod-dist.test.mjs` 的 PATH 探测与 `test/install-checksum.test.mjs` 的两条校验和用例因此在 ubuntu / macos 上真跑。`Microsoft.Win32.RegistryValueKind` 并非 Windows 专属（随 .NET 运行时在 `Microsoft.Win32.Registry.dll` 里各平台都发，Linux pwsh 7.7 实测可取），所以「写回哪种注册表类型」那半条也一并落到 Linux 上。全量 1200/1200 |
| ~~**R5**~~ | ~~`release.yml` 的 Actions 未锁 SHA~~ | 2026-12-06 已完成：`26e1967` / `086c2c2` 把全部 17 处 Action 锁到 commit SHA，并加 `persist-credentials: false` |
| ~~**R6**~~ | ~~安装脚本不校验 `SHA256SUMS.txt`~~ | 2026-12-06 已做：两个脚本解压前比对，失败 `exit 1` 且不留半装目录；缺校验文件默认硬失败，`--allow-unverified` 显式绕过 |
| ~~**R7**~~ | ~~净化器只有一档~~ | 2026-12-07 已收口：`transport` / `display` / `archive` 三档建在 `src/render/sanitize.mjs`，导出 Markdown、`/copy`、`/copy code`、`dsh-trail copy` 全部走 `archive`，锚点在 `test/sanitize-tiers.test.mjs`。候选项 6 的第三项（统一 `titleOf` / `rawTextOf`）仍未做 |
| ~~**R8**~~ | ~~`assert.ok(res.stats.durationMs >= 0)` 恒真~~ | 2026-12-06 已修：三处换成有区分力的上界（取消路径 `< 1000`、正常回合 `< 120_000`、40ms 超时 `< 1000`） |
| **R9** | 界面文案 1277 条散在 52 个文件 | 无 i18n 层。判据：先做「清单化」——收进一张常量表、把宽度从文案里剥出来，抽完渲染测试照旧绿；加语言是之后的事 |

> **R9 已完成（2026-12-08，v0.5.5 结构）**：两轮合计把散落中文文案从 1,314 处降到 351 处，表内 933 条，覆盖 40+ 个模块。第一轮做在 v0.5.5 之前的线上（31 个模块）；merge 时 `home-menu` / `render-events` / `view` 已被拆成新模块，第二轮在 `refactor/strings-v055` 上按新结构补完（`home-pages` 123 处、`file-browser` + `git-panel` 66 键、render 三件 + `home-render` 56 处、其余七文件 34 处、`cmd-view` 17 处）。
>
> 剩下的 351 处全部是**判定不搬**：`ui/commands` 92（补全菜单的 description 与选项表）、`cli/doctor` 91（`addCheck` 的诊断长句）、`cli/home-pages` 45 与 `ui/cmd-view` 31（选项表与键位表）、`config` 21（配置模板注释）、`cli/home` 15（crumb 表）、`ui/sidepanel` 14（`SECTION_ICONS` 表）、`connect/boot|rpc|tunnel` 27（纯错误消息），其余 15 处为零散小表与比较值。
>
> 边界（这轮定下来的，对旧结构已执行）：只搬人看的界面文案；正则、用作比较的字符串、协议标记、代码示例不动；符号与布局留在原地；已经有表的模块不再套一层；多插值长句用函数形式而不是拆碎片。据此 `doctor` 91、`commands` 92 等判定不搬。

### F 不做

- 换框架（Ink / OpenTUI / Ratatui）：OpenTUI 要 Bun + Zig 原生插件，与 SEA 单二进制冲突；Ink 把 2.9 MB 源码依赖带进现在 960 KB 的单文件；Ratatui 等于重写。
- 单元格级渲染管线：行模型够用；只在「同一行反复局部更新」成为主要场景时再谈。
- 树状数组视口：实测 6,000 行单帧 p50 0.2 ms，问题不存在。
- 主题编辑器 / 插件系统 / 自定义布局 DSL。
- 远端任意命令执行与只读面板写操作。

### G 已定与实施路线图

- **2026-12-04 确认并执行**：Phases 1–5 已在堆叠开发分支 `feat/v0.5-phase1-cleanup` → `feat/v0.5-phase5-refactor` 上完成落地并验证；仅剩 Phase 6（发版验收与 D4 六平台 CI）及外部 Host 依赖项（D5 / D6 / D9）。
- 分阶段文件落点、设计边界与验收判据见详细计划：[roadmap-v0.5.md](roadmap-v0.5.md)。

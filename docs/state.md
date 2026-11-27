# 当前状态（2026-11-27 夜 · v0.1.0）

`D:/Gemini_workspace/dsh-trail` —— 连到**正在运行**的 DSH Host 的终端客户端，
和桌面版 / Web 看到的是同一批会话、同一份 journal。


## 现在是什么样（2026-11-27 晚汇总）

两天里（11-26 → 11-27）从 MVP 长到这里，以下都对着真 Host / 真 TUI 验过：

**看**
- 会话视图：流式正文、六类内容各三档（`/details`）、工具调用与结果、审批与提问卡片
- 消息单元：每条消息有 id，可 **Ctrl+P / Ctrl+N 走**（正文标 `▸`，视口跟随）、`/fold` 折叠、`/copy` 复制
- `/trajectory` 轮次面板：`Enter` 跳到那一轮
- 分屏（左右/上下）、每格独立滚动、宽屏侧栏（≥120 列）
- 行首符号 `⚙ ⚖ ✦ ✖` 带 U+FE0E（文本呈现选择子）：终端想按 emoji 画成双宽时会被这一位按回来，行不会整体错位一格
- **多端各看各的**：两个客户端同时看一个会话，折叠（`ui.folded`）、光标（`ui.anchor`）、滚动（`pane.scroll`）
  全在本地，0 次 RPC——不下发，也不读别人的。实测：一端 `/fold` 后那边出现折叠提示，另一端同一位置仍是原文

**改**
- 会话：`/rename`、`/fork`、`/new [目录]`、`/archive` / `/unarchive`
- 工作区：面板切换、`new` / `rename` / `up` / `down` / `delete yes`（只取消分组，会话与文件保留）
- 模型：`/model` 切当前会话、`/model global` 改全局默认
- 队列：面板 `d` 删 / `s` 转插话 / `e` 借输入框改写。**插话的语义是「排到队尾、这一轮结束后注入」**，
  不是插到下一个（2026-11-27 实测：`placement` 从 `queued` 变成 `steering`，位置移到队尾）

**连**
- 本地 / SSH 隧道 / `--boot <profile>`（web 类 profile 用启动令牌换 cookie）
- 断流自动重连并从 `seq` 续传（会话与工作区两路）
- **常驻缓存**：`dsh-trail serve --session <id>` 跟会话并把帧写进 `~/.dsh-trail/cache/`，
  `open` 时先回放再续传（离开期间的事还在）；同一错误连续 5 次就停下来报，不刷屏；
  `dsh-trail cache` 看每份多大、多少帧、最后写于何时；`serve --recent 5` 不用逐个列会话；
  重开时状态栏给一行「离开 2 小时：4 个回合 · 37 次工具调用 · 3 次失败」（没有内容就不说）

**验过的平台**：Windows（本机，真 PTY）与 Linux（cloud-server，`script(1)` 造 pty 驱动）；
macOS 只在代码里推断过，没实测。常驻缓存两端都跑过：Windows 与 Linux 各一轮
`serve --detach` → `--status` → `cache` → `--stop`，390 单测 + 8 集成在 C 机上同样全绿。

**还没做**
- 没有：能想到的都做完了。下面「已知缺口」里的是外部限制或设计取舍，不是待办

## 能做什么（都验过）

| 能力 | 证据 |
|---|---|
| 装出来能跑 | `npm pack` → 干净目录 `npm install`（3 个包）→ `list` / `help` 正常 |
| 无参数进新建界面 | 真 PTY：居中输入框 + 提示行 |
| 回车建会话并发首条消息 | 真 PTY：`▎ ❯ accept probe` + 回复 |
| 流式输出 | `verify/stream2.mjs`：流式文本与落盘消息逐字节一致 |
| 工具调用渲染 | 真 PTY：`⚙ run_code · …` |
| **审批卡片 + y/n** | 真 PTY：3 条 `approval/asked`，按 `y` → journal 三条 `allowed-once` |
| **问题卡片 + 数字选择** | 真 PTY：卡片弹出，按 `1` → Enter → agent 收到 `selected:["出发"]` |
| 两格分屏 | 真 PTY：`│` 分隔 + `[ctrl+B 前缀]` |
| `/sessions` / `resume` | 真 PTY：列出 84 个，选中后打开 |
| 无效会话 id | `dsh-trail: 没有这个会话：…` + 退出码非零 |
| journal 与 Web 一致 | J1：两条独立连接 1595 条事件 seq/hash/cursor 全同 |
| 撤销 / Ctrl+C / `/quit` / 补全回车 | 真 PTY 逐项验过 |

## `--probe` 的安全边界（2026-11-27）

`--probe` 现在先试 2830 / 19387 / 38080，再枚举本机 loopback 上**由 Host 类进程持有**的监听端口
（`node` / `dsh` / `DeepSeek Harness`），逐个发一次 `GET /api/session/list`，判据是「401 且 body 恰好是
`unauthorized`」。桌面版用随机端口（实测 63977），这是唯一的发现方式。

**三条硬约束**（写在 `src/connect/probe.mjs` 顶部）：探针不带任何 cookie、只发 GET、只连 loopback。

存在的风险，**已注明、暂不解决**：

| 风险 | 现状 | 为什么先不解决 |
|---|---|---|
| 误判：陌生服务也返回 401 + `unauthorized` | 加进程过滤前，本机 65 个监听端口里有 Antigravity 的 `language_server` 正是这样，会抢在真 Host 之前命中 | 已用进程过滤 + 严格判据压到很低，但理论上仍非零；彻底解决要 Host 提供一个可鉴别的握手，客户端单方面做不到 |
| 探测行为本身像端口扫描 | 过滤后本机只剩 3 个候选；每波 8 个并发、每个 800ms 超时 | 属于「发现 Host」这件事的固有成本；企业 EDR 可能报告，本机 loopback 上通常不拦 |
| TOCTOU：探测通过到真正连接之间端口易主 | 窗口在毫秒级 | 要消除得靠连接时的双向校验，代价大于收益 |

凭据本身不在这条链路上：cookie 只在确定 Host 之后、连那个地址时才签，探针阶段一个字节都不发。

## 已知缺口

| 项 | 影响 | 备注 |
|---|---|---|
| 集成测试依赖真实 Host | 需要 `DSH_TRAIL_BASE` | 不设就跳过，单测仍可跑 |
| 会话搜索受限于部署 | `/sessions` 是客户端过滤 | Host 侧 `session/search` 被禁用 |
| 不能删会话 | — | Host 没暴露删除 RPC |

| 复制依赖终端支持 OSC52 | 不支持的终端里 `/copy` 静默失败 | 兜底是 `dsh-trail copy <id> [seq]` 打到 stdout，接 `clip` / `pbcopy` / `xclip` |

## 测试

```
npm test          394 个单元测试，不需要 Host
npm run test:live 8 个集成测试，需要 DSH_TRAIL_BASE
```

| 套件 | 覆盖 |
|---|---|
| `width` | 字符/显示宽度、换行、裁剪 |
| `markdown` | 围栏、标题、列表 |
| `detail` | 六个类别与档位、拒绝消息 |
| `keymap` | 规格解析、标签、每个默认绑定 |
| `pending` | 问题卡与审批卡、去重、选中标记 |
| `store` | snapshot/event/stream 归约、去重、前插 |
| `bottom` | 撤销分组、退格、清空、层优先、粘贴 |
| `view` | 用户消息、助手文本、工具行、折叠提示、状态栏 |
| `commands` | 补全、参数级补全、applyCompletion |
| `commands-run` | `/model` `/trajectory` `/details` `/sessions` `/quit` |
| `screen` | 尺寸下限、滚动钳制、可见行、宽度不溢出、侧栏拼接 |
| `responsive` | 断点、侧栏宽度、窄屏状态栏 |
| `sidepanel` | 面板内容、宽度、与正文拼接 |
| `layers` | 替换、顺序、键的分发顺序 |
| `render-events` | 13 类事件各自的渲染、三档详细度 |
| `session-completions` | `@` 路径、`/` 命令、索引复位 |
| `edge` | 空会话、超长行、一列终端、畸形帧 |
| `config` | 配置路径、两个环境变量名 |
| `theme` | 四个预设、覆盖、空值关色（含渲染层） |
| `cli` | 非 TTY 回落、坏配置、未知 host、`--help`、`where` 仍可诊断 |
| `session-keys` | 前缀键与滚动键走键位表、配置覆盖生效、Ctrl+C 三级 |
| `pane` | 断流重连与 `throughSeq` 续传、stop、retarget |
| `session-events` | ready 取 clientId、只有提问与审批进待答栈 |
| `session-actions` | `/quit` 还原终端并退出、发送失败还原草稿 |
| `rpc` | Host 不回包时超时，不冻界面 |
| `view-units` | 单元层与扁平层逐字节一致（golden）、每条单元有 id |
| `symbols` | 行首符号带 U+FE0E、宽度不变、源码里没有裸符号（反例守卫） |
| `clipboard` | OSC52 写法、空文本拒绝 |
| `event-text` | 复制出去的是文字，不是画面 |
| `list-layer` | 可操作面板的移动、执行、Esc |
| `cache` | 一行一帧、半截尾行、压缩到最后一个 snapshot、原子替换 |
| `relay` | 续传点、退避封顶、放弃阈值、写者被杀后首帧不丢、snapshot 不堆叠 |
| `replay` | 回放顺序、窗口从最后 snapshot 起、missing 时纯透传、不破坏 seq 去重 |
| `serve` | 一会话一 relay、启动时压缩、同错误不刷屏、stop 干净 |
| `cache-cli` | 目录不存在 / 空 / 有内容 / 半截行 / 过滤 |
| `probe` | 只留 Host 类进程的端口、特权端口与非 loopback 丢弃、401+`unauthorized` 才算 Host、按波次探测 |
| `service` | pid 文件读写、裸数字兼容、只认 node 进程、Linux 命令行更严 |
| `integration` | session/list、404、follow、事件流、无效 cookie、serve 真写缓存、回放+续传无重复 |

写测试的过程里修掉了三个真 bug：

1. 闭合围栏显示 `── code ──` 而开头是 `── js ──`
2. `renderUserText` 只认 `data.message.role`，`user/message` 事件的 `data.role` 不认
3. `blocksOf` 只认 `data.message.content`，`data.content` 不认

第 2、3 条合起来意味着 **`user/message` 事件从来没有被渲染过**——
平时能看到用户消息，是靠 `agent/inbox/spliced` 那条分支兜住的。
## 环境依赖

- **Node ≥ 22.19**
- Host 地址：`~/.dsh-trail/config.toml`，或 `--host`，或 `--probe` 自动探测
- 凭据：`<DSH_HOME>/.credentials.yaml` 的 `client-connection/browser-session` 密钥**离线自签** cookie

### `workspace-write` 机器的前置条件

DSH 的 `workspace-write` 沙箱要给工作区加临时 ACL。如果工作区属主不是当前用户、
且当前用户只有 `Authenticated Users:(M)`（有 Modify 无 WRITE_DAC），沙箱会在**命令执行前**失败：

```
sandbox-local: windows-acl workspace grant failed:
  Win32Error: SetNamedSecurityInfoW failed (Win32 5)
```

修法（管理员 PowerShell）：

```
icacls "D:\DSH_workspace" /setowner "NeoVox"
icacls "D:\DSH_workspace" /grant "NeoVox:(OI)(CI)F"
```

## 代码结构

5512 行 / 55 个文件（`git ls-files src/**/*.mjs` 实测）。每个文件只做一件事；
最大的是 `ui/commands-run.mjs`（359 行）——它已经拆过两回（`cmd-workspace`、`cmd-queue`），
再长就该拆第三回。

| 目录 | 文件 | 行数 | 管什么 |
|---|---|---|---|
| `connect/` | 6 | 463 | RPC（超时与 https）、流、cookie 自签、SSH 隧道、`--boot`、`--probe` 找 Host |
| `daemon/` | 6 | 420 | 帧缓存、中继、回放、常驻服务、pid 文件、离开期间摘要 |
| `session/` | 2 | 174 | 事件归约、待应答（审批/提问） |
| `render/` | 3 | 164 | 纯文本渲染、文本小件（`ui`/`cli` 共用）、行首符号 |
| `ui/` | 28 | 3163 | 全屏视图 |
| `cli/` | 5 | 354 | 各入口各自一个文件 |
| `verify/` | 3 | 215 | J1 判据、流式一致性 |
| 根 | 2 | 559 | `main.mjs`（组装）、`config.mjs` |

`ui/` 里按职责分开，前十个都在 130 行以上：`commands-run` 359（命令调度）、`screen` 296
（终端输出）、`session-view` 252（装配）、`view` 198（事件分派与状态栏）、`session-keys` 176、
`cmd-workspace` 167、`bottom` 160（输入与层路由）、`render-events` 158（每类事件长什么样）、
`pane` 140（单格状态与订阅）、`session-screen` 139、`keymap` 131。

其余：`workspaces` 107、`session-actions` 99、`cmd-queue` 96、`width` 92、`theme` 84、
`commands` 65、`layers` 63、`list-layer` 63、`sidepanel` 53、`session-completions` 52、
`detail` 40、`markdown` 37、`palette` 34、`session-events` 33、`clipboard` 25、
`responsive` 24、`scrolling` 20。

`cli/`：`home`（居中输入框）、`picker`（会话列表）、`plain`（list/tail/copy）、`cache`（缓存清单）、
`commands`（组装）。
## 排查记录

### 问题卡片：一度误判为「接不了」

**最终结论**：`ask_user_question` 通过 `$events` 流的 waterfall 广播
（`frame.event === 'user-questions/request'`），dsh-trail 能收、能显示、能应答。

**误判过程**：两次测试都设计错了——第一次事后查历史没监听流，第二次开了流但只等 4 秒，
提问根本没在窗口内发生。两个「证据」拼成一个看起来很扎实的错误结论。

**教训**：验证「某个事件会不会广播」时，必须**同时**监听流和触发条件，
窗口要覆盖触发之后的完整过程。

### 新会话首屏「空白」：其实是顶部对齐

短内容画在视口顶部，下面几十行空白，而读屏读的是末尾。改成底部对齐（81892d2）。

### 审批历史不渲染

`approval/asked` / `approval/decided` 原本没有渲染分支，整段历史被静默丢弃。
现在会显示，且决定带工具名（0b577c5 / a050475）。

## 施工日志

按批次的过程记录（修了什么、怎么验的、踩了什么坑）搬到了 [log-20261126-27.md](log-20261126-27.md)。
上面这些才是现状；日志只回答「当时为什么那么改」。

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

3400 行上下 / 41 个文件。每个文件只做一件事；最大的是 `ui/screen.mjs`（287 行）。

| 目录 | 文件 | 行数 | 管什么 |
|---|---|---|---|
| `connect/` | 5 | 294 | RPC（超时与 https）、流、cookie 自签、SSH 隧道、`--boot` 起 Host |
| `session/` | 2 | 160 | 事件归约、待应答（审批/提问） |
| `render/` | 2 | 108 | 纯文本渲染 + 文本小件（`ui`/`cli` 共用） |
| `ui/` | 23 | 2106 | 全屏视图 |
| `cli/` | 4 | 240 | 四个入口各自一个文件 |
| `verify/` | 3 | 194 | J1 判据、流式一致性 |
| 根 | 2 | 333 | `main.mjs`（组装）、`config.mjs` |

`ui/` 里按职责分开：

| 文件 | 行数 | 管什么 |
|---|---|---|
| `session-view.mjs` | 205 | 会话视图装配 |
| `screen.mjs` | 198 | 终端输出 |
| `render-events.mjs` | 132 | 每一类事件长什么样 |
| `session-keys.mjs` | 147 | 键位处理 |
| `bottom.mjs` | 145 | 输入与层路由 |
| `keymap.mjs` | 120 | 键位表 |
| `pane.mjs` | 103 | 单格状态与订阅 |
| `view.mjs` | 93 | 事件分派与状态栏 |
| `session-events.mjs` | 28 | Host 事件流 |
| `session-completions.mjs` | 44 | `@` 路径与 `/` 命令补全 |
| `palette.mjs` | 24 | 颜色角色 |
| ~~`text-utils.mjs`~~ | — | 已搬到 `render/text-utils.mjs`，`ui` 与 `cli` 共用一份 |
| ~~`layout.mjs`~~ | — | 已删：零调用者，`session-view` 用的是自己的布局状态 |

`cli/` 里：`home.mjs`（居中输入框，95）、`picker.mjs`（会话列表，63）、
`plain.mjs`（list/tail，60）、`shared.mjs`（15）、`commands.mjs`（组装，15）。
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
## 修复轮（2026-11-28）

一轮以实测为准的修复，234 个单测全绿、6 个集成测试对着活 Host 全绿。

### P0（都已修，都有回归测试）

| 问题 | 证据 | 现在 |
|---|---|---|
| 非 TTY 崩 `list is not defined` | `echo \| node src/main.mjs` | `cli.test.mjs` 四条，起真二进制跑 |
| 首页 `/sessions` 崩 `picker is not defined` | 真 PTY 输入后即退 | 补 import 与依赖注入 |
| `/quit` 不退，进程留着 | 真 PTY：pid 前后都在 | `restore(); process.exit(0)` |
| 坏配置静默回落默认 Host | `base = = 'oops'` 报「连不上 Host」 | 报配置错并退出，`where` 仍可诊断 |
| `--host` 未知名字抛 Node 栈 | `--host nope` | 一行人话 + 已知 host 列表 |
| `eventsAbort` 未定义 | 异常退出路径才炸 | 接住 `startEvents` 的返回值 |

### 行为修复

- **键位表接真**：`app:prefix` / `app:quit` / `app:cancel` / `tools:cycle-level` / `scroll:*`
  全部走 `keymap.resolve`，配置 `[keybindings]` 真正生效（`session-keys.test.mjs` 七条）。
- **断线续传**：断流后退避重连，并用 `session/follow` 的 `throughSeq` 从最后 `seq` 续传；
  `pane` 记住自己那次的 AbortController，`retarget` 不会让旧循环接上新 pane（`pane.test.mjs`）。
- **折行不再丢色、续行保留左缩进**；**弹层换行不裁**（审批理由不再断在半句）；**层与层之间空一行**。
- **状态栏按字段降级**（不再出现 `deeps`），**代理对不会被切断**。
- **首页居中**（`align: 'top'`，以前被底部对齐推到底边）。
- **`📎 tool-call` 噪声去掉**（39/39 重复），**`tool/ptc-dispatch` 内层调用开始显示**，
  **`job/settled` 带上 label**。
- **`theme = { role = "" }` 真的关色**（渲染层也认，不只是 `paint()`）。
- **RPC 超时 15s**、**https 支持**、**未知帧忽略**、**journal 版本不一致时明说一次**。
- **`/details` 改成面板**，长答案不再挤在状态栏里被截断。
- **环境变量认新名**：`DSH_TRAIL_BASE` / `DSH_TRAIL_COOKIE_FILE`（旧名仍有效）。

### 结构清理

`ui/layout.mjs`（零调用）删除；`text-utils.mjs` 移到 `render/` 一份共用；
`loadOlder` 两份合一（`pane` 留一份）；`padTo`/`titleOf`/`shortAge`/`toolSummary` 各留一份；
9 个无人使用的导出清掉；`keymap` 里 `? spec : spec` 的三元删除。

### 明确没做

- **消息单元**（`history_cell` 那层）：要动 `buildLines` 与 `screen` 的接口，且和「换语言」冲突，单独排期。
- **前后端分离（daemon）**：断线续传做掉之后，先看还需要不需要「关终端不丢流」。
- **换语言**：先看类型检查能不能兜住这次的错误类型（三个 P0 全是未定义标识符）。
## 第二批（2026-11-28 晚）

### 渲染

`Screen.visibleRows` 每帧把整份正文重新折行：2255 条事件的会话实测 **20.8ms/帧**（30fps 预算的 63%）。
改成按行文本 memo（宽度一变就清）后 **0.72ms/帧**，整帧从 24ms 降到 2.7ms。

### 会话语义（全部对活 Host 验过）

| 命令 | 方法 | 实测 |
|---|---|---|
| `/rename <标题>` | `session/rename {sessionId,title}` | 返回 `{title,seq}`，列表里立刻看到新标题 |
| `/fork [atSeq]` | `session/fork {sessionId,atSeq?}` | 返回 `{sessionId}`，新会话开在原格；空白会话会被拒（`fork-unavailable`，无已完成轮次） |
| `/model` / `/model <序号>` | `session/modelCatalog` + `session/selectModel` | 目录两条模型，切换返回 `{selected}` |
| `/sessions` | `session/list` | 每行带 workspace（末两段路径），按 workspace 排序 |

方法签名是从 `app.asar` 里 `dsh-api-session-controller/lib/typert.host.js` 的 JSON Schema 读出来的，
不是猜的。

### 没有 Host 的时候

- `--boot <profile>`：起 `dsh --profile <名字>` 并轮询到应答；profile 名做了字符校验；child 不随本进程退出。
- 没有 `.credentials.yaml` 时给的是「先 `dsh --profile` 或 `--boot`」，不再吐 `node:fs` 栈。
- `dsh --profile desktop` 会被 Electron 独占（实测原话：`managed exclusively by the Electron application`），
  `tui` 这个 profile 本机不存在——`--boot` 只对 headless 或自建 profile 有用。

### 还没做

- `workspace/create` / `workspace/rename`：方法在，但 schema 不在 session-controller 那份里，要再挖一层。
- `session/updateQueue`：schema 已拿到（`{sessionId,itemId,action:{kind:'edit'|'remove'|'steer'}}`），没有队列 UI 可操作。
- 归档：Host 没有 archive/delete/remove（实测 404），只能在 DSH 侧加。
## 第三批（2026-11-28 深夜）：--boot 落地与两条更正

### --boot 实测

用一个独立 home `D:\DSH_workspace\.dsh-tui-test`（profile `tui-test`，web-app 模板）验：

```
dsh-trail: 正在启动 dsh --profile tui-test --port 28765 --no-open …
dsh-trail: Host 已在 http://127.0.0.1:28765 应答（pid 39788）。它不随本进程退出。
```

起 Host、轮询到应答、打印 pid、自己干净退出、子进程继续活着——这四件都验过。
修掉的两个 Windows 坑：`cmd /c` 会把最外层引号吃掉（要再套一层 + `windowsVerbatimArguments`），
以及子进程要 `unref`，否则 `--boot … list` 打完表就挂着不退出。

新增 `--boot-command`：PATH 上的 `dsh` 在本机是 `D:\deepseek-harness` 的开发封装（走 tsx），
不是安装版；直接用它会起不来。错误信息现在会点名是哪个可执行文件。

### 更正 1：归档是有的

之前写「Host 没有 archive/delete/remove（实测 404）」——那只查了 `session/*`。真正的家在
`@deepseek-ai/dsh-api-workspace-controller`：

| 方法 | 参数 |
|---|---|
| `workspace/archiveSession` | `{sessionId, stopActivity?}` |
| `workspace/unarchiveSession` | `{sessionId}` |
| `workspace/create` | `{path}` |
| `workspace/rename` | `{workspaceId, title}` |
| `workspace/delete` | `{workspaceId}` |
| `workspace/pinSession` / `unpinSession` | `{sessionId}` |
| `workspace/insertBefore` / `insertSessionBefore` | 排序用 |
| `workspace/follow` | 流，baseline 里是 `items[{workspaceId,path,title,sessionIds,createdAt}]` |

所以「归档」不用改 DSH，是客户端没接。

### 更正 2：`dsh web` 的 Host 不认自签 cookie

新起的 web-app Host 对自签 cookie 一律 `401 unauthorized`（无 cookie 也是同一句）。
原因看得到：web 那条 bundle 里根本没有 `client-connection`（215 个 entry 里没有），
自签 cookie 是它验的。试过在 tui-test 的 patch 里 `insert` 一个
`@deepseek-ai/dsh-client-connection`，**仍然是 401**，所以这条也堵死了。
那条 patch 已还原成 `[]`，并留了注释说明试过什么。

剩下的一条路是 web app 启动时打印的 `/?token=…`：API 客户端要在 `/connect` 换一次，
换回来的 cookie 才能用。协议还没读。桌面版那个 Host 是另一条路（Electron 自己的服务端），
所以 dsh-trail 今天能用，靠的是它。

### 全局模型（未落地，schema 已取到）

- 读：`settings/describe` → `namespaces[]`（40 个，含 `agent-default-model`）
- `agent-default-model` 现值：`{provider:'deepseek-official', model:'deepseek-flash'}`，`applies:'live'`
- 写：`settings/mutate { ns:'agent-default-model', ops:[{op:'set', path:['provider'], value}, {op:'set', path:['model'], value}] }`

没有落成命令：唯一能安全验证写入的 tui-test Host 上不去（见更正 2），
而在桌面 Host 上写等于改生产配置。等 token 那条通了再一起做。
## 第四批（2026-11-29 凌晨）：进得去 tui-test 了

### web Host 的入场券

`GET /?token=<启动令牌>` → **303 + `Set-Cookie: dsh-auth-…`**（无令牌是 401）。
所以 `--boot` 起 Host 之后：从子进程 stdout 抓那行启动 URL → 换 cookie → 用它连 `/api`。
令牌只在本进程内存里过一手，不打印、不落盘。

这一条打通后，tui-test Host 上的整条链都能验了：

| 调用 | 结果 |
|---|---|
| `workspace/create {path}` | 幂等：第二次返回 `created:false` 与同一个 id |
| `workspace/rename {workspaceId,title}` | 标题变了 |
| `session/create {workspaceId}` | 新会话，`agentPreset:'standard'` |
| `session/rename` / `workspace/pinSession` / `archiveSession` / `unarchiveSession` | 全部返回 `{archivedSessionIds}` 之类，符合 schema |
| `settings/mutate {ns:'agent-default-model', ops:[…]}` | 默认模型 `deepseek-flash` → `deepseek-v4-pro`，revision 0→1 |

注意：**归档不改 `session/list`**——归档后那条会话仍在列表里（实测），它是一份
`archivedSessionIds`，界面自己按它过滤。客户端要隐藏归档会话，得自己记这份集合。

### 新命令

`/new [目录]`（`session/create {cwd}`）、`/archive` / `/unarchive`（`workspace/archiveSession`）、
`/model global <序号>`（`settings/mutate`）。`/archive` 对正在跑的会话会被宿主拒绝
（`workspace/session-active`），客户端把它翻成「先 Ctrl+C 停下再归档」。

### 顺手修的

`--boot` 在端口上已经有 Host 应答时直接跳过，不再去起第二个（否则 EADDRINUSE 报得莫名其妙）。
## 第五批（2026-11-29 凌晨）：工作区与归档，接上了

### 工作区是流，不是列表

`workspace/follow` 推 `baseline` / `replace` / `upsert` / `remove`，baseline 里同时带
`items[{workspaceId,path,title,sessionIds}]`、`archivedSessionIds`、`pinnedSessionIds`。
会话视图起一个订阅（`ui/workspaces.mjs`），resume 选择器用一次性读（2.5s 上限，读不到就不过滤）。

- `/workspace`：面板列工作区、会话数、归档数
- `/workspace <n>`：切到该目录 updatedAt 最新的会话；一条都没有就在这个 workspace 里新建
- `/sessions` 与 resume 选择器：按 `archivedSessionIds` 过滤，并说明隐藏了几条

### 实测（tui-test 上，真 TUI）

```
工作区（/workspace <序号> 打开）
  1. 验收工作区  D:/DSH_workspace
     1 个会话
```

`/workspace 1` 之后状态栏从 `b2c8a74f · 19 条` 变成 `42a55149 · 4 条`——retarget 之后
状态栏跟着换了会话，上一批修的那条 bug 在这里复验通过（之前会一直挂着旧数字）。

`/archive` 之后 `/sessions` 只剩三条，被归档的那条不在里面。

### 还没做

- 队列编辑（`session/updateQueue` 的 schema 已有：`{sessionId,itemId,action:{kind:'edit'|'remove'|'steer'}}`），
  缺的是队列 UI。
- 工作区的新建/改名/删除命令：方法都在（`workspace/create|rename|delete`），没做是因为
  这三个在 GUI 里做更顺手，终端里用到的频率低。
## 第六批（2026-11-29 凌晨）：工作区的新建 / 改名 / 删除

三个都在 TUI 里，都在 tui-test 的活 Host 上按过：

| 命令 | 方法 | 实测 |
|---|---|---|
| `/workspace new <目录>` | `workspace/create {path}` | 面板当场多出第 2 行（`tmp`） |
| `/workspace rename <序号> <标题>` | `workspace/rename {workspaceId,title}` | 重开面板变成「临时工作区」 |
| `/workspace delete <序号>` | —（只出提示） | 提示「要删的是「临时工作区」（… · 0 个会话）。确认请再敲：/workspace delete 2 yes」 |
| `/workspace delete <序号> yes` | `workspace/delete {workspaceId}` | 面板那一行消失 |

删工作区不可撤销，所以拆成两步：第一次只报「删的是什么、几个会话」，第二次才动手。

顺手修的一处：面板开着的时候做增删改，原来不会重画（popupOverride 是上一次的文本快照），
现在三个动词做完都会重建面板，所以新行立刻出现、删掉的行立刻消失。
## 第七批（2026-11-29 凌晨）：队列，以及「删工作区」到底是什么

### 删工作区 = 只取消分组

`workspace/delete` 的原始描述是 **`Remove one Workspace registration while retaining files and Sessions.`**
实测也是这个行为：删掉一个有会话的工作区之后，`session/list` 里那条会话还在、`cwd` 不变，
只是 `workspace/follow` 不再列这个工作区。所以「删了会不会丢会话」的答案是**不会**。

命令措辞改了两处：确认前说「只是取消分组，会话和文件都留着」，删完说「已取消分组（N 个会话仍在）」。
「归档整个工作区」没有对应方法——只能等价成「逐个归档里面的会话」，比取消分组更重、更难回退，没做。

### 队列

`session/state.queue` 每项是 `{id, placement, rpcId, content}`；`session/updateQueue` 用 `itemId` 指它
（字段名不一致，实测过）。`placement` 是 `queued` / `steer`。

| 命令 | 效果 | 实测 |
|---|---|---|
| `/queue` | 面板：一行一条（排队/插话 + 首行） | 真 TUI 里看到 `1. 排队  排队乙…` |
| `/queue rm <n>` | `updateQueue {itemId, action:{kind:'remove'}}` | 队列 `[标记-A, 标记-B]` → 删 A → `[标记-B]` |
| `/queue steer <n>` | 转成插话 | 与 rm 同路，单测覆盖 |
| `/queue edit <n> <文字>` | `action:{kind:'edit', content:[…]}` | 单测 |

队列是「此刻」的状态，所以每次操作后重新读一次再重画面板——不缓存。

### 时序上的一个坑

在 TUI 里连发三条，很可能第三条到达时第一条已经跑完，于是各自成了回合、队列里什么都没留下。
要看到队列里有东西，得在 turn 还在跑的时候发（或者从外面用脚本灌）。这不是客户端的毛病，是队列本来就短命。
## 第八批（2026-11-29 凌晨）：@ 补全、工作区排序、steer

### `@` 补全不再要求整行以 @ 开头

原来的判断是 `ui.input.startsWith('@')`，所以「看一下 @src/ma」这种写法根本不弹列表。
现在取行尾那个 `@词`（`/(^|\s)@([^\s@]*)$/`），补全时保留它前面的文字。
邮箱 `akari@example` 不会被当成补全目标——`@` 必须在一个词的开头。

### 工作区排序

`/workspace up <n>` / `down <n>` → `workspace/insertBefore {workspaceId, beforeWorkspaceId}`。
上移 = 把自己插到上一个前面；下移 = 把下一个插到自己前面（同一个方法，两种参数顺序）。

实测（tui-test）：

```
before: ord-b < ord-a < 验收工作区
insertBefore(ord-a, ord-b) -> workspaceIds: ord-a < ord-b < 验收工作区
after : ord-a < ord-b < 验收工作区
```

返回值里直接带新的 `workspaceIds`，所以顺序变化是看得见的，不靠猜。

### `/queue steer` 的实测

steer 一个排队项之后返回 `{accepted:true}`，队列里那一项从第 1 位移到末尾（其余项前移）。
也就是说 steer 不是「立刻塞进当前轮然后消失」，而是换了个 placement 继续排在队里。
## 第九批（2026-11-29 凌晨）：面板可以走了

### 一个通用列表层

`ui/list-layer.mjs`：面板 = `openList(ui, {title, rows, hint})`，行是 `{label, onEnter, keystrokes}`。
`↑↓/j/k` 移动（循环）、`Enter` 跑当前行、`Esc` 收起、其它字母先问当前行再问面板。
层的 `handleKey` 一直是空接口（`layers.mjs` 里写着却没人用），现在有了第一个使用者。

### 三个面板都换了

| 面板 | Enter | 字母 |
|---|---|---|
| `/workspace` | 切到那个目录最近的会话（没有就新建） | — |
| `/queue` | — | `d` 删当前排队项 · `s` 转插话 |
| `/model` | 切当前会话的模型 | `g` 设全局默认 |

实测（真 TUI）：`/workspace` 面板里 `↓↓ Enter` → 状态栏从 `805827dc · 19 条` 换成
`2d1a66f5 · 36 条`；`/model` 面板里 `↓ Enter` → 状态栏从 `deepseek-flash` 变成 `deepseek-v4-pro`。

### 两个顺手修掉的

- **`ctx NaN%`**：`contextPressure` 有 `contextWindow` 但还没有 `projectedTokens` 时，百分比算成 NaN。
  现在两个数都在才显示。
- **换模型后状态栏不动**：`session/selectModel` 的变更不走 Session 事件，快照里的 projection 不会自己更新。
  现在把 Host 返回的 `selected` 折回本地 projection——值仍来自 Host，不是自己编的。
## 第十批（2026-11-29 凌晨）：剩下的面板，以及工作区流的重连

### 又换成面板的两个

- **`/sessions`**：原来是「补全列表」，Enter 的含义挂在输入框上；现在是面板，行 = `标题 · 目录 · 多久以前`，
  Enter 切过去。归档数写在标题上（`会话 12 个（隐藏 1 条归档）`）。
- **`/details`**：六类一行，**Enter 把该类切到下一档**并当场重画正文。实测：光标移到 `error` 按 Enter，
  行变成 `error full (line / full)`，状态栏 `error = full`。
- **`/help`**：键位表从 `keymap.label()` 取（改绑了也自动对），命令表从 `COMMANDS` 取，两段合一屏。

### `workspace/follow` 断流重连

以前这个流断了就断了——会话会自动重连，工作区不会，于是 Host 重启一次，`/workspace` 面板就空了。
现在和 pane 一样退避重连（250ms 起、翻倍到 10s），并且退避用的定时器 `unref`，
不会因为「等下一次重连」把进程挂住（这一条是先写测试挂了 60 秒才发现的）。

### 测试与数字

298 个单测 + 6 个集成，全绿。新增：工作区重连、面板行里的归档提示、/details 的档位循环、
/sessions 的面板断言。
## 第十一批（2026-11-27 晚间）：队列编辑回到输入框，README 讲清键盘

### 队列的 `e`

`/queue` 面板按 `e`，那条的文字**回到输入框**，提示符变 `✎`：回车发
`updateQueue {kind:'edit', content:[{type:'text',text}]}`，Esc 放弃并清空。
编辑途中那条可能已经开跑，这时保存会得到「这条已经不在队列里了（大概已经开始跑了）」——
`queue-item-not-found` 翻成人话，不当报错。

### 删掉一条死路径

`/sessions` 改成面板之后，`session-actions` 里还留着 `completionsKind === 'session'`
的切换分支。这个值**从来没有被赋过**：全仓只有 `'command'` 与 `'file'` 两种赋值。
分支永远不执行，删掉。

**遗留**：`completionsKind` 字段本身还散在 `bottom` / `session-completions` /
`commands-run` / `session-view` 与四个测试里，现在**没有读者**了。清掉它要动 9 个文件，
单独一次做。

### README

新增「键盘优先」一节：面板的统一键位（`↑↓`/`jk` 走、`Enter` 跑、`Esc` 退、
`d` `s` `e` `g` 只作用于当前行）、队列编辑的完整流程、`@` 补全的行内规则。

### 测试与数字

302 个单测，全绿（比上一批 298 多 4 条：队列编辑三条、死分支清理一条）。
## 第十二批（2026-11-27 19:12）：死字段清空，以及推送前那遍审计

### completionsKind 清零

上一批删了分支，这一批把字段本身删掉：`bottom` / `session-completions` / `commands-run` /
`session-view` 四处赋值，加五个测试 fixture。唯一一条只断言字段的测试，改成断言补全**返回什么**——
那才是它本来在测的事。

`grep completionsKind src test` 现在是零命中。

### 推送前把 20 个提交过了一遍

`origin/master` 是 `3d864df`（Mikage Yuki，雪那边的那条），到 HEAD 共 20 个提交。逐个看过，判定：

| 判据 | 结论 |
|---|---|
| 增量 | 20/20 都是净增量，插入 2988 行 / 删除 438 行 |
| 回退 | 无。删除只有三处，都有理由：`ui/layout.mjs` 零调用、`cli/shared.mjs` 合并、`ui/text-utils.mjs` 移到 `render/` |
| 重复 | 无。没有同一问题被修两次，也没有 revert |
| 半成品 | 无。`console.log` 全部在 `verify/` 与 `cli/` 的正常输出里 |
| 说明 | 除一条纯文档提交外，每个都有正文写清「为什么」和「怎么验的」——真 TUI、live Host、从 `app.asar` 读 schema |

### 身份

这个仓里出现过三个名字：**Mikage Akari**（早期 DSH agent 与 ChatGPT 窗口里的 Codex 共用同一个默认身份）、
**Mikage Yuki**（雪）。从 `5168ca9` 起，DSH 侧的提交用内联身份
`Akari (DSH) <akari+dsh@arknights-prts>`，仓库配置没动，提交后 `git log -1 --format='%an <%ae>'` 核过。

### 附带修的一处

`README.md` 末尾少一个换行（`43cdca7` 顺手删掉的），补回来了。
## 第十三批（2026-11-27 20:47）：消息单元，折叠

### buildUnits：给每条消息一个把手

`buildLines` 原来把事件直接摊平成字符串数组，于是「折叠这一条」「跳到那一轮」都没有对象可指。
现在 `buildUnits` 每条事件产出一个单元：

```js
{ id: 'e465', kind: 'user' | 'assistant' | 'tool' | 'result' | 'job' | 'approval' | 'error' | 'subagent' | 'other',
  event, lines: [...] }
```

`buildLines = buildUnits(...).flatMap(u => u.lines)`，所以**输出逐字节不变**——
`test/view-units.test.mjs` 用一份 16 行的 golden 钉住了这件事，重构前先抓的基准。

### /fold：折叠最后一条有内容的消息

`ui.folded` 是一组单元 id；折叠在渲染**之后**做（折叠提示的计数依赖原来的渲染），
把该单元的 lines 换成一行 `⤴ 已折叠 N 行（/unfold 展开）`。

第一版找「最后一个事件」，结果它常常是 `turn/end`——什么都不画，折叠了看不出变化。
改成用 `lastVisibleUnitId()`：跑一次 buildUnits，取最后一个有行的单元。真 TUI 里验过：
`/fold` → `⤴ 已折叠 1 行`，再按一次 → 原文回来。

### 还没做的

- 折叠还只能折「最后一条」，没有在正文里选中的光标（要方向键在正文里走，是另一层交互）。
- 单元索引现在够用来做「跳到某一轮」，但 `/trajectory` 还没接上。
## 第十四批（2026-11-27 20:57）：跳到某一轮

`/trajectory` 从「一屏文字」变成可选的面板，每行一轮（新→旧，最多 20 行），`Enter` 跳过去。

换算链是：`turnOutline[n].seq` → 单元层里第一个 `event.seq >= seq` 的单元 →
它前面所有逻辑行按当前宽度折成多少屏幕行 → `pane.scroll`（离底部多远）。
折行用的是 `screen.rowsOf()`，和屏幕自己画的是同一个 memo，所以不额外重算。

真 TUI 实测：`/trajectory` → 按 `↓` 五次 → `Enter`，状态栏 `已跳到第 34 轮`，
视口顶部换成了那一轮的 prompt。

跳不到时（那一轮不在已加载的历史里）说的是「这一轮不在已加载的历史里（往上翻会拉更早）」，
而不是装作跳了。
## 第十五批（2026-11-27 21:13）：正文光标

`Ctrl+P` / `Ctrl+N` 在「有内容的单元」之间走，选中的那条在正文里以 `▸` 标出，
视口跟着它走；`Esc` 取消选中。`/fold` 改成折叠选中的那条（没选中时仍是最后一条）。

- 键位进了 `DEFAULT_BINDINGS`（`unit:prev` / `unit:next`），所以 `/help` 自己会列出来，
  也可以被配置改绑——这是「表驱动」这条规矩第一次覆盖到正文导航。
- 分屏下只用焦点格的宽度算折行和滚动，实测两格：左格 `选中 e463`，右格（空会话）不动。
- 真 TUI 实测：连按三次 Ctrl+P 走到 e461，`/fold` → `⤴ 已折叠 22 行`，Esc 后状态栏回到完整身份。

折行/滚动仍然走 `screen.rowsOf()` 那个 memo，没有为光标另算一套。
## 第十六批（2026-11-27 21:3x）：复制，以及第一次 Linux 验证

### /copy

两条路，因为 OSC52 能不能落地取决于终端：

- `/copy`：把选中（或最后一条有文字的）消息正文用 OSC52 写进剪贴板。
  实测：**序列确实写出去了**（状态栏「已复制 1649 字节」），但这台的终端不认——
  跑完之后 `Get-Clipboard` 还是原来的标记值。说明写对了，交付不定。
- `dsh-trail copy <会话> [seq]`：纯文本打到 stdout，`| clip` / `| pbcopy` / `| xclip`。
  终端不认 OSC52 时用这条。

复制的是**文字**不是画面：`eventText()` 从事件里取 text 块，reasoning 和渲染出来的符号都不带。

### 第一次在 Linux 上跑（cloud-server）

| 项 | 结果 |
|---|---|
| 单元测试 | **328/328 全绿**（node v26.13.1） |
| `where` / `list` | 通，108 个会话 |
| `copy <id>` | 通，吐出那条会话最后一条消息的正文 |
| 真 TUI（`ssh -tt` + 4 秒超时） | 画出来了：`● 已连接 · a2794740 · 1474 条 · deepseek-flash · kokonoe  ctx 25%` |

### Linux 抓到一个 Windows 上抓不到的 bug

`dsh-trail --help` 在 C 机上**报「读不到 dsh 的凭据」并退出 1**——因为 help 检查排在
凭据那一步之后。Windows 上凭据一直在，所以这条测试在本机一直是绿的。

修法：把 help 提到「隧道 / --boot / 凭据」之前，并把隧道初始化挪到 `BASE` 算出来之后
（help 要打印当前 Host，早于 BASE 会 TDZ）。修完两台机器都验过。

> 这条是这一批最值钱的收获：**同一份测试在两个平台上不是同一份测试**。
## 第十七批（2026-11-27 21:4x）：Linux 上的行为验证

### 怎么在一个 SSH 里驱动真 TUI

本地没有 tty，但远端可以用 `script(1)` 造一个 pty，再把按键从管道灌进去：

```bash
( sleep 3; printf '\x10'; sleep 1; printf '/quit'; sleep 0.5; printf '\r'; sleep 1 ) | \
  script -q -c 'stty rows 40 cols 100; timeout 12 node src/main.mjs open <id>' /dev/null
```

要点：先 `sleep` 再发第一个键（早发的字节会被 canonical 模式的 pty 吞掉），
`stty` 在子进程里定尺寸，输出重定向到文件再本地去 ANSI。

### 验了什么（C 机，Host `~/.dsh-kokonoe`:3080）

| 项 | 证据 |
|---|---|
| `Ctrl+P` 选单元 | 状态栏出现 `选中 e1476（/fold 收起来 · Esc 取消）`，8 帧里都在 |
| `/fold` | `⤴ 已折叠 23 行（/unfold 展开）` |
| `/quit` 退出并还原终端 | 输出里有 `\x1b[?1049l`，`script` 退出码 0 |
| 断点：100 列 | 无侧栏（`上下文` 0 次） |
| 断点：145 列 | 侧栏出现（`上下文` 12 帧） |

这轮没抓到新的 Linux 独有问题——上一批的 `--help` 那条是唯一的，已经修了。

### 顺带记一条工具心得

`tail -c N | ...` 会把「前面的帧」截掉，我第一次因此误判「Ctrl+P 没反应」——
其实那几帧在文件前部。**读 TUI 证据要存文件再 grep，不要读管道尾巴。**
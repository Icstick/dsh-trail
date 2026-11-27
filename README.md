# dsh-trail

连到一个**正在运行**的 DSH Host 的终端客户端。

不是第二个 Host——是同一个。桌面版、Web 和它看到的是同一批会话、同一份 journal。
任何终端都能用，`ssh` 进去也行。

---

## 先读这段：安全边界

这东西拿到的凭据等价于你在 Host 上的身份。**任何能认证到 `/api` 的人，都能做 Host 策略允许的任何事**——跑命令、读写文件、改配置。

- cookie 与密钥永远不进日志、命令行参数和错误信息
- `--cookie-file` 只给路径，不给内容
- 别把它装到别人能登进来的机器上还留着长期 cookie

---

## 长什么样

进去是一个空输入框，直接打字就是新会话：

```
        dsh-trail
        ────────────────────────
        attach to a running DSH host
        ╭──────────────────────────────────────────────────╮
        │                                                  │
        ╰──────────────────────────────────────────────────╯
        Enter 新建会话 · /sessions 选择已有会话 · Ctrl+D 退出
```

进会话之后：

```
▎ ❯ 帮我看下这个报错
  这个错误是 sandbox 初始化失败，不是你的代码问题。
  ⚙ run_code · read src/main.mjs
  ↳ 9 行结果已折叠（/details toolResult summary 展开）  5.8s
  ✦ 先确认 import 路径...
──────────────────────────────────────────────────────────────
❯
● 已连接 · c947cc25 · 1733 条 · deepseek-flash · yuki      ctx 41% · 队列 1
```

左边是身份，右边是运行态，中间一条线把正文和输入隔开。

宽终端（≥120 列）多一个侧栏：

```
▎ ❯ ...                                    │上下文
  ...                                       │  ▓░░░░░░░░░░░░░░░░░░░ 3%
  ...                                       │  tokens 34057 / 1048576
                                            │模型
                                            │  name deepseek-flash
                                            │  effort max
                                            │会话
                                            │  events 149
```

## 为什么

DSH 的 Web GUI 要浏览器。想在任何终端里接着干活，就得有个客户端。

数据来自 Host 的 `session/follow` 流——和 Web 完全同一条。所以内容和 Web 端逐条一致：
两条独立连接同时订阅同一会话，1595 条事件的 seq 序列、payload hash、opening cursor 全同。

## 装

需要 Node ≥ 22.19。

```
git clone <this repo>
cd dsh-trail
npm install
npm link            # 之后可以直接敲 dsh-trail
```

用之前先确认它能找到 Host：

```
dsh-trail where     # 显示 Host 地址、配置文件、隧道、凭据来源
```

没有 Host 在跑的时候，可以让它顺手起一个（只对非 desktop 的 profile 有效）：

```
dsh-trail --boot headless list
```

它跑 `dsh --profile <名字>`，等不到应答就放弃并说明原因；起起来的 Host **不随本进程退出**。
web 类 profile 会打印一个带令牌的启动 URL，客户端拿它换一次会话 cookie 再连——
这是它唯一能进去的路（web 的 Host 不认自签 cookie）。

认证用 `<DSH_HOME>/.credentials.yaml` 里 `client-connection/browser-session` 的密钥
**离线自签** cookie。不读浏览器、不连网、不写任何东西出来。

## 用

```
dsh-trail                新建会话：直接输入第一句话开始
dsh-trail resume         选一个已有会话接上
dsh-trail open <id>      直接打开指定会话
dsh-trail list           列出会话（纯文本）
dsh-trail tail <id> [n]  跟流输出，适合管道
dsh-trail copy <id> [seq] 打印一条消息的纯文本（接 clip / pbcopy / xclip）
dsh-trail serve --session <id>...  常驻跟会话，把帧写进本地缓存（关终端不丢流）
dsh-trail cache [id]     缓存里有什么：每份多大、多少帧、最后写于何时
dsh-trail where          Host、配置、隧道、凭据来源
dsh-trail init [--force] 写一份配置样例
```

每一件都对着真 Host 验过，清单和证据在 [docs/state.md](docs/state.md)；daemon 那一层的设计、边界和
实测记录在 [docs/daemon-plan.md](docs/daemon-plan.md)。文档怎么分、哪份什么时候算数，见
[docs/README.md](docs/README.md)。

两格并排：`dsh-trail open <会话A> <会话B>`。

### 关掉终端之后

`dsh-trail serve --session <id>` 是一个只写缓存的常驻进程：它跟会话、把每一帧写进
`~/.dsh-trail/cache/<id>.ndjson`，断流自己退避重连。`dsh-trail open <id>` 打开时先回放这份缓存，
再从缓存里的游标接着跟流——离开期间发生的事因此还在。

```
dsh-trail serve --session <id> [--session <id> ...] [--cache-dir <path>] [--max-messages <n>]
```

缓存不是第二个事实源：存的就是 Host 发来的三种帧，读端靠 seq 去重，跟重连用的是同一套机制。
写者被硬杀时最后一行可能是半截 JSON：读端把它计入 `bad` 而不抛错，重启后的第一帧也不会被粘在那半行后面。

不带 `--detach` 时它跑在前台（Ctrl+C 停）；`--detach` 让它脱离终端，关掉窗口也还在，pid 记在
缓存目录的 `serve.pid` 里：

```
dsh-trail serve --session <id> --detach   放到后台
dsh-trail serve --status                  还活着吗、跟着谁
dsh-trail serve --stop                    让它停
```

同一份缓存只允许一个写者：第二个 `serve` 会拒绝启动。`--stop` 动手前会问 OS 这个 pid 还是不是
node 进程——pid 被复用时它不会乱杀，只清掉自己的记录。

想知道它到底有没有在记：

```
dsh-trail cache             每份缓存多大、多少帧、最后写于何时、末帧是什么
dsh-trail cache <关键词>    只看匹配的会话
```

### 键位

`Ctrl+B` 是前缀（和 tmux 一样）：

| 键 | 作用 |
|---|---|
| `Ctrl+B` `w` | 切焦点（多格时） |
| `Ctrl+B` `o` / `z` | 分屏开关 / 当前格全屏 |
| `Ctrl+B` `%` `|` / `"` `-` | 左右分 / 上下分 |
| `Ctrl+B` `x` | 关掉当前格 |

其余：

| 键 | 作用 |
|---|---|
| `Enter` | 发送（空闲 = 新回合；运行中 = 排队下一轮） |
| `Shift+Enter` | 换行 |
| `Ctrl+C` | 取消当前轮 |
| `Ctrl+O` | 循环工具卡档位 |
| `Ctrl+U` / `Ctrl+D` | 清空输入 / 退出 |
| `Ctrl+Z` | 撤销（连续输入算一步） |
| `PgUp/PgDn` `↑↓` `Home/End` `滚轮` | 滚动（每格独立） |
| `Ctrl+P` / `Ctrl+N` | 在消息之间走（正文里标 `▸`），视口跟着；`Esc` 取消选中 |
| `Tab` `↑↓` `Esc` | 补全：补全 / 选 / 收起。`@` 在句子中间也认，补的是最后那个 `@词` |

### 键盘优先

不用鼠标，也不用记两套：**凡是能列出来的，都能用键盘走完**。

| 场景 | 键 | 说明 |
|---|---|---|
| 面板里移动 | `↑↓` / `j` `k` | 循环，到底回到顶 |
| 面板里执行 | `Enter` | 跑当前行（切会话 / 切模型 / 切档位 / 切工作区） |
| 面板里关掉 | `Esc` | 收起，回到输入框 |
| 面板里的字母 | `d` `s` `e` `g` | 只作用于当前行：删 / 转插话 / 改写 / 设全局 |

`/sessions` `/workspace` `/queue` `/model` `/details` `/help` 都是这种面板——
不是补全列表，是**有光标的层**，`Esc` 一定退得出来。

#### 队列编辑：借输入框改一句话

`/queue` 面板里按 `e`，那条的文字会**回到输入框**，提示符变成 `✎`：

```
✎ 把这句话改成我想要的样子
```

- `Enter` → 发 `updateQueue {kind:'edit'}`，队列里那条被替换
- `Esc` → 放弃，队列原样

编辑途中那条可能已经开始跑了。这时保存会说
「这条已经不在队列里了（大概已经开始跑了）」，不是报错。

#### `@` 补全

`@` 出现在**行内任何位置**都认，补的是最后那个 `@词`：

```
帮我看下 @src/ui/     ← Tab 补这个目录
```

- `Tab` 补当前候选，`↑↓` 换候选，`Esc` 收起
- 补完保留前面的文字，不会把整行替换掉
- 邮箱（`akari@example`）不会误触发：`@` 必须在一个词的开头

### 命令

输入 `/` 会弹命令板，带说明，方向键选，Enter 执行。`/sessions`、`/workspace`、`/queue`、
`/model`、`/details`、`/help` 弹的是**可操作面板**：`↑↓` 选、`Enter` 执行当前行、
`d`/`s`/`g` 这类字母作用于当前行、`Esc` 收起。

| 命令 | 作用 |
|---|---|
| `/details [类别] [档位]` | 六类内容各自三档 |
| `/steer` | 插话模式：回车插入当前轮，Esc 退出 |
| `/sessions [关键词]` | 选会话，Enter 切到当前格；每行带它所属的 workspace |
| `/model` | 列出可选模型；`/model <序号>` 切当前会话，`/model global <序号>` 改全局默认 |
| `/rename <标题>` | 改当前会话标题 |
| `/fork [atSeq]` | 从当前会话分叉，新会话开在同一格 |
| `/fold` | 折叠**选中的**那条（没选中就折最后一条）；`/unfold` 全部展开 |
| `/copy` | 把选中的（或最后一条有文字的）消息复制走：OSC52 给终端，终端不认就用下面的 CLI |
| `/new [目录]` | 在指定目录新建会话并开在当前格 |
| `/archive` | 归档当前会话；`/unarchive` 撤销。归档的会话在 `/sessions` 和 resume 里不出现 |
| `/workspace` | 列出工作区（会话数、归档数）；`<序号>` 切过去，`new <目录>` 建，`rename <序号> <标题>` 改名，`up`/`down <序号>` 排序，`delete <序号> yes` 删（只取消分组，会话和文件都留着） |
| `/queue` | 看排队；面板里 `e` 改写当前项、`d` 删、`s` 转插话；也可以直接 `/queue rm|steer|edit <序号> [文字]` |
| `/trajectory` | 轮次轨迹与耗时；`Enter` 跳到那一轮的开头 |
| `/help` `/quit` | 快捷键 / 退出 |

审批和提问会直接弹在输入行上方：提问用数字选、Enter 提交；审批按 `y` 允许一次、
`n` 拒绝、`Esc` 交给别的客户端。

连接断掉不用管：每个格会自己退避重连，并从断开处那个 `seq` 续传——Host 重启一次，
视图接着用，不丢也不重。

### 配置

`~/.dsh-trail/config.toml`（`dsh-trail init` 生成样例）：

```toml
base = "http://127.0.0.1:2830"

[[hosts]]
name = "local"
base = "http://127.0.0.1:2830"

# 远程：程序自己起 ssh 隧道，退出时收掉
[[hosts]]
name = "cloud"
base = "http://127.0.0.1:13080"
authority = "127.0.0.1:3080"          # 对端看到的身份，cookie 绑这个
cookie_file = "cookies/cloud.cookie"
ssh = "cloud-server"
ssh_remote_port = 3080
ssh_local_port = 13080

# 界面
# theme = "dark"                        # default / dark / light / mono
# theme = { user = "36", tool = "33" }  # 值是不带 ESC[ 前缀的 SGR 参数

# 分屏前缀键：tmux（Ctrl+B）或 alt
# splitKeys = "tmux"

# 键位覆盖：动作 = 按键规格（写 null 解绑）
# 前缀、退出、取消、翻页都走这张表，改了就是改了
# [keybindings]
# "app:prefix" = "ctrl+t"

# 详细程度：按类别分档
# [details]
# reasoning = "summary"    # hidden / summary / full
# toolCall = "line"        # hidden / line / full
# toolResult = "collapsed" # collapsed / summary / full
# error = "line"           # line / full
```

`--host <名字>` 选条目，`--probe` 自动探 2830 / 19387 / 38080、以及本机由 node / dsh 持有的监听端口
（桌面版用随机端口，只能这样找；安全边界见 [docs/state.md](docs/state.md)），
`DSH_TRAIL_CONFIG` 换配置文件（旧名 `DSH_TUI_CONFIG` 也认）。

远程 cookie 由对端的 `dsh-attach.mjs cookie` 签，落到本地文件即可——**别贴进命令行**。

## 架构

```
src/connect/   自签 cookie · node:http RPC（超时/https）· WS 流 · ssh 隧道 · --boot 起 Host
src/session/   store（只从 snapshot/event/assistant-stream 建状态）· pending（提问/审批）
src/render/    text（纯文本渲染）· text-utils（firstLine / clip / toolSummary）
src/cli/       home（居中输入框）· picker · list / tail / copy
src/ui/        screen · view / buildUnits（消息单元）· render-events · list-layer（可操作面板）
               session-*（装配 · 键位 · 屏 · 动作）· sidepanel · theme · workspaces · clipboard
               cmd-workspace / cmd-queue（按命令族拆出来的两块）
src/verify/    j1（两条连接对拍）· stream2（流式拼接 == 落盘）
```

约 4400 行 / 46 个文件，最大的是 `ui/commands-run.mjs`（340 行，已经按命令族拆过一轮：
workspace 与 queue 各自成模块）。

`src/` 不依赖任何 DSH 内部包，只用 `ws` 和 `smol-toml`——协议是自己实现的：

- **RPC**：`POST /api/<method>`，体是 `{type:'client-request', rpcId, method, payload:{args}}`
- **流**：`WS /api/remote.mux`，`open` 带 `endpoint` 和 `payload`，帧是 `item` / `error` / `end`
- **认证**：HMAC-SHA256 自签 cookie，不经过浏览器

## 测试

```
npm test          394 个单元测试，不需要 Host
npm run test:live 8 个集成测试，需要 DSH_TRAIL_BASE
```

单元测试覆盖宽度计算、Markdown、键位表、补全、层栈、事件归约、撤销、渲染分类、主题、
响应式断点、侧栏、行首符号的文本呈现选择子，外加边界用例（空会话、5000 字符单行、一列终端、
畸形帧）。
另有几类起真进程或真流的测试：`cli` 起二进制验非 TTY / 坏配置 / 未知 host / 无凭据时的
`--help`，`session-keys` 用假 stdin 验键位真的走键位表，`pane` 与 `workspaces` 验断流重连与
续传，`rpc` 验 Host 不回包时超时，`view-units` 用一份 golden 钉住「单元层改完输出不变」，
`serve` / `relay` / `replay` / `cache` 用假 follow 验常驻缓存（续传点、退避上限、放弃阈值、
写者被杀后首帧不丢、回放不破坏 seq 去重）。

Windows 和 Linux 都跑过，同样全绿。

集成测试需要真 Host：

```
DSH_TRAIL_BASE=http://127.0.0.1:7624 npm run test:live
```

## 限制

**Host 侧的限制，客户端改不了**：

- **不能删会话**：Host 没暴露 `session/delete|archive|remove`
- **会话搜索**：本部署 `session/search` 被禁用，`/sessions` 改用 `session/list` 客户端过滤

**这个客户端还没做的**：

- macOS 只在代码里推断过（`PLATFORM === 'darwin'` 那条分支没实测）

## 开发

```
npm test              改完跑一次
npm run test:live     有 Host 的时候跑集成
```

文档：

- `docs/state.md` —— 当前状态、缺口、测试清单
- `docs/design-study.md` —— codex / opencode / claude-code / hermes 四个 TUI 的调查
- `docs/refactor-plan.md` —— 重构记录
- `docs/plan-20261126-attach-client.md` —— 初始设计（历史）

## 许可

MIT。
# dsh-trail

> 连到一个**正在运行**的 DSH Host 的独立终端客户端——与桌面版、Web 共享同一批会话与同一份 journal，任何终端或 SSH 会话中都能直接干活。

[![Version](https://img.shields.io/badge/version-0.2.0-blue.svg)](package.json)
[![Node](https://img.shields.io/badge/node-%3E%3D22.19.0-339933.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-win32%20%7C%20linux%20%7C%20darwin-lightgrey.svg)](.github/workflows/release.yml)

---

## 目录

- [特性亮点](#特性亮点)
- [界面预览](#界面预览)
- [安装与构建](#安装与构建)
- [快速开始](#快速开始)
- [命令行参考](#命令行参考)
- [TUI 快捷键与斜杠命令](#tui-快捷键与斜杠命令)
- [常驻离线缓存与系统服务](#常驻离线缓存与系统服务)
- [配置说明](#配置说明)
- [安全模型与边界](#安全模型与边界)
- [架构、开发与测试](#架构开发与测试)
- [已知边界与限制](#已知边界与限制)
- [相关文档](#相关文档)
- [许可证](#许可证)

---

## 特性亮点

- **直连同一个 Host**：直接对接 `POST /api/<method>` RPC 与 `WS /api/remote.mux` 多路复用流，内容、事件 `seq` 与游标与 Web 端逐条一致，不依赖任何 DSH 内部包。
- **默认 `3080` WebUI 端口与启动自动探测挂钩**：无参启动默认优先连接 `127.0.0.1:3080`，若默认端口未应答则自动扫描 `3080 / 2830 / 19387 / 38080` 及本机 `node`/`dsh`/`DeepSeek Harness` 监听端口并重签对应凭据；进入主界面前执行真凭据预检，诚实区分「`● 已挂钩`」「`◐ 待鉴权 (401/缺凭据)`」「`○ 未挂钩 Host`」，杜绝假连接状态。
- **方案 A 多级菜单工作台与全屏多窗格 TUI**：默认打开带连接状态胶囊的居中输入/导航多级菜单（`↑↓`/数字直达/`Enter`/`Esc` 返回上级），一站直达继续最近会话、新建会话、双格分屏、Host 切换/重扫/`--boot`、`serve` 守护控台、6 套主题实时切换与内嵌 `doctor` 自检；会话内支持左右/上下分屏（`Ctrl+B` 前缀）、每格独立滚动与折叠、宽屏信息侧栏（`≥120` 列）、可操作悬浮面板与流式审批/提问卡片。
- **Unicode / CJK 精细排版与高审美主题**：内置基于 `Intl.Segmenter` 的字素簇宽度引擎与 CJK 标点避头尾软折行；支持 4 级色彩能力自适应检测（`truecolor` / `256` / `16` / `none`）与 6 套预设主题（`midnight`、`nord-mist`、`catppuccin-mocha`、`paper-light`、`violet-frost`、`mono`）；支持代码块无右/底框纯净复制与独立可选语法着色。
- **断流无忧的常驻缓存守护**：`dsh-trail serve` 常驻记录帧缓存至 `~/.dsh-trail/cache/<id>.ndjson`，重开终端即先回放再从断点 `seq` 续传；通过 OS 排他锁（`serve.lock`）、本地控制端点（Windows Named Pipe / POSIX UDS）与 `nonce` 握手实现毫秒级状态查询与安全停机。
- **独立可分发产品形态**：构建产物包含运行期零第三方依赖的 ESM 单文件 Bundle（`dist/dsh-trail.mjs`），也可直接打包为无需本机 Node.js 的原生 SEA 单二进制可执行文件（`dist/dsh-trail.exe` / `dsh-trail`），并内置只读 5 域自检命令 `dsh-trail doctor`。
- **默认安全边界**：严格默认阻断非回环明文 `http:` / `ws:` Cookie 传输（`allow_insecure = false`）、流式净化 ECMA-48/C0/C1 终端控制序列、POSIX 下以 `0o700` / `0o600` 权限落盘敏感数据，绝不在日志、报错或参数中泄露密钥与 Cookie。

---

## 界面预览

启动默认自动探测并预检本机 Host 连通状态，进入方案 A 多级菜单工作台：

```text
  ╭─ dsh-trail v0.2.0 ──────────────────────────────────────────── 主菜单 ─╮
  │ ● 已挂钩  http://127.0.0.1:3080  [自动发现]                            │
  │   活动会话 12 个（2 个运行中） · 最近：修复打包脚本                     │
  ├────────────────────────────────────────────────────────────────────────┤
  │ ▸ 1. 继续最近会话                                         修复打包脚本 │
  │   2. 新建对话…                                                快捷键 n │
  │   3. 会话工作台                                            12 个会话 ▸ │
  │   4. 连接与 Host 挂钩                                         已连接 ▸ │
  │   5. 常驻缓存守护 (serve)                                     未运行 ▸ │
  │   6. 界面与偏好设置                                         midnight ▸ │
  │   7. 环境与连接自检 (doctor)                                  快捷键 d │
  │   8. 退出程序                                                 快捷键 q │
  ├────────────────────────────────────────────────────────────────────────┤
  │ 打开最近会话 · 刚刚 · /home/ubuntu/workspace                           │
  ╰─ ↑↓ 选择 · Enter 确认 · r 扫描 · n 新建 · d 自检 · Esc 返回 ───────────╯
```

会话界面（底部三区状态栏展示连接态、会话短 ID、模型/预设与上下文/排队/运行态）：

```text
▎ ❯ 帮我看下这个报错
  这个错误是 sandbox 初始化失败，不是你的代码问题。
  ⚙︎ run_code · read src/main.mjs
  ↳ 9 行结果已折叠（/details toolResult summary 展开）  5.8s
  ✦︎ 先确认 import 路径...
──────────────────────────────────────────────────────────────
❯
● · c947cc25 · deepseek-flash · default       ctx 41% · 队列 1
```

宽终端（`≥120` 列）自动展开右侧栏，展示上下文进度条、Token 用量、模型配置与可选的 `[work-state]` 进展摘要：

```text
▎ ❯ ...                                    │ 上下文
  ...                                      │   ▓▓░░░░░░░░░░░░░░░░░░ 8%
  ...                                      │   tokens 34057 / 1048576
                                           │ 模型
                                           │   name   deepseek-flash
                                           │   effort max
                                           │ 会话
                                           │   events 149
```

---

## 安装与构建

### 方式一：预构建原生可执行文件（无需安装 Node.js）

仓库通过 `.github/workflows/release.yml` 为以下 6 个目标平台构建基于 Node.js 22+ SEA 的独立单二进制可执行文件，并附带 `SHA256SUMS.txt` 校验文件：

- `win32-x64` / `win32-arm64`（`.zip`）
- `linux-x64` / `linux-arm64`（`.tar.gz`）
- `darwin-arm64` / `darwin-x64`（`.tar.gz`）

下载对应平台归档包解压至 `PATH` 目录即可直接执行 `dsh-trail`（已验证脱离源码仓库与系统 Node 环境运行）。

### 方式二：单文件零依赖 Bundle（需 Node.js ≥ 22.19.0）

构建产物 `dist/dsh-trail.mjs` 已将 `smol-toml` 与纯 JS 版 `ws` 全部内联，运行期**零外部依赖**：

```bash
git clone https://github.com/Icstick/dsh-trail.git
cd dsh-trail
npm install
npm run build       # 产出 dist/dsh-trail.mjs (ESM) 与 dist/dsh-trail.cjs (CJS)
npm link            # 全局链接 dsh-trail 命令
```

### 方式三：本地构建原生 SEA 可执行文件

在已安装 Node.js `>=22.19.0` 的机器上直接打包本机独立二进制：

```bash
npm run build
npm run build:sea   # 读取 sea-config.json 注入资源，产出 dist/dsh-trail(.exe)
```

---

## 快速开始

1. **生成样例配置与环境自检**：

```bash
dsh-trail init      # 写入 ~/.dsh-trail/config.toml（已存在时需 --force）
dsh-trail doctor    # 5 域只读自检（runtime / config / auth / tools / host）
dsh-trail where     # 查看版本、运行模式、Host 地址、配置与凭据来源
```

2. **开始使用**：

```bash
dsh-trail                 # 打开多级菜单工作台（自动探测并验证本机 Host）
dsh-trail resume          # 从已有会话列表中选择恢复
dsh-trail open <id>       # 直接打开指定会话（双参数 <idA> <idB> 自动分屏）
dsh-trail --probe         # 强制自动发现本机端口上的 Host（含桌面版随机端口）
dsh-trail --boot headless # 本机无 Host 时先拉起 dsh --profile headless 再接入
```

> **认证说明**：本机访问默认读取 `<DSH_HOME>/.credentials.yaml` 中的 `client-connection/browser-session` 密钥进行离线 HMAC-SHA256 自签（不读浏览器、不外传密钥）；web 类 profile 通过 `--boot` 捕获一次性启动令牌后以 `redirect: 'manual'` 换取会话 Cookie；远程主机通过 `--cookie-file` 或 `[[hosts]].cookie_file` 指定对端签发的 Cookie 文件。

---

## 命令行参考

### 子命令

| 命令 | 说明 |
|---|---|
| `dsh-trail` | 无参进入全屏多级菜单工作台（自动探测挂钩并诚实汇报连通态；非 TTY 时自动回落为 `list`） |
| `dsh-trail resume` | 交互式会话选择器（过滤已归档会话，按更新时间倒序） |
| `dsh-trail open <id> [id2]` | 打开指定会话（传两个 ID 时默认双格并排分屏） |
| `dsh-trail list` | 纯文本列出会话（前 40 条，适合管道） |
| `dsh-trail tail <id> [n]` | 纯文本实时跟流输出（含流式 `text-delta`，支持控制序列净化） |
| `dsh-trail copy <id> [seq]` | 输出单条消息纯文本至 `stdout`（可接 `clip` / `pbcopy` / `xclip`） |
| `dsh-trail serve` | 常驻跟流写入本地帧缓存（需 `--session <id>...` 或 `--recent <n>`） |
| `dsh-trail cache [关键词]` | 查看本地帧缓存体积、帧数、损坏行数、末帧类型与更新时间 |
| `dsh-trail doctor` | 5 域只读全链路诊断（支持 `--host` / `--all-hosts` / `--json` / `--verbose`） |
| `dsh-trail where` | 以 JSON 打印当前解析后的运行态、Host、隧道、配置与凭据路径 |
| `dsh-trail init [--force]` | 按 `deploy/config.example.toml` 写入默认配置文件（默认端口 `3080`） |

### 全局与守护参数

| 参数 | 说明 |
|---|---|
| `--host <name>` | 指定 `[[hosts]]` 中的目标条目 |
| `--probe` | 按顺序探测 `3080` / `2830` / `19387` / `38080` 及本机 `node`/`dsh` 持有的 loopback 监听端口（无参启动亦会在默认本地端口未应答时自动触发；设 `DSH_TRAIL_AUTO_PROBE=0` 可禁用） |
| `--boot <profile>` | 若目标地址无应答，自动执行 `dsh --profile <profile>` 拉起 Host（Host 不随客户端退出） |
| `--boot-port <port>` | 配合 `--boot` 固定端口并附加 `--no-open` |
| `--boot-command <path>` | 显式指定 `dsh` 可执行文件路径（也可设 `DSH_TRAIL_DSH`） |
| `--boot-timeout <sec>` | `--boot` 等待 Host 应答的超时秒数（默认 `30`） |
| `--cookie-file <path>` | 指定会话 Cookie 文件路径（也可设 `DSH_TRAIL_COOKIE_FILE`） |
| `--cache-dir <path>` | 覆盖 `serve` 与 `open` 使用的缓存目录（默认 `~/.dsh-trail/cache`） |
| `--max-messages <n>` | `serve` 跟流 `snapshot` 窗口大小（默认 `50`） |
| `--recent <n>` | `serve` 自动跟随最近更新的 `n` 个非子代理会话 |
| `--session <id>` | `serve` 显式指定跟随的会话 ID（可重复传入多个） |
| `--detach` / `--status` / `--stop` | 将 `serve` 放入后台运行 / 毫秒级查询状态与末尾日志 / 优雅停机 |
| `--version` (`-v`) / `--help` (`-h`) | 输出版本号（含运行态与构建提交）或帮助信息 |

> **`dsh-trail doctor` 退出码约定**：`0` 全部健康；`1` 存在至少一项 `fail` 致命故障；`2` 无致命故障但存在 `warn` 告警（如文件权限过宽、终端过窄或可选命令缺失）。

---

## TUI 快捷键与斜杠命令

### 分屏快捷键（默认前缀 `Ctrl+B`，可在配置切换 `alt` 或自定义）

| 按键 | 作用 |
|---|---|
| `Ctrl+B` `w` | 在多个分屏窗格间切换焦点 |
| `Ctrl+B` `o` / `z` | 开关分屏模式 / 切换当前格全屏独占 |
| `Ctrl+B` `%` / `\|` | 切换到左右分屏 |
| `Ctrl+B` `"` / `-` | 切换到上下分屏 |
| `Ctrl+B` `x` | 关闭当前焦点窗格 |

### 输入、滚动与通用操作

| 按键 | 作用 |
|---|---|
| `Enter` | 发送消息（空闲 = 新回合；运行中 = 排入下一轮队列） |
| `Shift+Enter` | 输入框换行（支持多行编辑） |
| `Ctrl+C` | 三级取消：有草稿先清输入 → 否则取消当前轮 → 连按退出 |
| `Ctrl+O` | 循环切换工具调用结果档位 |
| `Ctrl+U` / `Ctrl+D` | 清空输入 / 退出程序 |
| `Ctrl+Z` | 撤销（连续打字合并为单步，整段粘贴单步撤回；按 Grapheme 簇编辑） |
| `PgUp/PgDn` `↑↓` `Home/End` `滚轮` | 滚动当前焦点窗格（触顶且 `hasMore` 时自动拉取更早历史） |
| `Ctrl+P` / `Ctrl+N` | 在消息单元间跳转定位（正文左侧标 `▸`），`Esc` 取消定位 |
| `Tab` / `↑↓` / `Esc` | 触发或切换 `/` 命令与 `@` 行内文件/目录引用补全（邮箱不误触发；选目录可展开下级或插入 `./` 目录引用） |

### 可操作悬浮面板热键

`/sessions`、`/workspace`、`/queue`、`/model`、`/details`、`/help` 均打开带滚动视口的交互面板：
- `↑` / `↓` / `j` / `k`：上下移动光标
- `Enter`：执行当前高亮行（切换会话、切换模型、开关档位或切工作区）
- `d` / `s` / `e` / `g`：面板上下文快捷操作（删队列、转插话、借输入框 `✎` 改写、设全局默认）
- `Esc`：收起面板，焦点回到输入框

### 斜杠命令列表

| 命令 | 作用 |
|---|---|
| `/details [类别] [档位]` | 分 9 类独立调节渲染详细度（如 `/details system hidden\|collapsed\|full` 收起或展开 `[work-state]` / `[acp:observation]` 等后台注入） |
| `/steer` | 切换插话模式（排到队列并在本轮结束后注入），`Esc` 退出 |
| `/sessions [关键词]` | 过滤并选择会话切换到当前窗格 |
| `/model` | 列出模型；`/model <序号>` 切当前会话，`/model global <序号>` 改全局默认 |
| `/rename <标题>` | 修改当前会话标题 |
| `/fork [atSeq]` | 从当前会话分叉并开在当前窗格 |
| `/fold` / `/unfold` | 折叠定位到的（或最后一条）消息单元 / 全部展开 |
| `/copy` / `/copy code [序号]` | 走 OSC52 复制消息纯文本或第 N 个代码块（代码块默认无右/底框，亦可直接鼠标框选复制） |
| `/new [序号\|目录]` | 无参若已注册工作区则弹出工作区选择器（否则沿用当前目录）；支持按序号或目录新建 |
| `/archive` / `/unarchive` | 归档或恢复当前会话 |
| `/workspace` | 管理工作区：`new <目录>`、`rename <序号> <标题>`、`up`/`down <序号>`、`delete <序号> yes` |
| `/queue` | 管理排队项：面板按 `e` 改写 / `d` 删除 / `s` 转插话，或命令行 `/queue rm\|steer\|edit <序号> [文字]` |
| `/trajectory` | 查看轮次轨迹与耗时，`Enter` 跳转到对应轮次 |
| `/help` / `/quit` | 查看快捷键帮助 / 退出 |

> **审批与提问交互**：审批卡片弹出时按 `y` 允许一次、`n` 拒绝、`Esc` 交给其他客户端；提问卡片用数字键选中选项后按 `Enter` 提交（输入框非空时数字键优先进入输入框）。

---

## 常驻离线缓存与系统服务

### 本地缓存与控制机制

`dsh-trail serve` 仅保存原始 `snapshot` / `event` / `assistant-stream` 帧到 `~/.dsh-trail/cache/<id>.ndjson`（不维持全量视图状态），并在收到新 `snapshot` 时执行流式字节偏移 `compact` 裁剪历史冗余帧；`dsh-trail open` 打开会话时先回放缓存并在状态栏展示离开期间摘要，再从游标无缝接管实时流。

- **并发互斥与身份校验**：`serve` 启动时获取 `serve.lock` OS 排他文件锁并生成随机 `nonce`，同时在 Windows 监听 Named Pipe（`\\.\pipe\dsh-trail-serve-<hash>`）、在 Linux/macOS 监听 Unix Domain Socket（`serve.sock`）。`--status` 与 `--stop` 通过控制端点校验 `nonce` 通信，兼具毫秒级响应与防 PID 复用误杀保护。
- **日志轮转**：`--detach` 模式下 stdout/stderr 自动写入 `serve.log`，体积超过 `5 MiB` 时自动轮转为 `serve.log.1`。

### 跨平台服务托管模板

若希望由系统服务管理器直接托管（前台运行，无需 `--detach`），仓库在 [deploy/](deploy/) 下提供了通用模板：

- [deploy/dsh-trail.sh](deploy/dsh-trail.sh)：通用启动脚本（按顺序自动探测 SEA 二进制、Bundle 与源码入口）
- [deploy/systemd/dsh-trail-serve.service](deploy/systemd/dsh-trail-serve.service)：Linux `systemd --user` 服务模板（含 `UMask=0077` 与 `NoNewPrivileges=true`）
- [deploy/launchd/com.dsh-trail.serve.plist](deploy/launchd/com.dsh-trail.serve.plist)：macOS `launchd` `LaunchAgents` 模板
- [deploy/windows/register-serve-task.ps1](deploy/windows/register-serve-task.ps1) & [unregister-serve-task.ps1](deploy/windows/unregister-serve-task.ps1)：Windows 任务计划程序幂等注册与卸载脚本

---

## 配置说明

默认配置文件路径为 `~/.dsh-trail/config.toml`，与 [deploy/config.example.toml](deploy/config.example.toml) 保持同源一致：

```toml
# dsh-trail 通用配置模板
base = "http://127.0.0.1:3080"

[[hosts]]
name = "local"
base = "http://127.0.0.1:3080"

# 远程：程序自己起 ssh 隧道，退出时收掉（推荐方式）
# [[hosts]]
# name = "cloud"
# base = "http://127.0.0.1:13080"
# authority = "127.0.0.1:3080"
# cookie_file = "cookies/cloud.cookie"
# ssh = "<remote-ssh-alias>"
# ssh_remote_port = 3080
# ssh_local_port = 13080
# 安全边界：非回环地址（非 127.0.0.1 / 127.0.0.0/8 / ::1 / localhost，含 LAN / Tailscale / WireGuard IP）
# 使用明文 http:/ws: 时默认一律拒发 Cookie 并抛错阻断；仅受控内网测试时显式设为 true 才放行并输出警告
# allow_insecure = false

# 界面与主题：支持 4 级色彩自动降级，并兼容旧预设名（default / dark / light / mono）
# 现代预设：midnight / nord-mist / catppuccin-mocha / paper-light / violet-frost / mono
# theme = "midnight"
# theme = { preset = "midnight", user = "36", tool = "33" }
# colorMode = "auto"           # auto / truecolor / 256 / 16 / none
# syntaxHighlight = true       # 控制可选模块 src/ui/syntax.mjs 代码块关键字着色
# codeBlockPrefix = true       # 代码块左侧柔和竖轨前缀（false 可获得零前缀纯净复制）
# sidepanelWorkState = true    # 宽屏右侧栏是否展示 [work-state] 进展摘要

# 分屏前缀键与方向：tmux（Ctrl+B）或 alt；vertical 或 horizontal
# splitKeys = "tmux"
# orientation = "vertical"

# 键位覆盖：动作 = 按键规格（写 null / false 解绑）
# [keybindings]
# "app:prefix" = "ctrl+t"

# 详细程度：按类别分档（运行期亦可用 /details <类别> <档位> 即时切换）
# [details]
# system = "collapsed"      # hidden / collapsed / full（控制 [work-state] 与 [acp:observation] 等后台注入）
# job = "line"              # hidden / line / full
# approval = "line"         # hidden / line / full
# reasoning = "summary"     # hidden / summary / full
# toolCall = "line"         # hidden / line / full
# toolResult = "collapsed"  # collapsed / summary / full
# error = "line"            # line / full
# attachment = "line"       # line / full
# subagent = "collapsed"    # collapsed / inline
```

**常用环境变量**：

| 变量 | 作用 |
|---|---|
| `DSH_HOME` | 覆盖 DSH 凭据根目录（默认 `~/.dsh`） |
| `DSH_TRAIL_CONFIG` | 覆盖配置文件路径（兼容旧名 `DSH_TUI_CONFIG`） |
| `DSH_TRAIL_CACHE` | 覆盖本地帧缓存目录（默认 `~/.dsh-trail/cache`） |
| `DSH_TRAIL_BASE` | 覆盖默认 Host URL（兼容旧名 `DSH_TUI_BASE`） |
| `DSH_TRAIL_COOKIE_FILE` | 覆盖 Cookie 文件路径（兼容旧名 `DSH_TUI_COOKIE_FILE`） |
| `DSH_TRAIL_DSH` | 显式指定 `--boot` 调用的 `dsh` 可执行文件路径 |

---

## 安全模型与边界

客户端所持有的会话凭据等价于你在 DSH Host 上的完整操作权限。设计上贯彻以下硬性防御边界：

1. **传输安全（默认阻断非回环明文）**：仅对回环地址（`127.0.0.1`、`127.0.0.0/8`、`::1`、`localhost`）或 `https:`/`wss:` 放行 Cookie；针对非回环明文 `http:`/`ws:` 默认直接拒发 Cookie 并给出隧道/HTTPS/配置指引，仅在对应 `[[hosts]]` 显式配置 `allow_insecure = true` 时放行并输出警示。
2. **终端控制序列净化（CWE-150 防护）**：所有来自 Host 消息、工具输出、错误摘要、审批卡片、会话标题与本地路径的不可信文本，均经过 `src/render/sanitize.mjs` 状态机剥离非输出 ECMA-48（OSC/DCS/APC/非 SGR CSI）与 C0/C1 控制字符；`tail` 流式输出同步使用跨 chunk 状态机防止半截序列穿透。
3. **子进程与参数隔离**：`ssh` 隧道强制校验端口 `1..65535`、禁止前导 `-` 与空白字符，并在 `ssh` 参数前附加 `--` 分隔符；Windows `--boot` 启动器拦截引号、换行与 shell 元字符；`--probe` 严格限定为不带 Cookie 的 loopback `GET` 且使用 `redirect: 'manual'` 与 1 KiB 响应体截断。
4. **本地存储隔离与资源护栏**：POSIX 下配置/缓存/日志/锁/PID 目录强制 `0o700`、敏感文件强制 `0o600`；`rpc` 与 `stream` 设定字节上限、`maxPayload` 与高低水位背压；长会话 `store.events` 在贴底跟随态超出 3000 条时自动裁剪头部并置回 `hasMore = true`，保证内存可控且上翻历史不断档。
5. **凭据零暴露**：密钥、Cookie 与守护 `nonce` 永不写入日志、错误消息、命令行参数及 `where` / `doctor` 输出。

---

## 架构、开发与测试

### 目录结构（`src/` 共 68 个 `.mjs` 模块）

```text
src/
├── main.mjs / config.mjs / runtime.mjs    CLI 装配 · TOML 校验 · SEA/Bundle 运行态探测
├── connect/   attach · credentials · rpc · stream · tunnel · boot · probe
├── daemon/    cache · digest · relay · replay · serve · service
├── session/   store（seq 去重与滑窗裁剪）· pending（审批/提问）
├── render/    sanitize（控制序列净化）· text · text-utils · symbols（U+FE0E）
├── cli/       doctor · home · home-menu · home-input · picker · plain · cache · commands
├── ui/        width · theme/palette · markdown · syntax · background · card · toast
│              layers · list-layer · pending-layer · screen · view · render-events
│              pane · sidepanel · file-reference · session-* · workspaces · clipboard · cmd-*
└── verify/    j1 · stream · stream2（协议与流式一致性对拍脚本）
```

### 开发与测试命令

```bash
npm run check         # 入口语法检查 (node --check src/main.mjs)
npm test              # 运行 60 个文件 / 709 个离线单元测试（无需 Host）
npm run build         # 构建单文件 dist/dsh-trail.mjs 与 dist/dsh-trail.cjs
npm run build:sea     # 构建本机 Node 22+ SEA 单二进制可执行文件
npm pack --dry-run    # 校验 npm 发布包严格 5 文件白名单
npm run test:live     # 运行 8 个在线集成测试（live.test.mjs 6 + daemon.test.mjs 2，需设 DSH_TRAIL_BASE）
```

- **离线测试覆盖**：当前 **709/709** 离线单测（60 个 `test/*.test.mjs` 文件，`0 fail / 0 skip`）全面覆盖启动自动探测与连通校验、方案 A 多级菜单首页与工作区选择、`@` 文件/目录引用补全、安全净化、网络/隧道/守护边界、`Named Pipe`/`UDS` + `nonce` 握手、`O(1)` 缓存压缩、滑窗裁剪与回翻、CJK/Grapheme 宽度与避头尾、6 套主题与 4 级降级、统一 Markdown 与 `syntax.mjs`、后台降噪、四分辨率黄金帧、`doctor` / `runtime` 及独立 Bundle 沙箱冒烟。
- **在线集成测试**：连接测试 Host 验证真实交互流时执行 `DSH_TRAIL_BASE=http://127.0.0.1:3080 npm run test:live`。

---

## 已知边界与限制

- **Host 侧协议边界**：Host 未暴露会话删除 RPC（无法从客户端删会话）；`/sessions` 因服务端 `session/search` 禁用而在客户端基于 `session/list` 过滤。
- **平台实测边界**：`win32-x64` 本地已完成全量离线单测、单文件 Bundle 与 SEA `.exe` 脱离 Node 沙箱冒烟；macOS（`lsof`/`ps`/UDS/`launchd`）与 Linux、`win32-arm64` 均已实现并覆盖离线单测，真机多架构构建与冒烟依赖 `.github/workflows/release.yml` 6 平台 CI 验证。

---

## 相关文档

| 文档 | 说明 |
|---|---|
| [docs/README.md](docs/README.md) | 文档总索引与生效口径 |
| [docs/state.md](docs/state.md) | 项目现状、全量能力清单与实测核验台账 |
| [docs/daemon-plan.md](docs/daemon-plan.md) | 常驻缓存、排他锁与本地控制端点设计 |
| [docs/项目全景评估与架构审计报告.md](docs/项目全景评估与架构审计报告.md) | 架构全景审计与跨模块契约分析 |
| [docs/网络安全与内存安全专项审计及补强方案.md](docs/网络安全与内存安全专项审计及补强方案.md) | 安全威胁建模、缺陷审计与防御补强方案 |
| [docs/TUI视觉重塑与交互美化设计方案.md](docs/TUI视觉重塑与交互美化设计方案.md) | CJK 排版引擎、主题色板、Markdown 与浮层设计 |
| [docs/独立产品化与跨平台分发改造路线图.md](docs/独立产品化与跨平台分发改造路线图.md) | Bundle / Node 22 SEA / `doctor` / 跨平台部署路线 |
| [docs/log-20261126-27.md](docs/log-20261126-27.md) | 早期施工日志（历史只读） |

---

## 许可证

基于 [MIT](LICENSE) 许可证开源分发。

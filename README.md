# dsh-trail

DeepSeek Harness (DSH) 的终端客户端，直连正在运行的 DSH Host，与桌面版 / Web 共享同一份会话和事件流。

[![Version](https://img.shields.io/badge/version-0.8.0-blue.svg)](package.json)
[![Node](https://img.shields.io/badge/node-%3E%3D22.19.0-339933.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## 功能

- **直连 DSH Host**：走 HTTP RPC 与 WebSocket 流，不依赖 DSH 内部包。
- **自动发现本机端口**：无参启动优先连 `127.0.0.1:3080`，无响应时自动探测本机监听端口。
- **全屏 TUI 与四页签右侧状态栏**：主菜单、会话搜索、左右/上下分屏、宽屏（`>=120` 列）右侧状态栏与 `/sidebar` 四页签抽屉（`◎总览 · ◉并行 · 📁文件 · ⎇Git`）、动态中段信息（`⚖︎ 待答 / ◉ 并行` 与零额外 RPC 的 `✎ 近期改动 / 活动`）、Git 分支脏状态（如 `dev (M3 ?1)`）与弹性高度裁剪、命令与 `@` 文件补全、审批与提问卡片、6 套主题（`theme = "auto"` 时按终端底色自动选）、`zh-CN` / `en` 双语界面（`/lang` 切换，默认 `zh-CN`）。
- **跨会话待答收件箱与失焦桌面通知**：后台会话或子代理的审批/提问不再丢失也不抢当前焦点，汇总进 `/inbox`（`Ctrl+B i`）与顶栏/底栏角标（`⚖︎ N`），支持原地 `y`/`n` 审批或一键跳转/分屏；启用 `DECSET 1004` 焦点追踪，仅在终端失焦时通过 `OSC 9` / `OSC 777` 发送新审批、长回合完成（默认 `>= 10s`）或报错中断通知。
- **并行监控雷达**：只读 `/monitor`、`/split monitor`（`Ctrl+B m`）与侧边栏 `◉并行` 页签，基于活跃会话与子代理父子树展示运行态、当前工具、待答、完成/报错与上下文水位，支持 `Enter` 切换主格、`s` 分屏跟流、`p` 置顶、`/` 实时过滤（受控上限 `<= 8` 路轻量追踪）。
- **重度 TUI 高频手感三件套**：`Ctrl+X Ctrl+E` 挂起终端调用 `$VISUAL`/`$EDITOR` 编辑长 Prompt 并回填；`/code` 与 `/changes` 列出本会话代码块（Enter 复制、`g` 跳转）与 Agent 修改文件（一键联动 `/git` 看 diff）；`/pin` / `/pins`（`Ctrl+B p` / `P` / `[` / `]`）置顶核心会话并快速轮切。
- **列表实时过滤**：`/sessions`、`/model`、`/help`、`/trajectory`、`/split`、`/monitor`、`/inbox`、`/code`、`/changes` 均支持按 `/` 输入关键词即时过滤。
- **顶栏与过程展示**：顶栏布局 `B`（双层工作台）/ `C`（单行静态身份）可选，过程事件 `1`（左轨）/ `2`（聚合步骤树）/ `3`（语义微胶囊）三档风格，Truecolor 分级配色与行级差分渲染。
- **管道友好**：`list` / `tail` / `copy` / `export` / `send` / `doctor` 均可在非 TTY 下运行，支持 `--json`。
- **离线帧缓存**：`dsh-trail serve` 后台记录事件帧到 `~/.dsh-trail/cache`，重开终端时先回放再续传。
- **三种交付形态**：Windows 安装包（NSIS，免管理员）、零依赖单文件 Bundle（~1.6 MB，需 Node）、Node SEA 单二进制（34–42 MB，自带运行时）；另有 `install.ps1` / `install.sh` 一行装。

## 安装

按你的环境选一条就行。三条路跑的是同一个程序，区别只在**谁来提供 Node 运行时**。

| 你要的 | 拿这个 | 体积 | 要 Node 吗 |
|---|---|---|---|
| 双击安装，进「应用和功能」可卸载 | `dsh-trail-win32-x64-setup.exe` | ~35 MB | 不要 |
| 免安装，解压即用 | Release 里的平台压缩包 | 34–42 MB | 不要 |
| 一行命令，装到用户目录并进 PATH | `install.ps1` / `install.sh` | 同上 | 不要 |
| **只要有 Node 的机器上最省事** | `dsh-trail.mjs` 单文件 | **~1.6 MB** | 要 ≥ 22.19 |
| 改代码 | `git clone` + `npm run build` | — | 要 |

### 为什么体积差 30 倍

SEA 二进制里 `node.exe` 占 89.6 MB（压缩后约 33 MB），你的程序只有 ~1.6 MB。**那 34 MB 买的是「目标机器上不用装 Node」**。如果你的机器本来就有 Node，下 `dsh-trail.mjs` 效果完全一样：

```bash
node dsh-trail.mjs doctor
```

### Windows 安装包

从 [Releases](https://github.com/Icstick/dsh-trail/releases) 下载 `dsh-trail-win32-x64-setup.exe`，双击。

- 装到 `%LOCALAPPDATA%\Programs\dsh-trail`，**不需要管理员权限**
- 自动加入用户 PATH（卸载时还原成安装前的值）
- 在「应用和功能」里注册卸载项，另有开始菜单项
- 支持静默安装：`dsh-trail-win32-x64-setup.exe /S`

### 一行命令

Windows（PowerShell 5.1 及以上，无需管理员）：

```powershell
irm https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.ps1 | iex
```

Linux / macOS：

```bash
curl -fsSL https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.sh | sh
```

两个脚本都支持指定版本、指定目录、卸载：

```powershell
# Windows：锁版本 / 换目录 / 卸载
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.ps1))) -Version 0.7.0
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.ps1))) -InstallDir D:\tools\dsh-trail -NoPath
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.ps1))) -Uninstall
```

```bash
# Linux / macOS：锁版本 / 换前缀 / 卸载
curl -fsSL .../install.sh | sh -s -- 0.7.0
curl -fsSL .../install.sh | sh -s -- --prefix "$HOME/.local"
curl -fsSL .../install.sh | sh -s -- --uninstall
```

两个脚本都会在解压之前比对同一 release 的 `SHA256SUMS.txt`，不匹配就中止，而且不会留下半装的目录。发布里**没有**校验文件时默认也中止——能替换压缩包的人同样能剥掉校验文件，把这种情形降级成警告，等于给这道闸门留一条零成本的旁路。确实要装有这类问题的老版本时，显式加 `--allow-unverified`（Windows 是 `-AllowUnverified`），它会继续，但往 stderr 写一行警告。

### 从源码

需要 Node.js >= 22.19.0。

```bash
git clone https://github.com/Icstick/dsh-trail.git
cd dsh-trail
npm install
npm run build      # 生成 dist/dsh-trail.mjs 与 dist/dsh-trail.cjs
npm link           # 链接全局 dsh-trail 命令
```

本地打单二进制（要验证 SEA 这条链路时用）：

```bash
npm run build:sea  # 生成 dist/dsh-trail(.exe)
```

## 快速开始

```bash
dsh-trail                 # 打开主菜单（自动探测本机 Host）
dsh-trail resume          # 搜索并打开已有会话
dsh-trail open <id> [id2] # 直接打开会话（传两个 id 自动分屏）
dsh-trail doctor          # 检查环境、配置、凭据与 Host 连接
dsh-trail init            # 生成 ~/.dsh-trail/config.toml
```

本机访问默认读取 `~/.dsh/.credentials.yaml` 离线签名 cookie；远程主机通过 SSH 隧道或 `--cookie-file` 连接。

## 命令

| 命令 | 说明 |
|---|---|
| `dsh-trail` | 打开主菜单（非 TTY 回落为 `list`） |
| `dsh-trail resume` | 交互选择会话 |
| `dsh-trail open <id> [id2]` | 打开会话（传两个 id 自动分屏） |
| `dsh-trail list [--json]` | 列出会话 |
| `dsh-trail tail <id> [n] [--json]` | 持续输出会话流 |
| `dsh-trail copy <id> [seq]` | 输出单条消息纯文本 |
| `dsh-trail export <id> [--out <file>] [--tools]` | 导出会话为 Markdown |
| `dsh-trail send <id> <msg> [--steer] [--json]` | 发送一条消息 |
| `dsh-trail serve --session <id>...` | 后台缓存会话流（支持 `--recent <n>`、`--detach`、`--status`、`--stop`） |
| `dsh-trail cache [id]` | 查看本地缓存 |
| `dsh-trail doctor [--host <name>] [--all-hosts] [--json] [--verbose]` | 检查环境与连接（退出码：`0` 正常、`1` 错误、`2` 告警） |
| `dsh-trail where` | 打印当前 Host、配置与凭据路径（JSON） |
| `dsh-trail init [--force]` | 生成默认配置文件 |
| `dsh-trail mcp` | 以 stdio MCP 服务端运行，把会话读写暴露给其他 agent（见下文） |

### 常用选项

| 选项 | 说明 |
|---|---|
| `--host <name>` | 使用 `config.toml` 中指定的 `[[hosts]]` |
| `--probe` | 自动扫描本机 Host 端口（设 `DSH_TRAIL_AUTO_PROBE=0` 可关闭启动自动扫描） |
| `--boot <profile>` | 无 Host 时先启动 `dsh --profile <name>`（配合 `--boot-port` / `--boot-command` / `--boot-timeout`） |
| `--cookie-file <path>` | 指定 cookie 文件 |
| `--cache-dir <path>` | 指定缓存目录（默认 `~/.dsh-trail/cache`） |
| `-v, --version` / `-h, --help` | 版本号 / 帮助 |

## 会话内快捷键与命令

### 快捷键

| 按键 | 说明 |
|---|---|
| `Enter` / `Shift+Enter` | 发送消息 / 换行 |
| `Tab` / `Shift+Tab` | 补全 `/` 命令、参数或 `@` 文件路径 |
| `Alt+P` / `Alt+N`（或 `Ctrl+↑/↓`） | 翻阅输入历史 |
| `Ctrl+C` | 有输入先清空，否则取消当前轮 |
| `Ctrl+U` / `Ctrl+Z` / `Ctrl+D` | 清空输入 / 撤销 / 退出 |
| `Ctrl+O` | 切换工具调用显示档位 |
| `Ctrl+P` / `Ctrl+N` | 选中上一条 / 下一条消息（`Esc` 取消） |
| `PgUp/PgDn` / `Home/End` / 滚轮 | 滚动消息（触顶自动加载更早历史） |
| `Ctrl+K` / `Ctrl+B k` | 打开命令面板。光标后还有文字时，`Ctrl+K` 保留删除至行尾的功能 |
| `Ctrl+X Ctrl+E` | 挂起终端并调用 `$VISUAL`/`$EDITOR` 编辑临时 `.md` 后回填输入框 |
| `Ctrl+B` + `w` / `o` / `z` / `\|` / `-` / `s` / `n` / `h` / `x` | 切焦点 / 开关分屏 / 全屏 / 左右 / 上下 / 换位 / 新格 / 主菜单 / 关格 |
| `Ctrl+B` + `i` / `m` / `p` / `P` / `[` / `]` | 全局待答收件箱 / 并行监控雷达 / 置顶当前会话 / 置顶列表 / 轮切置顶会话 |

悬浮列表内用 `↑↓` / `jk` 移动、`Enter` 确认、`Esc` 关闭。审批卡片按 `y` 允许、`n` 拒绝、`Esc` 转交；输入框里已经有字时，`y`/`n` 是正常输入，改用 `Alt+Y` / `Alt+N`。提问卡片按 `1-9` 选择、`Enter` 提交。

### 斜杠命令

| 命令 | 说明 |
|---|---|
| `/home` | 返回主菜单 |
| `/sessions [关键词]` | 列出并切换会话（面板内按 `s` 分屏打开，按 `/` 实时过滤） |
| `/recent` | 最近会话快捷切换 |
| `/split [monitor\|files\|git\|new\|vertical\|horizontal\|关键词]` | 分屏打开面板或会话（列表内按 `/` 过滤） |
| `/inbox` | 全局跨会话待答收件箱（`y`/`n` 原地审批、`Enter` 跳转、`s` 分屏） |
| `/monitor` | 只读并行监控雷达（活跃会话与子代理父子树，`Enter` 切格、`s` 分屏、`p` 置顶、`/` 过滤） |
| `/tasks` | 并行任务中心，按待答、报错、运行中、刚完成排序。按 `Enter` 进入会话，`s` 分屏，`i` 打开待答收件箱 |
| `/usage` | 查看会话 Token 用量、上下文占用和最近使用的模型，按 `/` 筛选，按 `Enter` 查看详情 |
| `/files` / `/git` | 只读文件树 / Git 面板；`/git` 内 `Tab` 切页、`/` 过滤、`i` 把选中路径作为 `@路径` 插入输入框 |
| `/code` / `/changes` | 本会话代码块索引（Enter 复制 / `g` 跳转）与 Agent 改动文件索引（Enter/`d` 联动 `/git` 看 Diff、`s` 分屏 Diff、`i` 插入 `@`） |
| `/pin [list\|next\|prev\|clear]` / `/pins` | 置顶核心会话（最多 8 个）、查看置顶列表与前后快速轮切 |
| `/sidebar [status\|monitor\|files\|git\|next\|focus\|close]`（别名 `/drawer`） | 宽屏四页签侧边栏抽屉：`◎总览 · ◉并行 · 📁文件 · ⎇Git` |
| `/lang [zh-CN\|en]`（别名 `/locale`） | 切换界面语言 |
| `/new [工作区序号\|目录]` | 新建会话 |
| `/find <关键词>` | 搜索已加载消息并跳转 |
| `/details [类别] [档位]` | 调整消息详细度（如 `/details system hidden\|collapsed\|full`） |
| `/theme [名称]` | 切换主题（`midnight` / `nord-mist` / `catppuccin-mocha` / `paper-light` / `violet-frost` / `mono`） |
| `/layout [B\|C\|id\|branch\|spark]` | 顶栏布局：`B` 双层工作台 / `C` 单行静态身份；`id` / `branch` / `spark` 分别开关会话短 ID、工作目录与 Git 分支、速率微图 |
| `/style [1\|2\|3]` | 过程事件风格（`/events` 同义）：`1` 左轨 / `2` 聚合步骤树 / `3` 语义微胶囊 |
| `/artpack [default\|engineering\|atelier]` | 切换内置视觉风格（`default` 基线 / `engineering` 工程风 / `atelier` 画室风）；代码块里的 `diff` 会按增删着色并强调改动片段 |
| `/mascot [auto\|idle\|slacking\|working\|duo\|preview]` | 看板娘姿态（`preview` 一次看全部） |
| `/border [on\|off]` | 开关全屏外边框 |
| `/model [序号 \| global <序号>]` | 查看或切换模型（列表内按 `/` 过滤） |
| `/rename <标题>` / `/fork [atSeq]` | 重命名 / 分叉会话 |
| `/archive` / `/unarchive` | 归档 / 恢复会话 |
| `/workspace [序号 \| new \| rename \| delete \| up \| down]` | 管理工作区 |
| `/queue [rm\|steer\|edit <序号>]` | 管理排队消息（面板内 `d` 删 / `s` 插话 / `e` 编辑） |
| `/steer [消息]` | 插话模式（`Esc` 退出） |
| `/fold` / `/unfold` | 折叠选中消息 / 全部展开 |
| `/copy [code [序号]]` | 通过 OSC52 复制消息或代码块 |
| `/export [文件] [--format md\|html\|json] [--tools]` | 导出当前会话（Markdown / HTML / JSON） |
| `/trajectory` | 查看本轮轨迹并跳转（列表内按 `/` 过滤） |
| `/help` / `/quit` | 帮助（可按 `/` 过滤） / 退出 |

## 作为 MCP 服务端

`dsh-trail mcp` 把当前 Host 的会话以 MCP（stdio）暴露出去：别的 agent 可以直接列会话、读记录、看待答、发消息，不用自己接 DSH 的 HTTP/WebSocket。

```json
{
  "mcpServers": {
    "dsh-trail": { "command": "dsh-trail", "args": ["mcp"] }
  }
}
```

工具：`list_sessions`、`read_session`、`list_pending`、`export_markdown`、`doctor`、`create_session`、`send_prompt`、`answer_pending`。

### 安全与权限边界

- **工具分层与参数校验**：5 个只读工具（`list_sessions`、`read_session`、`list_pending`、`export_markdown`、`doctor`，其中 `doctor` 可离线运行）与 3 个写工具（`create_session`、`send_prompt`、`answer_pending`）严格区分。所有 8 个工具的 `inputSchema` 均设置 `additionalProperties: false`，调用前在授权和连接 Host 之前先执行运行时参数校验（拒绝未知字段、空串、越界数值及互斥参数）。
- **默认只读与 `mcpPermission` 校验**：`config.toml` 中 `mcpPermission` 仅接受 `"read-only"`（默认）或 `"allow-prompt-and-readwrite"`，配置其他值会在配置校验阶段直接拒绝加载。默认的 `"read-only"` 模式下，只读工具直接放行，写工具必须先通过授权才会连接 Host；设为 `"allow-prompt-and-readwrite"` 将跳过确认直接放行写工具，作用域覆盖当前配置指向的整台 Host，只应在可信客户端环境开启。
- **写操作 `ask` / Elicitation 逐次审批**：在 `"read-only"` 模式下调用写工具时，服务端先生成剥离终端控制序列的单行摘要，并检查客户端在 `initialize` 时声明的 `capabilities.elicitation`。若客户端不支持 elicitation（或拒绝 `elicitation/create`），直接返回 `ERR_WRITE_DENIED_NO_ELICITATION` 并拒绝执行；若支持，则通过 `elicitation/create` 请求人工逐次确认（默认超时 30s，需返回 `action: "accept"` 且 `approved: true`），拒绝、未勾选、取消或超时均拦截执行。
- **stdio `stdout` JSON-RPC 纯净性**：进程仅走 `stdin` / `stdout` 换行分隔的 JSON-RPC 2.0，不监听任何网络端口。`dsh-trail mcp` 启动时将 `console.log` / `console.info` / `console.debug` 与连接警告统一重定向到 `stderr`，`doctor` 工具使用独立内存接收器隔离输出，确保 `stdout` 仅写 JSON-RPC 协议帧，不被日志或诊断文本污染；远程传输仍受非回环明文 `http:` / `ws:` 策略拦截保护。
- **禁止任意 Shell 执行**：MCP 服务端仅暴露上述 8 个结构化会话与诊断工具，不提供任意 shell 命令执行、任意本地文件读写或任意 HTTP/RPC 透传接口。

## 用量统计

输入 `/usage` 读取当前 Host 的会话列表，包含子代理，排除已知归档会话。同一会话只统计一次。列表缺少某组数据时，会尝试从已打开的分屏补充。重新打开即可刷新。

标题中 `输入 832 (2/3)` 表示当前筛选的 3 个会话里，2 个提供了输入用量，合计 832 Token。优先使用 Host 的输入总数。Host 仅提供分项时，需同时取得未缓存输入、缓存读取和缓存写入三项才求和。输出独立统计，`—` 表示缺少数据。按 `/` 可按标题、ID、目录、最近使用的模型或提供商筛选，合计会同步更新。

按 `Enter` 查看上下文占用、最近使用和下次配置的模型，再按一次返回原筛选。模型筛选汇总的是匹配会话的用量。会话中途可能切换过模型，因此合计不能用作分模型账单。

## 并行任务中心

输入 `/tasks` 查看当前需要处理的会话和子代理，每个会话占一行。按 `/` 筛选标题、工具、错误或结果摘要，按 `p` 在同一状态内置顶，按 `r` 刷新。需要查看父子关系时用 `/monitor`。

任务中心与监控面板共享最多 8 路后台跟踪。收到回合详情时，运行中的任务可显示当前工具和耗时，成功结束后保留 60 秒，并在有助手回复时预览正文。未跟踪的会话可能只有运行状态，完整结果请进入会话查看。

## 命令面板

在会话中按 `Ctrl+K`，直接输入关键词即可模糊搜索。用 ↑↓ 选中，Enter 确认，Esc 返回草稿。光标在草稿中间时可以用分屏前缀再按 `k`（默认 `Ctrl+B k`）。

| 输入示例 | 作用 |
|---|---|
| `/mtr` | 只查命令。选中 `/monitor` 直接打开监控，标为「填入」的命令先放进输入框 |
| `#项目名` | 按标题、ID 或工作目录找会话，已在分屏中的会话直接聚焦 |
| `@README` | 查找当前会话的文件，选中后追加 `@路径`，含空格时自动加引号 |
| `?关键词` | 跨会话搜索用户和助手的消息正文，按 Enter 跳到原消息 |

`?` 搜索不区分大小写，关键词留在本机。搜索范围包括已打开的会话和当前 Host 会话列表中未归档的主会话，只查已加载的消息和本地缓存里从最近一次快照开始的记录。标题显示有可搜索消息的会话数和候选会话总数，最多展示 100 条结果。未缓存的历史可能漏搜。

输入框有草稿时，面板会阻止直接切换会话或覆盖草稿。混合搜索和 `@` 查询会将关键词交给当前 Host 的文件补全接口，`/` 和 `#` 只在本地筛选。

## 恢复工作现场

在 `config.toml` 顶层加入 `restoreWorkspace = true`。打开会话，按 `Ctrl+D` 正常退出，再从同一目录、同一配置和 Host 运行 `dsh-trail`。程序会恢复上次的会话、双会话分屏方向与比例、焦点、缩放状态和当前输入框草稿。宽屏单会话还会恢复侧栏页签。草稿只回填，需要按 Enter 才会发送。

显式 `open` 和 `resume` 仍按指定方式打开。会话失效时只恢复尚可用的会话，原来接收草稿的会话失效时跳过草稿。工具分屏、审批和队列编辑不保存。没有可用现场时返回首页。

默认关闭。启用后，退出时会在缓存目录的 `workspaces/` 下保存一份包含**明文草稿**的 JSON 文件（上限 1 MiB）。同一现场以最后退出的窗口为准。设回 `false` 即停止读写，已有文件可在关闭客户端后手动删除。

## 配置

默认配置文件：`~/.dsh-trail/config.toml`（完整样例见 [deploy/config.example.toml](deploy/config.example.toml)）。

```toml
base = "http://127.0.0.1:3080"

[[hosts]]
name = "local"
base = "http://127.0.0.1:3080"

# 远程 Host（自动拉起 SSH 隧道，退出时关闭）
# [[hosts]]
# name = "cloud"
# base = "http://127.0.0.1:13080"
# authority = "127.0.0.1:3080"
# cookie_file = "cookies/cloud.cookie"
# ssh = "<remote-ssh-alias>"
# ssh_remote_port = 3080
# ssh_local_port = 13080
# allow_insecure = false

# theme = "midnight"   # 或 "auto"：启动时查询终端底色，亮底自动用 paper-light
# locale = "zh-CN"            # 界面语言：zh-CN（默认）/ en；也可在主菜单偏好或 /lang 里切换
# artPack = "default"
# statusBarLayout = "C"        # 顶栏布局：B（双层工作台）/ C（单行静态身份 + 输入分割线瞬态）
# processStyle = 2             # 过程事件风格：1（左轨）/ 2（聚合步骤树）/ 3（语义微胶囊）
# showSessionId = true         # 顶栏显示会话短 ID
# showBranch = true            # 顶栏显示工作目录与 Git 分支
# showSparkline = true         # 状态遥测显示盲文速率微图
# colorMode = "auto"
# outerBorder = true
# asciiArt = true
# bellOnPending = true
# bellOnTurnEnd = false
# notifyOnBlur = true          # 终端失焦时发送桌面通知（OSC 9 / OSC 777）
# notifyTurnThresholdMs = 10000 # 失焦长回合完成通知阈值（毫秒，0 表示每轮都通知）
# notifyProtocol = "auto"      # 桌面通知协议：auto / osc9 / osc777 / both / off
# splitKeys = "tmux"
# orientation = "vertical"
```

常用环境变量：`DSH_HOME`、`DSH_TRAIL_CONFIG`、`DSH_TRAIL_CACHE`、`DSH_TRAIL_BASE`、`DSH_TRAIL_COOKIE_FILE`、`DSH_TRAIL_DSH`。界面语言另可用 `DSH_TRAIL_LANG` / `DSH_TRAIL_LOCALE` 指定（优先于配置文件）；不读宿主的 `LANG`。

## 系统服务模板

`deploy/` 提供前台常驻 `serve` 的托管脚本：
- [deploy/dsh-trail.sh](deploy/dsh-trail.sh)
- [deploy/systemd/dsh-trail-serve.service](deploy/systemd/dsh-trail-serve.service)
- [deploy/launchd/com.dsh-trail.serve.plist](deploy/launchd/com.dsh-trail.serve.plist)
- [deploy/windows/register-serve-task.ps1](deploy/windows/register-serve-task.ps1) / [unregister-serve-task.ps1](deploy/windows/unregister-serve-task.ps1)

## 安全约定

- 非回环地址默认拒绝明文 `http:` / `ws:` 传输 cookie，需走 SSH 隧道或 HTTPS（显式设置 `allow_insecure = true` 除外）。
- 所有来自 Host 与外部路径的输出均剥离非 SGR 控制序列。
- POSIX 下配置、凭据与缓存默认使用 `0700` / `0600` 权限，日志与输出不打印密钥或 cookie。

## 开发与测试

```bash
npm run check       # 语法检查
npm run check:types # 类型声明检查（tsc --noEmit，CI 同款门禁）
npm test            # 离线单元测试
npm run build      # 构建单文件 Bundle
npm run build:sea  # 构建 SEA 单二进制
DSH_TRAIL_BASE=http://127.0.0.1:3080 npm run test:live  # 在线集成测试
```

更多记录见 [docs/README.md](docs/README.md) 与 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE)

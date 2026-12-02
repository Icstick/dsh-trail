# Changelog

All notable changes to `dsh-trail` are documented in this file.

## [Unreleased]

### 阅读体验（2026-12-02 验收后反馈）
- **用户消息不再重复**：Host 会把每条用户消息同时回灌到 agent inbox，客户端两边都画了一遍；现在同文回声的 splice 直接丢弃。
- **注入不再冒充用户输入**：按 `data.source`（`plugin:deja` / `runtime-context` / `agent-instructions` / `goal` …）分类，`<system-reminder>`、`<deja-recall>` 这类无元数据的块按尖括号标签兜底；折叠行标出来源。每轮必到且没有新信息的注入（deja / 时间 / adaptive-context / 技能表）默认隐藏，`/details system full` 仍可展开。
- **不再挤成一坨**：相邻的不同类型之间留空行（工具调用不再贴着上面的正文，结果仍粘着自己的调用）。
- **顶边有标题栏，状态栏留在底部**：有外框时顶边左段是产品名、右段是会话标题（运行中前置 `⟳`）；状态栏仍在输入框下面那一行。无外框时行为不变。
- **右边缘变成滚动条**：可见窗口画成滑块，每轮起点画成刻度；内容不满一屏时两者都不出现。分屏时跟随焦点格。
- **外框最后一格不再被吃掉**：行尾清屏（`ESC[K`）落在一整行写满之后的待折行位上，会把顶边 `╮` 和底边 `╯` 一起擦掉；改成每行先清、再画。
- **输入框上方那条线接进边框**：全宽分隔线两端改成 `├` / `┤`，不再像一行游离的横线。
- **嵌套工具调用显示参数**：`tool/ptc-dispatch` 的参数在 `data.arguments` 里（`content` 是结果块数组），此前只认字符串形式的 `content`，于是每次嵌套调用都只剩一个 `· read`。现在取 `description / command / file_path / pattern / path / query` 里最有信息量的一项，配色从最暗的 `dim` 提到 `systemMuted`。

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

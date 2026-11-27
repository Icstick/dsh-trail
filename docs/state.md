# 当前状态（2026-11-27 · v0.1.0）

`D:/DSH_workspace/project/dsh-trail` —— 连到**正在运行**的 DSH Host 的终端客户端，
和桌面版 / Web 看到的是同一批会话、同一份 journal。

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

## 已知缺口

| 项 | 影响 | 备注 |
|---|---|---|
| 没有自动化测试 | 改一次要手动验一次 | 上面每一项都是手工 PTY 验的 |
| 主题只有默认色 | 观感单一 | `config.theme` 可覆盖，但没有预设 |
| 响应式阈值未做 | 窄终端只靠裁剪 | opencode 的 22/44/120 没抄 |
| 右侧边栏未做 | 上下文/用量挤在状态栏 | 要改布局 |
| 工具行没有耗时 | 看不出哪步慢 | 数据源待查 |
| 会话搜索受限于部署 | `/sessions` 是客户端过滤 | Host 侧 `session/search` 被禁用 |
| 不能删会话 | — | Host 没暴露删除 RPC |
| 只在 Windows 验过 | 跨平台未知 | 平台标签、CRLF 处理都只在 Windows 跑过 |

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

2885 行 / 36 个文件。拆分后行数略增（模块头与导出），但每个文件只做一件事。

| 目录 | 文件 | 行数 | 管什么 |
|---|---|---|---|
| `connect/` | 4 | 224 | RPC、流、cookie 自签、SSH 隧道 |
| `session/` | 2 | 157 | 事件归约、待应答（审批/提问） |
| `render/` | 1 | 67 | 纯文本渲染（`tail` 用） |
| `ui/` | 19 | 1759 | 全屏视图 |
| `cli/` | 5 | 248 | 四个入口各自一个文件 |
| `verify/` | 3 | 194 | J1 判据、流式一致性 |
| 根 | 2 | 236 | `main.mjs`（组装）、`config.mjs` |

`ui/` 里按职责分开：

| 文件 | 行数 | 管什么 |
|---|---|---|
| `view.mjs` | 243 | 事件 → 文本行 |
| `session-view.mjs` | 233 | 会话视图装配 |
| `screen.mjs` | 198 | 终端输出 |
| `session-keys.mjs` | 147 | 键位处理 |
| `bottom.mjs` | 145 | 输入与层路由 |
| `keymap.mjs` | 120 | 键位表 |
| `pane.mjs` | 103 | 单格状态与订阅 |
| `session-events.mjs` | 28 | Host 事件流 |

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
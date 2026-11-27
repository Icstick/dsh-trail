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
| 集成测试依赖真实 Host | 需要 `DSH_TRAIL_BASE` | 不设就跳过，单测仍可跑 |
| 主题只有默认色 | 观感单一 | `config.theme` 可覆盖，但没有预设 |
| 响应式阈值未做 | 窄终端只靠裁剪 | opencode 的 22/44/120 没抄 |
| 右侧边栏未做 | 上下文/用量挤在状态栏 | 要改布局 |
| 工具行没有耗时 | 看不出哪步慢 | 数据源待查 |
| 会话搜索受限于部署 | `/sessions` 是客户端过滤 | Host 侧 `session/search` 被禁用 |
| 不能删会话 | — | Host 没暴露删除 RPC |
| 只在 Windows 验过 | 跨平台未知 | 平台标签、CRLF 处理都只在 Windows 跑过 |

## 测试

```
npm test          182 个单元测试，不需要 Host
npm run test:live 6 个集成测试，需要 DSH_TRAIL_BASE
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
| `screen` | 尺寸下限、滚动钳制、可见行、宽度不溢出 |
| `layers` | 替换、顺序、键的分发顺序 |
| `render-events` | 13 类事件各自的渲染、三档详细度 |
| `session-completions` | `@` 路径、`/` 命令、索引复位 |
| `edge` | 空会话、超长行、一列终端、畸形帧 |
| `config` | 配置路径、两个环境变量名 |
| `theme` | 四个预设、覆盖、空值关色 |
| `integration` | session/list、404、follow、事件流、无效 cookie |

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

3000 行上下 / 40 个文件。每个文件只做一件事；最大的已经不超过 210 行。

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
| `text-utils.mjs` | 23 | firstLine / clip / toolSummary |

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
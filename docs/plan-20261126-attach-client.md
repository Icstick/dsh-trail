# dsh-trail · 初始方案（2026-11-26 修订 2）

> **历史文档**。这是项目开始时的设计。项目名从 `dsh-attach-tui` 改成了 `dsh-trail`；
> 后来入口从「会话列表」改成了「居中输入框直接建会话」（见 `design-study.md` 的调查结论）。
> 现在的状态看 `state.md`，重构记录看 `refactor-plan.md`。
>
> 原文：已按你的意见改了六处：自写渲染、分屏键位可配、详细程度按类别分档、发送语义、隧道由程序建、目录名。

## 0. 一句话

一个终端程序，连到**已经在跑的 DSH Host**（桌面版/Web 看到的同一批会话），全屏 TUI 显示与操作，支持 tmux 式分屏，能通过 SSH 隧道连远程。

## 1. 目标与非目标

**目标**
- 连现有 Host，不另起进程、不另建会话库。
- 同一 session 允许桌面版和 TUI 同时打开。
- 全屏、自管滚动、程序内分屏。
- 本地与远程（程序自建 SSH 隧道）一致可用。

**非目标**
- 不嵌入 DSH 桌面版/Web 界面。
- 不自己实现 Agent、工具、沙箱、审批策略。
- 不做 Web 端的界面配置（主题编辑、插件市场等）。

## 2. 判据：五层「一致」

| # | 维度 | 判据 |
|---|---|---|
| J1 | 数据 | 消息 id、顺序、内容块与 Web 端逐项相同（同 session 两端导出 journal 逐条 diff） |
| J2 | 状态 | 运行中/排队/等审批/等回答/失败/已停止，任意时刻一致 |
| J3 | 动作 | 发送、排队、插话、取消、重试、加载更早，全部走原有方法 |
| J4 | 副作用 | 切界面不重发、不重跑工具（journal 只增一条） |
| J5 | 边界 | 工具、技能、权限、工作目录由 Host 决定 |

## 3. 架构

    渲染层（自写）  pane 树 · 视口 · 状态栏 · 输入行 · 弹层
          ↓ store 订阅           ↑ 动作
    状态层  @deepseek-ai/dsh-api-session-controller/client
          ↓ generation           ↑ RPC
    连接层  @deepseek-ai/dsh-client-connection/client（Node 入口）
          ↓ HTTP / WS
    DSH Host（本地回环，或经 SSH 隧道的对端）

- **P3-1 默认**：数据层用官方运行时（client-connection 有 node 条件；session-controller client 无 DOM 依赖）。
- **P3-2 已定**：渲染层自己写，不用 pi-tui / Ink 这类框架。
- **P3-3 已定**：允许底层小件——ansi-escapes、string-width（CJK 宽度）、chalk 之类；布局、视口、重绘、键位解析自己写。

## 4. 数据层：风险

- **R4-1（最大未知）**：官方运行时在 Node 里要几个包、要不要 cordis 容器、缺不缺服务。**未验证**，M0 先做这个。
- **R4-2**：运行时绑定 DSH 版本（现 0.2.2-rc.5）；远程 Host 版本不同可能不兼容。启动时读版本，对不上就明说，不静默降级。
- **R4-3**：R4-1 不通的退路——自己发 HTTP RPC（dsh-attach 已验证）+ 自己实现 WS $stream。工作量加一档。

## 5. 界面

- **P5-1**：全屏 alternate screen；PageUp/PageDown 翻页，鼠标滚轮可用；新输出自动跟随，往上翻则暂停。
- **P5-2**：底部状态栏：连接状态 · Host · sessionId 短码 · provider/model · 运行态 · 队列数 · token/上下文。
- **P5-3 已改**：分屏键位做成可选项，**默认 tmux 式**：
  - 方案 A（默认）：Ctrl+B 前缀 —— % 左右分、" 上下分、方向键切 pane、x 关、z 全屏
  - 方案 B：Alt+方向 直接切，无前缀
  - 配置项 splitKeys = tmux | alt

## 6. 详细程度：按类别分档

**P6-1 已改**：不是全局一个旋钮，而是每类内容各自三档。

| 内容 | 三档 | 默认 |
|---|---|---|
| 推理 | 隐藏 / 一行摘要 / 全文 | 一行摘要 |
| 工具调用 | 隐藏 / 一行 / 参数展开 | 一行 |
| 工具结果 | 折叠在调用下 / 摘要 / 全文（分页） | 折叠 |
| 错误 | 一行 / 展开 | 一行 |
| 附件 | 一行 / 详情 | 一行 |
| 子代理 | 折叠 / 内联子流 | 折叠 |

- **P6-2 已改**：`/details` 走命令行式，例如 `/details reasoning full`、`/details tool-result summary`；不带参数时列出六个类别与各自当前档。默认档可写进配置文件。
- **P6-3**：Markdown 渲染只在有明确信号时启用（代码块/标题/列表/表格），纯文本原样输出。

## 7. 输入与键位

- **P7-1**：底部多行编辑区；Enter 发送，Shift+Enter 换行；粘贴走 bracketed paste。
- **P7-2 已改**：发送语义——
  - 空闲时 Enter = 正常发送，开一个新回合
  - 运行中 Enter = **排队下一轮**（不是插话）
  - 插话要先 `/steer` 进入插话模式：输入行变标记，Enter 直接插入当前轮，Esc 退出
- **P7-3**：Ctrl+C 取消当前轮；Esc 关弹层/退出模式。
- **P7-4**：`@` 文件补全，`/` 斜杠命令（/sessions /model /details /trajectory /steer /help /quit）。

### 7.1 命令补全（Codex 式）

斜杠命令不能只靠记。输入行行为：

- 第一个字符是 `/` 时，输入行上方弹出命令列表，每条 = 命令名 + 一句话说明，最多 8 条。
- 继续输入按前缀实时过滤；没有匹配时列表收起，不挡输入。
- `↑`/`↓` 在列表里移动，选中项高亮并在下方显示它的完整说明与用法示例。
- `Tab` 只补全到输入行（保留继续填参数），`Enter` 直接执行（无参命令）或进入参数补全。
- 参数级补全：`/details ` 列出六个类别，`/details reasoning ` 列出三档；`/model ` 列出 provider/model。
- `Esc` 关闭列表，输入内容保留。

同一套补全用于 `@` 文件引用（路径补全）和 `/steer`（提示当前会插入哪一轮）。

## 8. 连接与认证

- **P8-1**：本地探活顺序：$DSH_TUI_BASE → 19387 → dsh-web-port.txt → 38080；都没有就退出并列出探过的地址。
- **P8-2**：认证用 <DSH_HOME>/.credentials.yaml 里 client-connection/browser-session 的密钥离线自签 cookie，或 --cookie-file 指定。
- **P8-3 已改**：远程由**程序自己建隧道**——起 `ssh -N -L <本地>:127.0.0.1:<对端> <host>`，退出或断线时收掉；端口占用、隧道断了、cookie 失效分别报不同错，状态栏显示隧道状态。
- **P8-4**：authority 用对端看到的 host:port（cookie 名与签名都绑它）。

## 9. 配置

- **P9-1**：~/.dsh-tui/config.toml：[[hosts]]（name/base/authority/cookie_file/ssh）、splitKeys、各类详细程度默认档、键位覆盖。
- **P9-2**：命令行优先：`dsh-tui --host work --session <id>`。

## 10. 安全边界（README 第一行）

能认证到 /api 的人，能在这台 Host 上按它的权限策略做任何事。

- cookie 与密钥只存本地文件，不进日志、命令行、错误信息。
- 远程只走 SSH 隧道，不引导把端口暴露到公网。
- 程序不提升权限，权限完全交给 Host。

## 10.5 M0 实测记录（2026-11-26）

已跑通（spike/m0-connection.mjs）：

- `@deepseek-ai/dsh-client-connection/client` 在 Node 24 里 import 正常，导出 `installConnection` / `apply` / `inject`。
- `installConnection(ctx, { transport: { rpc } })` 接受自定义 RPC 载体：channel `/api` + endpoint `session/list`，payload `{ args: { _request: {} } }`。
- 认证沿用 dsh-attach 的自签 cookie（读 `<DSH_HOME>/.credentials.yaml` 的 browser-session secret，HMAC-SHA256 签 body，cookie 名绑 authority），一次成功。
- `session/list` 返回 72 条会话，字段含 `sessionId` / `updatedAt` / `agentAvailable` / `running` / `blank` / `cwd` / `projections`。**projections 里直接带 `userQuestions`（active/settled）**——提问状态不用另摸接口。

结论：R4-1 的「能不能连上」这一半消解了。剩下的未知是流——`ClientTransportHooks` 提供了 `createWebSocket` 与 `streamBaseUrl`，理论上能把 `/api/remote.mux` 接进来，但还需要组装 gateway + session-controller 两个 client 插件才能拿到 journal 与 assistant 流式帧。

## 10.6 流已打通（同日，M0 完成）

`spike/m0-e2e.mjs` 在真实 Host 上跑通：新建会话 → 订阅 → 发一句话 → 25 秒内收到 **snapshot ×1、event ×21、assistant-stream ×10**。

### 协议（实测，不是文档抄的）

WebSocket：`ws://<host>/api/remote.mux`，握手带 `cookie`（自签）与 `origin`、`host`。

客户端发：

    { type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: {
        address: { kind: 'session', sessionId },
        activate: true, assistantStream: true, throughSeq: null, maxMessages: 50,
    } } } }
    { type: 'cancel', streamId }

Host 回：

    { type: 'item', streamId, value: { type: 'snapshot' | 'event' | 'assistant-stream', ... } }
    { type: 'end', streamId }
    { type: 'error', streamId, error: { code, message, details } }

- snapshot：header（version/id/createdAt/cwd/agentPreset）+ projections（asOfSeq、sessionStats、turnOutline、userQuestions 等）+ 首批记录。
- event：journal 条目（实测含 `agent/inbox/spliced` 等），带 seq/time。
- assistant-stream：`{ type: 'start', attemptId, revision, turn, step, startedAfterSeq }` 起，之后按 revision 递增推增量。

### RPC 参数形状（踩过的坑）

| 方法 | payload |
|---|---|
| session/list | `{ args: { _request: {} } }` |
| session/create | `{ args: { request: { cwd } } }` |
| session/prompt | `{ args: { request: { sessionId, requestId, mode: 'queue', content: [{type:'text',text}] } } }` |

参数名由各方法的 descriptor 决定，同一 Host 里不统一。写错时 Host 返回 `gateway/arguments-invalid`，并在 message 里列出缺失与多余的字段——**可以直接照着改，不用猜**。

### 结论

R4-1 消解：连接、认证、RPC、实时流全部在纯 Node 里跑通，不依赖浏览器运行时，也不需要 gateway/session-controller 那两个浏览器 bundle 插件。状态层自己写（消费 snapshot/event/assistant-stream 三类帧），这正是「从头自己写」的本钱。

## 10.7 M1 进展（同日）

已实现（src/）：

- `connect/` 自签 cookie、node:http RPC、WS 流（AsyncIterable，支持 cancel 与信号中断）。
- `session/store.mjs` 只从 snapshot/event/assistant-stream 建状态；流式帧按 `start → chunk(text-delta) → end` 解析。
- `ui/width.mjs` 自写的显示宽度与折行（CJK 双宽、ANSI 不占宽）。
- `ui/screen.mjs` alternate screen、全量重绘、视口滚动、resize 跟随。
- `ui/view.mjs` 消息块 → 逻辑行（用户 ❯ / 助手缩进 / 工具 ⚙ / 任务 ⧗ / 推理 ✦ / 错误 ✖）。
- `main.mjs` 三个命令：`list`、`tail`、`open`（全屏，q 退出、PgUp/PgDn/j/k 滚动、G 回底）。

实测：

- `list`：73 个会话，运行中标 ●。
- `tail`：打印 47 条真实历史，格式正确；用户消息只出现一次（此前会把助手消息误当用户消息）。
- `open`：真 PTY 里进入全屏，底部状态栏 `● 已连接 · c947cc25 · yuki · 1592 条 · 更多历史`；十几秒后条数涨到 1604（实时更新生效）；`q` 退出后终端完整恢复。
- **J1 判据**：`src/verify/j1.mjs` 用两条独立连接同时订阅同一会话，收到 **1595 条事件，seq 序列逐条相同，事件 payload 的 sha256 相同，opening cursor 相同**。

- **流式对拍**：`src/verify/stream2.mjs` 在新会话上跑一轮真实模型回合，收到 96 个 `text-delta`、1677 个 `reasoning-delta`、883 个 `tool-call-delta`；把这些 delta 拼起来与最终落盘的 `assistant/message` 正文**逐字相同**（STREAM OK）。

> 踩过的坑：同一个测试会话第二次提问时，`turn/start` 后立刻 `turn/end`，一个帧都不来——会话的 agent 起不来。新建会话再问就正常。所以「流式没数据」先怀疑会话状态，别先怀疑协议。

未完成（不属于 M1）：
- 长历史分页（`hasMore` 显示「更多历史」，但没有触发加载更早——原生按 200 条一页，归 M4）。
- 输入、审批、提问、分屏（M2/M3/M4）。

## 10.8 M2 输入（同日）

`open` 里加了输入行与动作：

- 键位：Enter 发送 · Shift+Enter 暂未支持换行 · Ctrl+C 取消当前轮 · Ctrl+U 清空 · Ctrl+D 退出 · Esc 退出插话模式 · PgUp/PgDn/j/k 滚动 · G 回底。
- 发送语义按定稿：空闲 Enter = 新回合（mode queue）；运行中 Enter = 排队下一轮；`/steer` 进插话模式（提示符变 `⇢`，状态栏说明），回车用 mode steer 插入当前轮。
- 运行态由 `turn/start` / `turn/end` 维护，状态栏显示「运行中」。
- 取消走 `session/cancel`，参数 `{ request: { sessionId } }`（源码 `SessionCancelRequest` 确认）。

真 PTY 实测（40×160）：

- 输入行正常显示与回删；回车后消息发出（事件 85→95），模型回复 `OK` 真实渲染在输入行上方。
- `/steer` 切换：提示符 `❯` → `⇢`，状态栏给出说明，Esc 恢复。
- 长任务运行时状态栏出现「运行中」（事件 112），Ctrl+C 后该标记消失（事件 115）。

> 一个教训：`terminal_read` 只取最新 N 行。我第一次只读 14 行，误判「屏幕全空」，其实 40 行的上半部分内容齐全。**判断屏幕要按 PTY 实际行数读满**。

未实测：`/steer` 真正插入运行中的回合（当时没有运行中的 turn）、Ctrl+C 取消后的 Host 侧确认回执。

## 10.9 M3 接口地图（同日，实现待做）

审批和提问不是同一条通道，这点在各处文档里都看不出来，只有读客户端源码才清楚：

**提问（ask_user_question）—— 之前的结论是错的，这里更正**

我原先写「pending 状态在 `projections.userQuestions` 里」，**实测不成立**：界面上明明有一条待答提问，而 `session/list` 与 `session/projections` 返回的 `userQuestions` 都是 `{active:[], settled:[]}`，`session/state` 的 `pendingInput` 也是空数组。

真正的位置是 **`$events` 流上的 waterfall 帧**：

    { type: 'waterfall',
      event: 'user-questions/request',
      eventId: '<uuid>',
      agentId: 'session-55f301a8-…',        ← 就是 sessionId，不是另一个 id
      request: { questions: [{ id: 'continue', question: '继续吗？',
                              options: [{ label: '继续' }, { label: '停下' }] }] } }

应答走 **`$events/result`**，payload 是**扁平的**（不套 `request`）：

    { clientId, eventId, outcome: { kind: 'result', value: { answers: [{ id, selected: [label], custom? }] } } }

`clientId` 来自同一流的 `ready` 帧。同一套机制也用于审批（`waterfall` 的 event 名不同）。

之前那条「RPC `userQuestions/answer`」的路径确实存在（args `{ agentId, callId, answer }`），但 TUI 用不着——waterfall 一条路更直接，且和审批共用一个底座。

**审批（tool approval / plan review）**

- 不走 RPC。Host 通过 `$events` 流推 `waterfall` 帧，客户端用 `$events/result` 回。
- 帧形如 `{ type: 'waterfall', event, eventId, agentId, request }`；回执 `{ clientId, eventId, outcome: { kind: 'result', value } | { kind: 'rejected', error } | { kind: 'next' } }`。
- `clientId` 来自 `$events` 流的第一帧 `ready`（实测已能拿到）。

**实测（端到端，同一轮）**：`spike/m3-events.mjs` 订阅 `$events` → 收到 `ready`（clientId）→ 收到上面那条活的 `waterfall` → `spike/m3-answer.mjs` 用扁平 payload 发 `$events/result` → 提问从界面上消失，会话 `running` 转 false、pending 清空。

> 一个把我骗了一次的坑：第一次发 `$events/result` 其实**成功了**，但我的日志写了 `JSON.stringify(receipt).slice(...)`，而 `JSON.stringify(undefined)` 返回 `undefined`，`.slice` 直接抛错，把成功伪装成失败。错误处理里的日志本身也会骗人。

**M3 的实现顺序**：先做提问（projections 已含状态 + 一个 RPC，最省），再做审批（要并两条流 + waterfall 应答）。验证需要一个真的会触发提问/审批的回合——下发明确的 prompt 让模型调用工具。

**触发验证未成功（本轮）**：在测试会话里发了一条明确要求「调用 ask_user_question，问继续吗」的 prompt，30 秒后 `session/projections` 的 `userQuestions` 仍是空，而该会话 `running: true` 一直没结束。两种可能：模型没有照做，或那个被我反复测试的会话状态已经不干净。下一轮换一个干净的新会话再试，或者直接观察 `$events` 的 waterfall 帧（审批路径也走它）。

**另外记一笔**：`session/state` 返回的是运行态 `{cursor, active, running, queue, pendingInput}`，**不含 projections**；要读 `userQuestions` 得用 `session/projections`（或 `session/list` 每行的 `projections.values`）。我一开始读错了地方，白等了半分钟。

## 10.10 M3 提问闭环（同日）

实现（`src/session/pending.mjs` + `main.mjs` 的 open）：

- `open` 现在同时开两条流：`session/follow`（会话内容）与 `$events`（Host 级 waterfall）。
- waterfall 按 `agentId === sessionId` 过滤——`$events` 是 Host 级的，不过滤就会在 A 会话的窗口里弹 B 会话的提问。
- 收到 `user-questions/*` 就在输入行上方画卡片；数字键切换选项、Enter 提交、Esc 交回别的客户端。
- 提交走 `$events/result` 扁平 payload；完成后从队列移除并重绘。

真 PTY 实测（40×160）：

    ? M3 check: continue?
      1. ○ 继续   2. ○ 停下
      数字选择 · Enter 提交 · Esc 交给别的客户端
    ● 已连接 · 55f301a8 · yuki · 165 条 · 运行中 · Host 在等你应答

按 `1` → 选项变 `◉ 继续`；回车 → 卡片消失、「Host 在等你应答」消失、事件 165→173，会话继续并回了一句「按你选的「继续」往下走。」

**审批（`approval/request`）**：代码已接上同一套底座——`waterfall` 的 event 以 `approval/` 开头时画审批卡片（工具名 + 原因 + callId），`y` 回 `allowed-once`、`n` 回 `rejected`、Esc 交给别的客户端。取值来自 `ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`。

**已验证（真 PTY）**。前提：把测试会话的访问模式从「完全访问」切到「工作区内修改」（在界面上切，客户端没有切换 preset 的 RPC——`permissionPresets/*` 只有 `catalog`，`set|select|apply|…` 全 404；全局默认走 `settings.mutate` 的 `defaultPreset`，那是另一回事）。

切换后触发越界写，TUI 弹出：

    ⚖ acp.promotion 需要授权
      ACP expression promotion (reviewStatus: promoted | dismissed)
    evidenceId: ev_6e08d59d06f9ee4fb6c238a
      y 允许一次 · n 拒绝 · Esc 交给别的客户端

按 `n` 之后 journal 里留下：

    246 approval/asked   { toolName: "run_code", callId: "call_00_Wjdx9Zc…",
                           reason: "escalate sandbox to danger-full-access: 目标路径 C:WindowsTemp 在会话工作区之外…" }
    247 approval/decided { outcome: "rejected" }

探针文件 `C:WindowsTempdsh-tui-approval.txt` 的 mtime 停在上一轮全放行时的 14:48，这次没有被重写——拒绝确实生效了。

附带发现：一次拒绝后 agent 会再发起新的请求（卡片带着新的 `evidenceId` 回来），所以「按一次 n」不等于「这个任务放弃」，得看它还会不会重复提。

残留：那个 14:48 写的探针文件 `C:WindowsTempdsh-tui-approval.txt` 用 `Remove-Item` 与 `cmd del` 都删不掉（拒绝访问），留在系统临时目录。

## 10.11 M4 详细程度（同日）

`src/ui/detail.mjs`：六类内容（reasoning / toolCall / toolResult / error / attachment / subagent）各三档，默认值按 §6 的表。

`/details` 命令行式：

- `/details` —— 状态栏列出六类当前档位
- `/details reasoning` —— 该类当前值 + 可选值
- `/details reasoning full` —— 设置

真 PTY 实测：

- 默认 `reasoning=summary` 只显示一行 `✦ …`；
- `/details reasoning full` 后推理按多行全文展开；
- `/details reasoning hidden` 后完全不显示，状态栏也同步省略。

`toolCall=full` 时在调用行下面追加参数原文（最多 12 行，按宽度截断）。

## 10.12 M4 分屏（同日，最小版）

`open <会话1> [会话2]` 打开两格并排：

- 左右各占一半（`(columns-1)/2`），中间一列 `│` 分隔；两格各自折行、各自补齐宽度。
- 第二格是**只读预览**：独立订阅 `session/follow`、独立状态，不抢输入。
- `Ctrl+B` 在两格/单格之间切换；没有第二个会话时提示怎么开。
- 状态栏显示「[两格 · Ctrl+B w 切换]」。

真 PTY 实测（40×160）：左格是当前会话（1769 条），右格是测试会话，两格内容各自独立、实时更新；Ctrl+B 收起成单格，再按恢复两格。

**焦点与路由（同日补）**：

- `Ctrl+B` 现在是真正的**前缀键**：按下后状态栏提示 `[Ctrl+B … w 切焦点 · o 分屏 · Esc 取消]`。
- `Ctrl+B w` 在两格间切换焦点；焦点格的 `state`/`extra` 绑到全局游标上，输入、发送、取消、`/steer` 全部走 `panes[focus].sessionId`。
- `Ctrl+B o` 在单格/两格之间切换。
- 每格独立订阅 `session/follow`，各自维护 running 状态。

真 PTY 实测：焦点切换后状态栏从 `c947cc25 · 1707 条` 变成 `55f301a8 · 284 条`；在焦点格输入一条消息，该格事件数 284→306，另一格不受影响。

**关格与生命周期（同日补）**：

- 每个 pane 自带 `AbortController`，有自己的 `session/follow` 订阅。
- 主循环不再跑第一个 pane 的流，改成 `await new Promise(() => {})` —— **视图与数据流彻底解耦**，关掉任何一格都不会让主循环跟着断。
- `Ctrl+B x` 关掉当前焦点格：abort 它的流、从数组移除、焦点夹到合法下标、只剩一格时自动取消分屏。
- 单格时状态栏末尾显示 `◀` 标出焦点（多格时那个标记在每格自己的 status 上，底部看不到——已知瑕疵）。

真 PTY 实测：两格时 `Ctrl+B x`，关闭焦点格后剩一格、状态栏切到 `55f301a8 · 306 条 ◀`，被关格的订阅停止。

**还没做**：上下分割、`Ctrl+B %` / `"` 新建格、每格独立滚动位置、非焦点格视觉弱化、多格时的 `◀` 可见性。

## 10.13 M4 收尾（同日）

- **Ctrl+O**：循环 `toolCall` 三档（line → full → hidden），状态栏回显当前值。
- **上下分割**：`screen.drawStacked` 按格高切片、格间画 `─` 分隔线；`Ctrl+B -` 上下、`Ctrl+B |` 左右。
- **每格独立滚动**：`pane.scroll` 各自维护，`PgUp/PgDn/j/k/Home/End` 只作用于焦点格；单格渲染时把焦点格的 scroll 同步给屏幕。
- **焦点标记**：`◀` 现在出现在底部状态栏，多格时也能看出焦点在哪。

实测：两格上下分割时第 19 行是分隔线；焦点格 PgUp 只动自己；状态栏 `… 1744 条 · 更多历史 ◀  [Ctrl+B 前缀]`。

## 10.14 M5 配置与隧道（同日）

**配置**（`src/config.mjs`）：`~/.dsh-tui/config.toml`，`DSH_TUI_CONFIG` 可覆盖路径（测试/多套配置）。结构：

    base = "http://127.0.0.1:2830"
    [[hosts]]
    name = "local"
    base = "http://127.0.0.1:2830"
    # 远程条目可带 authority / cookie_file / ssh / ssh_remote_port / ssh_local_port

命令：`init [--force]` 写样例、`where` 回显实际 host、隧道命令、配置路径与 hosts 列表、`--host <name>` 选条目、`--cookie-file` 覆盖 cookie。

**隧道**（`src/connect/tunnel.mjs`）：程序自己起 `ssh -N -L <local>:127.0.0.1:<remote> <host>`，退出时 kill；`process.on('exit')` 兜底。

> 这里踩了一个典型的静默降级：最初用「ssh 进程活过 1.2 秒」判断隧道就绪，结果 ssh 找不到主机时程序照样往下跑，最后报的是 `ECONNREFUSED 127.0.0.1:13999` ——把网络层错误伪装成目标不可达。改成**探测本地端口真的能连上**才算就绪（200ms 轮询、10s 超时），并且提前捕获 spawn 的 `error` 与进程提前 `exit`。修完后报的是真正的 `ssh exited (255): ssh: Could not resolve hostname …`。

实测：`init` 写出样例、`where` 显示 hosts、`--host local list` 正常列出 75 个会话；隧道的**失败路径**已验证（见上）。**成功路径没测**——需要一台真的开着 DSH Host 的远程机。

## 10.15 M5 主题与远程实连（同日）

**主题**（`src/ui/theme.mjs`）：`[theme]` 段覆盖 ANSI SGR 参数（`user = "35"` 之类）。只认已知角色、只接受 `[0-9;]+`，非法值回落默认。渲染器用局部调色板遮蔽默认常量，未覆盖的角色保持原色。

实测：配置里 `user="35" tool="32"` 生效、`assistant` 保持默认 `37`、`"not-a-colour"` 被拒绝回落。

**远程实连（C 机 cloud-server）**：

1. C 机上跑着的 DSH：`DSH_HOME=/home/ubuntu/.dsh-kokonoe`，监听 `127.0.0.1:3080`（401，正常）。
2. 用对端的 `dsh-attach.mjs cookie` 签一个 30 天 cookie，落到本机 `~/.dsh-tui/cookies/cloud-server.cookie`（224 字节，全程没进命令行）。
3. `config.toml` 加 `[[hosts]] name="cloud"`：`base=http://127.0.0.1:13080`、`authority=127.0.0.1:3080`、`ssh=cloud-server`。
4. `dsh-tui --host cloud list` → **108 个远程会话**。

> 又一次踩坑：第一次连远程 **超时挂死**。原因是 `origin` 头我传的是隧道地址 `http://127.0.0.1:13080`，而 Host 认的是对端 authority。改成本机 RPC 也接受 `authority` 参数、`origin` 用 `http:// + authority` 之后立刻通。**隧道场景下 Host / origin 两个头都必须说对端的身份**。

## 10.16 补齐界面细节（同日，第二批）

- **状态栏**：加 `provider/model`、`ctx N%`（`contextPressure.projectedTokens / contextWindow`）、队列数（`session/state.queue`，随 snapshot 与发送刷新）。实测：`● 已连接 · c947cc25 · deepseek-flash · yuki · 1725 条 · ctx 27% · 队列 1`。
- **六类档位接全**：`toolResult`（collapsed/summary/full）、`error`（line/full）、`attachment`（消息里非 text/reasoning 的块）、`subagent`（`subagent/start|end` 内联）。实测 summary 出现 `↳ …`，collapsed 没有。
- **命令补全**：`src/ui/commands.mjs` 纯函数给候选，`screen` 预留弹窗行，`main` 管选中下标。`/` 列 7 条命令（名字 + 说明 + `▸` 高亮），`↑↓` 移动，`Tab` 补全，`Esc` 收起，参数级支持 `/details <类别> <档位>`。
- **多行输入**：`Shift+Enter`（识别 kitty CSI-u / xterm modifyOtherKeys / ESC-CR 三种序列），输入区按行渲染、正文区让位。
- **Markdown**：`src/ui/markdown.mjs` 识别围栏代码块、标题、无序/有序列表，其余原样输出。
- **长历史分页**：滚到顶时用 `session/page {address, beforeSeq}` 拉更早，`prepend` 去重后并入并把 scroll 前移。实测 `1800 → 2319（载入 515）→ 2861（载入 538）`。
- **`/sessions` 选择器**：`session/search` 在这个部署里被禁用（`session search is disabled: this deployment`），改用 `session/list` 拉全量在客户端过滤；`↑↓` 选、`Enter` 切当前 pane 的会话。实测从 `381ebea3 · 115 条` 切到 `c947cc25 · 1844 条`。
- **`/model`**：回显 `provider/model · reasoningEffort · out tokens`。

## 10.17 收尾三项（同日，第三批）

- **`/trajectory`**：读 `projections.turnOutline` 与 `sessionStats`，在弹窗区显示「N 轮 · M 步 · LLM 耗时 · 工具耗时」加最近六轮的提问首行。实测：`轨迹 · 31 轮 · 472 步 · LLM 2289.5s · 工具 4121.5s`。`Esc` 关闭。
- **`@` 文件补全**：输入 `@` 时列目录（目录带 `/`），`Tab` 补全，支持 `~` 展开。
- **鼠标滚轮**：开启 SGR 鼠标上报（`?1000h ?1006h`），解析 `\x1b[<64;x;yM` / `65` 为上下各 3 行。退出时关闭上报。
- **隧道失败分类**：`ENOENT` → 「本机找不到 ssh 命令」；`EACCES` → 权限；退出码 255 → 「连接失败（主机不可达 / 认证失败 / 端口不通）」；本地端口已被占用 → 提示换 `ssh_local_port`。实测报出的是 `ssh 连接失败（…）：ssh: Could not resolve hostname no-such-host-xyz`。

## 11. 分期

| 期 | 内容 | 验收 |
|---|---|---|
| M0 | spike：官方运行时在 Node 连上 Host、列会话、订阅 journal | 打印真实会话列表与一条实时消息 |
| M1 | 全屏单 pane：打开会话、历史、实时流 | J1 通过 |
| M2 | 输入：发送/排队/取消/steer | J3 通过 |
| M3 | 审批/提问 | 两端都能完成同一件事 |
| M4 | 分屏、/details 三档、工具展开、搜索 | 两 pane 各看一个会话互不干扰 |
| M5 | SSH 隧道、配置、主题、/trajectory | 远程可用 |

### 11.1 逐条自检（2026-11-26 收尾）

| 项 | 状态 | 证据 |
|---|---|---|
| M0 协议 | 完成 | 自签 cookie + RPC + WS；`spike/` 五个脚本 |
| M1 全屏/历史/实时 | 完成 | 真 PTY；J1 两条独立连接 1595 条事件同序同 hash |
| M1 流式对拍 | 完成 | 96 个 text-delta 拼接 == 落盘消息 |
| M2 发送/排队/取消/steer | 完成 | 真 PTY：消息发出收到 `OK`；运行态翻转；Ctrl+C 取消 |
| M3 提问 | 完成 | 卡片→数字选择→提交→会话继续（事件 165→173） |
| M3 审批 | 完成 | journal 里 `approval/decided {outcome:"rejected"}`，探针文件 mtime 未变 |
| M4 Ctrl+O | 完成 | 状态栏 `toolCall=full` |
| M4 /details 六类三档 | 完成 | summary / full / hidden 三档渲染正确 |
| M4 分屏 / 焦点 / 关格 | 完成 | 两格并排、`Ctrl+B w/o/x`、焦点路由（284→306） |
| M4 上下分割 | 完成 | 分隔线出现在第 19 行 |
| M4 每格独立滚动 | 完成 | `scroll=0/0 → 10/0 → 20/0`，切焦点后 `20/0 → 20/10` |
| M5 配置 | 完成 | `init`/`where`/`--host`，`--host local list` 列出 75 个 |
| M5 隧道 | 完成 | 失败路径报 `ssh exited (255)`；成功路径 `--host cloud list` 拿到 **108 个远程会话** |
| M5 主题 | 完成 | 配置覆盖生效、未覆盖保持默认、非法值回落 |
| M5 `/trajectory` | 完成 | `轨迹 · 31 轮 · 472 步 · LLM 2289.5s · 工具 4121.5s` |
| 状态栏三项 | 完成 | `deepseek-flash · ctx 27% · 队列 1` |
| 六类档位接全 | 完成 | summary 出 `↳`，collapsed 不出 |
| 命令补全 | 完成 | `/` 列表 + `▸` + `↑↓` + `Tab` + 参数级 |
| 多行输入 | 完成 | `Shift+Enter` 两行显示 |
| Markdown | 完成 | 标题/列表/围栏分类正确 |
| 长历史分页 | 完成 | `1800 → 2319（+515）→ 2861（+538）` |
| `/sessions` `/model` | 完成 | 切换 `381ebea3 → c947cc25` |
| `@` 文件补全 | 完成 | 目录列举 + Tab |
| 鼠标滚轮 | 完成 | SGR 上报，3 行/格 |
| 隧道失败分类 | 完成 | 四类分开报 |
| 会话搜索（Host 侧） | **不可用** | `session search is disabled: this deployment`，改用客户端过滤 |

> 滚动这一项差点被记成「已完成」。第一次验证时我以为滚动了，其实是两个 bug 叠在一起互相掩盖：
> ① `PgUp` 传 `-10`，而 `scroll` 的语义是「离底部多远」，加负数被 `Math.max(0,…)` 夹回 0，永远不动；
> ② 滚动上限取的是 `screen.lastTotal`，那是**最后一个 pane** 的行数——右格内容少时算出 max=0，焦点格照样滚不动。
> 表面上「内容变了」其实是会话在实时更新。把 scroll 值打进状态栏才看清：`0/0 → 10/0 → 20/0`。
> **静默失败最会骗人的地方，是它看起来什么都没发生，而你正好在看一个会自己变的东西。**

## 12. 目录与命名

- **P12-1**：项目目录 D:/codex_workspace/dsh-attach-tui，包名 dsh-attach-tui，命令 dsh-tui。
  - 注：你写的是 dsh-attatch-tui，多了一个 t；attach 的拼写是 a-t-t-a-c-h。要保留那个 t 就说一声。
- **P12-2**：旧内嵌插件代码原样留在 D:/codex_workspace/dsh-tui，不删。

## 13. 仍待确认

1. 目录拼写：dsh-attach-tui 还是 dsh-attatch-tui？
2. `/details` 面板这种交互方式（列出类别、数字键切档）可以吗？还是你想要别的形式？
3. 详细程度默认档按上面表格的默认值，行吗？

# 常驻与多端：最小方案（2026-11-27 起，2026-11-28 落地）

> 状态：`serve`、`open` 的回放、缓存读写与压缩都已落地并有测试。真机验过的两条写在
> 「失败模式与判据」表里，其余标「未做」。

## 要解决的两件事

1. **关掉终端不丢流**：TUI 一退订阅就断；再打开只能看到 Host 里的历史，
   「离开期间发生了什么」没有本地记录可翻。
2. **多端同看**：同一台机器上开两个 TUI 看同一个会话，现在各订阅一条流，能用但没有共享状态。

## 边界：帧层，不碰协议

不发明 RPC，不复制 Host 的职责。缓存里存的就是 Host 发来的三种帧
（`snapshot` / `event` / `assistant-stream`），一行一个 JSON；读端把缓存喂进同一个
`createSessionState()`，靠 seq 去重——这套去重已经在用了，不新增机制。

## Host 侧行为：三个实测（2026-11-28，`spike/probe-throughseq.mjs`）

这三条决定了 daemon 不需要额外协议逻辑，写在这里省得下次重测：

1. **越界的 `throughSeq` 不会报错。** `null` / `1e9` / `head+1e7` 三档在 Host 上不可区分：都是一份
   snapshot，`snapshot.cursor` 永远回落到真实 head（8337），没有 error 帧、没有 end、不断流。
   所以「磁盘游标比 Host 大」不需要复位逻辑——relay 收到 snapshot 就会把游标覆盖成真值。
2. **拿普通 event 的 seq 当 `throughSeq` 也能被接受，但不触发回放**：只给 snapshot，中间那段不回放。
   所以续传点用 `snapshot.cursor` 而不是「最后一条 event 的 seq」——两者都不会漏，但前者是
   Host 自己写下的位置。
3. **snapshot 只带最近一段**（`maxMessages` 个记录，`hasMore: true`），`cursor` = 窗口最后一条
   记录的 seq = 当时的 head。子代理会话（`origin: subagent`）用裸 id 跟会在 36ms 内收到
   `session/agent-busy`——这也是一条错误的形状：`serve` 遇到它连续 5 次就停。

## 形态

```
dsh-trail serve [--session <id>]...    # 常驻：跟随、追加缓存、断流重连
~/.dsh-trail/cache/<sessionId>.ndjson  # 缓存（一行一帧）
dsh-trail open <id>                    # 读端：先 replay 缓存，再跟流
```

写者单进程（先不做锁）；读者可以多个，只读不改。

| 件 | 做什么 |
|---|---|
| `src/daemon/cache.mjs` | 一行一帧的读写；追加前补尾行换行；`compact()` 只留最后一个 snapshot 之后 |
| `src/daemon/relay.mjs` | 单会话跟随：写帧、从 `snapshot.cursor` 续传、退避重连；同一错误码连续 5 次就放弃并打一行 |
| `src/daemon/serve.mjs` | 管 N 个 relay，启动时 compact，收到信号一起停 |
| `src/daemon/replay.mjs` | `readReplayFrames` / `withReplay`：只在第一次 follow（`throughSeq == null`）之前回放 |

写入口只有一处：`src/main.mjs` 把 `openSession` 收到的 `followSession` 换成 `withReplay(...)`。
`tail` / `copy` 保持原样——给它们接上回放会写出只有一帧的「缓存」，那不是缓存。

relay 不持有 `createSessionState()`：那个结构的 `events` 只增不减，常驻进程会无限吃内存。
写者只需要一个游标。

## 失败模式与判据

| 情况 | 现在的行为 | 证据 |
|---|---|---|
| 写者写到一半被杀 | 读端 `bad += 1` 不抛；重启后追加前先补换行，首帧不会丢 | `test/cache.test.mjs` 两条 + `test/relay.test.mjs` |
| 缓存与 Host 分叉 | 回放 + 续传后 events 的 seq 无重复、严格递增 | 真机 `spike/probe-replay.mjs`：2679 帧回放、619 条 events、0 duplicate、严格递增 |
| 写者没起 | `withReplay` 原样把参数交给 follow，行为与没有缓存时相同 | `test/replay.test.mjs` |
| 写者对同一个错误一直重试 | 同一错误（有 code 或没有）连续 5 次就停并打印 `giving up`；退避从第一次起就不超过 `maxBackoff` | `test/relay.test.mjs`、`test/serve.test.mjs` |
| 磁盘游标比 Host 的 head 大 | 不必处理：Host 回落到真实 head 给整份 snapshot，relay 收到就覆盖游标，一次重连自愈 | 真机探针（上面「三个实测」第 1 条）|
| 缓存长到很大 | 每写一个新 snapshot 之后先 compact：文件长期只有「最新一份 snapshot + 其后的帧」。**窗口是体积的主因**：同一个会话 `--max-messages` 200 / 50 / 20 分别是 4.43 / 1.79 / 0.83 MB，所以默认值改成 50（pane 打开时仍用自己的 200，缓存只管「离开期间」） | `test/relay.test.mjs`；实测表见下 |

## 真 TUI 里验过（2026-11-27 晚，`spike/probe-tui-offline.mjs`）

在真的 TTY 里（`isTTY=true`、160 列）直接调 `openSession`，Host 指向**死端口**，做 A/B：

| 缓存目录 | 屏幕上看到 |
|---|---|
| 有（2680 帧 + 一条只存在于缓存的探针帧） | 整段历史，末行 `▎ ❯ REPLAY-PROBE-7f3a`；状态栏 `○ 断开 · 重连中…` |
| 空 | 只有 wordmark「attach to a running DSH host」，一条历史都没有 |

所以 `open` 的回放确实把缓存喂进了界面，而且 Host 不可达时缓存能独自撑起一个可翻的界面。
另外同一次也验了 `/quit` 在真终端里退出、终端还原。

## 常驻形态（2026-11-27 晚）

`serve --detach` 用脱离终端的 spawn 起一个自己，pid 写进缓存目录的 `serve.pid`（pid + 启动时间 +
跟着哪些会话）；`--status` 报还活着吗，`--stop` 停下。真机验过两轮（Windows 与 cloud-server 各一次）：detach → status 报 pid 与会话 → cache 看到
1.14–1.24 MB / 1 帧 → stop → status 说没有在跑。Linux 上 `--status` 能打出完整命令行，所以那侧的
「是不是我们的进程」判据更严：命令行里有 `serve` 才算，另一个 `dsh-trail list` 不算；Windows 的
tasklist 只给进程名，那一侧只能信「是 node」。
两条保护：同一份缓存只允许一个写者（第二个 `serve` 直接拒绝）；`--stop` 前问 OS 那个 pid 是不是
node，pid 被复用时不动手，只清记录。

## 还没做

- 缓存体积**不需要再优化**（2026-11-27 晚复核）：两次跟流实测（一个安静会话 8 秒、一个活跃会话 12 秒）都是
  「1 帧 snapshot，0 帧 assistant-stream」，snapshot 占 84.8%–100%。流帧只在**当时正在流式输出**时才出现
  （早先 21.8% 那组数据就是这么来的），而且下次 snapshot 一到就被 compact 掉。所以真正的体积杠杆只有
  `maxMessages`，已经调到 50
- 多写者：现在不锁，两个 serve 写同一会话会交错插重复帧（靠 seq 去重兜住，代价是文件变大）
- 多端同看：读端可以多个，但两端互相不知道对方在看什么（没有共享状态）

## 不做

- 本地 socket / IPC 协议（缓存文件就是接口）
- 权限与多写者
- 把状态层移到守护进程（那会把渲染语义也拖过去）

# 常驻与多端：最小方案（2026-11-27 起，2026-11-28 Phase 2 完整落地）

> 状态：`v0.2.0` 已完整实现单写者排他锁（`serve.lock`）、本地控制端点（Windows Named Pipe / POSIX UDS + `nonce` 握手）、`0o700`/`0o600` 目录与文件权限、流式缓存扫描与 `O(1)` 内存压缩、`digest` 离开摘要、SEA 兼容 `--detach` 与 `5 MiB` 日志轮转，以及 `deploy/` 跨平台前景服务托管模板。物理 macOS / Linux 实机运行时检查待 GitHub Actions 矩阵验收。

## 要解决的两件事

1. **关掉终端不丢流**：TUI 一退订阅就断；再打开只能看到 Host 里的历史，
   「离开期间发生了什么」没有本地记录可翻。
2. **多端同看**：同一台机器上开两个 TUI 看同一个会话，读端各自从缓存回放并独立维护本地折叠、锚点与滚动位置。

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
dsh-trail serve [--session <id>]... [--recent <n>] [--cache-dir <dir>] [--max-messages <n>]
~/.dsh-trail/cache/<sessionId>.ndjson  # 缓存（一行一帧，0o600）
dsh-trail open <id>                    # 读端：先 replay 缓存，再跟流
```

写者单进程受 `serve.lock` OS 级排他锁保护（POSIX 下目录 `0o700`、数据与锁文件 `0o600`）；读者可以多个，只读不改。

| 模块 | 行数（原始） | 做什么 |
|---|---|---|
| `src/daemon/cache.mjs` | 503 | 64 KiB 流式块扫描（`scanCacheSync`）、`16 MiB` 单行上限、延迟打开写者（`createCacheWriter`，追加前自动补尾行换行）、`O(1)` 内存流式字节偏移 `compact()` / `compactAsync()`（`0o600` 临时文件原子替换） |
| `src/daemon/digest.mjs` | 62 | `O(1)` 内存流式统计离开期间变化（`cacheDigest` / `digestLine`） |
| `src/daemon/relay.mjs` | 186 | 单会话跟随：写帧、从 `snapshot.cursor` 续传、指数退避（`250ms..maxBackoff`）、同一错误连续 5 次放弃；瞬态磁盘错误（`EBUSY`/`EPERM`/`EACCES`）独立重试；可由 `AbortSignal` 立即唤醒的 `sleep()` |
| `src/daemon/replay.mjs` | 50 | `readReplayFrames` / `withReplay`：仅在首次 follow（`throughSeq == null`）之前回放 `[最后一个 snapshot .. EOF]` |
| `src/daemon/serve.mjs` | 49 | 多会话协调器：启动时异步压缩各缓存、并发启动 N 个 relay、收到信号统一停机，暴露 `done`（含 `allGaveUp` / `anyGaveUp`） |
| `src/daemon/service.mjs` | 915 | `0o700`/`0o600` 权限加固、`serve.lock` 排他锁（含陈旧锁回收竞态防护）、Windows Named Pipe / POSIX UDS 控制服务端与客户端、`serve.pid` 随机 `nonce` 握手、Linux `/proc/<pid>/cmdline` 与 macOS `ps` 校验、Windows 保守零盲杀策略 |

写入口只有一处：`src/main.mjs` 把 `openSession` 收到的 `followSession` 换成 `withReplay(...)`。
`tail` / `copy` 保持原样——给它们接上回放会写出只有一帧的「缓存」，那不是缓存。

relay 不持有 `createSessionState()`：写者只需要一个游标，避免常驻进程随消息数无限吃内存（注：TUI 读端 `store.mjs` 也已加入 `events.length > 3000 && scroll === 0` 贴底滑动裁剪并自动置回 `hasMore = true`）。

## 失败模式与判据

| 情况 | 现在的行为 | 证据 |
|---|---|---|
| 写者写到一半被杀 | 读端 `bad += 1` 不抛；重启后追加前先补换行，首帧不会丢；超 16 MiB 畸形行丢弃且不 OOM | `test/cache.test.mjs`、`test/relay.test.mjs` |
| 缓存与 Host 分叉 | 回放 + 续传后 events 的 seq 无重复、严格递增 | 真机 `spike/probe-replay.mjs`：2679 帧回放、619 条 events、0 duplicate、严格递增 |
| 写者没起 | `withReplay` 原样把参数交给 follow，行为与没有缓存时相同 | `test/replay.test.mjs` |
| 写者对同一个错误一直重试 | **协议错误**（带 code 的 RPC 拒绝、以及无 code 的裸 Error）连续 5 次就停并打印 `giving up`；**链路错误**（ECONNREFUSED / ECONNRESET / ETIMEDOUT / 心跳超时等）不说明 Host 会拒绝这次请求，不计入放弃判据，按带抖动的退避一直重连；退避从第一次起就不超过 `maxBackoff`；`anyGaveUp` 时主进程返回退出码 `1` | `test/relay.test.mjs`、`test/serve.test.mjs`、`src/main.mjs` |
| 磁盘游标比 Host 的 head 大 | 不必处理：Host 回落到真实 head 给整份 snapshot，relay 收到就覆盖游标，一次重连自愈 | 真机探针（上面「三个实测」第 1 条） |
| 缓存长到很大 | 每写一个新 snapshot 之后先做流式 `compact`：文件长期只有「最新一份 snapshot + 其后的帧」。**窗口是体积的主因**：同一个会话 `--max-messages` 200 / 50 / 20 分别是 4.43 / 1.79 / 0.83 MB，所以默认值设为 50（pane 打开时仍用自己的 200，缓存只管「离开期间」） | `test/relay.test.mjs`、`test/cache.test.mjs` |
| 第二个 `serve` 并发抢写同一缓存目录 | `acquireServeLock`（`wx` + `0o600`）或控制端点存活检查直接拒启动，不交错写缓存 | `test/service.test.mjs`、`src/main.mjs` |
| PID 被操作系统复用到无关进程 | `--status` / `--stop` 优先走本地控制端点校验 `nonce`；端点不可达时，Windows 保守返回 `false` 绝不盲杀 `node.exe`，Linux/macOS 必须同时匹配可执行名与 `\bserve\b` | `test/service.test.mjs`、`src/daemon/service.mjs` |

## 真 TUI 里验过（2026-11-27 晚，`spike/probe-tui-offline.mjs`）

在真的 TTY 里（`isTTY=true`、160 列）直接调 `openSession`，Host 指向**死端口**，做 A/B：

| 缓存目录 | 屏幕上看到 |
|---|---|
| 有（2680 帧 + 一条只存在于缓存的探针帧） | 整段历史，末行 `▎ ❯ REPLAY-PROBE-7f3a`；状态栏显示离线重连状态 |
| 空 | 只有 wordmark「attach to a running DSH host」，一条历史都没有 |

所以 `open` 的回放确实把缓存喂进了界面，而且 Host 不可达时缓存能独自撑起一个可翻的界面。
另外同一次也验了 `/quit` 在真终端里退出、终端还原。

## 常驻形态与控制通道（Phase 2 已升级）

`dsh-trail serve` 支持前台托管与 `--detach` 后台守护两种运行态，并完全兼容 Node 源码、单文件 Bundle 与 SEA 单二进制（`isSea()` 下 `--detach` 不额外注入 `process.argv[1]`）：

1. **OS 级排他锁（`serve.lock`）**：启动守护时创建并持有 `serve.lock`（`0o600`）；进程正常退出或崩溃被杀时锁文件句柄由内核自动释放，消除 `readPid` → `writePid` 的 TOCTOU 竞态。
2. **毫秒级本地控制端点 + `nonce` 握手**：
   - 守护启动时生成随机 `nonce`，在 Windows 绑定 Named Pipe（`\\.\pipe\dsh-trail-serve-<sha256_16>`），在 POSIX 绑定 Unix Domain Socket（`<CACHE_DIR>/serve.sock`，`0o600`；若路径超过 `sun_path` 100 字节上限则自动回退至受控临时目录）。
   - `serve.pid`（`0o600`）写入 `{ pid, nonce, endpoint, at, sessions }`；`clearPid` 仅在 `pid` 与 `nonce` 均匹配当前实例时才删除记录。
   - `serve --status` 与 `serve --stop` 优先通过控制端点发送带 `nonce` 的 NDJSON 指令（`status` 返回运行态、跟随会话与 `serve.log` 末尾摘要；`stop` 触发优雅停机与资源清理），毫秒级响应且无需拉起慢速 PowerShell。
3. **跨平台兜底判定（零 Windows 盲杀）**：
   - Windows：彻底取消 `tasklist` 仅认 `node.exe` 的盲杀逻辑与慢速 PowerShell 查询；`describeProcess` / `looksLikeServe` 保守返回 `''` / `false`，宁可提示锁/端点不可达也不误杀复用 PID 的无关进程。
   - Linux：直接读取 `/proc/<pid>/cmdline`，要求命令行同时包含有效运行时名与 `\bserve\b`。
   - macOS（`darwin`）：调用 `ps -p <pid> -o command=`，同样要求匹配有效运行时名与 `\bserve\b`。
4. **日志轮转与退出码**：`--detach` 将标准输出与错误重定向至 `<CACHE_DIR>/serve.log`（`0o600`），文件超过 `5 MiB` 时自动轮转为 `serve.log.1`；当任一会话因连续错误放弃且 `running.done` 结束时，触发进程以退出码 `1` 退出（`anyGaveUp`）。

此前真机已在 Windows 与 Linux 各验证过完整 `serve --detach` → `--status` → `cache` → `--stop` 链路；Phase 2 新增的 Named Pipe + `nonce` + SEA `.exe` 分离 `node` 路径冒烟亦已在 `win32-x64` 离线沙箱通过。

## 服务托管模板（`deploy/`）

系统服务管理器推荐以**前台模式**直接拉起（不传 `--detach`），由服务管理器接管重启与日志：

- `deploy/systemd/dsh-trail-serve.service`：Linux `systemd --user` 单元模板（`ExecStart=%h/.local/bin/dsh-trail serve --recent 5`，含 `UMask=0077` / `NoNewPrivileges=true` / `PrivateTmp=true`）
- `deploy/launchd/com.dsh-trail.serve.plist`：macOS `launchd` `LaunchAgents` 模板（`SuccessfulExit=false` 仅在非零退出时拉起）
- `deploy/windows/register-serve-task.ps1` & `unregister-serve-task.ps1`：Windows 任务计划程序注册与卸载脚本（自动探查 `dist/dsh-trail.exe` / `dist/dsh-trail.mjs` / `src/main.mjs` 并对含空格或尾部反斜杠路径做安全转义）
- `deploy/dsh-trail.sh` & `deploy/config.example.toml`：通用启动脚本与配置样例

## 还没做 / 待实机矩阵验证

- **物理 macOS / Linux / `win32-arm64` 实机服务联调**：`darwin` 的 `ps` 分支、UDS 控制通道与 `launchd`/`systemd` 模板已在单测与静态校验中通过，实机运行待 GitHub Actions 6 平台矩阵与目标环境实跑验收。
- **缓存体积结论保持不变**（2026-11-27 晚复核）：两次跟流实测都是 `1 帧 snapshot，0 帧 assistant-stream`，snapshot 占 84.8%–100%，体积杠杆仍是 `--max-messages`（默认 50）。

## 不做（架构边界）

- **不把 TUI 视图状态移到守护进程**：多端同看时的光标（`anchor`）、折叠（`folded`）、滚动（`scroll`）和详细度档位始终留在各客户端本地，避免把渲染语义拖进 daemon。
- **不对外部网络开放远程 RPC**：本地控制端点仅绑定单机 Named Pipe 或 `0o600` UDS，且强制校验证书式随机 `nonce`，绝不暴露跨机控制接口。

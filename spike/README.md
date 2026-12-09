# spike 记录

这些脚本是 M0 与早期性能/协议取证的现场脚本，不是产品代码。保留它们是因为协议细节、取证探针与微基准都在里面。

| 脚本 | 做了什么 |
|---|---|
| `_dbg-digest.mjs` | 用临时目录复现 `cachePath`/`appendFrame`/`cacheDigest`/`digestLine` 输出调试 |
| `fence.mjs` | 验证代码块围栏正则 ```` ```lang ```` 的捕获行为 |
| `m0-connection.mjs` | 用官方 client-connection 的 Node 入口 + 自签 cookie，调 `session/list` |
| `m0-e2e.mjs` | 新建会话 → prompt → 统计帧（`snapshot`、`event`、`assistant-stream`） |
| `m0-live.mjs` | 订阅一个运行中的会话若干秒，只统计帧类型 |
| `m0-shape.mjs` | 查看 `snapshot` 记录与 journal 事件的实际字段形状（截断输出） |
| `m0-stream.mjs` | 直连 WS `/api/remote.mux`，发 `session/follow`，接收 `snapshot` |
| `measure-frame.mjs` | 在 `200×60` CJK + SGR 场景下实测 `Screen` 帧绘制字节与耗时 |
| `measure-window.mjs` | 在 `160×50` 窗口下按不同行数压测 `Screen` 重绘窗口成本 |
| `perf.mjs` | 实连 Host 抓取会话并基准测量 `buildLines` 等渲染耗时 |
| `platform.mjs` | 临时写入 `config.toml` 检查 `loadConfig()` 对 `theme` 等字段的解析 |
| `probe-replay.mjs` | 把一份缓存喂进真 `createSessionState()`，再从 cursor 续传：报帧数、重复数、seq 是否严格递增 |
| `probe-steer.mjs` | 往一个正在跑的会话排两条消息，再看 `/queue` 的 steer 把 `placement` 和顺序改成什么（用完自己清空队列） |
| `probe-throughseq.mjs` | Host 对 `throughSeq` 的取值行为：`null` / `1e9` / `head+1e7`，以及拿普通 event 的 seq 当游标时会不会回放 |
| `probe-tui-offline.mjs` | 真 TTY 里直接开全屏界面，但 Host 指向死端口：验证缓存能否独自撑起离线界面 |
| `proj.mjs` | 调 `session/list` 查看条目字段键名与 `projections` 样本结构 |

运行方式：`node spike/<name>.mjs`，可选参数见各脚本头部。
`perf.mjs`、`proj.mjs`、`probe-replay.mjs`、`probe-throughseq.mjs`、`probe-steer.mjs` 使用 `DSH_TRAIL_BASE`（默认见各脚本头部）；除 `m0-e2e.mjs` 与 `probe-steer.mjs` 外均为只读或本地内存/临时目录脚本。

**依赖说明**：`m0-connection.mjs` 用了 `@deepseek-ai/cordis` 和 `@deepseek-ai/dsh-client-connection`，
只在 DSH 安装包的运行时里存在。其余 `m0-*` 脚本依赖 `ws`，项目 `npm install` 后即可直接跑。
`src/` 下的产品代码**不依赖任何 DSH 内部包**——这是刻意的：协议是我们自己实现的。

注意：`m0-e2e.mjs` 会新建一个真实会话并发一条真实模型消息（会消耗少量 token），跑完在界面上归档即可。

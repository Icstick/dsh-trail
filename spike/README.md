# spike 记录

这些脚本是 M0 的现场证据，不是产品代码。保留它们是因为协议细节都在里面。

| 脚本 | 做了什么 |
|---|---|
| m0-connection.mjs | 用官方 client-connection 的 Node 入口 + 自签 cookie，调 session/list，拿到 72 个会话 |
| m0-stream.mjs | 直连 WS /api/remote.mux，发 session/follow，收到 snapshot |
| m0-live.mjs | 订阅一个运行中的会话若干秒，统计帧类型 |
| m0-e2e.mjs | 新建会话 → prompt → 统计帧：snapshot×1、event×21、assistant-stream×10 |
| cleanup.mjs | 试探会话删除/归档的方法名（都不存在，未完成） |
| probe-render.mjs | 跟一个会话跑 buildLines，报「几行、几行真有字、60 行正文画得满几行」；只读 |
| probe-frame.mjs | 用真 Screen 画一帧到内存流，数写了多少行——差一行就说明正文被顶出屏幕 |
| probe-lines.mjs | 把每行原文和折行数打出来，查「是不是行里其实没字」 |
| probe-frame-grid.mjs | 把一帧按终端行序铺成纯文本网格，直接看内容落在第几行 |
| probe-replay.mjs | 把一份缓存喂进真 `createSessionState()`，再从 cursor 续传：报帧数、重复数、seq 是否严格递增 |
| probe-throughseq.mjs | Host 对 `throughSeq` 的取值行为：`null` / `1e9` / `head+1e7`，以及拿普通 event 的 seq 当游标时会不会回放 |
| probe-tui-offline.mjs | 真 TTY 里直接开全屏界面，但 Host 指向死端口：有缓存就画出缓存，没缓存就是空白——用它验「缓存能不能独自撑起一个界面」 |
| probe-steer.mjs | 往一个正在跑的会话排两条消息，再看 `/queue` 的 steer 把 `placement` 和顺序改成什么（用完自己清空队列） |

运行方式：node spike/<name>.mjs，可选参数见各脚本头部。
渲染探针（probe-\*）默认连 `http://127.0.0.1:13975`，用 `TRAIL_BASE` 改；只订阅不写入，
可以对着正在跑的会话用。
`probe-replay.mjs` 与 `probe-throughseq.mjs` 用 `DSH_TRAIL_BASE`；两个都是只读的
（回放探针读你给的缓存文件，游标探针只订阅）。

**依赖说明**：`m0-connection.mjs` 用了 `@deepseek-ai/cordis` 和 `@deepseek-ai/dsh-client-connection`，
只在 DSH 安装包的运行时里存在。要跑它，把项目 `node_modules` 临时指过去：

    cmd /c rmdir node_modules
    New-Item -ItemType Junction -Path node_modules -Target D:\codex_workspace\tmp\dsh-runtime\node_modules

其余脚本（m0-stream / m0-live / m0-e2e / m0-shape）只依赖 `ws`，项目 `npm install` 后即可直接跑。
`src/` 下的产品代码**不依赖任何 DSH 内部包**——这是刻意的：协议是我们自己实现的。

注意：m0-e2e.mjs 会新建一个真实会话并发一条真实模型消息（很便宜但会消耗 token），跑完在界面上归档即可。
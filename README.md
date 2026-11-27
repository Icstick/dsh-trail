# dsh-attach-tui

**安全边界（先读这段）**：这东西拿到的凭据等价于你在 Host 上的身份。**任何能认证到 `/api` 的人，都能做 Host 策略允许的任何事**——跑命令、读写文件、改配置。cookie 与密钥永远不进日志、命令行参数和错误信息；`--cookie-file` 只给路径，不给内容。别把它装到别人能登进来的机器上还留着长期 cookie。

---

连到你**正在跑的那个** DSH Host 的终端客户端。不是第二个 Host，是同一个：桌面版、Web 和它看到的是同一批会话、同一份 journal。

```
node src/main.mjs list                  # 75 个会话，运行中的标 ●
node src/main.mjs open <会话A> <会话B>   # 全屏，两格并排
node src/main.mjs tail <会话ID>          # 纯文本跟流，适合管道
```

## 它是什么

DSH 的 Web GUI 要浏览器。这个不用——任何终端，`ssh` 进去也能用。

数据来自 Host 的 `session/follow` 流（和 Web 完全同一条），所以内容和 Web 端逐条一致。M1 的 J1 判据就是这么验的：两条独立连接同时订阅同一会话，1595 条事件的 seq 序列、payload hash、opening cursor 全同。

## 装

需要 Node ≥ 22.19。

```
npm install
node src/main.mjs where     # 确认它找到了哪个 Host
```

认证用 `<DSH_HOME>/.credentials.yaml` 里 `client-connection/browser-session` 的密钥**离线自签** cookie。不读浏览器、不连网、不写任何东西出来。

## 键位

`Ctrl+B` 是前缀（和 tmux 一样）：

| 键 | 作用 |
|---|---|
| `Ctrl+B` `w` | 切焦点（多格时） |
| `Ctrl+B` `o` / `z` | 分屏开关 / 当前格全屏 |
| `Ctrl+B` `%` `\|` / `"` `-` | 左右分 / 上下分 |
| `Ctrl+B` `x` | 关掉当前格 |

其余：

| 键 | 作用 |
|---|---|
| `Enter` | 发送（空闲 = 新回合；运行中 = 排队下一轮） |
| `Shift+Enter` | 换行 |
| `Ctrl+C` | 取消当前轮 |
| `Ctrl+O` | 循环工具卡档位 |
| `Ctrl+U` / `Ctrl+D` | 清空输入 / 退出 |
| `PgUp/PgDn` `↑↓` `Home/End` `滚轮` | 滚动（每格独立） |
| `Tab` `↑↓` `Esc` | 命令补全：补全 / 选 / 收起 |

## 命令

输入 `/` 会弹命令板，带说明，方向键选，Tab 补全。

| 命令 | 作用 |
|---|---|
| `/details [类别] [档位]` | 六类内容各自三档（`reasoning` `toolCall` `toolResult` `error` `attachment` `subagent`） |
| `/steer` | 插话模式：回车插入当前轮，Esc 退出 |
| `/sessions [关键词]` | 选会话，Enter 切到当前格 |
| `/model` | 看 `provider/model · effort · out tokens` |
| `/trajectory` | 轮次轨迹 |
| `/help` `/quit` | 快捷键 / 退出 |

审批和提问会直接弹在输入行上方：提问用数字选、Enter 提交；审批按 `y` 允许一次、`n` 拒绝、`Esc` 交给别的客户端。

## 配置

`~/.dsh-tui/config.toml`（`node src/main.mjs init` 生成样例）：

```toml
base = "http://127.0.0.1:2830"

[[hosts]]
name = "local"
base = "http://127.0.0.1:2830"

# 远程：程序自己起 ssh 隧道，退出时收掉
[[hosts]]
name = "cloud"
base = "http://127.0.0.1:13080"
authority = "127.0.0.1:3080"          # 对端看到的身份，cookie 绑这个
cookie_file = "cookies/cloud.cookie"
ssh = "cloud-server"
ssh_remote_port = 3080
ssh_local_port = 13080

[theme]                                # ANSI SGR 参数，按角色覆盖
user = "36"
tool = "33"
```

`--host <名字>` 选条目，`--probe` 自动探 2830 / 19387 / 38080，`DSH_TUI_CONFIG` 换配置文件。

远程 cookie 由对端的 `dsh-attach.mjs cookie` 签，落到本地文件即可——**别贴进命令行**。

## 限制

- **不能删会话**：Host 没暴露 `session/delete|archive|remove`。
- **会话搜索**：本部署 `session/search` 被禁用，`/sessions` 改用 `session/list` 客户端过滤。
- 大历史按页加载（每页 60 条），滚到顶自动续。

## 结构

```
src/connect/   自签 cookie · node:http RPC · WS 流 · ssh 隧道
src/session/   store（只从 snapshot/event/assistant-stream 建状态）· pending（提问/审批）
src/ui/        width（CJK 宽度）· screen（全屏/分屏/滚动）· view · detail · markdown · theme · commands
src/verify/    j1（两条连接对拍）· stream2（流式拼接 == 落盘）
```

`src/` 不依赖任何 DSH 内部包，只用 `ws` 和 `smol-toml`——协议是自己实现的。

设计文档与实测记录：`docs/plan-20261126-attach-client.md`。

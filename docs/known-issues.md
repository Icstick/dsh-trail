# 已知问题

## 问题卡片接不了 —— DSH 的提问不走网络（2026-11-27 结论）

**现象**：agent 调 `ask_user_question`，dsh-trail 屏幕上没有卡片，
agent 收到 `{"answers":[{"id":"cat_or_dog","selected":["猫"]}]}` —— 自动选了第一个。

### 查过的地方

| 方向 | 结果 |
|---|---|
| `client/register` 等 12 个注册类 RPC | 全部 404 |
| `$questions` / `$answerer` 等 7 个流端点 | invalid endpoint |
| `$events` 流在提问期间 | 只有 `ready`，无 waterfall |
| `session/follow` 流在提问期间 | 只有 `assistant-stream`，无 waterfall |
| `session/projections` 的 `userQuestions` | 77 次采样全程 `{"active":[],"settled":[]}` |

### 根因

GUI 的提问 UI 在 **client 插件**里（`picker-native/client.js`，8.8 MB）。
里面的代码：

```js
const rejectionMessages = {
  ASK_ABORTED:  'ask_user_question was aborted before the user answered',
  ASK_TIMED_OUT:'ask_user_question timed out before the user answered'
}
function createWaterfallRequest(deadline, signal, onSettle) { ... }
```

它确实用 waterfall，但那是**插件进程内**的 waterfall（cordis 的 `ctx.waterfall`），
不是 WebSocket 上的帧。**提问根本没有广播到网络层。**

对比：审批走 `$events` 的 waterfall 帧，dsh-trail 能收到、能应答（已验证）。

### 结论

**这不是 dsh-trail 的 bug，是 DSH 的能力边界**：外部客户端拿不到提问请求。
要支持，只有两条路：

1. DSH 把提问也广播到 `$events`（宿主侧改动）
2. dsh-trail 变成进程内插件（就不再是「任何终端都能连」的客户端了，和最初目标冲突）

---

## 已解决

### 审批卡片（2026-11-27 跑通）

**前置**：`D:\DSH_workspace` 属主原来是 `BUILTIN\Administrators`，当前用户只有
`Authenticated Users:(M)`（有 Modify 无 WRITE_DAC），沙箱加 ACE 时
`SetNamedSecurityInfoW failed (Win32 5)`，**命令在执行前就失败**。

修法（管理员 PowerShell）：

```
icacls "D:\DSH_workspace" /setowner "NeoVox"
icacls "D:\DSH_workspace" /grant "NeoVox:(OI)(CI)F"
```

验证（session-8cb202ef）：`workspace-write` + `approval/policy: ask` → `approval/asked` × 3
→ 按 `y` → journal 三条 `allowed-once`。

### 新会话首屏「空白」—— 其实是顶部对齐（81892d2）

### 审批历史不渲染（0b577c5 / a050475）
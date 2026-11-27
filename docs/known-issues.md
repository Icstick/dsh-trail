# 已知问题

## 问题卡片（ask_user_question）在 dsh-trail 里不会弹（2026-11-27 发现）

**现象**：agent 调用 `ask_user_question` 后，dsh-trail 屏幕上没有卡片，
而 agent 收到的结果是 `{"answers":[{"id":"cat_or_dog","selected":["猫"]}]}` ——
**自动选了第一个选项**。

**排查**：

- 日志确认 agent 确实调用了工具：`tool/ptc-dispatch {name: "ask_user_question", arguments: {questions: [...]}}`
- 返回 `isError: false`，content 里就是那个默认答案
- **`$events` 流在这段时间只收到 `ready`，没有任何 `waterfall` 帧**

**结论**：审批（`approval/request`）走 `$events` 的 waterfall，
但提问走的是**工具调用**（`ask_user_question`），是同步的——
没有注册 answerer 时直接返回第一个选项。

**dsh-trail 缺的是**：把自己注册成 answerer 的能力。现在只监听了 waterfall，
所以审批能弹、提问不会弹。

**下一步**：查 DSH 里 `ask_user_question` 的实现，看它等的是哪个接口
（可能是 `$events/result` 之外的某个注册通道，或者某个 RPC）。

---

## 已解决

### 审批卡片 —— 已经跑通（2026-11-27）

**前置**：ACL 修好之后 `workspace-write` 才能用。

原来 `D:\DSH_workspace` 属主是 `BUILTIN\Administrators`，当前用户只有
`Authenticated Users:(M)` —— 有 Modify 但没有 `WRITE_DAC`，沙箱加 ACE 时
返回 `SetNamedSecurityInfoW failed (Win32 5)`，**命令在执行前就失败**。

修法（管理员 PowerShell）：

```
icacls "D:\DSH_workspace" /setowner "NeoVox"
icacls "D:\DSH_workspace" /grant "NeoVox:(OI)(CI)F"
```

**验证**（session-8cb202ef）：`workspace-write` + `approval/policy: ask`，
`tool/call` 正常、`approval/asked` × 3、按 `y` → journal 三条 `allowed-once`。

### 新会话首屏「空白」 —— 其实是顶部对齐（81892d2）

### 审批历史不渲染（0b577c5 / a050475）
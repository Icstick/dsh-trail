# 已知问题

（暂无）

---

## 已解决

### 问题卡片（2026-11-27 跑通，之前误判过一次）

**最终结论**：`ask_user_question` 通过 `$events` 流的 waterfall 广播，
`frame.event === 'user-questions/request'`，dsh-trail 能收、能显示、能应答。

**验证**（session-8cb202ef）：

```
$events → waterfall: user-questions/request
  {"questions":[{"id":"depart_now_2","question":"出发吗？",
                 "options":[{"label":"出发"},{"label":"等等"}]}]}

dsh-trail 卡片：? 出发吗？ / 1. ○ 出发  2. ○ 等等
按 1 → Enter

agent 收到：{"answers":[{"id":"depart_now_2","selected":["出发"]}]}
```

### 误判记录：为什么最开始说「接不了」

两次测试都设计错了：

1. **第一次**：发完消息直接等了 20 秒，然后**事后查历史** —— 没有监听流，
   只看到 `tool/ptc-dispatch` 里那个默认答案，就以为没广播。
2. **第二次**：开了 `$events` 但**只等 4 秒就 abort** —— 而 agent 要先思考再调工具，
   提问根本没在窗口内发生，只收到一个 `ready`。

**教训**：验证「某个事件会不会广播」时，必须**同时**监听流和触发条件，
窗口要覆盖触发之后的完整过程。分开做两次，两次都会得出错误结论。

### 审批卡片（2026-11-27 跑通）

**前置**：`D:\DSH_workspace` 属主原来是 `BUILTIN\Administrators`，当前用户只有
`Authenticated Users:(M)`（有 Modify 无 WRITE_DAC），沙箱加 ACE 时
`SetNamedSecurityInfoW failed (Win32 5)`，**命令在执行前就失败**。

修法（管理员 PowerShell）：

```
icacls "D:\DSH_workspace" /setowner "NeoVox"
icacls "D:\DSH_workspace" /grant "NeoVox:(OI)(CI)F"
```

验证：`workspace-write` + `approval/policy: ask` → `approval/asked` × 3 → 按 `y`
→ journal 三条 `allowed-once`。

### 新会话首屏「空白」—— 其实是顶部对齐（81892d2）

### 审批历史不渲染（0b577c5 / a050475）
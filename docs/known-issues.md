# 已知问题

（暂无）

---

## 已解决

### 审批卡片 —— 已经跑通（2026-11-27）

**前置**：ACL 修好之后，`workspace-write` 才能用。

原来 `D:\DSH_workspace` 属主是 `BUILTIN\Administrators`，当前用户只有
`Authenticated Users:(M)` —— 有 Modify 但没有 `WRITE_DAC`，所以沙箱加 ACE 时
返回 `SetNamedSecurityInfoW failed (Win32 5)`，**命令在执行前就失败**。

修法（管理员 PowerShell）：

```
icacls "D:\DSH_workspace" /setowner "NeoVox"
icacls "D:\DSH_workspace" /grant "NeoVox:(OI)(CI)F"
```

**验证**：新建会话 `workspace-write` + `approval/policy: ask`，发一句触发工具的话：

- `tool/call` / `tool/result` 正常，没有 ACL 错
- `approval/asked` × 3（ACP promotion）
- dsh-trail 里弹出 `⚖ acp.promotion 需要授权` + `y 允许一次 · n 拒绝 · Esc 交给别的客户端`
- 按 `y` → `⚖ acp.promotion 已允许（本次）` × 3，状态栏 `已提交`
- journal：`asked: 3 | decided: 3`，全部 `allowed-once`

### 新会话首屏「空白」 —— 其实是顶部对齐
（提交 81892d2）

### 审批历史不渲染
（提交 0b577c5 / a050475）
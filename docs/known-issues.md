# 已知问题

（目前没有未解决的渲染问题）

## 待验证

### 审批卡片没有在真实场景跑通过

**卡在哪**：本机默认 `permission.defaultPreset = danger-full-access`，配合
`approval/policy = never`，新建会话都不会弹审批。

**唯一的会问模式 `workspace-write` 在这台机上不可用**：沙箱初始化要写
`D:\DSH_workspace` 的 ACL，返回 `Win32Error: SetNamedSecurityInfoW failed (Win32 5)`，
命令在**执行之前**就失败，走不到审批那一步。只读工具也一样失败。

**`permissionPresets/catalog` 里有第四个 preset `auto`**（不出现在 defaultOptions 里），
可能才是「自动判断何时问」。它没法通过 RPC 改：

- `session/permission*` 系列全部 404
- `settings/mutate` 需要 `{ns, ops}`，但 `ops` 的元素格式没摸出来
  （试过 `{set:{...}}` / `{path,value}` / `{op,path,value}`，都是 wire field 校验失败）

**下一步**：在 GUI 里把某个会话切成会问的 preset，然后用 `dsh-trail` 接上去，
让那个会话触发一次工具调用，看卡片弹不弹、`y`/`n` 有没有效。

## 已解决

### 新会话首屏"空白" —— 其实是顶部对齐
（见提交 81892d2）

### 审批历史不渲染
（见提交 0b577c5 / a050475）

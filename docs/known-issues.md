# 已知问题

## 新会话首屏空白（2026-11-27，未修）

**现象**：从 home 界面输入内容回车 → 创建会话 → 进入视图，屏幕只有 `❯` 输入行和状态栏，
正文区空；状态栏显示事件数在涨（如 `23 条`）。

**已排除**：

- `buildLines` 对该会话能正常产出（实测 3 行：`❯ reply with OK` 和 `  OK`）
- `statusBar` 正常（能读到 23 条事件，说明 `state.events` 有内容）
- 直接 `dsh-trail open <已有会话>` 内容正常显示

**未排除**：

- `redraw()` 在 `pane.start()` 后是否真的被 `notify` 触发
- `drawPanes` 单格分支取到的 `panes[0].state` 是否与 `state` 变量是同一个对象

**下一步**：在 `redraw` 里把 `panes[focus].state.events.length` 和 `layers.lines().length`
写到文件（不能写 stderr，alt screen 会吞），对比两个数。

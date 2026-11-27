# 改造清单（2026-11-27）· 收尾状态

> 三批全部落地。main.mjs 721 → 122 行（目标 250）。
> 唯一未实现项是 C5，理由见下表。

## 状态

| 项 | 状态 | 证据 |
|---|---|---|
| A1 键位表 | 完成 | `ui/keymap.mjs`，config 覆盖生效（ctrl+T 覆盖 ctrl+B 实测） |
| A2 输入只给栈顶 | 完成 | composer 先问层栈 |
| A3 弹层变动作废 prefix | 完成 | `onLayerChange` 清 prefix |
| A4 数字键条件 | 完成 | 输入框非空时数字进输入框 |
| A5 Ctrl+C 三级 | 完成 | 有草稿先清，否则取消 |
| A6 提示驱动 | 完成 | 状态栏前缀提示来自 `keymap.label()` |
| B1 `ui/pane.mjs` | 完成 | 单元测试：connected / queue / retarget |
| B2 `ui/bottom.mjs` | 完成 | 四级路由 + 撤销 |
| B3 main 瘦身 | 完成 | **721 → 122 行** |
| C1 collapsed 占位 | 完成 | 三个连续折叠只出一行提示，带行数 |
| C2 提示去重 | 完成 | 同上 |
| C3 撤销粒度 | 完成 | `abc` 一次退回空（单测 + 真 PTY） |
| C4 粘贴速度检测 | 完成 | 25ms / 4 字符阈值，单测通过 |
| C5 异步粘贴竞态 | **不适用** | 没有异步剪贴板，只有同步 bracketed paste；该竞态路径不存在 |
| C6 平台修饰键 | 完成 | Windows `ctrl+B` / Linux `^B` / Mac `⌃B` |

## 模块

`ui/` 下新增：pane、bottom、keymap、layers、layout、commands-run、session-actions、scrolling、session-screen、session-view。
`cli/commands.mjs` 承接 list / tail / home。

## 最终验证（真 PTY）

- 两格并排渲染，各自独立滚动与状态栏
- `/` 命令补全带说明与 `▸` 高亮
- `/trajectory` 面板显示轮次
- 输入、`Ctrl+Z` 整段撤销、`Ctrl+U` 清空
- `[ctrl+B 前缀]` 提示来自键位表

---

## 历史记录



| 项 | 状态 | 证据 |
|---|---|---|
| A1 键位表 | 完成 | ui/keymap.mjs，config 覆盖生效 |
| A2 输入只给栈顶 | 完成 | composer 先问层栈 |
| A3 弹层变动作废 prefix | 完成 | onLayerChange 清 prefix |
| A4 数字键条件 | 完成 | 输入框非空时数字进输入框 |
| A5 Ctrl+C 三级 | 完成 | 有草稿先清，否则取消 |
| A6 提示驱动 | 完成 | 状态栏前缀提示来自 keymap.label() |
| B1 ui/pane.mjs | 完成 | 单元测试：connected / queue / retarget |
| B2 ui/bottom.mjs | 完成 | 四级路由 + 撤销 |
| B3 main 瘦身 | **达标** | 721 → 122 行（目标 250） |

### B3 怎么落地的

最后一刀是把**整个 `open()` 搬到 `ui/session-view.mjs`**，而不是继续在旧函数上切片。
main 只剩：参数解析、Host 解析、隧道、分流。

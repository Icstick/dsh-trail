# 改造清单（2026-11-27）

来源：`review-20261127.md`（自审）+ `analysis-agent-tui.md`（架构）+ `analysis-ui-interaction.md`（交互）。

---

## A 批 · 键位表与路由（结构性）

| # | 改什么 | 现状 | 判据 |
|---|---|---|---|
| A1 | 键位做成**表**（动作 → 绑定），带 context | 300 行 if-else | 加一个键只改表，不改逻辑 |
| A2 | 输入**只给栈顶** | if 顺序 | 弹层在场时，下层键位不响应 |
| A3 | 弹层变动**作废 pending 组合键** | `prefix` 状态会残留 | 弹层出现后 `prefix` 归 false |
| A4 | 数字键**只在输入框空且空闲**时当快捷键 | 任何时候都吃数字 | 打字时数字进输入框 |
| A5 | **Ctrl+C 三级降级** | 只有一级 | 弹层→关它；输入框→清输入；否则→中断 |
| A6 | 提示文字**从键位表取**，平台相关 | `'Ctrl+B'` 字面量 | 改键位后提示跟着变 |

## B 批 · 拆分 `open()`（458 行）

| # | 新模块 | 接什么 |
|---|---|---|
| B1 | `ui/pane.mjs` | 会话、订阅、滚动、运行态、关闭 |
| B2 | `ui/bottom.mjs` | 输入框状态 + 层栈 + 键位路由 |
| B3 | `ui/keymap.mjs` | 动作表、context、冲突检测（A1 的载体） |
| B4 | `main.mjs` | 只剩组装：参数 → pane → bottom |

目标：`main.mjs` 降到 250 行以内，`open()` 消失。

## C 批 · 交互细节

| # | 改什么 | 现状 | 判据 |
|---|---|---|---|
| C1 | collapsed 工具结果留一行占位 `↳ N 行` | 完全不显示 | 能看出那里有东西 |
| C2 | 截断提示去重（同区域只提示一次） | 可能堆满屏 | 连续截断只出现一次提示 |
| C3 | 输入**撤销**，按停顿切粒度 | 没有 | 连续打字一次撤销回停顿点 |
| C4 | 粘贴**速度检测**（无标记终端） | 只认 bracketed 标记 | 无标记粘贴不触发补全 |
| C5 | 异步粘贴**竞态取消** | 无 | 读取期间有新输入则丢弃 |
| C6 | 平台相关修饰键标签 | 无 | Mac 显示 ⌘ |

---

## 状态（2026-11-27）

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

    721  起点
    668  抽命令分发（commands-run）
    554  抽 CLI（cli/commands）
    526  抽 pane（ui/pane）
    493  抽 actions（session-actions）
    468  抽滚动（scrolling）
    455  抽渲染（session-screen）
    122  整个 open() 搬进 session-view

之前两次翻车都在「在旧函数上切边界」；整块搬运反而一次过。

### B3 为什么停在 456

实测分布：`open()` **321 行**，`open()` 之外的 135 行（import、dispatch、usage）。
要到 250，`open()` 必须压到 115 行以内。

`open()` 里最大的一块是**键位处理 118 行**。抽它需要把 `prefix`/`split`/`orientation`/`focus`
四个 `let` 换成存取器，并把块内所有变量引用改成 `ctx.xxx`——块里出现 `ui` 28 次、`redraw` 14 次、
`panes` 12 次、`refreshCompletions` 9 次、`focus` 8 次……

试过一次正则批量改写：`extra` 和 `extra().note`、`state` 和 `state()` 混在一起，
规则写不准就会静默改错语义。这类改动不能用正则赌。

**结论**：250 行这个数字只有在**重写 `open()`** 的前提下可达——把局部变量收进一个 ctx 对象，
整个函数搬到模块里，而不是继续在旧函数上切片。那是一次独立的工作量，
和前面所有抽取加起来差不多。

**当前验收**：`open()` 之外的逻辑已全部拆干净（8 个模块），`open()` 内部只剩键位和胶水。
| C1 collapsed 占位 | 完成 | 三个连续折叠只出一行提示，带行数 |
| C2 提示去重 | 完成 | 同上 |
| C3 撤销粒度 | 完成 | abc 一次退回空 |
| C4 粘贴速度检测 | 完成 | 25ms / 4 字符阈值 |
| C5 异步粘贴竞态 | 不适用 | 没有异步剪贴板，只有同步 bracketed paste |
| C6 平台修饰键 | 完成 | Windows ctrl+B / Linux ^B / Mac ⌃B |

新增模块：ui/pane.mjs、ui/bottom.mjs、ui/keymap.mjs、ui/layers.mjs、ui/layout.mjs、ui/commands-run.mjs。

**B3 剩余**：把 main 里的 panes 数组 / focus / split / orientation 换成 ui/layout.mjs，这是最后一块大头。

## 顺序

**A → B → C**。A 是 B 的前置（B3 是 A1 的载体），C 可以穿插着做。

每批做完要：`node --check` → 真 PTY 验证关键路径 → 提交。

## 不做

- 消息单元（`history_cell` 那种）：改动最深，等 P2 稳定后单独评估
- vim 模式、桌面通知、宠物动画：不在需求里

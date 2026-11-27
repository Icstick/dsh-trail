# 别人的 agent TUI 怎么做的（2026-11-27）

材料来源（都是源码，不是文档）：

| 仓库 | 位置 | 语言 | 规模 |
|---|---|---|---|
| codex | `D:/codex_workspace/ref/codex` | Rust | 10598 文件 |
| opencode | WSL `~/ref/opencode-dev` | Rust（TS 主体） | 85 MB 压缩 |
| CCB（claude-code 复原） | WSL `~/claude-code` | Bun + TS | 完整工程 |
| hermes | WSL `~/.hermes/hermes-agent` | Python | 完整源码 |

openclaw 只找到配置目录 `~/.openclaw/migration`，**没有源码**，这份里不含它。

---

## 一、codex 的 bottom_pane：五条直接可用的规则

`codex-rs/tui/src/bottom_pane/mod.rs` 开头的模块说明，做的和说的完全对得上：

> The pane owns the ChatComposer (editable prompt input) and a **stack of transient
> BottomPaneViews** (popups/modals) that **temporarily replace the composer** …
> **Centered views retain earlier views as a backdrop**, while input remains routed
> **exclusively to the top of the stack**.

翻译成能落地的话：

1. **弹层是栈，不是并列字段**——这条在 P1 已经做了。
2. **居中视图保留早期视图作为背景**——叠加时下面的层仍然画出来（做到了）。
3. **输入只给栈顶**——还没做，现在还是 if 顺序。
4. **Modal insertion / replacement / dismissal invalidate pending key chords**——弹层一变动，**作废还在等待的组合键**。现在按了 `Ctrl+B` 进前缀模式，若这时弹层出现，`prefix` 状态仍留着，下一个键会被误吃。**这是真 bug**。
5. **Number shortcuts apply only to an empty, idle composer**——数字键只在输入框空且空闲时当快捷键。现在提问卡片用数字选，但用户正在打字时数字应该是字符。

还有一条更细的：

> This split matters for Ctrl+C/Ctrl+D: the bottom pane gives the active view the first chance
> to consume Ctrl+C (typically to dismiss itself), then lets an active composer history search
> consume Ctrl+C as cancellation, and ChatWidget may treat an unhandled Ctrl+C as an interrupt.

**Ctrl+C 的三级降级**：弹层先吃（关掉自己）→ 输入框历史搜索吃（取消搜索）→ 上层吃（中断 / 双击退出）。现在的 Ctrl+C 只有一级。

## 二、codex 的 keymap：四条职责

`keymap.rs` 开头列得很清楚：

> 1. 确定性优先级（context → global fallback → defaults）
> 2. 把 canonical key spec 字符串解析成 KeyBinding
> 3. 强制唯一性：同一个焦点路径下一个键不能触发两个动作
> 4. 报错要可操作，带配置路径和下一步

第 3 条最值钱——现在靠 if 的先后顺序保证唯一性，加一个键就可能撞车。

## 三、CCB 的键位分层

`src/keybindings/` 11 个文件，职责切得很干净：

    defaultBindings.ts      默认绑定
    loadUserBindings.ts     用户覆盖
    resolver.ts             解析（context → binding）
    reservedShortcuts.ts    保留键（不让用户改）
    schema.ts / types.ts    结构定义
    validate.ts             校验冲突
    useKeybinding.ts        React hook

**默认 + 用户覆盖 + 保留 + 校验冲突**，四件事分开做。这边只有「一个 if 判断 splitKeys」。

## 四、三方对比

| 维度 | codex | opencode | CCB | dsh-trail |
|---|---|---|---|---|
| 弹层 | `bottom_pane/` 栈 | `dialogs/` 25 模块 | `components/` + `screens/` | 层栈（今天做的） |
| 键位 | `keymap.rs` 4291 行 | 未细看 | `keybindings/` 11 文件 | 300 行 if-else |
| 主文件 | `app/` 目录 | `app.rs` 1150 行 | `REPL.tsx` | `main.mjs` 700 行 |
| 路由分层 | pane → widget 两级 | `routes/` | `screens/` | 无 |

## 五、对 P2 的具体指导

拆 `open()` 的时候按这个分工：

| 新模块 | 接什么 | 参考 |
|---|---|---|
| `ui/pane.mjs` | 一个 pane 的状态：会话、订阅、滚动、运行态 | — |
| `ui/bottom.mjs` | 输入框 + 层栈 + **键位路由**（栈顶优先） | codex `bottom_pane` |
| `ui/keymap.mjs` | 键 → 动作的**表**，带 context 和冲突检测 | codex `keymap.rs` / CCB `keybindings` |
| `main.mjs` | 只做组装 | — |

三条必须在这个重构里一起修的：

1. **弹层变动时清掉 `prefix` 状态**（codex 第 4 条规则）
2. **数字键只在输入框空且空闲时当快捷键**（第 5 条）
3. **Ctrl+C 改成三级降级**：弹层 → 输入框 → 中断

---

**纪律**：这里的结论只用于内部分析和改进 dsh-trail，不外流、不复制源码。

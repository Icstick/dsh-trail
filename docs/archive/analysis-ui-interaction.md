# UI / 交互层面能学的东西（2026-11-27）

上一篇 `analysis-agent-tui.md` 讲的是架构分层。这篇只讲**用起来的感觉**——用户看得见、摸得到的那部分。

---

## 一、快捷键提示：不是写死的字符串

### 平台相关的修饰键

`codex/key_hint.rs`：

| 平台 | Ctrl | Shift | Alt | Super |
|---|---|---|---|---|
| macOS | `⌃` | `⇧` | `⌥` | `⌘` |
| Linux | `^` | shift | alt | super |
| 其它 | `ctrl` | shift | alt | super |

同一条绑定，Mac 用户看到 `⌘K`，Windows 用户看到 `ctrl+K`。我现在满屏写的是 `Ctrl+B`。

### 提示文字来自键位表

CCB `CtrlOToExpand.tsx`：

```
const expandShortcut = useShortcutDisplay('app:toggleTranscript', 'Global', 'ctrl+o')
// 用户改了键位，提示跟着变
```

我写的是 `'(ctrl+o to expand)'` 字面量——改了键位提示就骗人。

### 提示要去重

同一个文件里：

```
if (isInSubAgent || inVirtualList) {
  return null;   // 避免子代理输出里堆满 (ctrl+o to expand)
}
```

**在子代理输出里不显示展开提示**。否则一个长输出里十条截断，屏幕就被提示塞满了。

---

## 二、输入框：最有讲究的一块

`codex/bottom_pane/chat_composer.rs` 开头的规格说明，挑四条：

### 1. 检测「没有括号标记的粘贴爆发」

> detects unbracketed paste bursts, especially on Windows

有些终端不发 bracketed paste 标记。codex 靠**输入速度**判断：一瞬间涌进来一串字符 = 粘贴，逐字敲 = 输入。两者处理不同（粘贴不该触发补全、不该触发快捷键）。

我现在只认 `\x1b[200~` 标记，遇到不发的终端，粘贴会被当成逐字输入——多行粘贴时每一行都会触发补全。

### 2. 撤销粒度按「停顿」切

> Contiguous typing shares a step until a pause or cursor move; consecutive Backspaces
> share their own step until a pause or another edit.

连续打字算**一步**，直到停顿或移动光标。连续退格单独算一步。

这和我习惯的编辑器一致，但我现在**根本没有撤销**。

### 3. 异步粘贴的竞态要挡住

> Intervening input or focus loss cancels the pending paste; a late clipboard result
> cannot overwrite newer input.

剪贴板是异步读的。读取期间用户又打了字，**取消这次粘贴**——晚到的剪贴板内容不能覆盖新输入。

### 4. 模式切换只在「插入」时触发

> Shell mode starts when input inserts a leading `!`, never when deletion exposes one.

输入 `!` 进入 shell 模式；但**删到露出 `!` 不算**。否则用户退格退到一个 `!` 上，模式突然变了。

---

## 三、内容展示：截断是有代价的

CCB 有 `CompactSummary.tsx`（压缩摘要）、`AgentProgressLine.tsx`（子代理进度行）、`ContextVisualization.tsx`（上下文占用可视化）。

共同点是：**截断的同时给出「怎么看到全部」**，而且这个提示本身要克制（见第一节的去重）。

我现在的工具结果 collapsed 档是**完全不显示**——用户不知道那里有东西。codex 的做法是留一行 `↳ 12 行` 之类的占位。

---

## 四、对我这边的具体清单

| 现在 | 应该 | 难度 |
|---|---|---|
| `Ctrl+B` 等提示写死 | 从键位表取，平台相关 | 小 |
| 只认 bracketed paste 标记 | 加速度检测兜底 | 中 |
| 没有撤销 | 按停顿切粒度的 undo 栈 | 中 |
| collapsed 工具结果完全不显示 | 留一行占位 `↳ N 行` | 小 |
| 截断提示可能堆满屏 | 同一区域只提示一次 | 小 |
| 粘贴无竞态保护 | 输入变化时取消待粘贴 | 中 |

---

## 五、一句话

这几个项目在**交互细节**上的投入，比在视觉上大得多：粘贴怎么判定、撤销怎么切、提示什么时候不显示、异步结果会不会覆盖新输入。

这些都不是「好看」，是「不出错」。

---

**纪律**：仅用于内部分析与改进 dsh-trail，不外流、不复制源码。

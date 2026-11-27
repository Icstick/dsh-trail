# 别人家的 TUI 是怎么做的（详细调查）

结论先行：**我们的入口方向是错的**——别人默认给一个空输入框，我们给一列会话。

---

## 一、启动流程：四个仓库怎么决定「新会话 vs 恢复」

| 项目 | 默认（无参数） | 恢复 | 选择器 |
|---|---|---|---|
| **codex** | 新建交互式会话 | `codex resume` | 打开 picker；`--last` 跳过；**默认按 cwd 过滤**，`--all` 显示全部并加 CWD 列 |
| **opencode** | `Home` 路由：居中的空输入框 + ASCII logo | — | 会话列表在面板里，不是入口 |
| **CCB** | REPL 主界面（React/Ink） | 有 `ResumeConversation` 屏 | 独立 screen |
| **hermes** | `cli.py` + prompt_toolkit | — | — |

**共同点**：默认进去就能开始打字，不需要先选什么。

## 二、启动界面长什么样

### opencode（`routes/home.rs`，173 行）

垂直居中：spacer → 3 行留白 → logo → 1 行 → 通知 → **composer（75% 宽，最大 75 列）** → spacer。

**输入框不贴底，居中。** 这是「命令行」和「应用」观感的分界。

logo 是按宽度分档的像素画：

| 宽度 | 画什么 |
|---|---|
| < 22 | 一个 `▀▀█` 箭头 |
| < 44 | 左右两半拆成两组四行 |
| ≥ 44 | `OPEN` `CODE` 并排 |
| 高度 < 12 | 不画 |

每个字符单独上色（`_` = 背景色块，`^` / `~` 各一种），配 `tint(bg, fg, 0.25)` 做阴影。

### codex

- 首次使用 → `onboarding/onboarding_screen.rs`（**1172 行**）
- 之后 → 空状态 + **blossom 开花动画**（`empty_state_animation_tests.rs` 325 行）
- `show_welcome_banner` 可配置关掉（`[tui.effects] welcome = false`）

## 三、会话界面

### opencode（`routes/session/` 5843 行）

    mod.rs        280   组装
    form.rs      1484   表单
    grouping.rs  1181   消息分组
    permission.rs 762   审批
    actions.rs    618   动作
    scrolling.rs  552   滚动
    sidebar.rs    295   侧栏
    queued.rs     275   排队
    navigation.rs 184   导航

**底部是垂直栈**：`permission` → `form` → `location_missing` → `prompt`。
composer 展开时把整个栈隐藏。

**侧栏响应式**：`WIDE = 120`，三种状态 `Hidden` / `Docked` / `Overlay`。

### codex

`bottom_pane/` 栈，五条规则（前一份文档记过）：栈式弹层、居中视图保留背景、
输入只给栈顶、弹层变动作废 pending 组合键、数字键只在空输入框时生效。

## 四、技术栈

| 项目 | 语言 | TUI 方案 |
|---|---|---|
| codex | Rust | ratatui + crossterm（自己写 widget 树） |
| opencode | Rust | 同上，但有自己的 `opencode_ui` 视图层 |
| CCB | Bun + TS | React + Ink（`@anthropic/ink`） |
| hermes | Python | prompt_toolkit + rich |
| **我们** | Node | **手写 ANSI** |

四个都用了成熟库或自建视图层，没有一个是裸 ANSI 拼字符串的。
我们手写的原因是要精确控制帧，代价是每一层都得自己搭。

## 五、改造方案

### 第一批：入口（对应她说的「默认空白输入」）

| 改什么 | 怎么做 | 依据 |
|---|---|---|
| 默认界面 | 居中输入框 + 简单 logo，上下留白 | opencode `home.rs` |
| 输入即新会话 | 空输入框回车 → `session/create` → 进会话 | codex 默认行为 |
| attach 走命令 | `/sessions` 保留；加 `dsh-trail resume` 和 `--last` | codex `resume` |
| 会话列表 | 不再是入口，放 `resume` 和 `/sessions` 里 | — |

### 第二批：视觉层次

| 改什么 | 依据 |
|---|---|
| 外框 / 分隔线 | Claude Code 的 `╭─ title ─╮` |
| 用户消息色块或左侧竖线 | opencode 的消息块 |
| 输入框居中（空会话时） | opencode home |
| 响应式阈值（窄屏降级） | opencode 的 22/44/120 |

### 第三批：底部栈补齐

现在 layers 有 pending/completion/trajectory，缺：

- **输入框本身进栈**（现在是栈外特例）
- **错误状态**（`location_missing` 那种）
- **排队提示**（`queued`）

---

## 六、不确定的地方

- CCB 的 `REPL.tsx` 6684 行是 React 组件树，只看清它有 `useTerminalSize` / `useTerminalFocus` /
  `useTerminalTitle`（设窗口标题）/ `useTabStatus` 这些 hook，具体布局没逐段读。
- hermes 只确认了技术栈（prompt_toolkit + rich），没读它的界面实现。
- 主题配色体系（色板怎么定义、暗色亮色怎么切）四个仓库都没细看。
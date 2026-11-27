# 别人家的 TUI 是怎么做的（详细调查）

调查对象：opencode（Rust，`~/ref/opencode-dev`）、codex（Rust，`D:/codex_workspace/ref/codex`）、
CCB（Bun+TS，`~/claude-code`）、hermes（Python，`~/.hermes/hermes-agent`）。

> 进度：opencode 已读完启动与会话两条主线，其余三个待补。

---

## 一、opencode：启动界面（`routes/home.rs`，173 行）

**默认就是空白输入窗口**，没有任何列表。

布局（垂直居中，从上到下）：

    spacer (grow)
    3 行留白
    logo          ← ASCII 块字符画
    1 行留白
    update 通知（如果有）
    composer      ← 输入框，宽 75%、最大 75 列、居中
    spacer (grow)

**输入框不贴底，是居中的**。这是它和「聊天窗口」观感差别的来源：贴底像命令行，居中像应用。

### logo 是响应式的

`paint_logo` 按宽度分三档：

| 终端宽度 | 画什么 |
|---|---|
| < 22 | 只画一个 `▀▀█` 箭头 |
| < 44 | 左半边单独四行 + 右半边单独四行 |
| ≥ 44 | `OPEN` / `CODE` 左右并排 |
| 高度 < 12 | 不画 |

而且**每个字符单独上色**：`_` 渲染成背景色块、`^` 另一种、`~` 再一种，配上 `tint(background, fg, 0.25)` 做阴影。
所以那个 logo 是「像素画」，不是纯文本。

## 二、opencode：会话界面（`routes/session/`，5843 行）

    routes/session/
      mod.rs        280   组装
      form.rs      1484   表单
      grouping.rs  1181   消息分组
      permission.rs 762   审批
      actions.rs    618   动作
      scroll.rs     552   滚动
      sidebar.rs    295   侧栏
      queued.rs     275   排队
      navigation.rs 184   导航
      messages/           消息列表
      tools/              工具渲染

`Session` 结构体持有：`frame`（外框）、`sidebar`、`transcript`、`scroll`、`actions`、
`queued`、`composer`、`permission`、`form`、`location_missing`、`prompt`。

**底部是一个垂直栈**，从下往上叠：

    permission.root()     审批卡片
    form.root()           表单
    location.root()       错误状态
    prompt.root()         输入框

`composer` 展开时把整个 `rest` 隐藏——这就是「输入框进入扩展模式」。

### 侧栏是响应式的

`sidebar.rs` 里有 `const WIDE: i64 = 120`，三种位置：

| 状态 | 条件 | 表现 |
|---|---|---|
| `Hidden` | 终端太窄 | 不显示 |
| `Docked` | 够宽 | 固定在右侧，`SESSION_SIDEBAR_WIDTH` |
| `Overlay` | 中间状态 | 浮层盖上来 |

侧栏内容：标题 + 可滚动面板 + footer，**插件可以往里挂东西**。

## 三、可以直接用的三条

1. **默认界面 = 居中输入框**，不贴底，上面放 logo。我们的 `home()` 现在是「一列会话」，
   而别人是「一个空输入框」——这是第一观感差距的根源。
2. **底部栈要能叠**：审批、表单、错误、输入框四层共存，各自可隐藏。我们现在 layers 只做了
   pending/completion/trajectory 三层，输入框本身在栈外。
3. **响应式要有明确阈值**：22 / 44 / 120 这些数字不是拍的，是「画不下就不画、画一半、画全部」的分界。
   我们现在完全没有这个概念，终端一窄就靠裁剪。

## 四、待补

- codex：`bottom_pane` 的完整栈规则、`resume_picker` 的会话选择器、`history_cell` 的消息单元
- CCB：`screens/REPL.tsx` 的主界面、`keybindings/` 的完整体系
- hermes：Python 侧的 TUI 做法（可能是 prompt_toolkit / textual）
- 三个仓库的**启动流程**：命令行参数如何决定「新会话 vs 恢复」
# 视觉规则（Visual Rules）

本文档沉淀 `dsh-trail` TUI 的六条视觉与渲染约束，所有规则均对应 `src/ui/` 与 `src/render/` 的既有实现；与代码冲突时以源码和测试为准。

---

## 1. 三级表面（`canvas` / `panel` / `raised` & `popup`）

终端没有独立 Alpha 通道，界面通过 **37 个语义角色**（`SEMANTIC_ROLES`，见 [src/ui/theme.mjs](../src/ui/theme.mjs)）构成克制的三级明暗表面：

| 表面层级 | 语义角色（Token） | 用途与明暗关系 |
|---|---|---|
| **画布底层（`canvas`）** | 无显式背景（继承终端原生底色），正文使用 `assistantText` / `assistant` / `userText` 等前景色 | 保持终端原生背景通透，不整屏铺设背景色 |
| **面板层（`panel`）** | `statusBg`、`codeSurface`、`userSurface`（`userSurface` 仅在 `atelier` 风格包中由 `view.mjs` 按需铺设） | 相对 `canvas` 做微弱明暗偏移（深色主题略深或略亮于画布，如 `midnight` 分别用 `48;2;30;41;59` 与 `48;2;15;23;42`；浅色 `paper-light` 用 `48;2;226;232;240` 与 `48;2;241;245;249`），用于区分顶栏、代码块/diff 与正文 |
| **浮起 / 弹窗层（`raised` / `popup`）** | `surfacePopup`、`statusPillBg`、`selectionBg` / `selectionFg` | 用于模态卡片（`card.mjs` 中 `atelier` 启用 `surfacePopup`）、补全列表行、`toast.mjs` 胶囊与选中高亮条 |

**模态景深机制**（[src/ui/dim.mjs](../src/ui/dim.mjs)）：当模态浮层（`entry.modal`）打开时，`session-screen.mjs` 通过 `dimPalette()` 将底层正文与面板向极暗目标 `DIM_TOWARD`（`[17, 17, 27]`）或浅底目标 `LIGHT_DIM_TOWARD`（`[244, 245, 248]`）混色压暗（非 truecolor 能力回落追加 `SGR 2` faint），同时浮层自身保持全亮 `palette`，无需二次重绘即可建立前后景深。

---

## 2. 焦点只改边框色（`borderFocus` vs `border`）

焦点态通过边框语义角色与轻量位置标记表达，**不靠整卡铺亮背景或把整卡正文加粗来抢焦点**：

- **普通边框 / 分割线（`border`）**：用于全屏外框、分屏分隔线（`│` / `─` / `━` / `┄`）、输入分割线、引用/Markdown 表格线及侧栏辅助分隔（见 `screen.mjs`、`markdown.mjs`、`render-events.mjs`、`sidepanel.mjs`）。
- **焦点边框（`borderFocus`）**：用于活跃浮层卡片边框（`card.mjs` 默认 `borderRole = 'borderFocus'`，`list-layer.mjs` 显式传入 `'borderFocus'`，主菜单卡片见 `home-menu.mjs`）。仅在非普通模态提醒卡（如 `pending-layer.mjs` 的审批卡与提问卡）时按语义切换为 `error` / `warning` / `accent`。
- **分屏焦点**：`screen.mjs` 保持所有分割线使用 `pal.border`，仅在各格首行标题通过 `pal.accent || pal.borderFocus || pal.bold` 与状态点标（`default`：`●`/`○`；`engineering`：`■`/`□`；`atelier`：`◈`/`◇`）+ `[焦点]` 区分当前激活格，避免边框宽度或内容字体粗细跳变。

---

## 3. 强调色（`accent`）三用约束

`accent` 是高信号锚点色，**严禁用于大段正文**（正文固定用 `assistantText` / `userText` / `codeText` / `quoteText`；错误/警告/成功/工具/后台任务分别使用 `error` / `warning` / `success` / `tool` / `job` / `info`）。代码中 `accent` 严格收敛于以下三类场景：

1. **焦点、选中与搜索匹配**：列表匹配关键词高亮 `paintMatch`（`list-layer.mjs`、`picker.mjs`）、提问卡已选标记 `◉`（`pending-layer.mjs`）、已选消息/代码块 `[已选]` 标记（`view.mjs`）、插话/焦点框回落（`screen.mjs`、`home-menu.mjs`）。
2. **关键状态与进度锚点**：顶栏在线圆点与上下文健康度兜底（`status-bar.mjs`）、侧栏上下文与 `todos` 完成进度（`sidepanel.mjs`）、Toast 与状态胶囊回落色（`toast.mjs`、`session-screen.mjs`）。
3. **结构引导标记**：Markdown 二级标题与列表编号/项目符号（`markdown.mjs`）、过程左轨与 diff hunk 回落（`render-events.mjs`、`diff.mjs`）、空会话与主菜单标题/徽标点缀（`ascii-art.mjs`、`card.mjs`）。

在无彩色的 `mono` 预设中，`accent` 设为 `'4'`（下划线），保证不依赖色相仍可辨识。

---

## 4. 符号与单格宽度安全（`symbols.mjs` & `width.mjs`）

终端对部分 Unicode 符号可能默认按 2 列宽的 emoji 渲染，导致整行错位、边框撕裂。渲染管线强制遵守以下两条硬约束：

1. **高风险符号强制附带 `U+FE0E`（VS15 文本变体选择器）**：
   - [src/render/symbols.mjs](../src/render/symbols.mjs) 中 `S` 集合的四枚行首符号必须以 `\uFE0E` 结尾：
     `S.tool = '\u2699\uFE0E'`（`⚙︎`）、`S.approval = '\u2696\uFE0E'`（`⚖︎`）、`S.reasoning = '\u2726\uFE0E'`（`✦︎`）、`S.error = '\u2716\uFE0E'`（`✖︎`）。
   - [test/symbols.test.mjs](../test/symbols.test.mjs) 静态扫描 `src/` 下全部 `.mjs` 源码，禁止出现不带 `\uFE0E` 的 `U+2699`、`U+2696`、`U+2726`、`U+2716`、`U+2611`（☑︎）、`U+2665`（♥︎）。
   - 没有 emoji 变体的几何/制表符（如 `HOURGLASS` `⧗`、`CHECK` `✓`、`RAIL` `▏`、`THIN_RAIL` `│`、`CARET_OPEN` `▾`、`CARET_CLOSED` `▸`、`TREE_BRANCH` `├─`、`TREE_LAST` `╰─`）保持纯单字符，不附加冗余选择符。
2. **基于 Grapheme 的统一宽度引擎（[src/ui/width.mjs](../src/ui/width.mjs)）**：
   - 全部测量、对齐、折行与裁剪必须使用 `visibleWidth()`、`graphemeWidth()`、`wrap()`（含 CJK 避头尾 `NO_START`/`NO_END`）、`clipTo()`、`clipTailTo()`、`clipWithEllipsis()`、`clipFlat()`、`padTo()`，禁止按 `string.length` 切片。
   - `charWidth()` 对 `ZERO` 表中控制符与变体选择符（`0xFE00..0xFE0F` 等）返回 `0`；`graphemeWidth()` 对带 `U+FE0F` / `U+200D`（ZWJ）/ 肤色修饰符的簇计 `2` 列，对带 `U+FE0E` 的 emoji 符号块字符强制按 **1 列** 计算。
   - 裁剪（`clipTo` / `clipTailTo`）与折行（`wrap`）必须维持并在行末闭合未关闭的 SGR 样式（`\x1b[0m`）和 OSC 8 超链接（`\x1b]8;;\x07`）。

---

## 5. 四级色彩能力降级阶梯

所有主题角色在运行时按终端能力降至对应档位，由 `detectColorCapability(env, stream, colorMode)`（[src/ui/theme.mjs](../src/ui/theme.mjs)）与 `paletteOf(theme, capability)`（[src/ui/palette.mjs](../src/ui/palette.mjs)）协同完成：

1. **四级能力阶梯**：
   - `truecolor`（别名 `24bit`）：24-bit RGB SGR（`38;2;R;G;B` / `48;2;R;G;B`）。
   - `ansi256`（别名 `256`）：256 色调色板（`38;5;N` / `48;5;N`）。
   - `basic16`（别名 `16`）：标准 16 色 SGR，未覆写角色回落 `DEFAULT_BASIC16_TOKENS`。
   - `none`（别名 `off` / `false`）：全部 37 个语义角色输出空串 `''`（`EMPTY_PALETTE`），零 ANSI 转义。
2. **能力探测优先级**（Phase 1 收口后）：
   1. **`FORCE_COLOR`**（非空最高优先）：`'0'`/`'false'` → `none`；`'1'`/`'true'` → `basic16`；`'2'` → `ansi256`；`'3'` → `truecolor`。
   2. **显式 `colorMode`**（配置非空且 `!== 'auto'`）：按 `normalizeCapability(colorMode)` 直接生效，**优先于环境 `NO_COLOR`**。
   3. **`NO_COLOR`**（非空且 `colorMode` 为 `'auto'` 或未指定）：返回 `none`。
   4. **`TERM === 'dumb'` 或 `!stream?.isTTY`**：返回 `none`。
   5. **Truecolor 信号**：`COLORTERM` 为 `truecolor`/`24bit`、非空 `WT_SESSION`、`TERM_PROGRAM` 命中 `TRUECOLOR_PROGRAMS`（`iterm.app`、`wezterm`、`ghostty`、`vscode`、`alacritty`、`hyper`、`warpterminal`、`rio`、`tabby`、`mintty`），或 `TERM` 含 `truecolor`/`24bit`/`-direct` → `truecolor`。
   6. **256 色与基础 16 色信号**：`TERM` 含 `256color` → `ansi256`；`WT_SESSION === ''` 或 `TERM_PROGRAM === 'apple_terminal'` → `basic16`。
   7. **原生流探测与兜底**：检查 `stream.getColorDepth(env)`（`>=24` / `>=8` / `>=4`），活动 TTY 最终兜底 `basic16`。

---

## 6. 外观预设体系与预留 `contrast` 旋钮

1. **6 套现代主题预设（`PRESETS` / `PRESET_TOKENS`，[src/ui/theme.mjs](../src/ui/theme.mjs)）**：
   - **深色（4 套）**：`midnight`（默认，现代深岩青）、`nord-mist`（北欧雾蓝低疲劳）、`catppuccin-mocha`（暖粉彩深色）、`mono`（无色阶，靠粗细/暗淡/下划线分层）。
   - **浅色（2 套）**：`paper-light`（日光纸白）、`violet-frost`（霜白紫调）。
   - **兼容别名与自动探测**：保留 `default`、`dark`（同 `midnight`）、`light`（同 `paper-light`）；`theme = "auto"` 在启动时查询终端背景色并自动匹配暗/亮预设。
2. **3 套内置视觉风格包（`ART_PACKS`，[src/ui/art-pack.mjs](../src/ui/art-pack.mjs)）**：
   - `default`：基线圆角风格（`╭─╮╰─╯`）。
   - `engineering`：工程秩序风（直角边框 `┌─┐└─┘`、方括号徽标与方块进度条 `[████░░░░]`、`┃` 左轨、分屏激活态底色）。
   - `atelier`：鲸鱼娘与猫猫画室风（通过 `applyArtPackTokens` 启用多层底色、星标 `✦︎`/`◈`/`◇`、点状分割线 `┄`、宽屏空态双立绘与侧栏立绘）。
3. **预留 `contrast` 对比度旋钮（规划于 Phase 3 / B6）**：
   - 已在 [backlog.md](backlog.md)（B6）与 [roadmap-v0.5.md](roadmap-v0.5.md)（Phase 3.2）规划 `contrast` 配置项，拟提供 `0.9` / `1.0`（默认，与现有色板逐字节一致）/ `1.15` 三档：在 `truecolor` 与 `ansi256` 能力下相对画布背景等比缩放前景与装饰色亮度并夹紧至 `[0, 255]`，`basic16` 与 `none` 保持透传不变。当前基线尚未实现该字段，新增主题或覆盖 Token 时应保持在默认 `1.0` 下的可读对比度。

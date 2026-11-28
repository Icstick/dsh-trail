# `dsh-trail` TUI 视觉重塑与交互美化设计方案

> **文档定位**：本文档为 `dsh-trail` Phase 2 UI/TUI 视觉重塑与交互美化工程设计规范（对应需求 R3）。
> **代码基线**：`d:\Gemini_workspace\dsh-trail`（`src/ui/` 28 模块、`src/cli/` 5 模块、`src/render/` 3 模块、`src/session/` 2 模块及 `src/config.mjs`）。
> **审慎标注约定**：凡涉及远端 Host 侧事件载荷具体字段名或前端未出现字面量的后台标签（如 `[work-state]`、`[acp:observation]` 的精确外层协议字段），本文档均依据现有源码渲染链路（`src/render/text.mjs`、`src/ui/view.mjs`）与历史帧评审记录（`docs/archive/ui-review-20261127-gemini.md`）作工程推演，并明确标注为 **「推断」**，供联调阶段核实。

---

## 1. 现状视觉与交互痛点诊断总览

结合历史视觉评审 `docs/archive/ui-review-20261127-gemini.md`（2026-11-27 对 145/100/66 列真实帧的评审及已采纳/未采纳台账）、`docs/design-study.md` 的跨项目横向对照，以及本次对全部 UI/CLI/Render 模块的逐行核查，当前 TUI 存在 **7 类核心视觉与交互结构性缺陷**。

### 1.1 历史评审遗留项与本次源码实证汇总表

| 痛点维度 | 历史评审状态（`ui-review`） | 本次源码实证锚点 | 严重度 |
|---|---|---|---|
| **1. CJK / Emoji 宽度与切片错位** | 仅处理 `S` 符号加 `U+FE0E`；`wrap`/切片未全量治理 | **UTF-16 `.length`/`.padEnd`/`.slice` 误用**：`src/cli/home.mjs:19,29,45,64`、`src/cli/picker.mjs:44,46`、`src/ui/session-screen.mjs:33`、`src/ui/view.mjs:138`、`src/render/text-utils.mjs:9-12`（被 `view.mjs:177` 等调用）、`src/ui/commands-run.mjs:29,31,253,300,325`、`src/ui/cmd-queue.mjs:12`、`src/ui/sidepanel.mjs:21`、`src/ui/render-events.mjs:51,78,108`。<br>**退格劈裂代理对**：`src/ui/bottom.mjs:122`、`src/ui/session-keys.mjs:111`、`src/cli/home.mjs:85`。<br>**宽度引擎缺陷**：`src/ui/width.mjs:3-8,10-15,25,35-71,81-91` 缺 Grapheme 切分、缺 `U+200D` ZWJ / 肤色修饰符 / Tab 展开、`clipTo` 不跳过 ANSI、`wrap` 第 52 行 `/\[00m$/` 永不清零；`src/ui/screen.mjs:285-296` `clipStatus` 硬编码 `> 0x2e80`。 | **P0** |
| **2. 排版禁则与分隔线撞字** | 已改 `leadingIndent` 与 `wrapLine` 基础缩进；CJK 避头尾「未改」 | `src/ui/width.mjs:35-71` 仅逐码点宽度判断，无 CJK 行首避头/行尾避尾禁则、无英文词/路径软折行；`src/ui/screen.mjs:259-283` `leadingIndent` 仅认 `GUTTER` 4 字符且上限 6 列，不支持 Markdown 列表/引用悬挂缩进；`src/ui/screen.mjs:144-145,225` 分屏与侧栏 `│` 两侧均为零边距直接贴字；`screen.mjs:134-135,174` 覆写 `screen.lastTotal` 导致分屏首格 `scrollToUnit`/`jumpToSeq`（`session-screen.mjs:89,132`）读到末格总行数。 | **P0/P1** |
| **3. 终端输入序列与粘贴卡顿** | 未覆盖 | `src/ui/session-keys.mjs:24`、`src/cli/home.mjs:76`、`src/cli/picker.mjs:58` 仅匹配 CSI `\x1b[...`，缺失 SS3 `\x1bO[A-Z]` 方向键/Home/End；输入框无左右移动光标能力；`src/ui/bottom.mjs:139` 计算了 `state.pastingBurst`，但 `src/ui/session-keys.mjs:100` 仍无条件执行 `refreshCompletions()` 触发逐字同步 `fs.readdirSync`（`src/ui/session-completions.mjs:22`）。 | **P1** |
| **4. 色彩分级缺失与局部无色** | 仅记述现状，未改造 | `src/ui/theme.mjs:7-59` 仅 16 色；全仓无 `NO_COLOR`/`COLORTERM`/`FORCE_COLOR`/`TERM` 检测；`src/ui/palette.mjs:21-32` 漏映射 `theme.values.accent`；`src/ui/screen.mjs:150-151,185-186,231,235,241` 硬编码 `\x1b[33m`、`\x1b[7m`、`\x1b[90m`；`home.mjs`、`picker.mjs`、`sidepanel.mjs`、`list-layer.mjs`、`pending.mjs`、`view.mjs:133-140` (`completionLines`) 完全未接入主题调色板。 | **P2** |
| **5. Markdown 能力残缺与流式跳变** | 未覆盖 | `src/ui/markdown.mjs:4-37` 仅支持 4 种块级结构（围栏/ATX 标题/无序/有序列表），缺行内语法（代码/粗斜体/删除线/链接）、引用块 `>`、水平线、表格，且缺乏独立可选的代码语法着色；`src/ui/view.mjs:84` 流式预览跳过 `markdownLines()` 直接 `split('\n')`，而落盘后 `src/ui/render-events.mjs:21` 走 `markdownLines()`，导致流式结束瞬间全文排版跳变。 | **P1** |
| **6. 后台消息抢占视口与噪音** | 建议折叠 `[work-state]`/`[acp:observation]`、隐藏内部 ID、删状态栏冗余，主降噪「未改」 | `src/render/text.mjs:91-100` 对所有 `agent/inbox/spliced` 无条件提取文本，`src/ui/view.mjs:65-75` 渲染为带空行与青色 `▎ ❯ ` 的用户回合，`src/ui/session-screen.mjs:29-30` 将其算作对话内容顶掉空白 wordmark；`src/ui/detail.mjs:4-22` 仅 6 类，缺 `system`/`observation`/`job`/`approval` 档位；`src/session/pending.mjs:50` 的 `call ` + `callId` 仍独占高亮行；`sidepanel.mjs:23-46` 与状态栏信息重复。 | **P1** |
| **7. 浮层叠放错位与卡片边界缺失** | 「部分改」（层间加空行，但顺序与抢键未动） | `src/ui/session-view.mjs:62-68` 注册 `trajectory` → `list` → `pending` → `completion`，但后两者无 `handleKey`；`src/ui/session-keys.mjs:36-54,113-133` 绕过 `layers` 硬拦截导致 `completion` 与 `list` 抢键、审批卡插入输入框与补全之间；`src/ui/screen.mjs:92-105` `layerRows` 溢出截断从顶部计数导致最靠近光标的活动层最先被砍；`src/ui/list-layer.mjs:16-25` 无视口滚动窗；所有浮层无边框卡片样式；`session-view.mjs:84` `noteTimer` 未防重、未 `.unref()`、串扰 `extra.note` 且混杂在底层反色状态栏。 | **P1** |

### 1.2 符号规范基线说明

仓库已在 `src/render/symbols.mjs:12-17` 为易发生 Emoji 双宽歧义的 4 个行首符号（`⚙`、`⚖`、`✦`、`✖`）追加了变体选择符 `U+FE0E`（文本呈现），并由 `test/symbols.test.mjs:37-64` 守卫全仓源码不出现无 `U+FE0E` 的这 4 个裸符号。本方案在视觉重塑中遵循以下两条兼容策略：
1. **符号宽度零歧义原则**：保留并扩展文本安全字符集（如 `▎`、`❯`、`▸`、`└`、`╭╮╰╯─│`；其中完整圆角框线严格克制使用，仅保留给首页输入框与高优审批/模态选择卡片，不用于消息流代码块），在任何新增指示符中避免使用无 `U+FE0E` 的东亚歧义/Emoji 符号；对 `symbols.mjs` 既有符号，在支持高彩/语义标签的主题下，允许采用文字徽标（如 `[授权]`）或带 `U+FE0E` 的统一单列标符，并在 Phase 2 同步更新 `test/symbols.test.mjs` 与 `test/view-units.test.mjs` 的契约断言。
2. **安全净化协同前提**：本方案涉及的所有文本渲染与宽字符计算，均假定外部文本进入视觉层前已通过 R2 设计的**控制字符净化器**（剥离 C0/C1/OSC/DCS/APC 与非 SGR CSI），仅保留内部受控的 SGR 色彩序列或经过显式协议白名单校验的 OSC 8 链接。

---

## 2. CJK / Unicode 宽度引擎与输入交互修复方案

### 2.1 全仓 `.length` / `.padEnd()` / `.slice()` 错位点清算清单

下表清算当前仓库内所有以 UTF-16 码元长度替代终端显示列宽（或直接按字节/码元切片破坏代理对与多字节序列）的精确代码位置与改造映射：

| 文件与行号 | 当前错误实现 | 错位/损坏后果 | 目标替换方案 |
|---|---|---|---|
| `src/cli/home.mjs:19` | `input.length > inner ? '…' + input.slice(-(inner - 1)) : input` | 中文输入达 `inner/2` 即提前截断；末尾 Emoji 代理对被腰斩 | 改为 `clipTailTo(input, inner)`（基于 Grapheme 与 `visibleWidth` 从尾向左累积） |
| `src/cli/home.mjs:29` | `shown.padEnd(inner)` | 每输入 1 个汉字 `padEnd` 多补 1 个空格，右框线 `│` 向右挤出并触发终端折行 | 改为 `padTo(shown, inner)` |
| `src/cli/home.mjs:45` | `cursorColumn: Math.floor((columns - boxWidth) / 2) + 3 + shown.length` | 输入 `N` 个汉字光标偏左 `N` 列，落于字符内部而非行尾/光标处 | 改为 `visibleWidth(shownBeforeCursor)` 定位光标真实列号 |
| `src/cli/home.mjs:64` | `String(error?.message ?? error).slice(0, 50)` | 长中文错误信息显示半截或劈开结尾代理对 | 改为 `clipTo(msg, 50)` |
| `src/cli/home.mjs:85` | `input = input.slice(0, -1)` | 退格删除 Emoji/扩展区汉字仅删低代理码元，留下孤立高代理 `U+FFFD` | 改为 `popGraphemeBeforeCursor()` |
| `src/cli/picker.mjs:44,46` | `item.title.length > 34` / `slice(0, 33)` / `title.padEnd(36)` / `item.cwd.padEnd(30)` | 中英文标题与中文路径列宽错位 2 倍，导致列表列不对齐及窄屏折行 | 改为 `clipWithEllipsis(title, 34)` 与 `padTo(title, 36)`、`padTo(cwd, 30)`，且总宽按终端 `columns` 动态分配 |
| `src/ui/session-screen.mjs:33` | `Math.floor((width - line.length) / 2)` | `'直接输入开始新会话'`（8 字 = 16 列）按 8 计算左边距，视觉整体右偏 4 列 | 改为 `visibleWidth(line)` 计算居中边距 |
| `src/ui/view.mjs:12-24` | `tailOf` 使用 `[...String(text)]` 按 code point 遍历 | ZWJ 复合 Emoji / 肤色序列在倒序截断时被拆散 | 改为基于 `segmentGraphemes()` 倒序累积 `graphemeWidth()` |
| `src/ui/view.mjs:138` | `item.text.padEnd(22)`（`completionLines`） | `@` 路径补全遇到中文目录/文件名时右侧 `description` 列参差不齐 | 改为 `padTo(clipWithEllipsis(item.text, 22), 22)` |
| `src/ui/view.mjs:177` | `clip(extra.note, 40)` | 调用 `text-utils.mjs:clip`，中文提示只占 40 码元却达 80 列，挤占状态栏 | `clip()` 升级为按 `visibleWidth` 裁剪并保留 `…` |
| `src/render/text-utils.mjs:9-12` | `clip(text, max)` 用 `flat.length > max` / `flat.slice(0, max - 1)` | 供 `render-events.mjs`、`render/text.mjs`、`view.mjs` 共用，全链路汉字/Emoji 裁剪失真 | `clip(text, maxCols)` 改用 `clipWithEllipsis(flat, maxCols)`（Grapheme + 显示宽度感知） |
| `src/ui/commands-run.mjs:29,31` | `(keymap?.label(action) \|\| ...).padEnd(12)`、`command.name.padEnd(12)` | `/help` 面板键位标签（macOS `⌃⇧` 等符号）与动作说明列对齐偏差 | 改为 `padTo(..., 14)`（含安全余量） |
| `src/ui/commands-run.mjs:253,300,304,325` | `String(item.turn).padStart(3)` + `prompt.slice(0, 48)`、`titleOf(item).slice(0, 28)`、`category.padEnd(11)` 等 | `/trajectory` 与 `/sessions` 中英文提示词截断宽度不均（纯英文 48 列 vs 纯中文 96 列） | 第 253/300/304 处文本展示改为 `clipWithEllipsis(..., cols)`；第 325 处改为 `padTo` |
| `src/ui/commands-run.mjs:119,173,194,216,232,310` | `String(error?.message ?? error).slice(0, 50/60)` | 错误 Toast 长度不可控或截断多字节字符 | 统一封装 `formatNoteError(prefix, error, maxCols)` 走 `clipWithEllipsis` |
| `src/ui/cmd-queue.mjs:12,89` | `oneLine` 用 `.slice(0, 60)`；报错 `.slice(0, 60)` | 队列预览中英文行宽失衡及代理对劈裂 | 改为 `clipWithEllipsis(..., 60)` |
| `src/ui/sidepanel.mjs:21` | `String(value).slice(0, inner - label.length - 3)` | 侧栏出现中文标签或中文模型/工作区名时右端溢出撞到终端右边缘 | 改为 `clipTo(String(value), Math.max(1, inner - visibleWidth(label) - 3))` |
| `src/ui/render-events.mjs:51,78,108` | `line.slice(0, 96)`、`line.slice(0, Math.max(12, width - 8))`、`line.slice(0, Math.max(20, width - 8))` | `approval/asked` 理由、`tool/call` 全参数、`tool/result` 全文本若含中文，按 `width - 8` 切片实际占 `(width - 8) * 2` 列，撑破分屏/侧栏 | 统一由 `clipTo(line, budget)` 或交由 `wrap` 折行处理 |
| `src/ui/bottom.mjs:122`、`src/ui/session-keys.mjs:111` | `state.input.slice(0, -1)` / `ui.input.slice(0, -1)` | 退格破坏代理对、VS16 序列及组合变音符号（仅删半个 Emoji） | 改为基于 `Intl.Segmenter` 按整个 Grapheme Cluster 删除光标前字符 |
| `src/cli/plain.mjs:13,60`、`src/cli/cache.mjs:53` | `sessionId.padEnd(46)`、`clip(block.text, 160)` | 非 TTY 列表与流式输出同样受 `clip()` 字节/码元切片影响 | 复用升级后的 `clip()`；`sessionId`（ASCII）保留安全宽度适配 |
| `src/ui/screen.mjs:285-296` | `clipStatus(text, columns)` 硬编码 `codePointAt(0) > 0x2e80 ? 2 : 1` | 不识别 ANSI SGR、错判韩文字母/组合符/`U+FE0E` 宽度、可能从 SGR 中间切断 | **彻底淘汰 `clipStatus`**，统一使用 ANSI-aware `clipTo(text, columns - 1) + '…'` |

---

### 2.2 升级 `src/ui/width.mjs`：Unicode / Grapheme 宽度引擎设计

#### 1. Grapheme Cluster 切分（`Intl.Segmenter`）
运行基线为 `Node >= 22.19.0`（`package.json:11`），原生内置完整 ICU `Intl.Segmenter`。在模块级创建单例：

```js
const GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' })
```

所有文本遍历（宽度计算、裁剪、填充、折行、退格、光标左右移动）不再使用 `for (const ch of str)` 或 `str.slice(0, -1)`，而是统一通过 `segmentGraphemes(text)` 遍历 UAX #29 字素簇（`{ segment, index }`）。

#### 2. 完整 Unicode 宽度规则与特殊序列处理
定义 `graphemeWidth(segment, columnOffset = 0)`，按以下优先级计算单个字素簇的终端占列：

1. **Tab 展开（`\t`, `U+0009`）**：终端并非固定 1 列，而是对齐到下一个 8 列制表位（或配置项 `tabWidth = 4/8`，默认 8，但为避免粘贴/代码输出过宽，渲染层推荐预展开为空格或按 `tabStop - (columnOffset % tabStop)` 动态算宽；默认 `tabWidth = 4` 用于渲染展示，或标准 `8` 并在进入 `wrap` 前统一展开）。
2. **纯零宽控制/格式字符**：若字素簇内所有码点均为 C0/C1/DEL 或零宽格式符（包含 `U+200B..U+200F`、**`U+200D` ZWJ**、组合音符 `0x0300-0x036F` / `0x1AB0-0x1AFF` / `0x1DC0-0x1DFF` / `0x20D0-0x20FF` / `0xFE20-0xFE2F`、`U+FE00..U+FE0F` 变体选择符等），宽度为 `0`。
3. **Emoji 修饰序列与 ZWJ 复合簇**：
   - 含 **`U+200D`（ZWJ）** 的字素簇（如 `👨‍👩‍👧‍👦`、`👩‍💻`）：现代终端将其合成为单个字形，按 **2 列** 计宽（而非当前 `4+` 个独立 Emoji 累加为 `8` 列）；
   - 含 **`U+FE0F`（VS16，Emoji Presentation）** 的字素簇（如 `⚙️`、`⚠️`、`☑️`、`2️⃣`）：即使基础码点在 BMP 中原为窄字符，只要携带 `U+FE0F`，即按 **2 列** 计宽；
   - 含 **`U+FE0E`（VS15，Text Presentation）** 的字素簇（如 `src/render/symbols.mjs` 的 `⚙︎`、`⚖︎`、`✦︎`、`✖︎`）：明确请求文本呈现，按基础码点文本宽度（**1 列**）计宽（确保兼容并保持 `test/symbols.test.mjs:25` 通过）；
   - **Emoji 肤色修饰符**（`U+1F3FB..U+1F3FF`）作为组合成分附着在基础 Emoji 上时，整个簇占 **2 列**（而非基础 2 + 修饰符 2 = 4）；单独出现时才占 2 列；
   - **国旗区域指示符对**（两个 `U+1F1E6..U+1F1FF` 组成一个 Grapheme Cluster）：整体占 **2 列**。
4. **补充完整 East Asian Width `W`/`F` 区间**：
   - 保留现有 `WIDE` 表并补充缺失区间：韩文 Jamo 兼容与扩展（`0x2329-0x232A`、`0x2E80-0x303E`、`0x3040-0xA4CF`、`0xA960-0xA97F`、`0xAC00-0xD7A3`、`0xF900-0xFAFF`、`0xFE10-0xFE19`、`0xFE30-0xFE6F`、`0xFF00-0xFF60`、`0xFFE0-0xFFE6`）、Emoji/象形符补充块（`0x1F000-0x1FAFF`、`0x20000-0x3FFFD`）、常用默认宽 Emoji 符号（`0x231A-0x231B`、`0x23E9-0x23EC`、`0x23F0`、`0x23F3`、`0x25FD-0x25FE`、`0x2614-0x2615`、`0x2648-0x2653`、`0x267F`、`0x2693`、`0x26A1`、`0x26AA-0x26AB`、`0x26BD-0x26BE`、`0x26C4-0x26C5`、`0x26CE`、`0x26D4`、`0x26EA`、`0x26F2-0x26F3`、`0x26F5`、`0x26FA`、`0x26FD`、`0x2705`、`0x270A-0x270B`、`0x2728`、`0x274C`、`0x274E`、`0x2753-0x2755`、`0x2757`、`0x2795-0x2797`、`0x27B0`、`0x27BF`、`0x2B1B-0x2B1C`、`0x2B50`、`0x2B55`）。

#### 3. ANSI-aware Token 化与 `wrap` / `clipTo` / `padTo` 统一设计

当前 `width.mjs` 中 `ANSI` 正则（第 17 行）仅匹配 CSI，且 `clipTo` 完全无视转义序列，`wrap` 第 52 行的 SGR 重置匹配 `/\[00m$/` 永远无法清空 `active`。改造方案如下：

1. **统一词法切片器 `tokenizeAnsi(text)`**：
   将字符串拆分为 `{ type: 'ansi', raw, isSgr, isReset, isOsc8 }` 与 `{ type: 'text', raw }` 令牌流：
   - 识别完整 SGR / CSI：`\x1b\[[0-9;?]*[ -/]*[@-~]`；
   - 识别受控 OSC 8 超链接：`\x1b\]8;[^;\x07\x1b]*;[^\x07\x1b]*(?:\x07|\x1b\\)`（用于 Markdown 可点击链接的跨行状态保持）；
   - 其他非 SGR/OSC8 残余控制字符在进入 `width.mjs` 前应已被 R2 净化器剥离；在 `stripAnsi` 中同时剥离 CSI 与 OSC 8 包装，保证 `visibleWidth` 纯净测量可见字素簇。
2. **修复 `wrap` SGR 状态机 Bug（`src/ui/width.mjs:52`）**：
   - 将错误的 `/\[00m$/` 修正为解析 SGR 参数列表：若 CSI 以 `m` 结尾且参数为空（`\x1b[m`）或包含独立参数 `0` / `00`（如 `\x1b[0m`、`\x1b[m`、`(?:^|;)0*(?:;|$)`），清空 `activeSgr = ''`（若后续仍有其他属性则保留其后属性）；否则追加到 `activeSgr`（可使用紧凑合并表或定长累积）。
   - 同时跟踪 `activeOsc8`（遇到 `\x1b]8;;url\x07` 记录链接起点，遇到 `\x1b]8;;\x07` 清空）。
   - **跨行闭环**：每次在折行点切断时，当前行尾若存在未闭合的 `activeSgr` 或 `activeOsc8`，先补齐闭合（`\x1b]8;;\x07` / `\x1b[0m`），下一行首自动重放 `activeOsc8 + activeSgr`，彻底杜绝跨行颜色泄漏或整屏变色。
3. **ANSI-aware `clipTo(text, columns, { ellipsis = '' } = {})`**：
   - 使用 `tokenizeAnsi(text)` 顺序扫描；
   - 遇到 `ansi` token：若为 SGR 或 OSC 8，原样保留并更新 `hasOpenSgr` / `hasOpenOsc8` 状态，**不计入宽度**；
   - 遇到 `text` token：按 `segmentGraphemes()` 逐个字素簇累加 `graphemeWidth()`；若加上当前字素簇后超过 `columns - visibleWidth(ellipsis)`，立即停止并在末尾追加 `ellipsis`（仅当实际发生截断且 `columns >= visibleWidth(ellipsis)` 时）；
   - 截断结束时，若存在未闭合的 `OSC 8` 或 `SGR`（`hasOpenSgr === true`），自动补齐 `\x1b]8;;\x07` 与 `\x1b[0m`（保证截断后的单元格永远不会污染旁边的分隔线 `│` 或右侧分屏）。
4. **`padTo(text, width, align = 'left')`**：
   - `const w = visibleWidth(text)`；若 `w > width`，调用 ANSI-aware `clipTo(text, width)`（且保证不破坏闭合状态）；若 `w < width`，按对齐方式填充空格 `' '.repeat(width - w)`。
   - 新增辅助函数 `clipTailTo(text, width, ellipsis = '…')`：专门服务输入框横向滚动窗口与状态栏右区超长截断，按 Grapheme 倒序累加直至预算耗尽。

---

### 2.3 输入体验、光标模型与按键序列修复方案

当前 `bottom.mjs`、`home.mjs` 与 `session-keys.mjs` 的输入模型仅维护一个纯字符串 `input`（只能尾部追加与尾部删除），无法移动光标，且在无括号粘贴和 Application Cursor Mode 终端下存在明显缺陷。

#### 1. 光标模型与 Grapheme 级编辑原语
将单字符串 `ui.input` 升级为带光标的纯文本编辑模型（对外仍暴露 `ui.input` getter/setter 保持兼容，内部维护 `ui.cursor` —— 以 UTF-16 code unit 偏移或 Grapheme 索引表示，且始终吸附在字素簇边界）：

- **左移（`←` / `Ctrl+B` 在输入上下文或独立绑定，需注意 `Ctrl+B` 默认是 `app:prefix`，因此左右移动优先绑定 `←`/`→`、`Home`/`End`、`Ctrl+A`/`Ctrl+E`）**：
  借助 `Intl.Segmenter` 找到严格小于当前 `cursor` 的最后一个字素簇起始偏移；
- **右移（`→`）**：找到从当前 `cursor` 出发的字素簇结束偏移；
- **退格（`Backspace` / `Ctrl+H`）**：删除 `[prevGraphemeStart, cursor)` 区间并移动 `cursor = prevGraphemeStart`；
- **前向删除（`Delete` `\x1b[3~`）**：删除 `[cursor, nextGraphemeEnd)` 区间；
- **词级删除（`Ctrl+W` / `Alt+Backspace`）**与**行内编辑（`Ctrl+A` 行首、`Ctrl+E` 行尾、`Ctrl+K` 删至行尾、`Ctrl+U` 删至行首或清空）**；
- **多行输入光标映射（`src/ui/screen.mjs:247-249`）**：
  当 `ui.input` 含 `\n` 或超宽自动折行时，根据 `ui.input.slice(0, ui.cursor)` 计算光标所在逻辑行与列（`visibleWidth`），正确将终端物理光标置于字符插槽位置，而非永远钉在最后一行末尾。
- **`home.mjs` 居中输入框同步升级**：复用同一 Grapheme 编辑原语与 `clipTailTo`/`windowSlice(input, cursor, inner)` 算法，确保光标始终保持在可见框 `[leftPad + 2, leftPad + 2 + inner]` 区间内，支持长中文输入时的双向视口滑动。

#### 2. 补充 SS3（`\x1bO[A-Z]`）与扩展按键分词
在以下三处字节流分词正则中同步扩展 SS3 与常见功能键识别：
- `src/ui/session-keys.mjs:24`
- `src/cli/home.mjs:76`
- `src/cli/picker.mjs:58`

当前正则仅匹配 `\x1b\[[0-9;~]*[A-Za-z~]`（CSI）。改造为统一共享分词器 `tokenizeKeys(chunk)`（放入 `src/ui/keymap.mjs` 或独立工具函数）：
```js
const KEY_TOKEN_RE = /\x1b\[200~|\x1b\[201~|\x1b\[<[0-9;]+[Mm]|\x1b\[[0-9;?]*[A-Za-z~]|\x1bO[A-Za-z]|\x1b[\s\S]|[\s\S]/gu
```
并增加按键规范化映射（`normalizeKey`）：
- `\x1bOA` → `\x1b[A`（Up）、`\x1bOB` → `\x1b[B`（Down）、`\x1bOC` → `\x1b[C`（Right）、`\x1bOD` → `\x1b[D`（Left）；
- `\x1bOH` / `\x1b[1~` → `\x1b[H`（Home）、`\x1bOF` / `\x1b[4~` → `\x1b[F`（End）；
- 在 `keymap.mjs:12-26` `NAMED` 表中补齐 `left: '\u001b[D'`、`delete: '\u001b[3~'`。
- **注意分块拆包边界**：若 `process.stdin` 单次 `data` chunk 在 `\x1b` 后被内核缓冲区截断，增加 20ms 微缓冲或状态机缓存未闭合 ESC 前缀，防止将半截方向键误判为孤立 `Esc`。

#### 3. 收口括号粘贴拦截并接通 `pastingBurst` 节流防抖（消除死路径、撤销绕过与粘贴卡顿）
当前存在两处粘贴链路缺陷：
- **粘贴状态遮蔽与撤销绕过**：`src/ui/session-keys.mjs:22, 25-31` 在进入 `bottom.handleKey`（`L97`）前用局部 `let pasting = false` 抢先拦截 `\x1b[200~` / `\x1b[201~` 并直接拼接 `ui.input += key`（同时逐字执行 `refreshCompletions(); redraw()`），导致 `src/ui/bottom.mjs:83-90` 的 `state.pasting` 在实际运行中沦为死路径，且整段括号粘贴完全绕过了 `snapshotForUndo()`（`bottom.mjs:42-48`）；
- **无括号粘贴节流未接通**：`src/ui/bottom.mjs:139` 计算了 `state.pastingBurst = state.burstCount >= PASTE_BURST_MIN`，但 `src/ui/session-keys.mjs:100` 无条件调用 `refreshCompletions(); redraw()`，且 `src/ui/session-completions.mjs:22` 内含同步 `fs.readdirSync`。

改造策略（在 **Batch 1** 一并落地）：
1. **将粘贴拦截统一收口至 `bottom.handleKey`**：移除 `src/ui/session-keys.mjs:22, 25-31` 的局部 `pasting` 抢先拦截，使 `\x1b[200~` / `\x1b[201~` 及粘贴区间字符统一经 `bottom.handleKey`（`bottom.mjs:83-90`）消费；在 `bottom.mjs:83` 收到 `\x1b[200~` 时调用 `breakTypingGroup(); snapshotForUndo()`，确保整段括号粘贴作为单步记录入撤销栈（`Ctrl+Z` 可整段撤回）。
2. **接通 `pasting` 与 `pastingBurst` 节流防抖**：在 `session-keys.mjs` 处理 `bottom.handleKey` 消费的按键后：
   - 若 `bottom.state.pasting || bottom.state.pastingBurst`（即 `ui.pasting || ui.pastingBurst`）为 `true`：跳过同步 `refreshCompletions()`，并启动/重置一个 `40ms` 的 `burstEndTimer`（`.unref()`）；
   - 当连击结束（40ms 内无新字符到达）或收到 `\x1b[201~`（括号粘贴结束）时，统一归零 `pastingBurst = false`、`burstCount = 0`，并执行**一次** `refreshCompletions()` + `requestRedraw()`；
   - 将多字节快速粘贴的多次 `redraw()` 合并进同一个 `setImmediate` / 16ms 帧合并窗口中，彻底消除粘贴大段文本（尤其是含 `@` 符号的代码栈）时的磁盘阻塞与屏幕撕裂。

---

## 3. 排版禁则、边距留白与多窗格布局重塑

### 3.1 CJK 排版禁则、英文软折行与悬挂缩进

#### 1. 中文标点避头尾禁则与英文词/路径软折行（`src/ui/width.mjs`）
在 `wrap(text, columns, options)` 中引入基于断行候选点（Break Opportunities）的双层策略，替代当前纯贪心 `currentWidth + width > limit`：

- **行首避头集（禁则：不得出现在行首）**：
  `NO_START = new Set([...'，。、；：？！…—·’”》」』】）〕〉》〗｝］.,;:?!)]}'])`
- **行尾避尾集（禁则：不得出现在行尾）**：
  `NO_END = new Set([...'‘“《「『【（〔〈《〖｛［([{'])`
- **软折行断点优先级**（当剩余预算放不下当前 token 时，回溯查找最近合法断点）：
  1. 空白符之后（空格 `' '`）；
  2. 连字符 `-`、斜杠 `/`、竖线 `|`、点号 `.`（仅当后接字母或用于长路径/URL 拆行时）之后，避免把 `completionsKind`、`origin/main`、`12:26:51` 在任意字母处腰斩；
  3. CJK 字符边界（需同时满足：下一行首个可见字素簇不在 `NO_START` 中，且当前行末最后一个可见字素簇不在 `NO_END` 中）。
- **禁则调整规则与防死循环护栏**：
  - 若当前即将折断的位置导致下一行首字符 $\in \text{NO\_START}$：尝试将上一行最后一个非 `NO_END` 字素簇**推入下一行**（与行首标点作伴）；若无法推字（例如整行全是标点或 `limit <= 3`），则允许标点留在行尾溢出最多 1 列或降级硬断，防止无限回退导致死循环；
  - 若当前行末最后一个字素簇 $\in \text{NO\_END}$：将其连同前导连字一并**推入下一行**；
  - 若单个超长英文标识符/URL（如 80 字符 Token）超过整行可用宽度 `limit`：在最近的 `/`、`-`、`_`、`=` 处断开；若仍无断点则退化为硬断行，保证绝不撑破终端宽度。

#### 2. 统一左基线与 Markdown 悬挂缩进（升级 `src/ui/screen.mjs:259-283`）
针对 `ui-review-20261127-gemini.md` 指出的「Col 0 / Col 2 / Col 4 左边缘来回跳」与「列表项续行不对齐」问题，制定统一列网格规范：

- **Col 0-1（角色轨 / 状态轨）**：仅放左轨字符与间隔：
  - 用户回合：`▎ `（Col 0 为 `▎`，Col 1 为空格，正文从 **Col 2** 起排；取消冗余的 `❯`，将 `❯` 专留给底部输入框唯一焦点）；
  - 助手/工具/系统：`  `（前 2 列留白，正文从 **Col 2** 起排）。
- **增强 `leadingIndent(text, columns)`**：
  将当前硬编码 4 字符 `GUTTER` + 6 列上限，扩展为识别结构化前缀的**悬挂缩进计算器**：
  1. 剥离 SGR 后匹配左轨与前缀模式：
     - 用户区块线 `^▎\s*` → 续行前缀改为保留连续竖线 **`▎ `**（而非纯空格！这样多行用户消息的左侧色条 `▎` 在折行后保持连续实线，彻底消灭“虚线断裂感”）；
     - Markdown 引用块 `^\s*▎\s*` 或 `^\s*>\s*` → 续行同样补齐柔和色竖线前缀；
     - Markdown 无序列表 `^(\s*[•\-*+]\s+)` → 续行悬挂缩进等于列表符号结束后的正文起排列（如 `  • ` 占 4 列，续行缩进 4 列空格）；
     - Markdown 有序列表 `^(\s*\d+[.)]\s+)` → 续行悬挂缩进对齐编号后的正文首列；
     - 附属折叠/树形行 `^(\s*[└↳⤴]\s+)` → 续行对齐 `└ ` 之后的正文首列；
  2. 上限保护：悬挂缩进上限从 6 放宽到 `Math.min(cells, Math.max(0, Math.floor(columns * 0.35)))`（窄终端自动收紧），确保正文至少保留 12 列可读宽度。

---

### 3.2 边距留白、分屏分隔线与滚动指标隔离

#### 1. 分隔线 `│` 两侧强制 1 列安全留白（`src/ui/screen.mjs:144-145, 225`）
当前侧栏与左右分屏直接将内容拼接 `│`，导致中文奇偶余数刚好凑满列数时文字直接撞上 `│`。改造如下：

- **单栏 + 右侧栏（`screen.mjs:210, 222-225`）**：
  - 预留 1 列右内边距与 1 列左内边距：
    - 主栏内容折行宽度：`contentWidth = Math.max(10, bodyColumns - 1)`（即右侧固定保留至少 1 列呼吸空白）；
    - 渲染拼装：`padTo(line, bodyColumns)` + `borderColor + '│' + reset + ' '` + `padTo(sideText, side.width - 2)`；
    - 对应调整 `sidepanel.mjs:18` 的 `inner = Math.max(8, width - 3)`（扣除左 1 空格 + 右 1 空格 + 分隔线边距）。
- **左右分屏（`screen.mjs:131, 144-145`）**：
  - 每个窗格之间用 `' │ '`（3 列：`空格 + 细线 + 空格`）或至少左右各 1 列内边距分隔；
  - 单格内容折行预算 `paneContentWidth = Math.max(10, cellWidth - 1)`，保证左格末字永远与 `│` 隔开至少 1 列空格，右格首字前保留 1 列左缓冲（统一对齐 Col 2/Col 1 网格）。
  - 同时在分屏顶部增加 **1 行轻量窗格标题栏**（`● 会话短ID · 标题 [焦点徽标]`，用细底线或主题次级色区分焦点格与非焦点格），解决当前分屏时两格内容直接顶到首行分不清谁是谁的问题。

#### 2. 修复 `drawPanes` / `drawStacked` 覆写 `screen.lastTotal`（`src/ui/screen.mjs:134-135, 174`）
- **问题根因**：`drawPanes` 和 `drawStacked` 循环调用 `this.visibleRows()` 导致 `this.lastTotal` / `this.lastBody` 被最后一个窗格覆写；`session-screen.mjs:89,132` 的 `scrollToUnit` 与 `jumpToSeq` 读取 `screen.lastTotal` 时在聚焦第 0 格时算错最大滚动距离。
- **修复方案**：
  1. `visibleRows` 改为返回结构化结果 `{ rows, total, bodyRows }`（或提供 `visibleWindow` 方法，保留 `visibleRows` 兼容既有用例）；
  2. `Screen` 维护 `this.paneMetrics = [{ total, bodyRows }, ...]` 数组；
  3. `drawPanes` / `drawStacked` 渲染完成后，将 `this.lastTotal` 与 `this.lastBody` 显式设为**当前焦点窗格**（`frame.focusIndex ?? 0`）的指标；
  4. `createScreenView` 中的 `scrollToUnit` 与 `jumpToSeq` 优先读取 `screen.paneMetrics[ctx.focus()]`（并在 `pane.mjs:69` 修复 `loadOlder` 将事件条数 `added` 直接加到行偏移 `pane.scroll` 的错位，改为重算新增事件折行后的实际行数增量 `addedRows`）。

#### 3. 输入区、首页 `home` 与 `picker` 呼吸感布局与终端窗口标题
1. **底部输入区与分屏多行输入高度对齐（`screen.mjs:231-240`；分屏 `screen.mjs:128-129, 148-153, 160-161, 183-188`）**：
   - 将顶满全屏的 `\x1b[90m───...` 改为主色/边框色微弱分隔线，在插话模式（`ui.steer`）或编辑排队项模式（`ui.editing`）下，分隔线与提示符左侧渲染显式徽标（如 `✎ 编辑排队项` / `⇢ 插话`），不再仅靠 `\x1b[33m` 裸黄色区分；
   - 输入文本区域左起留 1 列空隙（` ❯ ...`），多行输入支持平滑扩展至最多 `Math.min(8, Math.floor(rows * 0.35))` 行；
   - **补齐分屏多行输入高度计算**：当前 `src/ui/screen.mjs:128, 160` 中分屏 `drawPanes` / `drawStacked` 传给 `layerRows` 的参数硬编码为 `chromeRows = 2, inputExtra = 0`（且 `L129, 161` 的 `bodyRows` 亦未扣除 `inputExtra`；对比单栏 `draw` `L198-205` 会先计算 `typedLines = String(frame.input ?? '').split('\n')` 与 `inputExtra` 并传入 `layerRows`），同时 `L148-150` / `L183-185` 未按 `\n` 拆分多行输入（`L152-153` / `L187-188` 亦按单行计算光标位置）。改造中（Batch 2 补齐高度与多行拆行渲染，Batch 3 统一输入区主题化渲染辅助）需将单栏 `draw` 与分屏 `drawPanes`/`drawStacked` 收口至同一套 `chromeRows`/`inputExtra` 高度预算与多行输入绘制函数，确保分屏下多行输入、浮层与状态栏互不挤压错位。
2. **首页 `home.mjs`**：
   - 借鉴 `docs/design-study.md` 中 `opencode` 的桌面应用感布局：保留垂直居中输入框（宽 `Math.min(76, Math.max(36, Math.floor(columns * 0.72)))`）；
   - 按终端宽高响应式降级：高度 `< 12` 时隐藏顶部 Logo 区块仅留单行输入框与快捷提示；宽度 `< 44` 时切换紧凑单行标题；
   - 接入主题色板与圆角框线（`╭─╮╰─╯`），输入框下方提供两列对齐的微弱快捷键提示（`Enter` 新建 · `/sessions` 历史 · `Ctrl+D` 退出）。
3. **会话选择器 `picker.mjs`**：
   - 增加动态列宽分配（标题列占 48%、工作区目录占 32%、更新时间占 12%、状态指示占 8%），窄屏（`< 60` 列）自动隐藏相对时间列或折为两行紧凑卡片，彻底告别固定 `.padEnd(36)` + `.padEnd(30)` 的硬凑；
   - 支持顶部实时过滤/搜索关键词（输入字符直接过滤标题或工作区路径），并接入主题选中行高亮背景与页码指示（`第 3/18 项`）。
4. **终端窗口标题（OSC 2 / OSC 0）**：
   - 在 `screen.enter()` 及切换/重命名会话时，通过**净化后**的 `\x1b]2;dsh-trail · <安全会话标题>\x07` 更新终端 Tab 标题（运行中可前置 `⟳ `），`screen.exit()` 时还原为空标题或默认终端标题（需经过控制字符净化器确保标题中不含 `\x07`/`\x1b` 注入）。
5. **响应式断点精细化（`src/ui/responsive.mjs`）**：
   - 在现有 `narrow (<60)` / `normal (60..119)` / `wide (>=120)` 基础上增加 `compact`（`< 44`）与纵向高度阈值 `shortRows (< 14)`：
     - `shortRows` 下限制浮层最大高度、折叠冗余空行；
     - `wide (>= 120)` 且单窗格时启用右侧栏（宽 `28..36` 列），并将侧栏与状态栏解耦，避免重复展示。

---

## 4. 色彩分级与高审美主题系统设计

### 4.1 四级终端色彩能力自适应检测

全仓当前完全没有环境变量检测（搜索 `NO_COLOR|COLORTERM` 零匹配）。在 `src/ui/theme.mjs` 新增 `detectColorCapability(env = process.env, stream = process.stdout)`，按标准优先级判定输出级别：

| 级别 | 枚举值 | 判定条件（按优先级从高到低） | SGR 渲染能力 |
|---|---|---|---|
| **Level 0** | `'none'` | `env.NO_COLOR !== undefined && env.NO_COLOR !== ''` 或 `env.TERM === 'dumb'` 或 `!stream?.isTTY`（非强制彩色时） | 禁止所有颜色与背景反色 SGR，仅允许纯文本（必要时保留纯结构符号 `▎` / `•`） |
| **Level 1** | `'basic16'` | `env.FORCE_COLOR === '1'`，或未命中 TrueColor/256 的传统 TTY（如部分旧版 `xterm` / Windows 传统控制台） | 仅输出 3/4-bit 基础 16 色 SGR（`30-37`, `90-97`, `40-47`） |
| **Level 2** | `'ansi256'` | `env.FORCE_COLOR === '2'`，或 `env.TERM` 包含 `256color` | 支持 `38;5;N` / `48;5;N` 256 色调色板 |
| **Level 3** | `'truecolor'` | `env.FORCE_COLOR === '3'`，或 `env.COLORTERM` 为 `truecolor` / `24bit`，或常见现代终端环境变量（`WT_SESSION`、`TERM_PROGRAM` 为 `iTerm.app`/`WezTerm`/`ghostty`/`vscode`/`Alacritty` 等） | 完整输出 24-bit RGB `38;2;R;G;B` / `48;2;R;G;B` |

> **配置覆盖优先级**：用户可在 `~/.dsh-trail/config.toml` 中设置 `colorMode = "auto" | "truecolor" | "256" | "16" | "none"`，但 `NO_COLOR` 遵循业界规范作为最高全局禁用开关（除非用户显式传入 `--color` 或 `FORCE_COLOR`）。

### 4.2 语义角色扩展与颜色 Token 架构

修复 `src/ui/palette.mjs:21-32` 漏映射 `theme.values.accent` 的缺陷，并将调色板从 8 个前景色角色扩充为具备**表面层次、边框、选中态、语义状态**的完整 Token 集（每个 Token 定义 `{ fg, bg, bold, dim, italic }` 的 RGB 三元组与自动降级到 256 色 / 16 色的查表函数）：

1. **对话与内容层**：
   - `userText`（用户正文前景色）、`userBar`（用户左轨 `▎` 强调色）、`userSurface`（可选极微弱用户块底色，TrueColor/256 下提升区块包裹感）；
   - `assistantText`（助手主文本）、`heading`（Markdown 标题主色+加粗）、`codeText` / `codeSurface` / `codeHeader` / `codeGutter`（代码块正文、微底色、轻量语言头徽标与可选左侧柔和竖轨，严禁封右框与底框）、`inlineCode`（行内代码微亮色/胶囊底色）、`quoteBar` / `quoteText`（引用块竖线与次级正文）、`link`（OSC 8 链接前景色+下划线）；
   - `reasoning`（推理摘要弱化色）、`systemMuted`（后台注入/折叠胶囊极弱化色）。
2. **工具与状态层**：
   - `tool`、`job`、`success`、`warning`、`error`、`info`。
3. **UI Chrome 与浮层层**：
   - `accent`（主交互高亮/光标焦点 `❯`/`▸` —— 修复原 `palette.mjs` 漏接问题）；
   - `border`（普通分隔线 `│`/`─` 柔和灰，替代硬编码 `\x1b[90m`）；
   - `borderFocus`（焦点窗格/活动浮层卡片边框色）；
   - `surfacePopup` / `selectionBg` / `selectionFg`（浮层面板与当前选中项背景反衬）；
   - `statusBg` / `statusFg` / `statusPillBg`（柔和分段式状态栏，替代全行刺眼反色 `\x1b[7m`）；
   - `steerAccent`（替代 `screen.mjs:150,185,235` 硬编码 `\x1b[33m`）。

### 4.3 六套高审美现代主题预设（兼顾旧配置兼容与四级自动降级）

保留 `config.toml` 中既有预设名别名向后兼容（`default` → 映射至 `midnight`，`dark` → `midnight` 高对比版，`light` → `paper-light`，`mono` → `mono`），在原有 4 套基线预设之上新增 **2 套高审美现代预设**（白紫冷调点缀主题 **`violet-frost`** 与经典柔和暖暗色主题 **`catppuccin-mocha`**），全系 6 套预设均支持 4 级色彩能力（TrueColor → 256 → 16 → `NO_COLOR`）自动降级：

| 主题预设 | 适用终端场景 | 核心色彩气质（TrueColor RGB 参考值） |
|---|---|---|
| **`midnight`**（默认深邃暗色） | 深色现代终端（Windows Terminal / Ghostty / iTerm2） | 温和炭黑底衬 + 清透蓝青左轨（`#56B6C2`） + 柔白正文（`#E2E8F0`） + 琥珀工具色（`#E5C07B`） + 灰紫后台胶囊（`#64748B`） + 低饱和深灰分隔线（`#334155`） |
| **`nord-mist`**（冷调雾蓝） | 偏好低疲劳长会话的极地蓝灰暗底 | 冰蓝主强调（`#88C0D0`） + 霜白正文（`#ECEFF4`） + 鼠尾草绿成功态（`#A3BE8C`） + 柔粉错误态（`#BF616A`） + 极光紫作业态（`#B48EAD`） |
| **`catppuccin-mocha`**（经典柔和暖暗色，**新增**） | 夜间低眩光、莫兰迪暖紫暗底偏好 | 温润炭紫微底衬（`#1E1E2E`） + 柔暖奶白正文（`#CDD6F4`） + 薰衣草蓝用户轨（`#89B4FA`） + 丁香紫主强调/标题（`#CBA6F7`） + 桃橙工具色（`#FAB387`） + 莫兰迪绿成功态（`#A6E3A1`） + 柔粉错误态（`#F38BA8`） |
| **`paper-light`**（温润亮色） | 日间浅色终端背景 | 深石板正文（`#1E293B`） + 靛蓝用户轨（`#2563EB`） + 焦糖工具色（`#B45309`） + 浅灰卡片选区底（`#E2E8F0`） + 柔和灰边（`#CBD5E1`），彻底告别原 `light` 预设下 `screen.mjs` 硬编码 `\x1b[33m`/`\x1b[7m` 不可读问题 |
| **`violet-frost`**（白紫 / 紫罗兰冷调点缀，**新增**） | 日间洁净亮白终端、冷霜白紫审美偏好 | 洁净冷霜亮底（`#F5F3FF` 代码微底 / `#EDE9FE` 选区） + 深黛墨紫正文（`#1E1B4B`） + 紫罗兰主强调（`#7C3AED`） + 薰衣草左轨（`#8B5CF6`） + 冷青蓝工具色（`#0284C7`） + 柔紫灰边框（`#DDD6FE`） + 青碧成功态（`#0D9488`） |
| **`mono`**（高对比无彩） | 极简偏好、无障碍/单色终端 | 纯灰阶 + 字重（`bold` / `dim` / `underline` / 精细框线）构建层次，零色相干扰 |

#### 4.3.1 新增预设四级色彩能力降级映射表（`violet-frost` 与 `catppuccin-mocha`）

`src/ui/theme.mjs` 与 `src/ui/palette.mjs` 对每个语义 Token 同时声明 24-bit TrueColor、256 色近似码与 16 色安全回退码，运行期按 `detectColorCapability()` 自动降级（`Level 0` `none` / `NO_COLOR` 下全角色返回空 SGR 仅留文本与结构符号）：

| 语义角色 | `violet-frost`（TrueColor → 256色 → 16色） | `catppuccin-mocha`（TrueColor → 256色 → 16色） |
|---|---|---|
| `assistantText` | `#1E1B4B` → `38;5;17` → `30` | `#CDD6F4` → `38;5;252` → `37` |
| `userBar` / `userText` | `#8B5CF6` / `#4C1D95` → `38;5;99` / `38;5;55` → `35` | `#89B4FA` / `#B4BEFE` → `38;5;111` / `38;5;147` → `94` |
| `accent` / `heading` | `#7C3AED` / `#5B21B6;bold` → `38;5;93` / `1;38;5;55` → `35` / `1;35` | `#CBA6F7` / `#CBA6F7;bold` → `38;5;183` / `1;38;5;183` → `95` / `1;95` |
| `tool` / `job` | `#0284C7` / `#9333EA` → `38;5;32` / `38;5;129` → `34` / `35` | `#FAB387` / `#F5C2E7` → `38;5;216` / `38;5;218` → `33` / `95` |
| `success` / `warning` / `error` | `#0D9488` / `#D97706` / `#DC2626` → `38;5;30` / `38;5;172` / `38;5;160` → `32` / `33` / `31` | `#A6E3A1` / `#F9E2AF` / `#F38BA8` → `38;5;151` / `38;5;223` / `38;5;211` → `92` / `93` / `91` |
| `reasoning` / `systemMuted` | `#6B7280` / `#9CA3AF` → `38;5;242` / `38;5;246` → `90` / `2;30` | `#6C7086` / `#585B70` → `38;5;243` / `38;5;240` → `90` / `2;37` |
| `border` / `borderFocus` | `#DDD6FE` / `#7C3AED` → `38;5;189` / `38;5;93` → `37` / `35` | `#45475A` / `#CBA6F7` → `38;5;238` / `38;5;183` → `90` / `95` |
| `selectionBg` / `selectionFg` | `#EDE9FE` / `#3B0764` → `48;5;255` / `38;5;53` → `47` / `30` | `#313244` / `#CDD6F4` → `48;5;236` / `38;5;253` → `44` / `37` |
| `codeSurface` / `inlineCode` | `#F5F3FF` / `#6D28D9` → `48;5;255` / `38;5;92` → `47;30` / `35` | `#181825` / `#F5C2E7` → `48;5;234` / `38;5;218` → `40` / `95` |
| `statusBg` / `statusFg` | `#F3E8FF` / `#3B0764` → `48;5;255` / `38;5;54` → `47` / `30` | `#181825` / `#BAC2DE` → `48;5;234` / `38;5;250` → `40` / `37` |

> **全面接入**：改造后，`home.mjs`、`picker.mjs`、`sidepanel.mjs`、`list-layer.mjs`、`pending.mjs`、`view.mjs:completionLines` 及 `screen.mjs` 状态栏/分隔线/输入框均通过 `paletteOf(theme, capability)` 取色，**全仓清除硬编码 `\x1b[7m`、`\x1b[33m`、`\x1b[90m`**。用户既可在 `~/.dsh-trail/config.toml` 配置 `theme = "violet-frost"` / `"catppuccin-mocha"`（或沿用旧名 `"dark"`/`"light"`），也可逐角色覆盖 `{ accent = "38;5;99" }`。

### 4.4 柔和分段式 / 胶囊式状态栏视觉规范

结合 `docs/archive/ui-review-20261127-gemini.md` 的信息减负建议与现代 TUI 美学，重塑底层状态栏（替代全行粗暴 `\x1b[7m` 反色）：

1. **移除冗余字段**：
   - 删除常态 `已连接` 文字（仅以绿点 `●` 表示已连接，断连/重连时显示琥珀/红色 `○ 重连中`）；
   - 不在状态栏堆砌 `468 条` 等无决策价值计数；
   - `更多历史` 不占状态栏固定位，改为顶部视口提示行（`↑ 向上滚动加载更早历史`）或滚动进度徽标。
2. **分段式视觉结构（TrueColor/256 色下采用深浅对比底色块，16 色下采用柔和分隔）**：
   ```text
   ● c947cc25  deepseek-v4-pro · akari                 ctx 8%  队列 1  ⟳ 运行中
   ```
   - **左区（身份锚）**：状态圆点（语义绿/红） + 短会话 ID（弱化灰/次亮） + 模型与预设（主色，窄屏自动整段优雅退避）；分屏模式下右侧附加焦点徽标 `[焦点 1/2]` 或快捷键提示 `[⌃B …]`。
   - **右区（运行态）**：上下文占用百分比（`ctx < 70%` 柔灰、`70-89%` 琥珀警示、`>=90%` 红警，256/TrueColor 可附带 4 格迷你进度条 `▓▓░░`） + 排队数胶囊（仅 `queueSize > 0` 显示） + 呼吸感运行指示（`⟳ 运行中` 使用主题 `accent` 色）。
   - **背景规范**：整行使用极低对比度深色条（如 `midnight` 下 `#1E293B` 底色）而非刺眼全行白底黑字反色 `\x1b[7m`；在 `NO_COLOR` 或 `mono` 下退化为顶部加细横线 `───` 隔开的素净状态行。

---

## 5. Markdown 富渲染与流式一致性设计

### 5.1 扩展 `src/ui/markdown.mjs` 与剥离独立可选 `src/ui/syntax.mjs`

当前 `src/ui/markdown.mjs` 仅 37 行，无法渲染行内格式、引用、分割线与表格。改造遵循仓库**「每个文件只做一件事」**原则：保持 `src/ui/markdown.mjs` 职责聚焦（仅负责流式与落盘统一、块级结构切分、行内代码/粗斜体/删除线/安全 OSC 8、引用块、水平分割线与 CJK 表格对齐），**将代码关键字着色剥离为独立可选小模块 `src/ui/syntax.mjs`**；整体继续保持**零外部依赖**与**高容错性**，将输入拆解为结构化渲染行 `{ line, kind, meta }`：

#### 1. 块级结构扩展（`src/ui/markdown.mjs`）
1. **围栏代码块（```` ``` ```` / `~~~` 及 4 反引号嵌套）—— 严禁封右框与底框**：
   - 支持任意长度 $\ge 3$ 的反引号/波浪线围栏开闭匹配（内层 3 反引号不会提前闭合 4 反引号外框）；
   - **防框选粘带视觉规范（保护终端鼠标拖选复制）**：
     - **严禁使用右侧封闭边框 `│` 与底框 `╰────╯`**！在终端模拟器中，用鼠标拖拽框选多行代码时，右侧竖线与底框字符会被一并选入剪贴板；因此代码块绝不做四边封闭框；
     - **顶栏（轻量语言头徽标）**：渲染为弱化语言标签行（如 `  ── ts ──` 或 `  [ts]`，使用 `codeHeader` 弱化色，不延伸右竖框）；
     - **代码行（左轨或微底色）**：默认采用**左侧柔和单竖轨**（`  ▎ <代码行>`，使用 `codeGutter` 弱化色）或极浅缩进微底色（`codeSurface`），右侧完全留白无任何边框字符；
     - **无前缀纯净复制友好模式**：支持在 `~/.dsh-trail/config.toml` 配置 `codeBlockPrefix = false`（关闭左侧 `▎` 前缀，仅以 2~4 列缩进与可选微底色区分代码块），确保鼠标直接拖选多行源码时**零装饰字符混入**；同时 `/copy`（`src/ui/commands-run.mjs:144-162`）继续直接提取原始事件文本（并可扩展支持提取当前锚点块纯源码），无需经过终端装饰字符。
   - **未闭合围栏自适应状态机**：当流式输出处于代码块中途尚未收到闭合 ```` ``` ```` 时，状态机正常将后续文本标为 `code` 并保留顶栏语言徽标，闭合帧到达时平稳结束代码块状态（仅留自然行距/空行，**不再打印与开头一样的 `── js ──` 闭合线，也不补全底框**），彻底消除混淆与多余行高噪音。
2. **引用块（`> quote`，支持嵌套 `>>`）**：
   - 渲染为 `▎ `（使用次级引用竖线色 `quoteBar` + `quoteText`），且与第 3.1 节的 `leadingIndent` 联动，折行后自动保留 `▎ ` 续行竖线。
3. **水平分割线（`---` / `***` / `___`）**：
   - 渲染为占当前内容宽度 `min(columns - 4, 48)` 的细线 `────────────────`，使用 `border` 弱化色。
4. **Markdown 表格（`| col1 | col2 |` + 分隔行 `| --- | :---: | ---: |`）**：
   - 解析对齐方向（左/中/右），使用第 2 节升级后的 **`visibleWidth()`** 计算每列真实最大宽度（完美适配中英文混排表格）；
   - 若总列宽超过可用视口宽度：按各列内容密度比例压缩超宽列并使用 `wrap()` 在单元格内折行，或渲染为制表符框线表格（`┌─┬─┐` / `│ │ │` / `├─┼─┤` / `└─┴─┘`）；
   - 表头行自动加粗并使用主题 `heading` 色。
5. **标题与嵌套列表**：
   - H1 保留明显视觉权重（如主色加粗 + 底部微弱短线或 `# ` 徽标可选），H2/H3 递减色阶；
   - 无序列表按层级展示 `•` → `◦` → `▪`，有序列表保持数字对齐。

#### 2. 行内语法与安全 OSC 8 超链接（`src/ui/markdown.mjs`）
在非代码块行中运行单遍扫描行内解析器 `renderInline(text, palette, options)`（遇到未闭合标记如单个 `*` 或 `` ` `` 原样回退为纯文本，避免破坏正常路径/表达式）：

- **行内代码（`` `code` ``）**：使用主题 `inlineCode`（柔和背景或高亮前景色，保留轻微视觉边界，不再裸显示反引号或与正文混淆）；
- **粗体（`**text**`） / 斜体（`*text*`） / 粗斜体（`***text***`） / 删除线（`~~text~~`）**：分别映射为 SGR `\x1b[1m`、`\x1b[3m`、`\x1b[1;3m`、`\x1b[9m`（`NO_COLOR` 下保留文本或最简标识）；
- **OSC 8 可点击链接（`[label](url)`）**：
  - **协议安全白名单**：仅当 `url` 通过 `https:` / `http:`（及显式可信本地路径）校验且经控制字符净化器（剔除一切控制符/BEL/ESC/分号注入）后，才生成 `\x1b]8;;<safeUrl>\x07<label>\x1b]8;;\x07`（配以主题 `link` 下划线色）；
  - **降级展示**：若链接文本与 URL 不同且当前为纯文本/管道或配置 `osc8 = false`，渲染为 `label (url)`；非安全协议（如 `javascript:` 等）一律降级为纯文本原样显示，绝不封入 OSC 8。

#### 3. 模块职责收敛：独立可选语法着色模块 `src/ui/syntax.mjs`
为防止 `src/ui/markdown.mjs` 膨胀成难以维护的巨型词法器，代码关键字着色独立拆分为**轻量可选小模块 `src/ui/syntax.mjs`**：
- **严格体量与单一职责**：控制模块体积在极简单遍扫描级别（约 100~150 行），仅导出单一职责接口 `highlightCodeLine(line, lang, palette, options)`（及支持跨行字符串/块注释的轻量行状态传递）；
- **零字符改动与可选配置开关**：
  - 仅针对高频语言（`js`/`ts`/`mjs`/`py`/`sh`/`bash`/`json`/`toml`/`sql`/`rust`/`go`）做 4 类词法着色（字符串、注释、数字、语言关键字），**绝不增删或改写源码字符本身**；
  - 受 `~/.dsh-trail/config.toml` 中 **`syntaxHighlight = true | false`**（默认 `true`）控制；当 `syntaxHighlight = false`、`theme === 'mono'` 或色彩能力为 `Level 0 ('none')` 时直接零开销透传原行，且与 `markdown.mjs` 松耦合（`markdown.mjs` 可独立在无高亮模式下工作与单测）。

---

### 5.2 统一流式预览与落盘渲染管线（消除排版跳变）

#### 1. 当前割裂根因
- 流式阶段（`src/ui/view.mjs:84`）：直接执行 `entry.text.split('\n')`，导致 `# 标题` 露着 `#` 号、```` ```js ```` 露着反引号、行内样式全无；
- 落盘阶段（`src/ui/render-events.mjs:21`）：`assistant/message` 到达后突然切换为 `markdownLines()`，整个回答瞬间发生行高变化与样式跳变；
- 性能隐患（`src/ui/screen.mjs:55-68`）：流式末行每 token 变更都在 `Screen.memo` 写入一条永不复用的死键。

#### 2. 统一管线架构设计
1. **共用渲染函数 `renderAssistantMarkdown(text, { width, palette, streaming = false, osc8 = true, syntaxHighlight = true, codeBlockPrefix = true })`**：
   - `view.mjs:82-88`（流式阶段）与 `render-events.mjs:20-25`（落盘阶段）**调用完全相同的 Markdown 渲染管线**；
   - 流式阶段对尚未收到换行符的最后一行、未闭合代码块/表格保持**增量兼容**：
     - 未闭合代码块正常以轻量语言头徽标 + 左侧柔轨（或无前缀微底色）+ 可选 `syntax.mjs` 着色流式输出，待结束帧到达仅平稳结束代码块状态（不再追加封闭底框，也不回退重排已渲染行）；
     - 表格在尚未收齐分隔行前暂按普通行平滑过渡，一旦收齐分隔行立即按列对齐；行内星号未闭合时不闪烁，闭合瞬间平滑着色。
2. **与 R2 安全净化、单元增量缓存及 `store.events` 裁剪契约协同**：
   - **安全前置**：原始事件文本及流式 `entry.text` 先经 R2 终端控制字符净化器清洗后再送入 `renderAssistantMarkdown`；
   - **单元增量缓存与 `memo` 防污染**：
     - 在 `view.mjs` 中为已落盘的不可变历史事件单元（`unit.id = 'e' + seq`）建立按 `(unitId, width, detailsHash, themeHash, folded, anchored)` 索引的**单元级渲染缓存**，彻底消除当前每帧按键/流式 chunk 从第 0 条事件全量 `O(N)` 重跑 `buildUnits` 的瓶颈；
     - 在 `Screen.rowsOf`（`src/ui/screen.mjs:55-68`）中新增 `bypassMemo` 标记（或对标记为 `stream` 的瞬态末行跳过 `this.memo.set`），使流式生成过程中的数千条中间态前缀不再污染 20,000 容量折行缓存表。
   - **跨文档对齐：`store.events` 内存裁剪与 `/trajectory` / 上滚历史无缝衔接**：
     - 当超长会话触发 R2 内存保护策略（仅在 `store.events.length > 3000` 且当前窗格处于贴底跟随态 `pane.scroll === 0` 时裁剪头部最老事件，并同步清理 `seen` 集合中的对应旧 `seq`）时，**必须自动将 `state.hasMore` 置回 `true`**；
     - 由此保证用户随后向上滚动触顶时，`pane.loadOlder()`（`src/ui/pane.mjs:56-77`）能够以当前保留的最老 `events[0].seq` 作为 `beforeSeq` 向 Host 无缝分页拉回历史（且 `/trajectory` 依赖 `state.projections.turnOutline` 不受头部事件裁剪影响）；
     - `view.mjs` 单元增量渲染缓存同步按当前 `store.events` 首尾 `seq` 范围（或 LRU 上限）淘汰已被头部裁剪的旧事件缓存键，且在 `prepend()` 拉回历史后自然重建对应 `e<seq>` 缓存项。

---

## 6. 消息流降噪与认知减负设计

### 6.1 后台系统注入消息的识别与隔离规则

#### 1. 问题根因与协议边界标注
当前 `src/render/text.mjs:91-100` 对所有 `event.type === 'agent/inbox/spliced'` 无条件提取文本，`src/ui/view.mjs:65-75`（及 `src/cli/plain.mjs:40-42`、`src/ui/session-screen.mjs:29-30`）只要 `renderUserText` 非空就一律渲染为带前后空行与高亮青色 `▎ ❯ ` 的**用户发言回合**。

> **【推断说明】**：经核查全仓源码，仓库内不存在 `[work-state]` 与 `[acp:observation]` 字符串字面量。结合 `docs/archive/ui-review-20261127-gemini.md` 第 1 节真实运行帧记录及 `src/render/text.mjs:91-106`、`docs/state.md:138-142` 的实现记录，**推断** Host/Harness 注入的运行状态切片（`[work-state]`）、ACP 记忆观测（`[acp:observation | id=...]`）及其他自动化上下文钩子，均是通过 `agent/inbox/spliced`（或携带系统特征标记的 `user/message`）投递进会话日志的。

#### 2. 多级识别规则（Classifier `classifyInboxOrUserEvent(event)`）
在 `src/render/text.mjs` 引入结构化分类器，按**元信息优先、前缀兜底**的顺序识别消息来源：

1. **结构化元信息识别（前向兼容 Host 显式字段，推断可扩展）**：
   - 检查 `event.data?.source`、`event.data?.origin`、`event.data?.kind`、`entry.source`、`entry.kind`（如 `'system'` / `'harness'` / `'observation'` / `'work-state'` / `'cron'` / `'heartbeat'`）或 `role === 'system'`。
2. **内容载荷特征前缀识别（兼容当前协议）**：
   对提取后的文本去除前导空白后匹配规则表：
   - **`work-state` 切片**：文本起始匹配 `/^\[work-state\b[^\]]*\]/i` 或包含典型结构化字段头（如首行匹配 `^运行状态（harness` 或连续出现 `goal:` / `next:` / `decided:` / `open:` / `handoff:` 多段键）；
   - **`observation` 观测注入**：文本起始匹配 `/^\[acp:observation\b[^\]]*\]/i`；
   - **通用系统标签注入**：文本起始匹配 `/^\[(?:system|harness|hook|context|memory|auto-inject|acp:[a-z0-9_-]+)\b[^\]]*\]/i`（**注意排除**普通用户显式手打的常规 `[问题]`/`[1]` 等中文方括号日常句式，要求标签内为 ASCII 标识规范或带 `|`/`=` 键值对）。
3. **输出分类枚举**：
   `'user'`（真实用户发言） | `'work-state'`（任务状态切片） | `'observation'`（记忆/偏好观测） | `'system'`（其他系统注入）。

### 6.2 降噪渲染、摘要胶囊与内部 ID 剥离

针对非 `'user'` 类的后台注入事件，彻底取消 `▎ ❯ ` 用户回合样式（且在 `session-screen.mjs:29-30` 中不将后台系统注入算作“已有用户/助手对话”，避免刚建会话就被后台注入顶掉空白欢迎页）：

| 类别 | 默认渲染模式（`summary` / `collapsed`） | 展开模式（`full`） |
|---|---|---|
| **`work-state`** | **单行弱化摘要胶囊**：剥离 `goal`/`next` 等 20 行全铺字段，提取首条关键目标生成：<br>`  └ 状态快照 · <goal 摘要 40 列>（/details system full 展开）`（使用 `systemMuted` 极弱化灰） | 缩进 4 列展示结构化键值卡片（`goal` / `next` / `decided` / `open` / `handoff`），不加 `▎ ❯ ` |
| **`observation`** | **单行摘要并剥离前缀 ID**：剥离 `[acp:observation \| id=obs_... \| domain=...]` 77 列机器前缀，将核心语义（如 `用户偏好：…`）直接提至行首：<br>`  └ 观测 · <清洗后的核心文本>`（如需调试句柄，仅留末 6 位暗色置于行尾 `· #52d450`） | 展示完整观测文本与保留的短元数据头 |
| **`system`** | **静音或单行折叠**：默认仅显示 `  └ 系统注入 · <首行摘要>`（或配置 `hidden` 完全静默） | 完整缩进弱化展示 |
| **审批卡片 `callId`（`pending.mjs:50`）** | 审批卡片正文聚焦风险原因与决策选项，不再把 `call call_00_Wjdx9Zc...` 独占高对比行放于理由与热键之间；若需溯源，将其作为标题栏弱化尾标 `╭─ [授权] run_code · #Wjdx9Zc ─╮` | `/details approval full` 下在事件流中保留完整 ID |

### 6.3 扩展 `/details` 详细度控制维度与后台消息完整可配置化

#### 1. 扩展 `src/ui/detail.mjs` 至 9 个正交维度
在保留原有 6 个类别（`src/ui/detail.mjs:4-22`）的基础上，将 `CATEGORIES`、`LEVELS` 与 `DEFAULTS` 扩展至 **9 个正交维度**，并同步更新关联命令模块：

| 类别名 | 可选档位 | 新默认档位 | 控制范围说明 |
|---|---|---|---|
| `system`（**新增**） | `hidden` / `collapsed` / `full` | **`collapsed`** | 统一控制 `[work-state]`、`[acp:observation]` 及所有非用户源 `agent/inbox/spliced`（含 `推断` 标签与显式系统元信息） |
| `job`（**新增**） | `hidden` / `line` / `full` | **`line`** | 控制 `job/registered`、`job/settled` 后台作业事件；支持连续同类作业折叠 |
| `approval`（**新增**） | `hidden` / `line` / `full` | **`line`** | 控制日志流中已落盘的 `approval/asked`、`approval/decided`、`approval/policy`（注：实时待操作弹窗 `pending` 永远强制弹出不受此隐藏限制） |
| `reasoning` | `hidden` / `summary` / `full` | `summary` | 保持既有行为，增加 `summary` 宽度适配 |
| `toolCall` | `hidden` / `line` / `full` | `line` | 保持既有行为，连续静默工具调用可配合并 |
| `toolResult` | `collapsed` / `summary` / `full` | `collapsed` | 保持既有行为，优化连续折叠提示与工具错误始终高亮 |
| `error` | `line` / `full` | `line` | 保持既有行为 |
| `attachment` | `line` / `full` | `line` | 保持既有行为 |
| `subagent` | `collapsed` / `inline` | `collapsed` | 保持既有行为 |

#### 2. 后台消息与侧栏的持久化及运行期可配置化
将 `[work-state]`、`[acp:observation]` 等后台系统注入的展示策略做成完整可配置项（同时仍保留前述对其协议外层载荷与未出现字面量的 **「推断」** 边界声明）：

1. **持久化配置（`~/.dsh-trail/config.toml` 与 `src/config.mjs`）**：
   - `src/config.mjs:24-31,60-68` 原已将 `parsed.details` 透传给 `createDetails(config.details)`；在此基础上，于 `sampleConfig()`（`src/config.mjs:125-131`）与配置校验中显式支持：
     ```toml
     # 界面与渲染可选项（全部缺省即启用推荐默认值）
     theme = "midnight"            # midnight / nord-mist / catppuccin-mocha / paper-light / violet-frost / mono（兼容 default/dark/light）
     colorMode = "auto"            # auto / truecolor / 256 / 16 / none
     syntaxHighlight = true        # 独立开关 src/ui/syntax.mjs 代码关键字着色
     codeBlockPrefix = true        # true: 左侧柔和单竖轨；false: 纯缩进无前缀（鼠标框选复制零修饰）
     sidepanelWorkState = true     # 宽屏右侧栏是否显示由 [work-state] 提取的「当前进展」节

     [details]
     system = "collapsed"          # hidden / collapsed / full（控制 [work-state]、[acp:observation] 等后台注入）
     job = "line"                  # hidden / line / full
     approval = "line"             # hidden / line / full
     ```
   - 当用户配置 `system = "hidden"` 时，后台注入事件在主对话流中完全静默；设为 `"collapsed"`（默认）时渲染为单行弱化摘要胶囊；设为 `"full"` 时完整缩进弱化展开；
   - 当用户配置 `sidepanelWorkState = false` 时，即使处于宽屏单窗格模式且历史中存在 `[work-state]` 切片，右侧栏也不再展示 `当前进展` 节。
2. **运行期即时切换与三级同步链路**：
   - **`src/ui/detail.mjs`**：校验 `system` / `job` / `approval` 合法档位，`details.set('system', level)` 返回错误信息或生效并触发重绘；
   - **`src/ui/commands.mjs:6,23-30,44-57`**：更新 `COMMANDS` 中 `/details` 说明文案（由「六类」改为「九类」），在 `CATEGORY_HINTS` 中补齐 `system`、`job`、`approval` 提示，使二级补全 `/details sys` → `/details system ` → `hidden` / `collapsed` / `full` 开箱可用；
   - **`src/ui/commands-run.mjs:315-355`**：`/details` 交互列表 `showDetails`（`L319-337`）自动遍历全部 9 类支持回车循环切换（`L325` `category.padEnd(11)` 同步升级为 `padTo`），且 `/details system hidden|collapsed|full`（`L350-353`）立即生效并驱动主视口重排。

> **宽屏右侧栏（`sidepanel.mjs`）联动优化**：若运行在 `wide (>= 120 列)` 单窗格模式且 `sidepanelWorkState !== false`，当最近历史中存在解析后的 `[work-state]` 切片时，可在右侧栏底部区域新增紧凑的 `当前进展` 节（展示 `goal` / `next` 各 1 行，**「推断」** 需在解析器成功提取对应字段时激活），同时剔除右侧栏中与底部状态栏完全重复的字段或对两者分工：右侧栏专职展示 Token 用量明细（`in / out / cache`）、上下文进度条、推理强度与工作状态摘要，状态栏保持极简单行。

---

## 7. 底部浮层卡片化、滚动窗与叠放顺序治理

### 7.1 统一 `layers.mjs` 栈契约与叠放顺序修正

#### 1. 解决抢键冲突与断层
当前 `session-view.mjs:62-68` 注册顺序为 `trajectory` → `list` → `pending` → `completion`，但 `pending` 与 `completion` 未实现 `handleKey`，导致按键处理分裂在 `layers.mjs`、`session-keys.mjs`（第 36-54 行与 113-133 行）和 `session-actions.mjs`（第 38-44 行）三处，引发 `list` 与 `completion` 抢键、`pending` 拦截绕过栈等 Bug。

**统一改造原则（参照 `docs/design-study.md` 中 Codex `bottom_pane` 五条规则）：**
1. **所有浮层必须携带 `handleKey(key, ctx)` 与 `tier` 优先级**：
   - **栈渲染顺序（由上到下，越靠下越贴近底部输入框）**：
     `trajectory / popup`（只读信息） → `list`（会话/模型/队列/工作区选择面板） → `pending`（高优审批/提问交互卡） → `completion`（紧贴输入框的补全列表，**绝不允许审批卡片插在输入框与补全列表之间**）。
     > **空间逻辑说明**：补全列表直接附着于底部输入框 `❯ /det` 的语义延伸，必须紧邻输入框上方；若此时 Host 发来审批/提问卡片 `pending`，`pending` 卡片应置于补全列表**上方**（即：历史区 → `pending` 审批卡 → `completion` 补全菜单 → 输入框 `❯ /det`），或在审批激活且输入框为空时由 `pending` 独占焦点、一旦用户键入 `/` 唤起补全则补全层位于最下层贴近光标且优先消费 `↑`/`↓`/`Tab`/`Enter`/`Esc`。
2. **消除 `session-keys.mjs` 硬拦截**：
   - 删除 `session-keys.mjs:36-54` 的 `if (pending.first)` 硬编码分支和第 113-133 行的 `completion`/`popupOverride` 分散 `Esc` 逻辑；
   - 改为在 `session-view.mjs` 中为每个层提供完整 `layer` 对象，统一由 `bottom.handleKey` 调用 `layers.handleKey(key, ctx)` 从栈顶（最贴近光标层）倒序分发：
     - **`completion` 层 `handleKey`**：仅在 `ui.completions.length > 0` 时激活，消费 `↑`/`↓`/`Tab`/`Enter`（仅选定补全或直接触发执行）及 `Esc`（仅收起补全，不误关底层 `list` 或转交 `pending`）；普通字符按键返回 `false` 透传给输入框继续输入过滤；
     - **`pending` 层 `handleKey`**：仅在 `pending.first` 存在且**当前输入框为空**时消费 `y`/`Y`/`n`/`N`（审批）或 `1-9`（提问选项），始终消费 `Esc`（交由其他客户端 `next`）与空输入下的 `Enter`；当用户在输入框打字（输入解释或斜杠命令）时，数字和字母返回 `false` 落入输入框；
     - **`list` 层 `handleKey`**：消费 `↑`/`↓`/`j`/`k`/`PgUp`/`PgDn`/`Enter`/`Esc` 及行级 `keystrokes`（`d`/`s`/`e`/`g`）；
     - **`trajectory` / `popupOverride` 层 `handleKey`**：消费 `Esc` 关闭自身。

#### 2. 修正 `Screen.layerRows` 视口溢出截断方向（`src/ui/screen.mjs:92-105`）
- **现状问题**：`layerRows` 从数组索引 `0`（最顶部非焦点面板）向后累计至 `cap`，溢出时把数组尾部（即最贴近输入框的 `completion` / `pending`）截掉并替换为 `'…'`。
- **修复策略（优先保护最贴近光标的活动交互层）**：
  - 将 `layers.lines()` 改为按层返回对象数组 `[{ id, priority, lines }]`；
  - 优先保证栈顶活动层（`completion` 与 `pending`）的完整展示（为其分配最低保底行数，仅当单层本身超过终端全部可用高时才内部滚动或裁剪）；
  - 当总行数超过 `cap` 时，优先压缩或裁切上层非焦点面板（`list` / `trajectory`）并保留其首行标题与末行操作提示；如仍超出，在被裁剪层的首部或中部显示 `… 还有 N 行 …` 提示，确保底部输入框与紧邻焦点的交互指示永不丢失。

---

### 7.2 `list-layer.mjs` 滑动视口滚动窗与选中项保底可见

当前 `list-layer.mjs:16-25` 无视口窗口概念，当 `/sessions` 返回 40 条或 `/help` 返回 30+ 条时，第 15 条之后被 `Screen.layerRows` 硬砍，用户按下方向键移动光标到第 20 项时完全看不见选中光标。

**滑动滚动窗算法设计（`listLines(ui, maxVisibleRows)`）**：
1. 维护持久视口偏移 `list.scrollOffset`（初始为 `0`），由外部可用高度计算出面板内容区最大可显示条数 `viewSize`（默认上限 `Math.min(12, Math.max(4, maxVisibleRows - 4))`，扣去卡片上下边框与底栏 hint）；
2. **光标跟随钳制**：每次渲染或 `move(list, delta)` 后更新 `scrollOffset`：
   - 若 `list.index < list.scrollOffset`：`list.scrollOffset = list.index`；
   - 若 `list.index >= list.scrollOffset + viewSize`：`list.scrollOffset = list.index - viewSize + 1`；
   - 支持 `PgUp` (`\x1b[5~`) / `PgDn` (`\x1b[6~`) / `Home` / `End` 整页跳转。
3. **上下滚动指示器**：
   - 若 `scrollOffset > 0`，卡片标题栏右侧或首行显示 `▲ 上方还有 N 项`；
   - 若 `scrollOffset + viewSize < list.rows.length`，卡片底栏显示 `▼ 下方还有 M 项` 与页码/位置进度 `14/40`。

---

### 7.3 克制分级浮层视觉规范与独立 Toast 通知机制

#### 1. 框线克制分级（拒绝全员四边封闭框）
为避免窄屏、矮屏下垂直行数浪费与多框嵌套导致的视觉压迫感，严格执行**两级克制框线规范**：

| 浮层 / 组件类型 | 框线等级 | 视觉结构与节省行数收益 |
|---|---|---|
| **高优审批/提问交互卡（`pending`）**<br>**独立模态选择面板（`list-layer`，如 `/sessions`、`/model`、`/details`、`/help`）** | **完整圆角卡片框（`╭─ 标题 ─╮` … `╰─ hint ─╯`）** | 仅对需要强阻断专注或独立列表浏览的交互层启用 `renderCard({ title, badge, rows, hint, width, palette, borderRole })`，形成明确模态边界。 |
| **自动补全列表（`completion`）** | **紧凑轻量无框样式（顶部分隔细线 + 选中背景高亮 + 页码计数）** | **取消 `╭─ … ─╯` 四周封闭框**：顶行绘制 1 行细线并右置计数（`── 补全 1-6/15 ──`），列表项不画左右/底部框线，以 `▸` + `selectionBg`/`selectionFg` 整行高亮区分焦点，每开一次补全立省 2 行垂直高度与左右 4 列横向宽度。 |
| **只读弹出说明（`popupOverride` / `trajectory`）** | **轻量左轨或模态面板按需选择** | 短提示（如 `/details system` 单项查询）用左轨+微底色；长轨迹清单复用 `list-layer` 卡片。 |

```text
╭─ [授权] run_code ─────────────────────────────── 窗格 1/2 ─╮
│  需要写入工作区之外的文件路径：/etc/hosts（危险操作）       │
│  y 允许一次 · n 拒绝 · Esc 交给别的客户端          #Wjdx9Zc │
╰─────────────────────────────────────────────────────────────╯
── 补全 1-5/15 ───────────────────────────────── Tab/Enter ────
 ▸ /details      按类别调整详细程度（无参时列出九类当前档）
   /debug        ...
```

**视觉规范细则**：
1. **卡片左右留白与内边距（`pending` / `list-layer`）**：卡片左右外边距各留 1 列（宽 `Math.min(columns - 2, maxCardWidth)`），内框左右各保留 1 列空白，所有文本行经 `wrap()` + `padTo()` 严格锁定在内框宽度内，彻底根除半截换行回第 0 列的错位。
2. **分屏窗格归属徽标**：处于多窗格分屏模式时，所有与特定窗格绑定的浮层（尤其是 `$events` 推来的 `pending` 审批/提问卡），在标题栏右侧显式标注所属窗格与会话短 ID（如 `窗格 1 · c947cc25`），使用该窗格焦点高亮色，避免多窗格并行时误批另一个会话的命令。
3. **色彩分级**：
   - 审批卡（高危决策）使用主题 `warning` / `error` 边框色与显眼 `[授权]` 徽标；
   - 提问卡使用 `accent` 边框色，选项用单列符号 `◉` / `○`（或 `[x]` / `[ ]`）；
   - `completion` 补全菜单使用柔和 `border` 顶部分隔细线，当前选中项整行铺设 `selectionBg` + `selectionFg` 背景高亮，最多展示 6~8 项，超出时在顶行右侧标注 `1-6/15` 与滚动提示；
   - `list-layer` 底栏 `hint` 使用 `dim` 弱化色置于 `╰─ ... ─╯` 内侧底行或紧贴下框线。

#### 2. 独立 Toast 通知机制（解除状态栏混杂与 `noteTimer` 缺陷）
当前 `session-view.mjs:84` 的 `noteTimer` 直接修改 `extra.note` 并将提示文本塞入底层 `\x1b[7m` 反色状态栏（`view.mjs:177` `clip(extra.note, 40)`），同时存在定时器重叠、未 `.unref()`、切格串扰三大隐患。

**新机制设计**：
1. **独立 Toast 状态管理器 `createToast(onRedraw)`**（绑定至视图层而非易变的闭包 `extra` 变量）：
   - 维护 `{ id, level: 'info'|'success'|'warn'|'error', text, paneIndex, expiresAt, timer }`；
   - 每次调用 `toast.show(text, { level, durationMs = 2600, paneIndex })` 时：**先 `clearTimeout(current.timer)`**，再创建新定时器并调用 **`timer.unref?.()`**，彻底解决连击提前清零与退出挂起问题；
   - 当分屏切换焦点或 `retarget` 会话时，通过 `toast.clearForPane(oldIndex)` 或在通知气泡上注明来源窗格避免串扰。
2. **紧凑视觉呈现解耦（禁止三行框）**：
   - **取消 `╭─ … ─╯` 框线**，改为紧贴输入区分隔线右侧或状态栏上沿右对齐的**单行高对比胶囊**（如 ` [✓ 已复制 128 字节] `，使用对应语义色前景色与胶囊底色 `statusPillBg`），仅占 1 行高度、不挤占窄屏/矮屏宝贵正文行数；
   - 仅当终端宽度 `< 60`（`narrow`）或高度极矮（`shortRows < 14`）时，降级临时嵌入状态栏右侧胶囊区，且确保状态栏自身核心连接态与会话标识不被抹除。

---

## 8. Phase 2 实施拆分与视觉/单测验收清单

### 8.1 分批实施路线图（确保每批可独立编译、测试与回滚）

| 批次 | 目标主题 | 涉及模块清单 | 依赖关系与关键注意 |
|---|---|---|---|
| **Batch 1** | **Unicode / Grapheme 宽度引擎与输入交互修复** | `src/ui/width.mjs`、`src/render/text-utils.mjs`、`src/ui/bottom.mjs`、`src/ui/session-keys.mjs`、`src/ui/session-completions.mjs`、`src/ui/keymap.mjs`、`src/cli/home.mjs`、`src/cli/picker.mjs`、`src/ui/commands-run.mjs`、`src/ui/cmd-queue.mjs`、`src/ui/sidepanel.mjs`、`src/ui/render-events.mjs`、`src/ui/view.mjs` | **前置依赖 R2 控制字符净化器接口**；本批需同步替换全仓 `.length`/`.padEnd`/`.slice` 及 `slice(0, -1)` 退格；移除 `session-keys.mjs:22,25-31` 局部 `pasting` 抢先拦截并统一收口至 `bottom.handleKey`（`bottom.mjs:83-90` + `snapshotForUndo()`），接通 `pastingBurst` 与 SS3 识别；清理 `screen.mjs:clipStatus` |
| **Batch 2** | **CJK 禁则排版、边距留白与分屏指标修复** | `src/ui/width.mjs`（禁则/断词）、`src/ui/screen.mjs`、`src/ui/session-screen.mjs`、`src/ui/pane.mjs`、`src/ui/responsive.mjs`、`src/ui/sidepanel.mjs` | 修复 `lastTotal` 覆写与 `pane.scroll` 增量算错；补齐 `drawPanes`/`drawStacked`（`screen.mjs:128,160,148-150,183-185`）与单栏 `draw`（`L198-205`）对齐的分屏多行输入高度计算（`chromeRows`/`inputExtra`）及 `\n` 拆分渲染；加入分屏/侧栏 `│` 1 列安全内边距、分屏窗格标题与 OSC 2 窗口标题 |
| **Batch 3** | **色彩分级主题系统与高审美状态栏** | `src/ui/theme.mjs`、`src/ui/palette.mjs`、`src/ui/screen.mjs`、`src/ui/view.mjs`、`src/ui/sidepanel.mjs`、`src/ui/list-layer.mjs`、`src/session/pending.mjs`、`src/cli/home.mjs`、`src/cli/picker.mjs`、`src/config.mjs` | 四级环境检测与自动降级；修复 `accent` 漏映射；清除全仓硬编码 `\x1b[7m`/`\x1b[33m`/`\x1b[90m`（含 `draw`/`drawPanes`/`drawStacked` 共享的底部多行输入区提示符、插话徽标与状态栏渲染）；上线 **6 套预设**（含 `violet-frost` 白紫冷调与 `catppuccin-mocha` 暖暗色）及旧名别名兼容；接入 `colorMode`/`syntaxHighlight`/`codeBlockPrefix`/`sidepanelWorkState` 配置解析与柔和分段状态栏 |
| **Batch 4** | **Markdown 富渲染、`syntax.mjs` 独立模块与流式统一管线** | `src/ui/markdown.mjs`、`src/ui/syntax.mjs`（**新增**）、`src/ui/view.mjs`、`src/ui/render-events.mjs`、`src/ui/screen.mjs`（流式末行 `memo` 隔离）、`src/ui/commands-run.mjs`（`/copy` 纯净提取） | 保持 `markdown.mjs` 聚焦块级/行内/OSC 8/引用/表格，代码块**严禁封右框 `│` 与底框**并支持 `codeBlockPrefix=false` 纯净复制模式；关键字着色独立拆入小模块 `syntax.mjs`（受 `syntaxHighlight` 开关控制、零字符改动）；统一流式与落盘管线；单元级增量缓存与 `store.events > 3000` 裁剪重置 `hasMore = true` 无缝衔接 |
| **Batch 5** | **消息流降噪、后台可配置化、克制浮层卡片与叠放治理** | `src/render/text.mjs`、`src/ui/detail.mjs`、`src/ui/view.mjs`、`src/ui/session-screen.mjs`、`src/ui/sidepanel.mjs`、`src/cli/plain.mjs`、`src/ui/layers.mjs`、`src/ui/list-layer.mjs`、`src/session/pending.mjs`、`src/ui/session-view.mjs`、`src/ui/session-keys.mjs`、`src/ui/commands.mjs`、`src/ui/commands-run.mjs`、`src/config.mjs` | 后台注入分级与 `[details] system` / `sidepanelWorkState` 持久化 + `/details system hidden\|collapsed\|full` 与 `commands.mjs` 二级补全同步；`layers` 栈全员补齐 `handleKey`；修正 `layerRows` 截断方向；`list-layer` 滚动窗；落实克制框线分级（仅 `pending`/`list` 用圆角框，`completion` 紧凑顶线高亮，`Toast` 单行胶囊）并修复 `noteTimer` 与 `eventsAbort()` |

---

### 8.2 离线单测与黄金帧验收清单

Phase 2 改造过程中及完成后，所有验收必须在不依赖外部 Host 的纯离线环境下通过 `npm test`（`node --test test/*.test.mjs`），严禁触碰 `test:live`。

#### 1. CJK / Unicode / Grapheme 与输入交互单测验收项
- **字素簇与宽字符测量（`test/width.test.mjs` 扩展）**：
  - 混合中英文（`'中a文b'` 宽 6）、全角标点（`'，。？！'` 宽 8）、韩文 Jamo / Hangul、日文假名；
  - 复合 ZWJ Emoji（`'👨‍👩‍👧‍👦'` 宽 2，不被 `wrap`/`clipTo` 劈裂）、肤色修饰符（`'👋🏽'` 宽 2）、国旗序列（`'🇨🇳'` 宽 2）、VS16（`'⚠️'` 宽 2） vs VS15（`'⚙︎'` 宽 1，守卫 `test/symbols.test.mjs` 继续全绿）；
  - ANSI-aware 校验：`clipTo('\x1b[36m你好世界\x1b[0m', 5)` 输出完整包含 `\x1b[36m你\x1b[0m`（总可见宽 $\le 5$，尾部自动闭合 `\x1b[0m`，绝不在转义序列中途截断）；
  - `wrap` 重置验证：`\x1b[31m第一行\x1b[0m第二行` 折行后，第二行不携带残留 `\x1b[31m`。
- **CJK 禁则与软折行（新增 `test/typography.test.mjs`）**：
  - 给定宽度下，`wrap('这是测试，下一句', 10)` 不会出现 `'，下一句'` 以全角逗号开头的行；
  - 给定宽度下，`wrap('查看（参数）说明', 6)` 不会将 `'（'` 孤立留在行尾；
  - 长英文标识 `completionsKind==='session'` 优先在 `=` / 空格 / `/` 处断行，仅在单词超整行时才强断；
  - `leadingIndent` 验证：`▎ 用户多行内容` 折行后第 2 行以 `▎ ` 开头；`  • 列表内容` 折行后第 2 行缩进 4 列空格对齐正文。
- **输入光标、SS3 与粘贴防抖（`test/bottom.test.mjs` / `test/session-keys.test.mjs` / `test/home.test.mjs` 扩展）**：
  - 连续输入 `'a👨‍👩‍👧b'` 后发送 `←`、`Backspace`，精确删除 `'👨‍👩‍👧'` 而非残留孤立码元或 `\u200D`；
  - 注入 SS3 序列 `'\x1bOA'` / `'\x1bOB'` / `'\x1bOH'` / `'\x1bOF'`，正确路由为上/下/Home/End；
  - 模拟 `< 25ms` 连续输入 50 个含 `@` 的字符，验证 `fs.readdirSync` 补全刷新仅在连击结束后触发 **1 次**。

#### 2. 色彩分级、Markdown、`syntax.mjs` 与后台可配置化单测验收项
- **色彩环境自适应与 6 套主题预设（`test/theme.test.mjs` 扩展）**：
  - `NO_COLOR=1` 下所有渲染输出 `stripAnsi(out) === out`（零 SGR 转义）；
  - `COLORTERM=truecolor` 输出 `38;2;`；`TERM=xterm-256color` 输出 `38;5;`；基础环境输出 16 色；
  - 验证新增预设 **`violet-frost`**（白紫冷调点缀）与 **`catppuccin-mocha`**（柔和暖暗色）在 TrueColor → 256 色 → 16 色 → `NO_COLOR` 四级能力下的映射输出正确；验证旧预设名别名（`default` / `dark` / `light` / `mono`）向后兼容；
  - `paletteOf({ values: { accent: '38;5;208' } })` 正确透传 `accent`，且全仓无硬编码 `\x1b[7m` 绕过主题开关。
- **独立 `syntax.mjs` 着色模块（新增 `test/syntax.test.mjs`）**：
  - 验证对 `js`/`ts`/`py`/`sh`/`json`/`toml`/`sql`/`rust`/`go` 等片段着色后，`stripAnsi(highlighted) === rawLine`（100% 零字符增删改）；
  - 验证 `syntaxHighlight = false`、主题 `'mono'` 与 `NO_COLOR` 下零 SGR 注入、直接透传原行；验证 `markdown.mjs` 不内嵌多语言关键字词法表。
- **Markdown 富渲染、代码防框选粘带与流式/裁剪一致性（`test/markdown.test.mjs` & `test/view-units.test.mjs` 扩展）**：
  - 覆盖行内代码、粗斜体、删除线、`▎` 引用块、水平线、中英文混排表格对齐、4 反引号嵌套围栏及未闭合围栏流式状态；
  - **代码块无右框/底框防粘带断言**：断言代码块渲染行**绝不含有右侧竖线 `│` 与底框 `╰─`**，且在 `codeBlockPrefix = false` 模式下代码行 `stripAnsi(row).trimStart()` 与源码一致，无左侧装饰符；
  - OSC 8 链接校验：`[docs](https://example.com)` 生成安全 OSC 8，`[bad](javascript:alert(1))` 或含控制符的 URL 自动降级不输出 OSC 8；
  - **流式/落盘零跳变断言**：对同一篇含标题、列表、表格、代码块的文本，在流式进行到 100% 文本时调用流式渲染生成的行数组，与落盘 `assistant/message` 渲染的行数组在内容与排版结构上保持高度一致（无 `#` 号闪消或表格突然变形）；
  - **单元缓存与 `store.events` 裁剪衔接断言**：模拟 `store.events.length > 3000` 且 `scroll === 0` 触发头部裁剪后，验证 `state.hasMore === true`、旧事件缓存键被清理且随后 `pane.loadOlder()` 以保留的首条 `events[0].seq` 拉回历史后能完整重建渲染单元。
- **消息流降噪与完整可配置化（`test/event-text.test.mjs` / `test/render-events.test.mjs` / `test/detail.test.mjs` / `test/commands.test.mjs` / `test/sidepanel.test.mjs` / `test/config.test.mjs` 扩展）**：
  - 含特征 `[work-state]` / `[acp:observation | id=obs_...]`（推断结构测试夹具）的 `agent/inbox/spliced` 事件，在默认 `system='collapsed'` 下渲染为 1 行 `└` 摘要且**不含** `▎ ❯`、**不顶掉**空会话欢迎 wordmark；
  - 普通用户 `agent/inbox/spliced` 与 `user/message` 正常渲染为用户回合；
  - 验证 `config.toml` 中 `[details] system = "hidden" | "collapsed" | "full"` 与 `sidepanelWorkState = true | false` 正确解析并生效（`system = "hidden"` 时完全静默、`sidepanelWorkState = false` 时右侧栏不显示 `当前进展` 节）；
  - 验证运行期 `/details system hidden|collapsed|full` 即时切换生效，且 `/details sys` / `/details system ` 触发 `commands.mjs` 二级补全。

#### 3. 浮层克制框线、叠放与黄金帧（Golden Frame）对比验收标准
- **浮层栈、克制框线与滚动窗（`test/layers.test.mjs` / `test/list-layer.test.mjs` / `test/screen.test.mjs` 扩展）**：
  - `list` 与 `completion` 同开时，按 `↑`/`↓`/`Esc` 仅驱动 `completion`，不会误触 `list` 光标或关闭 `list`；
  - `pending` 与 `completion` 同开时，渲染顺序自上而下为 `pending` 圆角卡片 → `completion` 紧凑菜单 → 输入框，且溢出截断时优先保底保留最贴近光标层；
  - **克制框线断言**：验证 `pending` 与 `list-layer` 使用 `╭─ … ─╮` / `╰─ … ─╯` 完整圆角框，而 `completion` 使用顶部分隔细线+背景高亮（无 `╭─`/`╰─` 框），`Toast` 为单行右对齐胶囊（无 3 行框）；
  - `list-layer` 装入 40 条数据、视口限高 10 行，连续按 15 次 `↓` 后，断言渲染结果仍包含当前选中项 `▸ 第 16 项` 且存在 `▲`/`▼` 滚动指示；
  - `drawPanes` 分屏下聚焦第 0 格（总 100 行）与第 1 格（总 10 行），断言 `screen.lastTotal === 100`；左右分屏与侧栏每行严格满足 `visibleWidth(row) <= columns`，且分隔线 `│` 左右两侧均至少各有一列空格 `' '`。
- **黄金帧（Golden Frame）多分辨率回归矩阵**：
  在 `test/screen.test.mjs`（或新增 `test/golden-frames.test.mjs`）利用伪流 `fakeStream(columns, rows)` 构建覆盖 4 种典型场景的黄金帧快照断言（同时同步更新既有受样式演进影响的 `test/view-units.test.mjs`、`test/markdown.test.mjs` 黄金预期，并在 PR 中逐项记录差异理由）：
  1. **宽屏 145×40（单格 + 右侧栏 + 含中英文混排表格与无右框代码块）**：校验右侧栏与主栏间 `' │ '` 留白、表格列对齐、代码块无右/底框且可纯净复制、状态栏极简分段；
  2. **标准 100×30（双栏左右分屏 + 模态列表卡片 + 单行 Toast 胶囊）**：校验两格各自标题栏、归属窗格徽标、单行 Toast 胶囊不挤压状态栏；
  3. **窄屏 50×24（`narrow` 断点 + 长中文输入 + 紧凑补全菜单 + 审批圆角卡叠加）**：校验紧凑补全紧贴输入框（省出边框行数）、审批圆角卡居补全上方、无任何一行超出 50 列、中文不撞右框；
  4. **居中入口 80×24（`home` 与 `picker` 含中文标题/路径/ZWJ Emoji）**：校验 `home` 框线左右绝对竖直对齐、光标精准落于最后一个汉字右侧、`picker` 中文列不换行错位。

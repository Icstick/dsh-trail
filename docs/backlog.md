# 待做清单（2026-12-03 收敛）

> 来源：2026-12-02 的一次性文档（TUI 生态调研对照、灯那边 Gemini 蓝图核对、`feat/workbench-polish` 验收指引、W 机通读记录）与 `plan-20261202-backlog.md`。那批文档已完成使命，内容在这里收口，原文留在 git 历史里（`git show 61758ab:docs/tui-research-review-20261202.md` 等）。

## 0.4.0 已收口（不必再做）

| 项 | 落点 |
|---|---|
| A1 行级差分 / A2 `DECSET 2026` / A3 动画时钟 / A4 Kitty 键盘 / A5 `theme = "auto"` | 0.3.0 |
| B2 状态栏 / B4 模态遮罩 / B5 `OSC 9;4` / C4 diff 渲染 | 0.3.0 |
| 顶栏 `B`/`C` 布局、过程事件三档、统一会话索引、真彩色分级 | 0.4.0 |
| D1 `state.md` 数字 / D3 MCP 写进 README / D11 审批卡提示 | 0.3.x–0.4.0 |

## 待做

### A 渲染底座

| # | 项 | 现状 | 判据 |
|---|---|---|---|
| **A6** | 帧预算合并器 | `requestRedraw` 只做同 tick 合并，没有时间预算 | 连续 10 次 redraw 只出一帧；流式高频 delta 不把 CPU 拉满 |
| **A7** | 滚动区域（`CSI S` / `CSI L`） | 行差分对「追加后整屏上移」的帧为零收益——所有行都变。200×60 整屏仍约 8.6 KB | 滚一格 ≤ 500 B |

### B 视觉

| # | 项 | 现状 |
|---|---|---|
| **B1** | 六条视觉规则表 | 三级表面（canvas / panel / raised）、焦点只改边框色、强调色三用等规则散在各处，没有成文 |
| **B3** | Toast 淡入淡出、流式游标两帧呼吸 | 未做；A3 ticker 已就位，成本低 |
| **B6** | `contrast` 旋钮（0.9 / 1.0 / 1.15） | 未做 |

### C 文件与 git 面板

边界先说清：面板看的是**会话工作目录**，那是 Host 那台机器上的目录。

| Host 形态 | 能做什么 |
|---|---|
| 回环（与 Host 同机） | 列目录、读内容、预览、git 只读 |
| 远程（SSH / 直连） | 只能列候选名、插入 `@路径`——`fileReferences/list` 不给内容也不给 mtime |

所以面板天然两档：**本机 full / 远端 browse-only**，UI 上要直说（标题后缀「· 远端（只列不读）」）。

| 期 | 内容 | 判据 |
|---|---|---|
| 期一 | 全屏文件浏览 `/files`：`j/k` 移动、`Enter` 进目录或预览、`Backspace` 上级、`i` 插入 `@路径`、`y` 复制路径；预览复用 `syntax.mjs`，超 2000 行截断 | 真 TTY 里从会话打开、翻三级目录、插回输入框 |
| 期二 | 让它成为第二种 pane，进分屏 | 一格会话 + 一格文件，同屏滚动互不干扰 |
| 期三 | git 面板：分支 / `status --porcelain=v2` / 最近 20 提交 / 选中看 diff | 改一个文件后状态刷新正确；diff 有红绿 |

期二的工作量在把 pane 从「会话」泛化成「视图」：`pane.mjs` / `session-split.mjs` / `session-screen.mjs` 现在都假设 `pane.state` 是会话状态，要引入 `pane.kind`；`buildLines / buildUnits` 接口不动。

**不做**：写操作（删除 / 重命名 / 新建）、git 写操作、远端跑 git。都要接审批链或新开一条「远端执行」面，等 Host 侧有稳定接口再说。

### D 债

| # | 项 | 现状 |
|---|---|---|
| **D2** | 大文件拆分 | `view.mjs` 1939 行、`api.mjs` 1514、`render-events.mjs` 1397、`screen.mjs` 1269、`home-menu.mjs` 1142 |
| **D4** | 六平台 CI 真跑 | v0.3.1 跑通过一次；0.4.0 的 release 还要再跑一次才算数 |
| **D5** | 会话搜索是客户端过滤 | Host 侧 `session/search` 被禁用 |
| **D6** | 不能删会话 | Host 没暴露删除 RPC |
| **D7** | `/copy` 在无 OSC 52 的终端里静默失败 | 兜底是 `dsh-trail copy` 打到 stdout；可加一句提示 |
| **D8** | 侧栏只在 ≥120 列出现 | 窄屏没有后台任务摘要 |
| **D9** | 集成测试依赖真 Host | CI 跑不了，只能本地 |
| **D12** | `clipTailTo()` 截断时剥掉颜色 | `width.mjs` 先 `stripAnsi` 再重组，彩色尾部掉色 |
| **D13** | 3 条颜色探测用例受 `NO_COLOR` 左右 | 测试传了 `colorMode: "truecolor"`，能力探测仍让 `NO_COLOR` 压过配置；显式配置应当优先 |
| **D14** | `MCP` 入口是否需要单列一节说明安全边界 | README 已有「作为 MCP 服务端」，权限面还值得再写透 |

### E 排序

1. **A6 / A7**（渲染预算）——所有视觉改动的地基。
2. **H1**（库入口分层）——增量、零行为变化，先做。
3. **D4**（0.4.0 发版后真跑六平台）。
3. **C 期一**（`/files`）看效果，再决定期二。
4. **D2 / D12 / D13**（一次清一间）。
5. **B1 / B3 / B6** 随手。

### H 库入口与文案（2026-12-04）

来自「以后可能换语言 / 加多语言」的讨论。共同结论：**先做结构，后做翻译；没有第二个语言之前，不把文案抽成 i18n 资产。**

#### H1 库入口分层 —— 让「只想要客户端」的人不用拖走整个 TUI

| 项 | 实测值 |
|---|---|
| `src/api.mjs` | 1,359 行，是 barrel：`createClient` + daemon + ui + cli 全量 re-export |
| `createClient` | 1,168 行，但对下层的真实依赖只有三个：`createSessionState`、`blocksOf`、`formatSessionMarkdown` |
| `dist/api.mjs` | **950 KB** —— barrel 把 TUI 一起打了进去 |
| `types/index.d.ts` | 907 行，覆盖 client + daemon + ui + cli |

做法（纯增量，不动现有导出）：
1. 抽 `src/core/client.mjs`：模块级 helper + `createClient`，只依赖 `connect/` + `session/` + `event-stream.mjs`。
2. `package.json` 加子路径导出 `"./core"` → `dist/core.mjs`；`"."` 原样不动。
3. 构建加一个入口，产出 `dist/core.mjs`。
4. `types/core.d.ts`：从现有 907 行里切出 client 那部分。
5. 加一条守卫测试：`dist/core.mjs` 的依赖闭包里不出现 `ui/`、`daemon/`、`cli/`。

收益：只用客户端的消费者从 ~950 KB 降到估计 250–350 KB（**未实测**）；现有 API 零变化。
风险：低。验收：1021 条测试 + 新增守卫。工期：约 2–3 小时（估计）。

#### H2 文案集中 —— i18n 的前置，但不是 i18n

实测：仓库里 **1,314 处**中文字面量（去重 **1,025 条**），散在 51 个 ui 文件与 cli 里 —— `home-menu` 219、`cmd-view` 171、`doctor` 91、`commands` 84、`cmd-session` 82。

做法：每个模块顶部收一个 `LABELS` 常量（按界面分组即可）。**只搬位置，不改措辞、不改布局。**
验收：golden frames 快照零变化；`npm test` 不变。工期：约 4–6 小时（估计），按文件分批，一批一个 commit。

#### H3 真正的 i18n —— 现在不做，只守住一条边界

- **测试绑在文本上**：101 个测试文件里 **60 个、926 行断言**直接匹配中文串。要 i18n，得先让测试断言 key 而不是文案 —— 这比翻译本身大。
- **TUI 的字符串带宽度**：中文双宽、英文单宽。换语言等于所有列对齐、省略号预算、`padTo` 重算一遍 —— 是重新排版，不是换字典。
- 现在只守一条：**机器可读输出与人读文案分离** —— `--json` 的键值、`ERR_*` 错误码稳定且语言无关（现状已满足，别破坏）。

顺序：**H1 → H2 →（H3 暂缓）**。

### I promptAndWait 与 watchSession（2026-12-04）

这两处仍是 `createClient` 里最大的两块：`promptAndWait` **638 行**、`watchSession` **138 行**。共同病根不是「太长」，而是**纯逻辑埋在闭包里，只能通过一条真流间接验证**。

#### I1 watchSession —— 把四种帧映射提出来（先做）

现状：104 行的 async generator 里塞了四种 frame → 归一化对象的映射（snapshot / event / assistant-stream / unknown），外加 seq 去重。

做法：抽 `frameToSnapshot` / `frameToEvent` / `frameToAssistantStream` / `frameToUnknown` 四个纯函数到模块作用域并导出；generator 只留循环与去重。
收益：约 70 行进纯函数，可直接单测（现在只能靠假流间接覆盖）；generator 缩到 ~35 行。
验收：1021 条测试不变 + 新增四种帧形状的单测。
**不动** `return`/`throw` 的 monkey-patch —— `finally` 已经做了清理，patch 只在「生成器没启动就被 return」这一边缘情况下有意义，改它没有测试能证明对错。

#### I2 promptAndWait —— 按职责切五块（后做）

| 块 | 现在的位置 | 去处 |
|---|---|---|
| 参数校验（6 条） | L644–681 | `normalizePromptOptions()` 纯函数 |
| 前置游标 | L775–795 | `readSessionCursor()` |
| pending 订阅 | L796–851 | `subscribePending()` |
| 事件筛选（requestId 三种形状嗅探 + 自身回声识别） | L852–1010 | `requestIdOf()` + `createPromptEchoFilter()` |
| 轮次记录（assistant 文本/推理、tool/call、turn 起止与错误） | L1015–1100 | `createTurnRecorder()` |

先做「参数校验」和「轮次记录」：一个是纯函数，一个是纯状态机，都能用 fixture 直接单测，且都不碰编排。中间三块要动真实时序，留到最后。

#### I3 顺手的小问题（不单独排期）

- ~~`seenSeqs` 合并成一个 `createSeqFilter(throughSeq)`~~ —— **不做**。两处共用的只有"一个 Set + has/add"这 3 行，门槛判断（`throughSeq` vs `baselineSeq` + 快照播种）必须留在调用点，合并只多一层间接。
- `includeSnapshot !== false` 与 `assistantStream === false` 两种默认值写法混用，统一成 `=== false`（两者都已默认 `true`）。

#### 进度（2026-12-04 · 分支 `refactor/core-and-prompt`）

| 刀 | 状态 |
|---|---|
| I1 watchSession 帧映射 | ✅ `frames.mjs` + 9 条测试；generator 104 → 41 行 |
| I2a 参数校验 | ✅ `normalizePromptOptions()`，6 条校验搬出闭包 |
| I2c requestId 嗅探 | ✅ `matchEventRequestId()`，三种形状 + `match/other/none` 三态 |
| I3 小问题 | ⏸ **不做**：两处 `seenSeqs` 的规则不同（`throughSeq` vs `baselineSeq`），合并要带一堆开关，收益为负 |
| I2b 轮次记录 | ✅ `turn-events.mjs`（事件说什么）+ `turn-recorder.mjs`（本轮攒了什么），13 条单测 |
| I2d 前置游标 / pending 订阅 / 收尾 | ⏸ 不做：动真实时序，只有跑真轮次才验得彻底 |
| — | 注：`promptAndWait` 里最难的**排队轮次隔离**（8 个标志在累加/判定/结算三处读写）原样保留，不拆 |
| H1 `./core` 子路径 | ✅ `dist/core.mjs` **276 KB**（完整入口 929 KB）；api.mjs 1,262 → 72 行；守卫测试挡回归 |
| H2 文案集中 | ✅ 34/46 文件、散落 1,314→306（2026-12-08 收口；其余为判定不搬） |

**H2 收口（2026-12-08）**：散落文案 1,314 → 306 处，表内 834 条，跨 34 个模块。提交：`ff9dec9` `591dc87` `a00cfa8` `b5bb8ab` `484d96d` `e72789f` `cd0175a` `3e4db09` `18d2e9d` `26685d1` `a8c77ff` `140bb0f`（`77abc05` 是顺带修的 prod-dist 打包覆盖，见下）。

**一个坑**：`replace_all` 的 old 会连刚插进去的 `LABELS` 定义一起命中——`'(未提供)'` 把表里的 `notProvided: '(未提供)'` 也换成了 `LABELS.notProvided`，自引用直接让 34 条测试红。成对替换的 old 必须带上下文（缩进、`? :`、前后 token），不能只靠字面量本身。

边界比原文收窄了，按现场定的：

- **只搬人看的**：状态、标签、提示、命令反馈、toast、导出文档标签
- **不动**：正则字面量（`/^运行状态[（(]harness/`）、拿来做比较的字符串（`age === '刚刚'`）、协议标记（`[work-state]`）、验证脚本里的固定 prompt
- **符号与布局留在原地**：glyph（`● ○ ⏎ ✎ ┌─`）、颜色码、padding、HTML 标签结构都不进表
- **已经有表的模块不加表**：`sidepanel` 的 `SECTION_ICONS` 本身就是一张表
- **长错误消息用函数形式**（`LABELS.insecureRefusal(origin, protocol)`）而不是拆成碎片，否则可读性反而更差

**剩下的 306 处是判定不搬的，不是漏做**：

| 文件 | 处数 | 为什么不动 |
|---|---|---|
| `cli/doctor.mjs` | 91 | `addCheck()` 的诊断长句，每条带插值，函数化后调用点反而更难读 |
| `ui/commands.mjs` | 84 | 补全菜单的 `description` 与选项表 |
| `ui/cmd-view.mjs` | 26 | `KEY_LABELS` 键位表 + 键位名 |
| `config.mjs` | 20 | 生成的 `config.toml` 里的注释正文 |
| `cli/home-menu.mjs` | 19 | 四张 `{id,label,desc}` 选项表 |
| `ui/sidepanel.mjs` | 14 | `SECTION_ICONS` 表 |
| `connect/boot\|rpc\|tunnel` | 27 | 纯错误消息 |
| 其余 | 25 | 小表、比较用字符串、协议标记 |

边界（这轮定下来的）：只搬人看的界面文案；正则、比较用字符串、协议标记、代码示例不动；符号与布局留在原地；已经有表的模块不再套一层；多插值的长句用函数形式而不是拆成碎片。

**`ui/commands.mjs` 不做（84 处）**：几乎全是补全菜单的 `description:` 和选项表（`['idle', '日常待机（默认）']`）。这些本身就是表格，条目换成 `[key, LABELS.x]` 反而要往上翻——和 `sidepanel` 的 `SECTION_ICONS` 同类。

**跑测试前必须清 `NO_COLOR`**：本机 shell 里它是 1，会让三条颜色探测假红（D13 那条债），看上去像回归。

已知 flaky：`verify.test.mjs` 里的 V3 / V5 在整包并行跑时偶发超时（单独跑整个文件 7/7 全过，V3 约 125 ms；负载下会拖到 5 s 被掐）。不是代码问题，单跑或重跑即过；记一笔免得下次当成回归。真要治，是给这两条放宽等待上限或者标记 `concurrency: false`。

**I2d 为什么停在这里**：`processEvent` 的 180 行里，15 个 `let`（`promptSent`、`sawTurnActivityAfterPrompt`、`activeTurnNum`、`currentTurn`、`committedText`…）被累加、判定、结算三处同时读写。拆"轮次记录"不是搬函数，是重新设计这三者的边界；而它只有真跑一轮才验证得彻底。没有妹妹在现场验，改坏了要等下一次会话才发现——所以留给她回来时一起做，比现在盲改稳。

H1 同理：要先读 `scripts/build-bundle.mjs` 的三个入口、再切 `types/index.d.ts`（907 行）给 `./core` 用，是机械但成块的工作。

### F 不做

- 换框架（Ink / OpenTUI / Ratatui）：OpenTUI 要 Bun + Zig 原生插件，与 SEA 单二进制冲突；Ink 把 2.9 MB 源码依赖带进现在 960 KB 的单文件；Ratatui 等于重写。
- 单元格级渲染管线：行模型够用；只在「同一行反复局部更新」成为主要场景时再谈。
- 树状数组视口：实测 6,000 行单帧 p50 0.2 ms，问题不存在。
- 主题编辑器 / 插件系统 / 自定义布局 DSL。
- 远端任意命令执行。

### G 等妹妹定的

1. C 线先做全屏 `/files`（一天看效果），还是直接上分屏（多两天但一步到位）？
2. A7 的滚动区域现在做，还是等有人真被滚动帧率卡到再说？

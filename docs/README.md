# docs 索引

哪份文档在什么时候看。**代码和测试永远压过文档**；对不上时以它们为准，然后把文档改对。

## 活文档（随代码同步更新）

| 文档 | 是什么 | 什么时候算数 |
|---|---|---|
| [../README.md](../README.md) | 对外使用说明：安装、Bundle/SEA、安全边界、CLI、配置、快捷键与架构概览 | 永远是最新的一份 |
| [state.md](state.md) | **现状**：v0.2.0 全部能力（Phase 2 安全/TUI/产品化）、59 套单测 + 2 套集成测试清单、64 模块矩阵与已知边界 | 永远是最新的一份 |
| [daemon-plan.md](daemon-plan.md) | 常驻缓存层：`serve.lock` 排他锁、Named Pipe/UDS + `nonce` 控制端点、流式缓存与压缩、`deploy/` 服务模板与实测读数 | 与 `src/daemon/` 及 `deploy/` 同步 |

## Phase 1 审计与改造设计文档（已定稿基线，只读不改）

| 文档 | 是什么 |
|---|---|
| [项目全景评估与架构审计报告.md](项目全景评估与架构审计报告.md) | Phase 1 基线（55 模块）全量源码静态审计与架构评估 |
| [网络安全与内存安全专项审计及补强方案.md](网络安全与内存安全专项审计及补强方案.md) | 网络传输、凭据、终端控制序列、守护进程锁与内存/背压审计及补强方案 |
| [TUI视觉重塑与交互美化设计方案.md](TUI视觉重塑与交互美化设计方案.md) | Grapheme/CJK 宽度与禁则、4 级色彩与 6 套主题、Markdown/`syntax.mjs`、后台降噪与克制卡片交互方案 |
| [独立产品化与跨平台分发改造路线图.md](独立产品化与跨平台分发改造路线图.md) | 单文件 `esbuild` Bundle、Node 22+ 原生 SEA、`doctor` 自检与去个人化跨平台部署路线图 |

## 历史记录与归档（只读，不动）

| 文档 | 是什么 | 状态 |
|---|---|---|
| [log-20261126-27.md](log-20261126-27.md) | 2026-11-26 → 11-27 按批次的过程记录：修了什么、怎么验的、踩了什么坑 | 只增不改，历史 |
| [refactor-plan.md](refactor-plan.md) | 2026-11-27 模块拆分清单与收尾状态 | 已完成，历史 |
| [design-study.md](design-study.md) | 第三方 TUI 怎么决定「新会话 vs 恢复」，结论是默认给空输入框 | 结论已落地，历史 |
| [plan-20261126-attach-client.md](plan-20261126-attach-client.md) | 项目初始设计方案与 J1–J5 / M0–M5 验收规格 | 历史，只用来查「当初为什么这么设计」 |
| `archive/analysis-agent-tui.md` | 第三方 agent TUI 架构分层调研（`bottom_pane` / layers） | 不可变历史归档 |
| `archive/analysis-ui-interaction.md` | 第三方 TUI 修饰键字形与交互细节调研 | 不可变历史归档 |
| `archive/review-20261127.md` | 2026-11-27 对照 `codex-rs/tui` 的早期代码评审 | 不可变历史归档 |
| `archive/ui-review-20261127-gemini.md` | 2026-11-27 `145/100/66` 列真实终端帧的视觉与排版评审 | 不可变历史归档 |
| `archive/verify-20261127.md` | 2026-11-27 重构后真 PTY 验收记录 | 不可变历史归档 |

## 一条规矩

改了行为就同步更新 [../README.md](../README.md)、[state.md](state.md) 与 [daemon-plan.md](daemon-plan.md)；历史记录与 Phase 1 定稿基准保持只读不删改。文档与代码冲突时，先读源码与测试。

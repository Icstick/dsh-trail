# 验收指引：`feat/workbench-polish`（2026-12-02）

六个 commit，一项一件，每件都带自己的测试。跑一遍 `npm test`：**840 通过**，
红的只有两条环境性的（PowerShell 执行策略、esbuild 写 `%TEMP%`），和这批改动无关。

> 分支没有动 master。合并命令在最后一节，等你说。

---

## 一分钟能自己验的三件

| 验什么 | 怎么做 | 应该看到 |
| :--- | :--- | :--- |
| **A4 换行** | 在终端里起 `dsh-trail`，进任意会话，打字时按 `Shift+Enter` | 换行而不是发送（这条只能人验，单元测试证明不了） |
| **B4 遮罩** | 会话里敲 `/`（补全不遮）再敲 `/mascot preview duo`（轨迹面板遮） | 卡片打开时正文变暗、卡片自己还亮 |
| **B5 进度** | 发一条会跑一会儿的消息 | 终端标签页/任务栏出现转圈，结束清零 |

已经在本机真 PTY 里冒烟过：`node src/main.mjs` 与 `node dist/dsh-trail.mjs` 都能起、能画、`Ctrl+D` 干净退出（退出码 0，终端还原）。

---

## 六个 commit

| commit | 项 | 一句话 |
| :--- | :--- | :--- |
| `efc1f8f` | D11 审批卡 | 输入框有字时提示改说 `Alt+Y`/`Alt+N`，两个键也真接上了 |
| `0b750e4` | B4 模态遮罩 | 遮罩层打开时正文用混色 palette 重绘，卡片全亮 |
| `9ec6f2c` | B5 进度 | `OSC 9;4`：跑起来转圈，结束/退出清零 |
| `e7070b8` | A4 Kitty 协议 | 进备用屏 push、退出 pop；`CSI u` 全量翻译回既有键位 |
| `28f0088` | A5 自动主题 | `theme = "auto"` 查终端底色，亮底走 `paper-light` |
| `7839e01` | C4 diff 渲染 | 删除红、新增绿、成对行只强调改动片段；语言表 9 → 16 |

外加两个小提交：`d346003`（进度记录）、`1b0f875`（模态下看板娘一起变暗）。

---

## 已知的尾巴

- **`Shift+Enter` 未人验**——协议已 push，本机 WT 1.25 支持，但只有按下去才算数。
- **`theme = "auto"` 在 ConPTY 下的回包未实测**——收不到就走 `midnight`，不比现在差。
- **A3 动画时钟 / A6 帧预算合并器没做**——它们在 backlog 里，不在这个 goal 内；没有 A3，任何动效都还是「每帧一次整屏重绘」的预算。
- **两条环境性红测试**（backlog D10）仍在，与本批无关。

---

## 合并

```bash
git switch master
git merge --ff-only feat/workbench-polish
git branch -d feat/workbench-polish
npm test          # 840 通过；两条环境性红照旧
```

推远端 `origin/master` 这件事另说——你没发话我不推。

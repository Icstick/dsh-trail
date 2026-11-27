# 已知问题

（暂无）

## 已解决

### 新会话首屏"空白" —— 其实是顶部对齐

**排查过程**：把 `redraw` 的中间量写进文件（alt screen 会吞掉 stderr），拿到

    panes=1 focus=0 events=55 built=16 layers=0 visible=1 each=156 cols=156 rows=62

`built=16` 说明渲染层一直在正常产出 16 行。问题是这 16 行画在视口**顶部**，
下面是 46 行空白；而终端读屏看的是末尾，所以看起来像什么都没有。

**修复**：`draw` 里短内容改为底部对齐（`lead = bodyRows - window.length`），
和终端本身的行为一致。

### 分屏两条路径没跟着贴底，上下分屏还少画一行

**探针**：`spike/probe-bottom-align.mjs` 把每条渲染路径塞进假 TTY，把吐出来的字节还原成屏幕网格，量「最后一行字到输入框之间空了几行」。60x20 下：单格 gap=0，左右分屏 16/17，上下分屏 6/7。

**根因**：顶部补空行（`lead = bodyRows - window.length`）只加在 `draw()` 里，`drawPanes` 和 `drawStacked` 各自从第 0 行开始画。上下分屏另有取整问题：`each = floor((bodyRows - separators) / count)`，相减为奇数时余一行没人画，那一行留着上一帧的内容——20 行只写 19 行，62 行只写 61 行。

**修复**：两条路径都按 `lead = height - visible.length` 在格子顶部补空行；上下分屏把余数分给前面的格子，保证凑满 bodyRows。改完 60x20 和 156x62 两种尺寸、11 个场景全部 gap=0。

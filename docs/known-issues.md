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

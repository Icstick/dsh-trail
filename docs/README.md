# docs 索引

> **代码与测试永远压过文档**；对不上时以源码和测试为准，然后同步修正文档。

## 文档清单

| 文档 | 内容说明 |
|---|---|
| [../README.md](../README.md) | 用户使用指南：安装、独立可执行文件、连接方式、TUI 快捷键与命令、配置参考与安全边界 |
| [../CHANGELOG.md](../CHANGELOG.md) | 各版本变更记录与发布说明 |
| [state.md](state.md) | 当前实现现状：功能清单、模块结构、离线/集成测试覆盖与已知边界 |
| [daemon-plan.md](daemon-plan.md) | `serve` 常驻缓存与多端设计：排他锁、`Named Pipe`/`UDS` + `nonce` 控制端点、流式缓存压缩与 `deploy/` 托管模板 |

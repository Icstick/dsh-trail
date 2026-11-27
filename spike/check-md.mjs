import { markdownLines } from '../src/ui/markdown.mjs'
const fence = String.fromCharCode(96).repeat(3)
const sample = ['# 标题', '', '- 第一项', '- 第二项', '', fence + 'js', 'const a = 1', fence, '正文'].join('\n')
for (const item of markdownLines(sample)) console.log(item.kind.padEnd(8), JSON.stringify(item.line))

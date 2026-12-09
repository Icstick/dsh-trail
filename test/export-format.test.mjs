import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EXPORT_FORMATS,
  resolveExportFormat,
  escapeHtml,
  formatSessionHtml,
  formatSessionJson,
  formatSession,
} from '../src/ui/export-format.mjs'

const sampleState = () => ({
  header: {
    id: 'session-exp123',
    title: '导出<script>alert(1)</script>测试',
    cwd: 'D:\\repo\\"proj"&\'x\'',
    agentPreset: 'engineer',
  },
  projections: {
    modelSelection: { next: { provider: 'openai', model: 'gpt-5', reasoningEffort: 'high' } },
    contextPressure: { projectedTokens: 1200, contextWindow: 128000 },
    tokenUsage: { outputTokens: 320 },
    sessionStats: { turns: 1, steps: 2 },
  },
  events: [
    {
      seq: 1,
      time: 1000,
      type: 'user/message',
      data: { role: 'user', content: [{ type: 'text', text: '请分析 <img src=x onerror=alert(1)>' }] },
    },
    {
      seq: 2,
      time: 1500,
      type: 'tool/call',
      data: { name: 'read_file', arguments: { path: '<script>bad</script>' } },
    },
    {
      seq: 3,
      time: 2000,
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '说明:\n```html\n<b>safe</b>\n```' }],
        },
      },
    },
    {
      seq: 4,
      time: 2200,
      type: 'tool/error',
      data: { error: 'boom & <fail>' },
    },
  ],
})

test('resolveExportFormat handles explicit flags, extension auto-detection, and rejects unknown formats', () => {
  assert.deepEqual(EXPORT_FORMATS, ['md', 'html', 'json'])
  assert.equal(resolveExportFormat({ format: 'MD' }), 'md')
  assert.equal(resolveExportFormat({ format: 'markdown' }), 'md')
  assert.equal(resolveExportFormat({ format: 'HTML' }), 'html')
  assert.equal(resolveExportFormat({ format: 'json' }), 'json')
  assert.equal(resolveExportFormat({ path: 'report.html' }), 'html')
  assert.equal(resolveExportFormat({ path: 'report.HTM' }), 'html')
  assert.equal(resolveExportFormat({ path: 'dump.json' }), 'json')
  assert.equal(resolveExportFormat({ path: 'notes.md' }), 'md')
  assert.equal(resolveExportFormat({ path: '' }), 'md')
  assert.throws(() => resolveExportFormat({ format: 'xml' }), /不支持的导出格式/)
})

test('escapeHtml and formatSessionHtml produce XSS-safe self-contained HTML5 with optional tools', () => {
  assert.equal(escapeHtml('plain text 123'), 'plain text 123')
  assert.equal(escapeHtml(`<a href="'&'">`), '&lt;a href=&quot;&#39;&amp;&#39;&quot;&gt;')

  const html = formatSessionHtml(sampleState(), {
    sessionId: 'session-exp123',
    includeTools: true,
    exportedAt: new Date('2026-12-01T00:00:00.000Z'),
  })
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assert.ok(html.includes('<style>'))
  assert.equal(html.includes('<script>'), false)
  assert.equal(html.includes('<img src=x'), false)
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(html.includes('&lt;b&gt;safe&lt;/b&gt;'))
  assert.ok(html.includes('boom &amp; &lt;fail&gt;'))
  assert.ok(html.includes('read_file'))

  const noTools = formatSessionHtml(sampleState(), { includeTools: false })
  assert.equal(noTools.includes('read_file'), false)
  assert.equal(noTools.includes('boom &amp; &lt;fail&gt;'), false)
})

test('formatSessionJson produces structured JSON with metadata and respects includeTools', () => {
  const raw = formatSessionJson(sampleState(), {
    sessionId: 'session-exp123',
    includeTools: true,
    exportedAt: '2026-12-01T00:00:00.000Z',
  })
  const parsed = JSON.parse(raw)
  assert.equal(parsed.version, 1)
  assert.equal(parsed.sessionId, 'session-exp123')
  assert.equal(parsed.includeTools, true)
  assert.equal(parsed.metadata.model.model, 'gpt-5')
  assert.equal(parsed.counts.user, 1)
  assert.equal(parsed.counts.assistant, 1)
  assert.equal(parsed.counts.toolCalls, 1)
  assert.equal(parsed.counts.toolErrors, 1)
  assert.equal(parsed.turns.length, 4)

  const md = formatSession(sampleState(), { format: 'md', includeTools: false })
  assert.ok(md.includes('## 用户'))
  assert.ok(md.includes('## 助手'))
})

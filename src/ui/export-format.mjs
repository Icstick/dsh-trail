// Multi-format session exporters (Markdown, self-contained XSS-safe HTML, structured JSON).
import path from 'node:path'
import { extractSessionExportData, formatSessionMarkdown } from './export-md.mjs'
// Fence parsing lives in src/render/fence.mjs: the renderer, the exporter and the
// code-block copier must agree on where a block starts and ends.
import { parseFenceOpen, isFenceClose } from '../render/fence.mjs'
import { defineLabels } from '../i18n.mjs'

// Labels written into exported documents. HTML structure stays in the code.
const LABELS = defineLabels('exportFormat', {
  badFormatPrefix: '不支持的导出格式 "',
  badFormatSuffix: '"（可选 md / html / json）',
  cwdLabel: '工作目录',
  modelLabel: '模型',
  exportedAtLabel: '导出时间',
  roleUser: '用户',
  roleAssistant: '助手',
  roleToolCall: '工具调用',
  roleToolError: '工具报错',
  emptyExport: '暂无可导出的消息记录',
})

export const EXPORT_FORMATS = Object.freeze(['md', 'html', 'json'])

/**
 * Resolve export format from explicit `--format` or target file extension.
 * Throws a clear error when an explicit unknown format is supplied.
 */
export function resolveExportFormat({ format = null, path: targetPath = '' } = {}) {
  if (format !== null && format !== undefined && String(format).trim() !== '') {
    const norm = String(format).trim().toLowerCase()
    if (norm === 'md' || norm === 'markdown') return 'md'
    if (norm === 'html' || norm === 'htm') return 'html'
    if (norm === 'json') return 'json'
    throw new Error(LABELS.badFormatPrefix + norm + LABELS.badFormatSuffix)
  }
  const ext = path.extname(String(targetPath ?? '').trim()).toLowerCase()
  if (ext === '.html' || ext === '.htm') return 'html'
  if (ext === '.json') return 'json'
  return 'md'
}

const HTML_HAS_SPECIAL_RE = /[&<>"']/
const HTML_ESCAPE_RE = /[&<>"']/g
const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const NEWLINE_RE = /\n/g

export function escapeHtml(value) {
  const str = String(value ?? '')
  if (!HTML_HAS_SPECIAL_RE.test(str)) return str
  HTML_ESCAPE_RE.lastIndex = 0
  return str.replace(HTML_ESCAPE_RE, ch => HTML_ESCAPE_MAP[ch])
}

function renderBodyHtml(text) {
  const lines = String(text ?? '').split('\n')
  const parts = []
  let textBuf = []
  let codeBuf = []
  let fenced = false
  let fenceChar = ''
  let fenceLen = 0
  let fenceLang = 'code'

  const flushText = () => {
    if (textBuf.length === 0) return
    const chunk = textBuf.join('\n')
    if (chunk.trim()) {
      parts.push('<div class="prose">' + escapeHtml(chunk).replace(NEWLINE_RE, '<br>\n') + '</div>')
    }
    textBuf = []
  }

  const flushCode = () => {
    const langAttr = fenceLang ? ' data-lang="' + escapeHtml(fenceLang) + '"' : ''
    const langHeader = '<div class="code-head">' + escapeHtml(fenceLang || 'code') + '</div>'
    const body = '<pre class="code-block"' + langAttr + '><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>'
    parts.push('<div class="code-wrap">' + langHeader + body + '</div>')
    codeBuf = []
  }

  for (const line of lines) {
    if (fenced) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        flushCode()
        fenced = false
        fenceChar = ''
        fenceLen = 0
        fenceLang = 'code'
        continue
      }
      codeBuf.push(line)
      continue
    }
    const open = parseFenceOpen(line)
    if (open) {
      flushText()
      fenced = true
      fenceChar = open.char
      fenceLen = open.len
      fenceLang = open.lang || 'code'
      continue
    }
    textBuf.push(line)
  }

  if (fenced) flushCode()
  else flushText()

  return parts.join('\n')
}

export function formatSessionJson(state, { sessionId, includeTools = false, exportedAt = new Date() } = {}) {
  const data = extractSessionExportData(state, { sessionId, includeTools, exportedAt })
  const payload = {
    version: 1,
    sessionId: data.sessionId,
    title: data.title,
    cwd: data.cwd || null,
    exportedAt: data.exportedAt,
    includeTools: data.includeTools,
    metadata: data.metadata,
    turns: data.entries,
    counts: data.counts,
  }
  return JSON.stringify(payload, null, 2) + '\n'
}

export function formatSessionHtml(state, { sessionId, includeTools = false, exportedAt = new Date() } = {}) {
  const data = extractSessionExportData(state, { sessionId, includeTools, exportedAt })
  const titleHtml = escapeHtml(data.title)
  const sidHtml = escapeHtml(data.sessionId)
  const cwdHtml = data.cwd ? '<span class="meta-item">' + LABELS.cwdLabel + ': <code>' + escapeHtml(data.cwd) + '</code></span>' : ''
  const tsHtml = escapeHtml(data.exportedAt)
  const modelText = data.metadata.model?.model
    ? (data.metadata.model.provider ? data.metadata.model.provider + '/' : '') + data.metadata.model.model
    : ''
  const modelHtml = modelText ? '<span class="meta-item">' + LABELS.modelLabel + ': <code>' + escapeHtml(modelText) + '</code></span>' : ''

  const cards = data.entries.map(entry => {
    const seqBadge = entry.seq !== null ? '<span class="seq">#' + escapeHtml(entry.seq) + '</span>' : ''
    if (entry.kind === 'user') {
      return '<article class="entry user">'
        + '<header class="entry-head"><span class="role">' + LABELS.roleUser + '</span>' + seqBadge + '</header>'
        + renderBodyHtml(entry.text)
        + '</article>'
    }
    if (entry.kind === 'assistant') {
      return '<article class="entry assistant">'
        + '<header class="entry-head"><span class="role">' + LABELS.roleAssistant + '</span>' + seqBadge + '</header>'
        + renderBodyHtml(entry.text)
        + '</article>'
    }
    if (entry.kind === 'tool_call') {
      const argBlock = entry.arguments
        ? '<pre class="tool-args"><code>' + escapeHtml(entry.arguments) + '</code></pre>'
        : ''
      return '<aside class="entry tool-call">'
        + '<header class="entry-head"><span class="role">' + LABELS.roleToolCall + '</span><code>' + escapeHtml(entry.name) + '</code>' + seqBadge + '</header>'
        + argBlock
        + '</aside>'
    }
    if (entry.kind === 'tool_error') {
      return '<aside class="entry tool-error">'
        + '<header class="entry-head"><span class="role">' + LABELS.roleToolError + '</span>' + seqBadge + '</header>'
        + '<div class="prose">' + escapeHtml(entry.error) + '</div>'
        + '</aside>'
    }
    return ''
  }).filter(Boolean).join('\n')

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + titleHtml + ' - dsh-trail</title>',
    '<style>',
    ':root { color-scheme: light dark; --bg: #f7f8fa; --card: #ffffff; --fg: #18202c; --muted: #5b6677; --border: #dde2ea; --accent: #1d5bd6; --user-bg: #eef4ff; --code-bg: #f1f4f9; --err-bg: #fff1f2; --err-fg: #b91c1c; }',
    '@media (prefers-color-scheme: dark) { :root { --bg: #0f1420; --card: #171e2e; --fg: #e6ecf5; --muted: #93a1b8; --border: #2a344a; --accent: #6ea8fe; --user-bg: #1b2842; --code-bg: #101624; --err-bg: #31151d; --err-fg: #fda4af; } }',
    '* { box-sizing: border-box; }',
    'body { margin: 0; padding: 2rem 1rem; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); line-height: 1.6; }',
    '.wrap { max-width: 900px; margin: 0 auto; }',
    '.page-head { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 1.25rem 1.5rem; margin-bottom: 1.25rem; }',
    '.page-head h1 { margin: 0 0 0.6rem; font-size: 1.35rem; }',
    '.meta { display: flex; flex-wrap: wrap; gap: 0.6rem 1.25rem; font-size: 0.85rem; color: var(--muted); }',
    '.meta code, .entry-head code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85em; }',
    '.entry { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 1rem 1.25rem; margin-bottom: 0.9rem; }',
    '.entry.user { background: var(--user-bg); border-left: 4px solid var(--accent); }',
    '.entry.tool-call { background: var(--code-bg); font-size: 0.9rem; }',
    '.entry.tool-error { background: var(--err-bg); color: var(--err-fg); }',
    '.entry-head { display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.5rem; font-size: 0.85rem; font-weight: 600; color: var(--muted); }',
    '.entry.tool-error .entry-head { color: var(--err-fg); }',
    '.seq { margin-left: auto; font-weight: 400; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
    '.prose { white-space: normal; word-break: break-word; }',
    '.code-wrap { margin: 0.75rem 0; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }',
    '.code-head { padding: 0.25rem 0.75rem; font-size: 0.78rem; color: var(--muted); background: var(--code-bg); border-bottom: 1px solid var(--border); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
    '.code-block, .tool-args { margin: 0; padding: 0.75rem 0.9rem; background: var(--code-bg); overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.86rem; line-height: 1.45; }',
    '.empty { color: var(--muted); text-align: center; padding: 2rem; }',
    '</style>',
    '</head>',
    '<body>',
    '<main class="wrap">',
    '<header class="page-head">',
    '<h1>' + titleHtml + '</h1>',
    '<div class="meta">',
    '<span class="meta-item">Session ID: <code>' + sidHtml + '</code></span>',
    cwdHtml,
    modelHtml,
    '<span class="meta-item">' + LABELS.exportedAtLabel + ': <code>' + tsHtml + '</code></span>',
    '</div>',
    '</header>',
    cards || '<div class="entry empty">' + LABELS.emptyExport + '</div>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].filter(Boolean).join('\n')
}

export function formatSession(state, { format = 'md', ...rest } = {}) {
  const resolved = resolveExportFormat({ format })
  if (resolved === 'html') return formatSessionHtml(state, rest)
  if (resolved === 'json') return formatSessionJson(state, rest)
  return formatSessionMarkdown(state, rest)
}

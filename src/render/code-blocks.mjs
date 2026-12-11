// Pure fenced code-block extraction built on src/render/fence.mjs and archive-tier sanitization.
import { stripTerminalControls } from './sanitize.mjs'
import { parseFenceOpen, isFenceClose } from './fence.mjs'
import { eventText } from './text.mjs'
import { cleanInline } from './text-utils.mjs'

function makeCodeBlockEntry(lang, buf) {
  const code = buf.join('\n')
  const firstNonEmpty = buf.find(line => line.trim().length > 0) ?? ''
  return {
    lang: cleanInline(lang),
    code,
    preview: cleanInline(firstNonEmpty),
  }
}

/**
 * Extract fenced code block entries (`{ lang, code, preview }`) from raw Markdown
 * text under the `archive` sanitization tier so tabs and newlines survive verbatim
 * while terminal control sequences are stripped.
 */
export function extractCodeBlockEntries(rawText) {
  const clean = stripTerminalControls(String(rawText ?? ''), { tier: 'archive' })
  if (!clean) return []
  const lines = clean.split('\n')
  const entries = []
  let fenced = false
  let fenceChar = ''
  let fenceLen = 0
  let fenceLang = ''
  let buf = []

  for (const line of lines) {
    if (fenced) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        entries.push(makeCodeBlockEntry(fenceLang, buf))
        fenced = false
        fenceChar = ''
        fenceLen = 0
        fenceLang = ''
        buf = []
        continue
      }
      buf.push(line)
      continue
    }
    const open = parseFenceOpen(line)
    if (open) {
      fenced = true
      fenceChar = open.char
      fenceLen = open.len
      fenceLang = open.lang ?? ''
      buf = []
    }
  }
  if (fenced) entries.push(makeCodeBlockEntry(fenceLang, buf))
  return entries
}

/**
 * Extract fenced code blocks from raw Markdown text under the `archive` sanitization tier
 * so tabs and newlines survive verbatim while terminal control sequences are stripped.
 */
export function extractCodeBlocks(rawText) {
  return extractCodeBlockEntries(rawText).map(entry => entry.code)
}

/** Extract all fenced code block entries from one committed Journal event. */
export function extractEventCodeBlockEntries(event) {
  if (event?.type === 'assistant/message' && Array.isArray(event?.data?.message?.content)) {
    const entries = []
    for (const block of event.data.message.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        entries.push(...extractCodeBlockEntries(block.text))
      }
    }
    return entries
  }
  return extractCodeBlockEntries(eventText(event, { tier: 'archive' }))
}

/** Extract all fenced code blocks from one committed Journal event. */
export function extractEventCodeBlocks(event) {
  if (event?.type === 'assistant/message' && Array.isArray(event?.data?.message?.content)) {
    const blocks = []
    for (const block of event.data.message.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        blocks.push(...extractCodeBlocks(block.text))
      }
    }
    return blocks
  }
  return extractCodeBlocks(eventText(event))
}

/** Extract all fenced code block entries from active (non-done) streaming entries in SessionState. */
export function extractStreamingCodeBlockEntries(state) {
  const entries = []
  for (const item of state?.streaming?.values?.() ?? []) {
    if (!item || item.done || typeof item.text !== 'string' || !item.text) continue
    entries.push(...extractCodeBlockEntries(item.text))
  }
  return entries
}

/** Extract all fenced code blocks from active (non-done) streaming entries in SessionState. */
export function extractStreamingCodeBlocks(state) {
  const blocks = []
  for (const entry of state?.streaming?.values?.() ?? []) {
    if (!entry || entry.done || typeof entry.text !== 'string' || !entry.text) continue
    blocks.push(...extractCodeBlocks(entry.text))
  }
  return blocks
}

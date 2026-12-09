// Pure fenced code-block extraction built on src/render/fence.mjs and archive-tier sanitization.
import { stripTerminalControls } from './sanitize.mjs'
import { parseFenceOpen, isFenceClose } from './fence.mjs'
import { eventText } from './text.mjs'

/**
 * Extract fenced code blocks from raw Markdown text under the `archive` sanitization tier
 * so tabs and newlines survive verbatim while terminal control sequences are stripped.
 */
export function extractCodeBlocks(rawText) {
  const clean = stripTerminalControls(String(rawText ?? ''), { tier: 'archive' })
  if (!clean) return []
  const lines = clean.split('\n')
  const blocks = []
  let fenced = false
  let fenceChar = ''
  let fenceLen = 0
  let buf = []

  for (const line of lines) {
    if (fenced) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        blocks.push(buf.join('\n'))
        fenced = false
        fenceChar = ''
        fenceLen = 0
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
      buf = []
    }
  }
  if (fenced) blocks.push(buf.join('\n'))
  return blocks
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

/** Extract all fenced code blocks from active (non-done) streaming entries in SessionState. */
export function extractStreamingCodeBlocks(state) {
  const blocks = []
  for (const entry of state?.streaming?.values?.() ?? []) {
    if (!entry || entry.done || typeof entry.text !== 'string' || !entry.text) continue
    blocks.push(...extractCodeBlocks(entry.text))
  }
  return blocks
}

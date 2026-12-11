// Slash commands `/code` (session code-block index) and `/changes` (session
// edited-file index) backed by the `/` filterable `list-layer`.
import path from 'node:path'
import { extractCodeBlockEntries, extractEventCodeBlockEntries } from '../render/code-blocks.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { isEditToolName, extractEditDiffSummary } from './diff.mjs'
import { formatFileMention } from './file-reference.mjs'
import { toPosixPath } from './panel-base.mjs'
import { copyWithFallback } from './clipboard.mjs'
import { openList, closeList } from './list-layer.mjs'
import { notifyNote } from './cmd-helpers.mjs'
import { clipFlat } from './width.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('cmdCodeChanges', {
  codeTitle: count => '代码块索引 (' + count + ')',
  codeHint: '↑↓ 选 · Enter 复制 · g 跳转 · Esc 关闭',
  noCodeBlocks: '本会话暂无代码块',
  copiedCode: (index, bytes, channel) => '已复制代码块 #' + index + ' (' + bytes + 'B · ' + channel + ')',
  sysClipboard: '系统剪贴板',
  codeTooLong: bytes => '代码块过长（' + bytes + 'B），超出剪贴板上限',
  copyFailed: '复制失败：剪贴板不可用',
  codeEmpty: '该代码块为空',
  jumpedToBlock: index => '已定位到代码块 #' + index,
  blockNotInHistory: '该代码块尚未提交或不在可见历史中',
  changesTitle: count => '文件改动索引 (' + count + ')',
  changesHint: '↑↓ 选 · Enter/d 看Diff · s 分屏Diff · i 插入@ · Esc 关闭',
  noChanges: '本会话暂无文件改动记录',
  gitDiffUnavailable: '当前视图不支持联动 Git Diff',
  gitSplitUnavailable: '当前视图不支持分屏 Git Diff',
  insertedMention: mention => '已插入: ' + mention,
  emptyPreview: '(空)',
})

const TURN_END_TYPES = new Set([
  'turn/end',
  'turn/completed',
  'turn/cancelled',
  'turn/canceled',
  'turn/error',
  'agent/error',
  'assistant/error',
])

function createTurnTracker() {
  let turnIndex = 0
  let inTurn = false
  let sawUserInTurn = false

  return {
    advance(ev) {
      const type = ev?.type
      if (type === 'turn/start') {
        turnIndex += 1
        inTurn = true
        sawUserInTurn = false
      } else if (type === 'user/message') {
        if (!inTurn || sawUserInTurn) turnIndex += 1
        inTurn = true
        sawUserInTurn = true
      } else if (TURN_END_TYPES.has(type)) {
        inTurn = false
        sawUserInTurn = false
      }
      return turnIndex
    },
    get current() {
      return turnIndex
    },
  }
}

function parseArgs(raw) {
  if (!raw) return null
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
    try {
      const parsed = JSON.parse(trimmed)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }
  return null
}

function extractTargetFilePath(callData) {
  const args = parseArgs(callData?.arguments ?? callData?.input)
  if (!args) return ''
  const raw = args.file_path ?? args.path ?? args.TargetFile ?? args.AbsolutePath ?? ''
  return cleanInline(String(raw ?? ''))
}

function normalizeChangePath(rawPath, cwd) {
  const cleaned = cleanInline(rawPath)
  if (!cleaned) return ''
  const isWinLike = /^[A-Za-z]:[\\/]/u.test(cleaned)
    || /^[A-Za-z]:[\\/]/u.test(String(cwd ?? ''))
    || cleaned.includes('\\')
    || String(cwd ?? '').includes('\\')
  let rel = cleaned
  if (cwd) {
    const pMod = isWinLike ? path.win32 : path.posix
    const cwdNorm = isWinLike ? String(cwd) : toPosixPath(cwd)
    const pathNorm = isWinLike ? cleaned.replace(/\//gu, '\\') : toPosixPath(cleaned)
    if (pMod.isAbsolute(pathNorm) && pMod.isAbsolute(cwdNorm)) {
      const computed = pMod.relative(cwdNorm, pathNorm)
      if (computed && !computed.startsWith('..') && !pMod.isAbsolute(computed)) {
        rel = computed
      }
    }
  }
  return toPosixPath(rel).replace(/^\.\//u, '').replace(/\/+$/u, '')
}

/**
 * Collect all fenced code blocks from `state.events` and active `state.streaming`
 * entries, ordered newest-first.
 */
export function collectSessionCodeBlocks(state) {
  const events = Array.isArray(state?.events) ? state.events : []
  const tracker = createTurnTracker()
  const items = []

  for (const ev of events) {
    const turnIndex = tracker.advance(ev)
    if (!ev || ev.type === 'tool/call' || ev.type === 'tool/result' || ev.type === 'tool/ptc-dispatch') {
      continue
    }
    const entries = extractEventCodeBlockEntries(ev)
    if (entries.length === 0) continue
    const seq = Number.isFinite(ev?.seq) ? ev.seq : null
    for (const entry of entries) {
      items.push({
        index: items.length + 1,
        lang: entry.lang,
        preview: entry.preview,
        code: entry.code,
        turnIndex,
        seq,
      })
    }
  }

  for (const streamEntry of state?.streaming?.values?.() ?? []) {
    if (!streamEntry || streamEntry.done || typeof streamEntry.text !== 'string' || !streamEntry.text) continue
    const streamTurn = Number.isFinite(streamEntry.turn) && streamEntry.turn > 0
      ? streamEntry.turn
      : tracker.current
    const entries = extractCodeBlockEntries(streamEntry.text)
    for (const entry of entries) {
      items.push({
        index: items.length + 1,
        lang: entry.lang,
        preview: entry.preview,
        code: entry.code,
        turnIndex: streamTurn,
        seq: null,
      })
    }
  }

  return items.reverse()
}

/**
 * Walk `state.events` pairing `tool/call` with `tool/result` by `callId`
 * (plus `tool/ptc-dispatch`), returning deduplicated file changes newest-first.
 */
export function collectSessionChanges(state) {
  const events = Array.isArray(state?.events) ? state.events : []
  const cwd = String(state?.header?.cwd ?? '')
  const tracker = createTurnTracker()
  const callsById = new Map()
  const records = []

  for (const ev of events) {
    const turnIndex = tracker.advance(ev)
    if (!ev || typeof ev !== 'object') continue
    const data = ev.data ?? {}
    const seq = Number.isFinite(ev.seq) ? ev.seq : null

    if (ev.type === 'tool/call') {
      const name = data.name ?? data.toolName
      if (!isEditToolName(name)) continue
      const rawPath = extractTargetFilePath(data)
      if (!rawPath) continue
      const rec = { callData: data, resultData: null, rawPath, seq, turnIndex, order: records.length }
      records.push(rec)
      const cid = data.callId ?? data.id
      if (cid !== undefined && cid !== null && String(cid) !== '') {
        callsById.set(String(cid), rec)
      }
    } else if (ev.type === 'tool/result') {
      const cid = data.message?.toolCallId ?? data.toolCallId ?? data.callId ?? data.id
      if (cid !== undefined && cid !== null && String(cid) !== '') {
        const rec = callsById.get(String(cid))
        if (rec) rec.resultData = data
      }
    } else if (ev.type === 'tool/ptc-dispatch') {
      const name = data.name ?? data.toolName
      if (!isEditToolName(name)) continue
      const rawPath = extractTargetFilePath(data)
      if (!rawPath) continue
      records.push({ callData: data, resultData: data, rawPath, seq, turnIndex, order: records.length })
    }
  }

  const byFile = new Map()
  const caseFoldWin = process.platform === 'win32' || /^[A-Za-z]:/u.test(cwd)

  for (const rec of records) {
    const relPath = normalizeChangePath(rec.rawPath, cwd)
    if (!relPath) continue
    const key = (caseFoldWin || /^[A-Za-z]:/u.test(rec.rawPath)) ? relPath.toLowerCase() : relPath
    const diffSummary = extractEditDiffSummary(rec.callData, rec.resultData)
    let entry = byFile.get(key)
    if (!entry) {
      entry = {
        path: relPath,
        editCount: 0,
        additions: 0,
        deletions: 0,
        lastSeq: null,
        lastTurn: 0,
        lastOrder: -1,
      }
      byFile.set(key, entry)
    }
    entry.editCount += 1
    if (diffSummary) {
      entry.additions += diffSummary.additions ?? diffSummary.added ?? 0
      entry.deletions += diffSummary.deletions ?? diffSummary.removed ?? 0
    }
    if (rec.seq !== null) entry.lastSeq = rec.seq
    entry.lastTurn = rec.turnIndex
    entry.lastOrder = rec.order
  }

  return [...byFile.values()].sort(
    (a, b) => ((b.lastSeq ?? -1) - (a.lastSeq ?? -1)) || (b.lastOrder - a.lastOrder),
  )
}

function applyInitialFilter(list, rawQuery) {
  const needle = cleanInline(rawQuery).toLowerCase()
  if (!needle) return
  list.filter = cleanInline(rawQuery)
  list.rows = list.allRows.filter(row => {
    const text = cleanInline(row.filterText ?? row.label ?? '').toLowerCase()
    return text.includes(needle)
  })
  list.index = 0
  list.scrollOffset = 0
}

/**
 * Execute `/code` or `/changes` slash commands.
 * @returns {Promise<boolean>}
 */
export async function runCodeChangesCommand(text, ctx) {
  const isCode = text === '/code' || text.startsWith('/code ')
  const isChanges = text === '/changes' || text.startsWith('/changes ')
  if (!isCode && !isChanges) return false

  const { state, ui, redraw } = ctx
  const notify = ctx.notifyNote ?? notifyNote

  if (isCode) {
    const query = text.slice(5).trim()
    const items = collectSessionCodeBlocks(state)
    if (items.length === 0) {
      closeList(ui)
      notify(ctx, LABELS.noCodeBlocks, { level: 'info' })
      redraw?.()
      return true
    }

    ui.completions = []
    ui.popupOverride = null

    const rows = items.map(item => {
      const langTag = item.lang || 'text'
      const previewText = clipFlat(item.preview || LABELS.emptyPreview, 44)
      return {
        label: `#${item.index} [${langTag}] ${previewText} · T${item.turnIndex}`,
        filterText: [item.lang, item.preview, item.code, 'T' + item.turnIndex].filter(Boolean).join(' '),
        onEnter: () => {
          closeList(ui)
          const copyFn = typeof ctx.copy === 'function' ? ctx.copy : copyWithFallback
          const result = copyFn(item.code, {
            osc52Available: ctx.osc52Available,
            write: ctx.clipboardWrite,
            exec: ctx.clipboardExec,
            stream: ctx.stream,
          })
          if (result?.ok) {
            const channel = result.channel === 'system' ? LABELS.sysClipboard : 'OSC52'
            notify(ctx, LABELS.copiedCode(item.index, result.bytes, channel), { level: 'success' })
          } else if (result?.reason === 'too-long') {
            notify(ctx, LABELS.codeTooLong(result.bytes), { level: 'warn' })
          } else if (result?.reason === 'empty') {
            notify(ctx, LABELS.codeEmpty, { level: 'warn' })
          } else {
            notify(ctx, LABELS.copyFailed, { level: 'error' })
          }
          redraw?.()
        },
        keystrokes: {
          g: () => {
            closeList(ui)
            const moved = item.seq !== null && typeof ctx.jumpToSeq === 'function'
              ? ctx.jumpToSeq(item.seq)
              : false
            notify(
              ctx,
              moved ? LABELS.jumpedToBlock(item.index) : LABELS.blockNotInHistory,
              { level: moved ? 'info' : 'warn' },
            )
            redraw?.()
          },
        },
      }
    })

    const list = openList(ui, {
      title: LABELS.codeTitle(items.length),
      hint: LABELS.codeHint,
      rows,
      filterable: true,
    })
    applyInitialFilter(list, query)
    redraw?.()
    return true
  }

  const query = text.slice(8).trim()
  const changes = collectSessionChanges(state)
  if (changes.length === 0) {
    closeList(ui)
    notify(ctx, LABELS.noChanges, { level: 'info' })
    redraw?.()
    return true
  }

  ui.completions = []
  ui.popupOverride = null

  const rows = changes.map(item => {
    const openDiffAction = async () => {
      closeList(ui)
      if (typeof ctx.openChangesGitDiff === 'function') {
        await ctx.openChangesGitDiff(item.path)
      } else {
        notify(ctx, LABELS.gitDiffUnavailable, { level: 'warn' })
      }
      redraw?.()
    }

    return {
      label: `${item.path}  +${item.additions} -${item.deletions} (×${item.editCount} · T${item.lastTurn})`,
      filterText: `${item.path} T${item.lastTurn}`,
      onEnter: openDiffAction,
      keystrokes: {
        d: openDiffAction,
        s: async () => {
          closeList(ui)
          if (typeof ctx.openChangesGitSplit === 'function') {
            await ctx.openChangesGitSplit(item.path)
          } else if (typeof ctx.openGitSplit === 'function') {
            const panel = await ctx.openGitSplit(item.path)
            if (panel && typeof panel.openDiffForPath === 'function') {
              await panel.openDiffForPath(item.path)
            }
          } else {
            notify(ctx, LABELS.gitSplitUnavailable, { level: 'warn' })
          }
          redraw?.()
        },
        i: () => {
          const mention = formatFileMention(item.path, 'file', { osSep: '/', trailingSpace: true })
          closeList(ui)
          if (mention) {
            if (typeof ctx.insertMention === 'function') {
              ctx.insertMention(mention, item.path)
            } else if (ui && typeof ui === 'object') {
              const existing = String(ui.input ?? '')
              const needsSpace = existing.length > 0 && !/[\s\n]$/u.test(existing)
              ui.input = existing + (needsSpace ? ' ' : '') + mention
              ui.cursor = ui.input.length
            }
            notify(ctx, LABELS.insertedMention(mention.trim()), { level: 'info' })
          }
          redraw?.()
        },
      },
    }
  })

  const list = openList(ui, {
    title: LABELS.changesTitle(changes.length),
    hint: LABELS.changesHint,
    rows,
    filterable: true,
  })
  applyInitialFilter(list, query)
  redraw?.()
  return true
}

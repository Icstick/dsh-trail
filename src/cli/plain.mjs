// Plain-text output: list, tail, copy, export, and send. All work without a TTY.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { createSessionState } from '../session/store.mjs'
import { renderEvent, rawTextOf, eventText } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls, createControlStripper } from '../render/sanitize.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent } from '../ui/background.mjs'
import { clipFlat, padTo } from '../ui/width.mjs'
import { resolveExportFormat, formatSession } from '../ui/export-format.mjs'
import { buildSessionIndex } from '../ui/session-index.mjs'
import { readArchivedSet } from '../session/workspaces.mjs'
import { defineLabels } from '../i18n.mjs'

// Trailers printed under the plain session list.
const LABELS = defineLabels('plain', {
  hiddenArchivedPrefix: '另有 ',
  hiddenArchivedSuffix: ' 条归档会话（已隐藏）',
  hiddenSubagentsSuffix: ' 条子代理会话（--all 查看）',
  workspaceUnknown: '（归档状态未知：workspace 流没有应答，以上可能包含已归档会话）',
})

export function createPlain({ rpc, BASE, cookie, followSession, followLiveSession, openStream, authority, stdout = process.stdout, env = process.env }) {
  const write = text => { stdout.write(String(text ?? '')) }
  const writeLine = text => { stdout.write(String(text ?? '') + '\n') }
  // `tail` follows the session and wants the history it missed, so it keeps
  // `followSession` (the replaying follow). `copy` and `export` read once and
  // stop at the first snapshot: through a daemon cache that snapshot can be the
  // last one written, which is not the session as it is now -- they need the
  // live follow. main.mjs injects it separately; a caller that only has one
  // follow keeps the old behaviour.
  const followLive = typeof followLiveSession === 'function' ? followLiveSession : followSession

  const list = async (argsOrOpts = {}) => {
    const options = Array.isArray(argsOrOpts)
      ? { all: argsOrOpts.includes('--all'), json: argsOrOpts.includes('--json') }
      : (argsOrOpts ?? {})
    const value = await rpc('session/list', { _request: {} })
    const { archived, known: archiveKnown } = await readArchivedSet({ openStream, BASE, cookie, authority })
    const index = buildSessionIndex(value?.items ?? [], { archived, includeSubagents: Boolean(options.all) })
    const items = index.entries
    if (options.json) {
      writeLine(JSON.stringify({
        base: cleanInline(BASE),
        count: items.length,
        hidden: index.hidden,
        hiddenSubagents: index.hiddenSubagents,
        archiveKnown,
        items: items.map(item => ({
          sessionId: item.id,
          title: item.title,
          running: item.running,
          cwd: item.cwd,
          updatedAt: item.updatedAt || null,
          origin: item.origin ?? null,
        })),
      }, null, 2))
      return
    }
    writeLine(items.length + ' sessions on ' + cleanInline(BASE))
    for (const item of items.slice(0, 40)) {
      const idCol = padTo(clipFlat(item.id, 45), 46)
      writeLine('  ' + idCol + (item.running ? '● ' : '  ') + item.title)
    }
    if (index.hidden > 0) {
      writeLine(LABELS.hiddenArchivedPrefix + index.hidden + LABELS.hiddenArchivedSuffix)
    }
    if (index.hiddenSubagents > 0) {
      writeLine(LABELS.hiddenArchivedPrefix + index.hiddenSubagents + LABELS.hiddenSubagentsSuffix)
    }
    if (!archiveKnown) {
      writeLine(LABELS.workspaceUnknown)
    }
  }

  const tail = async (args, { json = false } = {}) => {
    const sessionId = args[0]
    if (!sessionId) throw new Error('tail needs a sessionId')
    const maxMessages = Number(args[1] ?? 40)
    const state = createSessionState()
    if (!json) writeLine('attaching to ' + cleanInline(sessionId) + ' on ' + cleanInline(BASE))
    const rawSeconds = (env?.DSH_TRAIL_SECONDS !== undefined && env.DSH_TRAIL_SECONDS !== '')
      ? env.DSH_TRAIL_SECONDS
      : env?.DSH_TUI_SECONDS
    const seconds = Number(rawSeconds ?? 0)
    const controller = new AbortController()
    let timer = null
    if (Number.isFinite(seconds) && seconds > 0) {
      timer = setTimeout(() => controller.abort(), seconds * 1000)
    }
    const stripper = createControlStripper({ preserveNewlines: true })
    let streamingOpen = false

    const renderUserOrBg = event => {
      const kind = classifyInboxOrUserEvent(event)
      if (kind === 'user') {
        const text = rawTextOf(event)
        if (text) writeLine('\n❯ ' + text)
        return
      }
      for (const line of renderBackgroundEvent(event, { mode: 'collapsed', width: 80 })) {
        writeLine(line)
      }
    }

    const followOpts = {
      base: BASE,
      cookie,
      ...(authority === undefined ? {} : { authority }),
      sessionId,
      maxMessages,
      signal: controller.signal,
    }
    try {
      for await (const frame of followSession(followOpts)) {
        const outcome = state.ingest(frame)
        if (json) {
          writeLine(JSON.stringify(frame))
          continue
        }
        if (outcome.kind === 'snapshot') {
          writeLine('— history: ' + outcome.added + ' events (cursor ' + state.cursor + ', more: ' + state.hasMore + ') —')
          for (const event of state.events) {
            if (event?.type === 'agent/inbox/spliced' || event?.type === 'user/message') {
              renderUserOrBg(event)
              continue
            }
            const userText = rawTextOf(event)
            if (userText) writeLine('\n❯ ' + userText)
            for (const line of renderEvent(event, 'summary')) writeLine(line)
          }
          writeLine('— live —')
        } else if (outcome.kind === 'event') {
          const event = outcome.event
          if (event?.type === 'assistant/message') {
            for (const line of renderEvent(event, 'summary')) writeLine(line)
          } else if (event?.type === 'agent/inbox/spliced' || event?.type === 'user/message') {
            renderUserOrBg(event)
          } else if (
            event?.type === 'tool/call'
            || event?.type === 'tool/ptc-dispatch'
            || event?.type === 'job/registered'
            || event?.type === 'job/settled'
          ) {
            for (const line of renderEvent(event, 'summary')) writeLine(line)
          }
        } else if (outcome.kind === 'assistant-stream') {
          const inner = outcome.inner
          if (inner?.type === 'start') {
            const leftover = stripper.flush()
            if (leftover) write(leftover)
            streamingOpen = true
          } else if (inner?.type === 'chunk' && inner.chunk?.type === 'text-delta') {
            const safeChunk = stripper.push(inner.chunk.text ?? '')
            if (safeChunk) write(safeChunk)
            streamingOpen = true
          } else if (inner?.type === 'end') {
            const tailOut = stripper.flush()
            if (tailOut) write(tailOut)
            write('\n')
            streamingOpen = false
          }
        }
      }
    } finally {
      const remaining = stripper.flush()
      if (remaining) write(remaining)
      if (streamingOpen) write('\n')
      if (timer !== null) clearTimeout(timer)
      controller.abort()
    }
  }

  /**
   * Plain text of one message, on stdout, so it can be piped into the system
   * clipboard (clip, pbcopy, xclip) on terminals that do not honour OSC 52.
   * `args[1]` is a seq when the caller wants a specific message.
   */
  const copy = async args => {
    const sessionId = args[0]
    if (!sessionId) throw new Error('copy needs a sessionId')
    const state = createSessionState()
    const controller = new AbortController()
    let sawSnapshot = false
    const followOpts = {
      base: BASE,
      cookie,
      ...(authority === undefined ? {} : { authority }),
      sessionId,
      maxMessages: 400,
      signal: controller.signal,
    }
    try {
      for await (const frame of followLive(followOpts)) {
        state.ingest(frame)
        if (frame?.type === 'snapshot') {
          sawSnapshot = true
          break
        }
      }
    } finally {
      controller.abort()
    }
    const events = state.events ?? []
    if (!sawSnapshot && events.length === 0) {
      writeLine('no snapshot received for ' + cleanInline(sessionId))
      return
    }
    const wanted = args[1]
    const picked = wanted
      ? events.find(event => String(event?.seq) === String(wanted))
      : [...events].reverse().find(event => eventText(event).trim() !== '')
    if (!picked) {
      writeLine(wanted ? 'no event with seq ' + cleanInline(wanted) : 'no message with text in this session')
      return
    }
    // `dsh-trail copy` writes to stdout for a shell redirect; keep the tab so a
    // copied Makefile is still a Makefile.
    const clean = stripTerminalControls(eventText(picked, { tier: 'archive' }))
    if (!clean.trim()) {
      writeLine('no message with text in this session')
      return
    }
    write(clean.replace(/\n?$/, '\n'))
  }

  const exportSession = async (args, { out = null, includeTools = false, format = null, writeFile = null } = {}) => {
    const sessionId = args[0]
    if (!sessionId) throw new Error('export needs a sessionId')
    const resolvedFormat = resolveExportFormat({ format, path: out })
    const state = createSessionState()
    const controller = new AbortController()
    let sawSnapshot = false
    const followOpts = {
      base: BASE,
      cookie,
      ...(authority === undefined ? {} : { authority }),
      sessionId,
      maxMessages: 2000,
      signal: controller.signal,
    }
    try {
      for await (const frame of followLive(followOpts)) {
        state.ingest(frame)
        if (frame?.type === 'snapshot') {
          sawSnapshot = true
          break
        }
      }
    } finally {
      controller.abort()
    }
    if (!sawSnapshot && state.events.length === 0) {
      throw new Error('no snapshot received for ' + cleanInline(sessionId))
    }
    const content = formatSession(state, { sessionId, format: resolvedFormat, includeTools })
    if (out) {
      const target = path.resolve(String(out))
      const writer = typeof writeFile === 'function'
        ? writeFile
        : (p, body) => {
            fs.mkdirSync(path.dirname(p), { recursive: true })
            fs.writeFileSync(p, body, 'utf8')
          }
      await writer(target, content)
      writeLine('exported ' + target + ' (' + Buffer.byteLength(content, 'utf8') + ' bytes)')
    } else {
      write(content)
    }
  }

  const send = async (args, { steer = false, json = false } = {}) => {
    const sessionId = args[0]
    const text = args.slice(1).join(' ').trim()
    if (!sessionId || !text) throw new Error('send needs <sessionId> <message>')
    const mode = steer ? 'steer' : 'queue'
    const receipt = await rpc('session/prompt', {
      request: {
        sessionId,
        requestId: randomUUID(),
        mode,
        content: [{ type: 'text', text }],
      },
    })
    if (json) {
      writeLine(JSON.stringify({ sessionId, mode, receipt: receipt ?? null }))
    } else {
      writeLine((receipt?.accepted === false ? 'rejected' : 'sent') + ' (' + mode + ') -> ' + cleanInline(sessionId))
    }
  }

  return { list, tail, copy, exportSession, send }
}

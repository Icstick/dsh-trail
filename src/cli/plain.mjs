// Plain-text output: list and tail. Both work without a TTY.
import process from 'node:process'
import { createSessionState } from '../session/store.mjs'
import { renderEvent, renderUserText, eventText } from '../render/text.mjs'
import { stripTerminalControls, createControlStripper } from '../render/sanitize.mjs'
import { classifyInboxOrUserEvent, renderBackgroundEvent } from '../ui/background.mjs'
import { clipFlat, padTo } from '../ui/width.mjs'
import { buildSessionIndex } from '../ui/session-index.mjs'
import { readArchivedSet } from '../ui/workspaces.mjs'

const cleanInline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

export function createPlain({ rpc, BASE, cookie, followSession, openStream, authority, stdout = process.stdout, env = process.env }) {
  const write = text => { stdout.write(String(text ?? '')) }
  const writeLine = text => { stdout.write(String(text ?? '') + '\n') }

  // Same index the picker and /sessions build, and the same archived set --
  // 'dsh-trail list' used to print archived Sessions as if they were live, and
  // the error hints from resume/serve pointed at it for "see the Sessions".
  const list = async args => {
    const options = Array.isArray(args) ? { all: args.includes('--all') } : (args ?? {})
    const value = await rpc('session/list', { _request: {} })
    const { archived, known: archiveKnown } = await readArchivedSet({ openStream, BASE, cookie, authority })
    const index = buildSessionIndex(value?.items ?? [], { archived, includeSubagents: Boolean(options.all) })
    const items = index.entries
    writeLine(items.length + ' sessions on ' + cleanInline(BASE))
    for (const item of items.slice(0, 40)) {
      const idCol = padTo(clipFlat(item.id, 45), 46)
      writeLine('  ' + idCol + (item.running ? '● ' : '  ') + item.title)
    }
    if (index.hidden > 0) {
      writeLine('另有 ' + index.hidden + ' 条归档会话（已隐藏）')
    }
    if (index.hiddenSubagents > 0) {
      writeLine('另有 ' + index.hiddenSubagents + ' 条子代理会话（--all 查看）')
    }
    if (!archiveKnown) {
      writeLine('（归档状态未知：workspace 流没有应答，以上可能包含已归档会话）')
    }
  }

  const tail = async args => {
    const sessionId = args[0]
    if (!sessionId) throw new Error('tail needs a sessionId')
    const maxMessages = Number(args[1] ?? 40)
    const state = createSessionState()
    writeLine('attaching to ' + cleanInline(sessionId) + ' on ' + cleanInline(BASE))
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
        const text = renderUserText(event)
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
        if (outcome.kind === 'snapshot') {
          writeLine('— history: ' + outcome.added + ' events (cursor ' + state.cursor + ', more: ' + state.hasMore + ') —')
          for (const event of state.events) {
            if (event?.type === 'agent/inbox/spliced' || event?.type === 'user/message') {
              renderUserOrBg(event)
              continue
            }
            const userText = renderUserText(event)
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
      for await (const frame of followSession(followOpts)) {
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
    const clean = stripTerminalControls(eventText(picked), { preserveNewlines: true })
    if (!clean.trim()) {
      writeLine('no message with text in this session')
      return
    }
    write(clean.replace(/\n?$/, '\n'))
  }

  return { list, tail, copy }
}

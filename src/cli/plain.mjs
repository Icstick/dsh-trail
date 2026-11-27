// Plain-text output: list and tail. Both work without a TTY.
import process from 'node:process'
import { createSessionState } from '../session/store.mjs'
import { renderEvent, renderUserText, eventText } from '../render/text.mjs'
import { titleOf } from '../render/text.mjs'

export function createPlain({ rpc, BASE, cookie, followSession }) {
  const list = async () => {
    const value = await rpc('session/list', { _request: {} })
    const items = value.items ?? []
    console.log(items.length + ' sessions on ' + BASE)
    for (const item of items.slice(0, 40)) {
      console.log('  ' + String(item.sessionId).padEnd(46) + (item.running ? '● ' : '  ') + titleOf(item))
    }
  }

    const tail = async (args) => {
    const sessionId = args[0]
    if (!sessionId) throw new Error('tail needs a sessionId')
    const maxMessages = Number(args[1] ?? 40)
    const state = createSessionState()
    console.log('attaching to ' + sessionId + ' on ' + BASE)
    const seconds = Number(process.env.DSH_TUI_SECONDS ?? 0)
    const controller = new AbortController()
    if (seconds > 0) setTimeout(() => controller.abort(), seconds * 1000)
    for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages, signal: controller.signal })) {
      const outcome = state.ingest(frame)
      if (outcome.kind === 'snapshot') {
        console.log('— history: ' + outcome.added + ' events (cursor ' + state.cursor + ', more: ' + state.hasMore + ') —')
        for (const event of state.events) {
          const userText = renderUserText(event)
          if (userText) console.log('\n❯ ' + userText)
          for (const line of renderEvent(event, 'summary')) console.log(line)
        }
        console.log('— live —')
      } else if (outcome.kind === 'event') {
        const event = outcome.event
        if (event.type === 'assistant/message') {
          for (const line of renderEvent(event, 'summary')) console.log(line)
        } else if (event.type === 'agent/inbox/spliced') {
          const text = renderUserText(event)
          if (text) console.log('\n❯ ' + text)
        } else if (event.type === 'tool/call' || event.type === 'job/registered' || event.type === 'job/settled') {
          for (const line of renderEvent(event, 'summary')) console.log(line)
        } else if (event.type === 'user/message') {
          const text = renderUserText(event)
          if (text) console.log('\n❯ ' + text)
        }

      } else if (outcome.kind === 'assistant-stream') {
        const inner = outcome.inner
        if (inner.type === 'chunk' && inner.chunk?.type === 'text-delta') {
          process.stdout.write(inner.chunk.text ?? '')
        } else if (inner.type === 'end') {
          process.stdout.write('\n')
        }
      }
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
    for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages: 400, signal: controller.signal })) {
      state.ingest(frame)
      if (frame.type === 'snapshot') break
    }
    controller.abort()
    const events = state.events ?? []
    const wanted = args[1]
    const picked = wanted
      ? events.find(event => String(event?.seq) === String(wanted))
      : [...events].reverse().find(event => eventText(event).trim() !== '')
    if (!picked) throw new Error(wanted ? 'no event with seq ' + wanted : 'no message with text in this session')
    process.stdout.write(eventText(picked).replace(/\n?$/, '\n'))
  }

  return { list, tail, copy }
}

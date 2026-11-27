// CLI entry points that do not need the full-screen view: the picker, the plain
// list and the plain tail. Dependencies are passed in so nothing reaches back
// into main.
import { Screen } from '../ui/screen.mjs'
import { createSessionState } from '../session/store.mjs'
import { renderEvent, renderUserText } from '../render/text.mjs'

const titleOf = item => {
  const raw = item.projections?.values?.title
  const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
  return text || '(untitled)'
}

const shortAge = timestamp => {
  if (!timestamp) return ''
  const minutes = Math.floor((Date.now() - timestamp) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

/** @param deps { rpc, BASE, cookie, followSession, open } */
export function createCli(deps) {
  const { rpc, BASE, cookie, followSession, open } = deps

  /**
   * Entry point: a centred composer under a small wordmark, the way every TUI we
   * compared against opens. Typing and pressing Enter creates a Session; picking an
   * existing one is a command, not the default.
   */
  const home = async () => {
    if (!process.stdout.isTTY) { await list(); return }
    const screen = new Screen()
    let input = ''
    let note = 'Enter 新建会话 · /sessions 选择已有会话 · Ctrl+D 退出'
    let done = false
    let createdId = null

    const draw = () => {
      const { columns, rows } = screen.size()
      const boxWidth = Math.min(76, Math.max(34, columns - 6))
      const leftPad = ' '.repeat(Math.max(0, Math.floor((columns - boxWidth) / 2)))
      const inner = boxWidth - 4
      const shown = input.length > inner ? '\u2026' + input.slice(-(inner - 1)) : input
      const art = [
        '',
        leftPad + 'dsh-trail',
        leftPad + '\u2500'.repeat(Math.min(boxWidth, 24)),
        leftPad + 'attach to a running DSH host',
        '',
      ]
      const box = [
        leftPad + '\u256d' + '\u2500'.repeat(boxWidth - 2) + '\u256e',
        leftPad + '\u2502 ' + shown.padEnd(inner) + ' \u2502',
        leftPad + '\u2570' + '\u2500'.repeat(boxWidth - 2) + '\u256f',
      ]
      const block = [...art, ...box]
      // Centre the block vertically; the cursor sits in the box's text row.
      const top = Math.max(0, Math.floor((rows - block.length - 3) / 2))
      const lines = [...Array(top).fill(''), ...block, '', leftPad + note]
      screen.draw(lines, {
        input: '',
        prompt: '',
        status: 'dsh-trail',
        noRule: true,
        cursorRow: top + art.length + 2,
        cursorColumn: Math.floor((columns - boxWidth) / 2) + 3 + shown.length,
      })
    }

    const submit = async () => {
      const text = input.trim()
      if (!text) return
      if (text === '/sessions') { return 'sessions' }
      if (text === '/quit' || text === '/exit') { return 'quit' }
      if (text.startsWith('/')) { note = '未知命令：' + text; draw(); input = ''; return }
      note = '正在创建会话\u2026'
      draw()
      try {
        const result = await rpc('session/create', { request: { cwd: process.cwd() } })
        const id = result?.sessionId ?? result?.id
        if (!id) throw new Error('Host 没有返回会话 id')
        createdId = { id, text }
        done = true
      } catch (error) {
        note = '创建失败：' + String(error?.message ?? error).slice(0, 50)
        draw()
      }
    }

    screen.enter()
    screen.onResize = draw
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')
    const outcome = await new Promise(resolve => {
      process.stdin.on('data', chunk => {
        for (const key of chunk.match(/\x1b\[[0-9;~]*[A-Za-z~]|[\s\S]/gu) ?? []) {
          if (key === '\u0004' || key === '\u0003') { resolve({ quit: true }); return }
          if (key === '\r' || key === '\n') {
            void submit().then(r => {
              if (r === 'sessions') resolve({ sessions: true })
              if (r === 'quit') resolve({ quit: true })
            })
            continue
          }
          if (key === '\u007f' || key === '\b') { input = input.slice(0, -1); draw(); continue }
          if (key === '\u0015') { input = ''; draw(); continue }
          if (key.length === 1 && key.charCodeAt(0) >= 0x20) { input += key; draw(); continue }
        }
      })
      const poll = setInterval(() => { if (done) { clearInterval(poll); resolve({ created: createdId }) } }, 50)
      draw()
    })

    process.stdin.removeAllListeners('data')
    try { process.stdin.setRawMode(false) } catch {}
    process.stdin.pause()
    screen.exit()

    if (outcome.sessions) { await picker(); return }
    if (outcome.created) {
      await open(outcome.created.id, undefined, outcome.created.text)
      return
    }
  }

  const picker = async () => {
    if (!process.stdout.isTTY) { await list(); return }
    const loaded = await rpc('session/list', { _request: {} })
    const items = (loaded.items ?? [])
      .map(item => ({
        id: item.sessionId,
        title: titleOf(item),
        running: Boolean(item.running),
        updatedAt: item.updatedAt,
      }))
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    if (items.length === 0) { await list(); return }
  
    const screen = new Screen()
    let index = 0
    let chosen = null
    let quit = false
    const draw = () => {
      const { rows } = screen.size()
      const visible = Math.max(1, rows - 6)
      const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, items.length - visible)))
      const lines = ['', '  dsh-trail  ·  ' + BASE + '  ·  ' + items.length + ' 个会话', '']
      for (let cursor = start; cursor < Math.min(items.length, start + visible); cursor += 1) {
        const item = items[cursor]
        const arrow = cursor === index ? '\u25b8 ' : '  '
        const dot = item.running ? '\u25cf ' : '  '
        const title = item.title.length > 42 ? item.title.slice(0, 41) + '\u2026' : item.title
        lines.push('  ' + arrow + dot + title.padEnd(44) + shortAge(item.updatedAt))
      }
      screen.draw(lines, { input: '', prompt: '', status: '\u2191\u2193 选择 · Enter 打开 · q 退出' })
    }
  
    screen.enter()
    screen.onResize = draw
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')
    await new Promise(resolve => {
      process.stdin.on('data', chunk => {
        for (const key of chunk.match(/\x1b\[[0-9;~]*[A-Za-z~]|[\s\S]/gu) ?? []) {
          if (key === 'q' || key === '\u0003' || key === '\u0004' || key === '\u001b') { quit = true; resolve(); return }
          if (key === '\r' || key === '\n') { chosen = items[index]; resolve(); return }
          if (key === '\u001b[A' || key === 'k') { index = (index - 1 + items.length) % items.length; draw(); continue }
          if (key === '\u001b[B' || key === 'j') { index = (index + 1) % items.length; draw(); continue }
          if (key === '\u001b[5~') { index = Math.max(0, index - 10); draw(); continue }
          if (key === '\u001b[6~') { index = Math.min(items.length - 1, index + 10); draw(); continue }
        }
      })
      draw()
    })
  
    process.stdin.removeAllListeners('data')
    try { process.stdin.setRawMode(false) } catch {}
    process.stdin.pause()
    screen.exit()
  
    if (chosen) {
      console.log('打开 ' + chosen.id + '  ' + chosen.title)
      await open(chosen.id)
    } else if (quit) {
      process.exit(0)
    }
  }

  const list = async () => {
    const value = await rpc('session/list', { _request: {} })
    const items = value.items ?? []
    console.log(items.length + ' sessions on ' + BASE)
    for (const item of items.slice(0, 40)) {
      const raw = item.projections?.values?.title
      const title = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '(untitled)')
      console.log('  ' + String(item.sessionId).padEnd(46) + (item.running ? '● ' : '  ') + title)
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

  return { home, picker, list, tail }
}

// The entry screen: a centred composer. Typing and pressing Enter creates a
// Session; picking an existing one is a command, not the default.
import process from 'node:process'
import { Screen } from '../ui/screen.mjs'

export const home = async ({ rpc, open, list, picker }) => {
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
      // The block above is already centred; let the screen draw it where it is
      // instead of padding it down to the bottom of the viewport.
      align: 'top',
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


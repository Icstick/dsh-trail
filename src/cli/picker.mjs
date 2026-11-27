// The session picker: a list, arrow keys, Enter to attach.
import process from 'node:process'
import { Screen } from '../ui/screen.mjs'
import { titleOf, shortAge, shortCwd } from '../render/text.mjs'
import { readWorkspaces } from '../ui/workspaces.mjs'

export const picker = async ({ rpc, open, BASE, list, openStream, cookie }) => {
  if (!process.stdout.isTTY) { await list(); return }
  const loaded = await rpc('session/list', { _request: {} })
  // Archived Sessions are still listed by the Host; the archived set rides on the
  // workspace stream. A filter that cannot be fetched must not hide the list.
  let archived = new Set()
  if (openStream && cookie) {
    try {
      const registry = await readWorkspaces({ openStream, BASE, cookie })
      archived = registry.archived
    } catch { /* show everything rather than nothing */ }
  }
  const items = (loaded.items ?? [])
    .filter(item => !archived.has(item.sessionId))
    .map(item => ({
      id: item.sessionId,
      title: titleOf(item),
      running: Boolean(item.running),
      cwd: shortCwd(item.cwd),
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
      const title = item.title.length > 34 ? item.title.slice(0, 33) + '\u2026' : item.title
      // The workspace is what tells two identically titled Sessions apart.
      lines.push('  ' + arrow + dot + title.padEnd(36) + item.cwd.padEnd(30) + shortAge(item.updatedAt))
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

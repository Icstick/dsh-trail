// Frame grid: replay Screen.draw into a plain text grid so the frame can be
// read as the terminal would show it (no ANSI, no cursor arithmetic).
import { Screen } from '../src/ui/screen.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'

const BASE = process.env.TRAIL_BASE ?? 'http://127.0.0.1:13975'
const id = process.argv[2]
const rows = Number(process.argv[3] ?? 62)
const columns = Number(process.argv[4] ?? 156)
const show = Number(process.argv[5] ?? 8)
const cookie = signCookie(new URL(BASE).host)
const state = createSessionState()
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), 2500)
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: id, maxMessages: 60, signal: controller.signal })) {
    const outcome = state.ingest(frame)
    if (outcome.kind === 'snapshot' && !outcome.added) break
  }
} catch (error) { if (error?.name !== 'AbortError') throw error } finally { clearTimeout(timer) }

let out = ''
const stream = { columns, rows, write: chunk => { out += chunk }, on() {}, off() {} }
const lines = buildLines(state, { width: columns })
console.log('lines.length=' + lines.length + ' rows=' + rows + ' columns=' + columns)
const probeScreen = new Screen(stream)
probeScreen.draw(lines, { input: '', prompt: '\u276f ', status: 'status' })
console.log('wrapRecord=' + probeScreen.wrapRecord + ' lastTotal=' + probeScreen.lastTotal + ' lastBody=' + probeScreen.lastBody + ' scrollFromBottom=' + probeScreen.scrollFromBottom)

// Minimal replay: strip SGR, honour HOME and CRLF only.
const plain = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
const cells = plain.split('\r\n')
console.log('rows written: ' + cells.length + ' (terminal rows ' + rows + ')')
// debug dump appended
console.log('non-empty rows: ' + JSON.stringify(cells.map((row, index) => [index + 1, row.replace(/\s+$/, '')]).filter(([, row]) => row.length > 0).slice(0, 20)))
console.log('raw head: ' + JSON.stringify(out.slice(0, 600)))
cells.slice(0, show).forEach((row, index) => console.log(String(index + 1).padStart(2) + '|' + row.replace(/\s+$/, '')))
console.log('  …')
for (let index = Math.max(show, cells.length - 3); index < cells.length; index += 1) {
  console.log(String(index + 1).padStart(2) + '|' + cells[index].replace(/\s+$/, ''))
}
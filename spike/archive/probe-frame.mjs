// Frame probe: run the real Screen.draw with a captured stream and report the
// exact row count it writes — an off-by-N here is a body that scrolls off.
import { Screen } from '../src/ui/screen.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'

const BASE = process.env.TRAIL_BASE ?? 'http://127.0.0.1:13975'
const id = process.argv[2]
const rows = Number(process.argv[3] ?? 62)
const columns = Number(process.argv[4] ?? 156)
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
const screen = new Screen(stream)
const lines = buildLines(state, { width: columns })
screen.draw(lines, { input: '', prompt: '\u276f ', status: 'status' })

const rowsWritten = out.split('\r\n').length - 1 + 1
const strip = text => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
console.log(JSON.stringify({
  built: lines.length,
  rows, columns,
  crlf: (out.match(/\r\n/g) ?? []).length,
  rowsWritten,
  overflowRows: rowsWritten - rows,
  bytes: out.length,
  firstRowVisible: strip(out).split('\r\n')[0].slice(0, 40),
  lastRows: strip(out).split('\r\n').slice(-3).map(row => row.slice(0, 40)),
  homeAtStart: out.startsWith('\u001b[H'),
}, null, 1))

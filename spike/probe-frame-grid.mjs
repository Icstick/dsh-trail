// Frame grid: replay Screen.draw into a plain text grid, so a frame can be read
// the way the terminal shows it — above all: which row the transcript lands on.
// The bug this settled: short transcripts were painted at row 1 of a 60-row body,
// leaving the area above the composer looking empty.
import { Screen } from '../src/ui/screen.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'

const BASE = process.env.TRAIL_BASE ?? 'http://127.0.0.1:13975'
const id = process.argv[2]
const rows = Number(process.argv[3] ?? 62)
const columns = Number(process.argv[4] ?? 120)
const budgetMs = Number(process.env.PROBE_MS ?? 2500)
if (!id) { console.error('usage: node spike/probe-frame-grid.mjs <sessionId> [rows] [columns]'); process.exit(1) }

const cookie = signCookie(new URL(BASE).host)
const state = createSessionState()
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), budgetMs)
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: id, maxMessages: 60, signal: controller.signal })) {
    const outcome = state.ingest(frame)
    if (outcome.kind === 'snapshot' && !outcome.added) break
  }
} catch (error) { if (error?.name !== 'AbortError') throw error } finally { clearTimeout(timer) }

let out = ''
const stream = { columns, rows, write: chunk => { out += chunk }, on() {}, off() {} }
const lines = buildLines(state, { width: columns })
new Screen(stream).draw(lines, { input: '', prompt: '\u276f ', status: 'status' })

// Minimal replay: drop SGR, split on CRLF — enough to read placement, not colour.
const cells = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\r\n')
const trimmed = cells.map(row => row.replace(/\s+$/, ''))
console.log('events=' + state.events.length + ' built=' + lines.length + ' rows written=' + cells.length + ' (terminal ' + rows + ')')
trimmed.forEach((row, index) => console.log(String(index + 1).padStart(2) + '|' + row.slice(0, 100)))

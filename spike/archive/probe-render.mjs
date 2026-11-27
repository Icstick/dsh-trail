// Render probe: follow a live Session and report whether its transcript would
// actually paint anything — built lines, how many of them carry visible text,
// and how many body rows Screen.draw would fill at a given terminal size.
// Read-only: it follows the stream and never writes to the Host.
import { createSessionState } from '../src/session/store.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { buildLines } from '../src/ui/view.mjs'
import { wrap, visibleWidth } from '../src/ui/width.mjs'

const BASE = process.env.TRAIL_BASE ?? 'http://127.0.0.1:13975'
const id = process.argv[2]
const rows = Number(process.argv[3] ?? 62)
const columns = Number(process.argv[4] ?? 156)
const budgetMs = Number(process.env.PROBE_MS ?? 2500)
if (!id) { console.error('usage: node spike/probe-render.mjs <sessionId> [rows] [columns]'); process.exit(1) }

const cookie = signCookie(new URL(BASE).host)
const state = createSessionState()
const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), budgetMs)
try {
  for await (const frame of followSession({ base: BASE, cookie, sessionId: id, maxMessages: 60, signal: controller.signal })) {
    const outcome = state.ingest(frame)
    if (outcome.kind === 'snapshot' && !outcome.added) break
  }
} catch (error) { if (error?.name !== 'AbortError') throw error }
finally { clearTimeout(timer) }

const strip = text => String(text).replace(/\x1b\[[0-9;]*m/g, '')
const lines = buildLines(state, { width: columns })
const visible = lines.filter(line => strip(line).trim().length > 0)
const screenLines = []
for (const line of lines) for (const piece of wrap(line, columns)) screenLines.push(piece)
const bodyRows = Math.max(1, rows - 2)
const filled = screenLines.slice(0, bodyRows).filter(piece => strip(piece).trim().length > 0)

const types = new Map()
for (const event of state.events) types.set(event.type, (types.get(event.type) ?? 0) + 1)

console.log(JSON.stringify({
  session: id,
  terminal: columns + 'x' + rows,
  events: state.events.length,
  built: lines.length,
  builtVisible: visible.length,
  builtBlank: lines.length - visible.length,
  wrappedRows: screenLines.length,
  bodyRows,
  paintedRows: filled.length,
  streaming: [...state.streaming.values()].filter(entry => !entry.done).length,
  types: Object.fromEntries([...types].sort((a, b) => b[1] - a[1]).slice(0, 8)),
}, null, 1))

for (const line of lines.slice(0, 12)) {
  const shown = strip(line).replace(/	/g, ' ')
  console.log('  [' + String(visibleWidth(shown)).padStart(3) + '] ' + shown.slice(0, 100))
}
if (lines.length > 12) console.log('  … ' + (lines.length - 12) + ' more lines')

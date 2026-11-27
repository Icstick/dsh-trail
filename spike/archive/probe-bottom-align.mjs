// Bottom-align probe: does a short transcript sit against the composer, the way
// a terminal does? Each render path is driven through a fake TTY, the emitted
// bytes are turned back into a screen grid, and the gaps are measured.
// Read-only: no Host, no writes outside stdout.
import { execSync } from 'node:child_process'
import { Screen } from '../src/ui/screen.mjs'

const ROWS = Number(process.env.PROBE_ROWS ?? 20)
const COLS = Number(process.env.PROBE_COLS ?? 60)
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const strip = text => String(text).replace(ANSI, '')
const isRule = row => /^[\s\u2500]+$/.test(row) && row.includes('\u2500')
const hasInk = row => /[^\s\u2500\u2502>\u276f\u21e2]/.test(row)

/** Drive one draw call through a fake TTY and hand back the emitted screen. */
function paint(draw) {
  const chunks = []
  const stream = { columns: COLS, rows: ROWS, on() {}, off() {}, write(chunk) { chunks.push(String(chunk)) } }
  draw(new Screen(stream))
  return chunks.join('').split('\r\n').map(strip)
}

const short = ['first line', 'second line']
const long = Array.from({ length: 40 }, (_, i) => 'line ' + (i + 1))
const colored = lines => lines.map(line => '\x1b[36m' + line + '\x1b[0m')

/** Single transcript: text must end flush against the composer rule. */
function analyzeBody(rows) {
  let rule = -1
  for (let i = rows.length - 3; i >= 0; i -= 1) if (isRule(rows[i])) { rule = i; break }
  const zoneEnd = rule >= 0 ? rule : rows.length - 2
  let first = -1
  let last = -1
  for (let i = 0; i < zoneEnd; i += 1) if (hasInk(rows[i])) { if (first < 0) first = i; last = i }
  return {
    zone: zoneEnd,
    ink: first < 0 ? 0 : last - first + 1,
    lead: first < 0 ? null : first,
    gap: last < 0 ? null : zoneEnd - 1 - last,
    rule,
  }
}

/** Split panes: same question, asked per column. */
function analyzeColumns(rows) {
  let body = rows.slice(0, rows.length - 2)
  // A single pane routes through draw(), which puts a rule above the composer.
  while (body.length > 0 && isRule(body[body.length - 1])) body = body.slice(0, -1)
  const width = body[0].split('\u2502').length
  return Array.from({ length: width }, (_, col) => {
    const column = body.map(row => row.split('\u2502')[col] ?? '')
    let last = -1
    let first = -1
    column.forEach((cell, i) => { if (hasInk(cell)) { if (first < 0) first = i; last = i } })
    return { ink: last < 0 ? 0 : last - first + 1, lead: first < 0 ? null : first, gap: last < 0 ? null : column.length - 1 - last }
  })
}

/** Stacked panes: each segment between two rules is one pane. */
function analyzeSegments(rows) {
  const segments = []
  let current = []
  for (const row of rows.slice(0, rows.length - 2)) {
    if (isRule(row)) { segments.push(current); current = [] } else current.push(row)
  }
  segments.push(current)
  return segments.map(segment => {
    let last = -1
    let first = -1
    segment.forEach((row, i) => { if (hasInk(row)) { if (first < 0) first = i; last = i } })
    return { ink: last < 0 ? 0 : last - first + 1, lead: first < 0 ? null : first, gap: last < 0 ? null : segment.length - 1 - last, height: segment.length }
  })
}

/** One glance at where the paint landed: · blank, T text, ─ rule, > prompt, S status. */
function mapRows(rows) {
  return rows.map((row, i) => {
    const mark = i === rows.length - 1 ? 'S' : i === rows.length - 2 ? '>' : isRule(row) ? '\u2500' : hasInk(row) ? 'T' : '\u00b7'
    return mark
  }).join('')
}

const cases = []
const record = (name, rows) => cases.push({ name, rows })

record('draw/short', paint(screen => screen.draw(colored(short), { input: '', prompt: '\u276f ', status: 'status' })))
record('draw/long', paint(screen => screen.draw(colored(long), { input: '', prompt: '\u276f ', status: 'status' })))
record('draw/scrolled', paint(screen => { screen.scrollFromBottom = 5; screen.draw(colored(long), { input: '', prompt: '\u276f ', status: 'status' }) }))
record('draw/layers', paint(screen => screen.draw(colored(short), { input: '', prompt: '\u276f ', status: 'status', layerLines: ['a layer line', 'another one'] })))
record('panes/1', paint(screen => screen.drawPanes({ panes: [{ lines: colored(short), status: 'status' }], input: '', prompt: '\u276f ' })))
record('panes/2', paint(screen => screen.drawPanes({ panes: [
  { lines: colored(short), status: 'left' },
  { lines: colored(['only one']), status: 'right' },
], input: '', prompt: '\u276f ', status: 'status' })))
record('stacked/2', paint(screen => screen.drawPanes({ orientation: 'horizontal', panes: [
  { lines: colored(short), status: 'top' },
  { lines: colored(['only one']), status: 'bottom' },
], input: '', prompt: '\u276f ', status: 'status' })))

record('panes/3', paint(screen => screen.drawPanes({ panes: [
  { lines: colored(short), status: 'a' },
  { lines: colored(['only one']), status: 'b' },
  { lines: colored(['one', 'two', 'three']), status: 'c' },
], input: '', prompt: '\u276f ', status: 'status' })))

record('stacked/3', paint(screen => screen.drawPanes({ orientation: 'horizontal', panes: [
  { lines: colored(short), status: 'a' },
  { lines: colored(['only one']), status: 'b' },
  { lines: colored(['one', 'two', 'three']), status: 'c' },
], input: '', prompt: '\u276f ', status: 'status' })))

record('stacked/long', paint(screen => screen.drawPanes({ orientation: 'horizontal', panes: [
  { lines: colored(long), status: 'a' },
  { lines: colored(long), status: 'b' },
], input: '', prompt: '\u276f ', status: 'status' })))

record('draw/empty', paint(screen => screen.draw([], { input: '', prompt: '\u276f ', status: 'status' })))

let head = 'unknown'
try { head = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch {}
const dirty = (() => { try { return execSync('git status --porcelain src/ui/screen.mjs', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() !== '' } catch { return true } })()

console.log('probe: bottom align  ' + COLS + 'x' + ROWS + '  HEAD=' + head + (dirty ? ' (+dirty screen.mjs)' : ''))
console.log('')
for (const item of cases) {
  const analysis = item.name.startsWith('panes') ? analyzeColumns(item.rows)
    : item.name.startsWith('stacked') ? analyzeSegments(item.rows)
    : [analyzeBody(item.rows)]
  const verdicts = analysis.map(part => part.gap === 0 ? 'bottom' : part.gap === null ? 'empty' : 'top+' + part.gap)
  console.log(item.name.padEnd(15) + ' emit=' + String(item.rows.length).padStart(2)
    + ' ink=' + analysis.map(part => part.ink).join('/')
    + ' lead=' + analysis.map(part => part.lead ?? '-').join('/')
    + ' gap=' + analysis.map(part => part.gap ?? '-').join('/')
    + '  ' + verdicts.join(' '))
}
console.log('')
console.log('map (' + COLS + 'x' + ROWS + ', one char per row; \u00b7 blank \u2500 rule > prompt S status)')
for (const item of cases) {
  const line = item.name.startsWith('panes')
    ? item.rows.slice(0, -2).map(row => row.split('\u2502').map(cell => hasInk(cell) ? 'T' : '\u00b7').join('|')).join(' ')
    : mapRows(item.rows)
  console.log('  ' + item.name.padEnd(15) + line)
}

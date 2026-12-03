// Boundary conditions: nothing here should throw, hang, or produce undefined.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLines } from '../src/ui/view.mjs'
import { renderTopStatusBar, renderBottomDivider, resolveGitBranch, countActiveBackground } from '../src/ui/status-bar.mjs'
import { wrap, clipTo, visibleWidth } from '../src/ui/width.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { pendingLines, createPending } from '../src/session/pending.mjs'
import { markdownLines } from '../src/ui/markdown.mjs'

const render = (events, width = 80) =>
  buildLines({ events, header: null, projections: {}, hasMore: false },
    { width, details: createDetails({}).values, theme: null })

test('an empty session renders an empty line list', () => {
  assert.deepEqual(render([]), [])
})

test('an event with no data does not throw', () => {
  assert.doesNotThrow(() => render([{ type: 'tool/call', seq: 1 }]))
  assert.doesNotThrow(() => render([{ type: 'tool/result', seq: 2, data: {} }]))
  assert.doesNotThrow(() => render([{ type: 'assistant/message', seq: 3, data: {} }]))
  assert.doesNotThrow(() => render([{ type: 'approval/asked', seq: 4, data: {} }]))
})

test('an unknown event type is ignored silently', () => {
  const lines = render([{ type: 'never/heard/of/it', seq: 1, data: { anything: true } }])
  assert.ok(Array.isArray(lines))
})

test('a very long single line wraps instead of being dropped', () => {
  const long = 'x'.repeat(5000)
  const pieces = wrap(long, 80)
  assert.ok(pieces.length >= 62, 'expected at least 62 pieces, got ' + pieces.length)
  assert.equal(pieces.join(''), long)
})

test('a very long CJK line wraps on cell boundaries', () => {
  const long = '你'.repeat(1000)
  const pieces = wrap(long, 80)
  for (const piece of pieces) assert.ok(visibleWidth(piece) <= 80)
  assert.equal(pieces.join(''), long)
})

test('a narrow terminal still produces the message', () => {
  const lines = render([{ type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'hello world' }] } }], 20)
  assert.equal(lines.length, 3, 'blank line, the message, blank line')
  assert.ok(lines[1].includes('hello world'), 'wrapping is the screen\'s job, not the renderer\'s')
})

test('a wide glyph in a one-column terminal does not loop forever', () => {
  const pieces = wrap('你好', 1)
  assert.ok(pieces.length >= 1)
  assert.equal(pieces.join(''), '你好')
})

test('clipTo with a zero or negative width returns empty', () => {
  assert.equal(clipTo('anything', 0), '')
  assert.equal(clipTo('anything', -5), '')
})

test('renderTopStatusBar handles missing projections and absurdly narrow width', () => {
  const [text] = renderTopStatusBar({ events: [], header: null, projections: null, hasMore: false }, { connected: false })
  assert.equal(typeof text, 'string')
  assert.ok(text.length > 0)

  const [narrowText] = renderTopStatusBar({ events: [], header: null, projections: {}, hasMore: false }, {}, 5)
  assert.equal(typeof narrowText, 'string')
  assert.ok(visibleWidth(narrowText) <= 5)
})

test('new status-bar helpers handle null state, absurdly narrow width, missing cwd, and remote host safely', () => {
  for (const layout of ['B', 'C']) {
    const emptyRows = renderTopStatusBar(null, {}, 0, { layout })
    assert.ok(Array.isArray(emptyRows) && emptyRows.length === (layout === 'B' ? 2 : 1))
    const tinyRows = renderTopStatusBar({ events: [], header: null, projections: null }, {}, 5, { layout })
    for (const r of tinyRows) assert.ok(visibleWidth(r) <= 5)
    assert.doesNotThrow(() => renderBottomDivider(null, {}, 5, { layout }))
  }
  assert.equal(resolveGitBranch('/definitely/missing/path/xyz', { isLocal: true }), null)
  assert.equal(resolveGitBranch(process.cwd(), { isLocal: false }), null)
  assert.deepEqual(countActiveBackground(null), { jobs: 0, agents: 0 })
})

test('markdownLines handles empty and whitespace-only input', () => {
  assert.doesNotThrow(() => markdownLines(''))
  assert.doesNotThrow(() => markdownLines('   '))
  assert.doesNotThrow(() => markdownLines('\n\n\n'))
})

test('markdown with an unclosed fence still renders every line', () => {
  const out = markdownLines('\u0060\u0060\u0060js\nline one\nline two')
  assert.ok(out.length >= 3)
  assert.ok(out.every(entry => typeof entry.line === 'string'))
})

test('ingesting malformed frames does not throw', () => {
  const state = createSessionState()
  assert.doesNotThrow(() => state.ingest({}))
  assert.doesNotThrow(() => state.ingest({ type: 'snapshot' }))
  assert.doesNotThrow(() => state.ingest({ type: 'event' }))
  assert.doesNotThrow(() => state.ingest({ type: 'assistant-stream' }))
  assert.doesNotThrow(() => state.ingest({ type: 'assistant-stream', frame: { type: 'chunk' } }))
})

test('a pending entry with no questions renders without throwing', () => {
  const pending = createPending()
  pending.add({ type: 'waterfall', eventId: 'e1', event: 'user-questions/request', request: {} })
  assert.doesNotThrow(() => pendingLines(pending))
  const lines = pendingLines(pending)
  assert.ok(Array.isArray(lines))
})

test('render is stable when called twice on the same state', () => {
  const events = [
    { type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } },
    { type: 'approval/asked', seq: 2, data: { id: 'a', toolName: 't', reason: 'r' } },
    { type: 'approval/decided', seq: 3, data: { id: 'a', outcome: 'rejected' } },
  ]
  const first = render(events)
  const second = render(events)
  assert.deepEqual(first, second)
})

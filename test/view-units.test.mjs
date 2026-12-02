// The transcript is built twice: once as units (one per event) and once as the
// flat lines the screen eats. This file pins the two together: the flat output
// must not change when the unit layer is introduced, and every unit must be
// addressable by an id.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLines, buildUnits } from '../src/ui/view.mjs'
import { S } from '../src/render/symbols.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'

const fixture = () => ({
  events: [
    { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '先看下 src/main.mjs' }] } },
    { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [
      { type: 'reasoning', text: '先确认 import' },
      { type: 'text', text: '# 结论\n跑得通' },
      { type: 'tool-call', name: 'read' },
    ] } } },
    { seq: 3, type: 'tool/call', time: 1000, data: { name: 'read', arguments: '{"path":"src/main.mjs"}', callId: 'c1' } },
    { seq: 4, type: 'tool/result', time: 1500, data: { message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'line one\nline two' }] } } },
    { seq: 5, type: 'tool/result', time: 1600, data: { message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'more' }] } } },
    { seq: 6, type: 'job/registered', data: { kind: 'pwsh', label: 'npm test' } },
    { seq: 7, type: 'job/settled', data: { kind: 'pwsh', label: 'npm test' } },
    { seq: 8, type: 'approval/asked', data: { id: 'a1', toolName: 'run_code', reason: 'needs danger-full-access\nevidence: ev_1' } },
    { seq: 9, type: 'approval/decided', data: { id: 'a1', outcome: 'rejected' } },
    { seq: 10, type: 'turn/error', data: { message: 'boom' } },
    { seq: 11, type: 'subagent/start', data: { name: 'checker' } },
  ],
  header: { id: 'session-x' }, projections: {}, hasMore: false, streaming: new Map(),
})

const options = {
  width: 60,
  details: { reasoning: 'summary', toolCall: 'line', toolResult: 'collapsed', error: 'line', attachment: 'line', subagent: 'inline' },
  theme: {},
}

const stripAnsi = text => String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

// Unlike neighbours keep a blank line between them: a tool call no longer runs
// straight into the prose above it, and a result stays glued to its own call.
const GOLDEN = [
  '',
  '\u001b[36m▎ 先看下 src/main.mjs\u001b[0m',
  '',
  '\u001b[90m  ' + S.reasoning + ' 先确认 import\u001b[0m',
  // Thinking and the answer arrive in the same assistant message; the seam is
  // drawn here so the answer does not read as more thinking.
  '',
  '\u001b[1;37m  结论\u001b[0m',
  '\u001b[37m  跑得通\u001b[0m',
  '',
  '\u001b[33m  ' + S.tool + '  read · src/main.mjs\u001b[0m',
  '\u001b[2m  ↳ 2 行结果已折叠（/details toolResult summary 展开）  500ms\u001b[0m',
  '',
  '\u001b[35m  ⧗ pwsh · npm test\u001b[0m',
  '\u001b[35m  ⧗ pwsh 完成 · npm test\u001b[0m',
  '',
  '\u001b[2m  ' + S.approval + ' run_code 请求授权\u001b[0m',
  '\u001b[2m    needs danger-full-access\u001b[0m',
  '\u001b[2m    evidence: ev_1\u001b[0m',
  '\u001b[2m  ' + S.approval + ' run_code 已拒绝\u001b[0m',
  '',
  '\u001b[31m  ' + S.error + ' boom\u001b[0m',
  '',
  '\u001b[2m  ⤷ 子代理 checker\u001b[0m',
]

test('the flat transcript still renders exactly what it did before units existed', () => {
  assert.deepEqual(buildLines(fixture(), options), GOLDEN)
})

test('units flatten back into the same lines', () => {
  const units = buildUnits(fixture(), options)
  assert.deepEqual(units.flatMap(unit => unit.lines), GOLDEN)
})

test('every unit has an id and a kind that says where it came from', () => {
  const units = buildUnits(fixture(), options)
  assert.equal(units.length, 11, 'one unit per event')
  for (const unit of units) {
    assert.equal(typeof unit.id, 'string')
    assert.ok(unit.id.length > 0)
    assert.equal(typeof unit.kind, 'string')
  }
  const kinds = units.map(unit => unit.kind)
  assert.deepEqual(kinds.slice(0, 4), ['user', 'assistant', 'tool', 'result'])
  assert.ok(kinds.includes('job') && kinds.includes('approval') && kinds.includes('error') && kinds.includes('subagent'))
})

test('an event that renders nothing still leaves a unit of its own', () => {
  const state = { events: [{ seq: 1, type: 'session-log-deepseek/x', data: {} }, { seq: 2, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }], header: null, projections: {}, hasMore: false, streaming: new Map() }
  const units = buildUnits(state, options)
  assert.equal(units.length, 2)
  assert.deepEqual(units[0].lines, [])
  assert.ok(units[1].lines.some(line => line.includes('hi')))
})

test('folding one unit replaces its lines with a single hint', () => {
  const before = buildUnits(fixture(), options).find(unit => unit.id === 'e2').lines.length
  assert.ok(before > 1, 'the unit has something to fold')
  const units = buildUnits(fixture(), { ...options, folded: new Set(['e2']) })
  const folded = units.find(unit => unit.id === 'e2')
  assert.equal(folded.folded, true)
  assert.equal(folded.lines.length, 1)
  assert.match(stripAnsi(folded.lines[0]), new RegExp('已折叠 ' + before + ' 行'))
  const flat = buildLines(fixture(), { ...options, folded: new Set(['e2']) })
  assert.equal(flat.length, GOLDEN.length - before + 1)
})

test('folding an empty unit or an unknown id changes nothing', () => {
  assert.deepEqual(buildLines(fixture(), { ...options, folded: new Set(['nope']) }), GOLDEN)
  const state = { events: [{ seq: 1, type: 'session-log-deepseek/x', data: {} }], header: null, projections: {}, hasMore: false, streaming: new Map() }
  assert.deepEqual(buildUnits(state, { ...options, folded: new Set(['e1']) })[0].lines, [])
})

test('the anchored unit is marked on its first line only', () => {
  const units = buildUnits(fixture(), { ...options, anchor: 'e2' })
  const anchored = units.find(unit => unit.id === 'e2')
  assert.equal(anchored.anchored, true)
  assert.match(stripAnsi(anchored.lines[0]), /^▸ /)
  assert.equal(anchored.lines.length, buildUnits(fixture(), options).find(unit => unit.id === 'e2').lines.length)
  assert.equal(units.filter(unit => unit.anchored).length, 1)
})

test('an anchor that does not exist leaves the transcript alone', () => {
  assert.deepEqual(buildLines(fixture(), { ...options, anchor: 'nope' }), GOLDEN)
})

test('6-key details object falls back cleanly to system/job/approval defaults', () => {
  const state = {
    events: [{
      seq: 1,
      type: 'agent/inbox/spliced',
      data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: ship it' }] }] },
    }],
    header: null,
    projections: {},
    hasMore: false,
    streaming: new Map(),
  }
  const units = buildUnits(state, options)
  assert.equal(units[0].kind, 'system')
  assert.equal(units[0].lines.length, 1)
  assert.ok(stripAnsi(units[0].lines[0]).includes('状态快照'))
})

const plainState = events => ({
  events,
  header: { id: 'session-dup' },
  projections: {},
  hasMore: false,
  streaming: new Map(),
})

test('a user message echoed into the inbox renders once, not twice', () => {
  const body = '建新branch一点一点做吧，定个goal'
  const units = buildUnits(plainState([
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: body }], role: 'user' } },
    { seq: 2, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: body }] }] } },
  ]), { width: 60, details: createDetails({}).values, theme: null })
  const plain = units.map(u => stripAnsi(u.lines.join('\n'))).join('\n')
  assert.equal(plain.split(body).length - 1, 1, 'the echoed turn is dropped: ' + JSON.stringify(plain.slice(0, 240)))
})

test('an inbox echo that arrives before its user message is still dropped', () => {
  // The host does not guarantee which copy lands first; matching on arrival order
  // is what let the same turn show up twice.
  const body = '我发送的内容还是会显示两遍'
  const units = buildUnits(plainState([
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: body }], source: { kind: 'user', rpcId: 'r-1' } }] } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'user', rpcId: 'r-1' }, content: [{ type: 'text', text: body }], role: 'user' } },
  ]), { width: 60, details: createDetails({}).values, theme: null })
  const plain = units.map(u => stripAnsi(u.lines.join('\n'))).join('\n')
  assert.equal(plain.split(body).length - 1, 1, 'the echo is dropped whichever order it lands in: ' + JSON.stringify(plain.slice(0, 240)))
})

test('a plugin injection recorded twice is drawn once', () => {
  // An attached image arrives as a 系统注入 splice and again as a ptc-mode
  // user/message; both describe the same payload, so only one is drawn. (Ambient
  // sources such as plugin:deja are hidden by default, hence ptc-mode here.)
  const body = '同一段文字'
  const units = buildUnits(plainState([
    { seq: 1, type: 'user/message', data: { source: { kind: 'ptc-mode' }, content: [{ type: 'text', text: body }], role: 'user' } },
    { seq: 2, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: body }], source: { kind: 'ptc-mode' } }] } },
  ]), { width: 60, details: createDetails({}).values, theme: null })
  const plain = units.map(u => stripAnsi(u.lines.join('\n'))).join('\n')
  assert.equal(plain.split(body).length - 1, 1, 'the splice yields to the message: ' + JSON.stringify(plain.slice(0, 240)))
})

test('a different inbox splice is still rendered', () => {
  const units = buildUnits(plainState([
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '真正的消息' }], role: 'user' } },
    { seq: 2, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '[acp:observation | id=obs_1] 后台扫描完成' }] }] } },
  ]), { width: 60, details: createDetails({}).values, theme: null })
  const plain = units.map(u => stripAnsi(u.lines.join('\n'))).join('\n')
  assert.ok(plain.includes('真正的消息'))
  assert.ok(plain.includes('后台扫描完成'), 'other splices survive: ' + plain.slice(0, 300))
})

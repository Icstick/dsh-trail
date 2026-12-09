// The transcript is built twice: once as units (with Style 2 process grouping)
// and once as flat lines. This file pins both together and verifies unit addressing,
// folding, anchoring, and Styles 1/2/3 across the fixture.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLines, buildUnits, createUnitCache, createFoldState } from '../src/ui/view.mjs'
import { S, CHECK, CARET_CLOSED, CARET_OPEN, TREE_LAST, RAIL } from '../src/render/symbols.mjs'
import { SPIN_FRAMES, BREATH_GLYPH } from '../src/ui/spin.mjs'
import { visibleWidth } from '../src/ui/width.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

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

test('units flatten back into buildLines identically across Style 1, Style 2 (default), and Style 3', () => {
  for (const processStyle of [undefined, 1, 2, 3]) {
    const opts = processStyle === undefined ? options : { ...options, processStyle }
    const units = buildUnits(fixture(), opts)
    const lines = buildLines(fixture(), opts)
    assert.deepEqual(units.flatMap(unit => unit.lines), lines, `style=${processStyle}`)
    const joined = lines.map(stripAnsi).join('\n')
    assert.equal(joined.includes('/details toolResult summary'), false)
    assert.equal(joined.includes('行结果已折叠'), false)
  }
})

test('default Style 2 groups adjacent process events and exposes memberIds, seqs, and auto-collapse', () => {
  const units = buildUnits(fixture(), options)
  // user(e1), assistant(e2), process(e3..e9), error(e10), process(e11)
  assert.equal(units.length, 5)
  assert.deepEqual(units.map(u => u.id), ['e1', 'e2', 'e3', 'e10', 'e11'])
  assert.deepEqual(units.map(u => u.kind), ['user', 'assistant', 'process', 'error', 'process'])

  const settledGroup = units[2]
  assert.deepEqual(settledGroup.memberIds, ['e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9'])
  assert.equal(settledGroup.event.seq, 9)
  assert.equal(settledGroup.hasPending, false)
  assert.equal(settledGroup.collapsed, true)
  assert.equal(settledGroup.autoCollapsed, true)
  const gPlain = settledGroup.lines.map(stripAnsi).filter(Boolean)
  assert.equal(gPlain.length, 1)
  assert.ok(gPlain[0].includes(CARET_CLOSED + ' ' + S.error + ' 工具链执行异常 (3 步 \u00b7 1 失败)'), gPlain[0])

  const activeGroup = units[4]
  assert.equal(activeGroup.hasPending, true)
  assert.equal(activeGroup.collapsed, false)
  const aPlain = activeGroup.lines.map(stripAnsi).filter(Boolean)
  assert.ok(aPlain[0].includes(CARET_OPEN + ' ' + SPIN_FRAMES[0] + ' 正在执行工具链'), aPlain[0])
  assert.ok(aPlain[1].includes(TREE_LAST + ' ' + SPIN_FRAMES[0] + ' subagent checker'), aPlain[1])
})

test('explicit Style 1 (rail) and Style 3 (pill) correlate pairs cleanly without boilerplate', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const s1 = buildUnits(fixture(), { ...options, width: 80, palette: pal, processStyle: 1 })
  const s1Plain = s1.flatMap(u => u.lines).map(stripAnsi)
  assert.ok(s1Plain.some(l => l.startsWith('  ' + RAIL + ' ' + CHECK + ' read') && l.includes('600ms')))
  assert.ok(s1Plain.some(l => l.startsWith('  ' + RAIL + ' ' + CHECK + ' job pwsh')))
  assert.ok(s1Plain.some(l => l.startsWith('  ' + RAIL + ' ' + S.error + ' run_code 已拒绝')))

  const s3 = buildUnits(fixture(), { ...options, width: 80, palette: pal, processStyle: 3, capability: 'truecolor' })
  const s3Plain = s3.flatMap(u => u.lines).map(stripAnsi)
  assert.ok(s3Plain.some(l => l.includes('THINK') && l.includes('先确认 import')))
  assert.ok(s3Plain.some(l => l.includes('READ ' + CHECK) && l.includes('src/main.mjs')))
  assert.ok(s3Plain.some(l => l.includes('JOB ' + CHECK)))
  assert.ok(s3Plain.some(l => l.includes('ERR ' + S.error) && l.includes('boom')))
})

test('an event that renders nothing still leaves a unit of its own', () => {
  const state = { events: [{ seq: 1, type: 'session-log-deepseek/x', data: {} }, { seq: 2, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }], header: null, projections: {}, hasMore: false, streaming: new Map() }
  const units = buildUnits(state, options)
  assert.equal(units.length, 2)
  assert.deepEqual(units[0].lines, [])
  assert.ok(units[1].lines.some(line => line.includes('hi')))
})

test('folding one prose unit replaces its lines with a single hint', () => {
  const baseline = buildLines(fixture(), options)
  const before = buildUnits(fixture(), options).find(unit => unit.id === 'e2').lines.length
  assert.ok(before > 1, 'the unit has something to fold')
  const units = buildUnits(fixture(), { ...options, folded: createFoldState({ e2: 'collapse' }) })
  const folded = units.find(unit => unit.id === 'e2')
  assert.equal(folded.folded, true)
  assert.equal(folded.lines.length, 1)
  assert.match(stripAnsi(folded.lines[0]), new RegExp('已折叠 ' + before + ' 行'))
  const flat = buildLines(fixture(), { ...options, folded: createFoldState({ e2: 'collapse' }) })
  assert.equal(flat.length, baseline.length - before + 1)
})

test('folding an empty unit or an unknown id changes nothing', () => {
  const baseline = buildLines(fixture(), options)
  assert.deepEqual(buildLines(fixture(), { ...options, folded: createFoldState({ nope: 'collapse' }) }), baseline)
  const state = { events: [{ seq: 1, type: 'session-log-deepseek/x', data: {} }], header: null, projections: {}, hasMore: false, streaming: new Map() }
  assert.deepEqual(buildUnits(state, { ...options, folded: createFoldState({ e1: 'collapse' }) })[0].lines, [])
})

test('the anchored unit is marked on its first line only (including memberId inside a process group)', () => {
  const units = buildUnits(fixture(), { ...options, anchor: 'e2' })
  const anchored = units.find(unit => unit.id === 'e2')
  assert.equal(anchored.anchored, true)
  assert.match(stripAnsi(anchored.lines[0]), /^▸ /)
  assert.equal(anchored.lines.length, buildUnits(fixture(), options).find(unit => unit.id === 'e2').lines.length)
  assert.equal(units.filter(unit => unit.anchored).length, 1)

  const memberAnchored = buildUnits(fixture(), { ...options, anchor: 'e4' })
  assert.equal(memberAnchored.find(u => u.id === 'e3').anchored, true)
})

test('an anchor that does not exist leaves the transcript alone', () => {
  const baseline = buildLines(fixture(), options)
  assert.deepEqual(buildLines(fixture(), { ...options, anchor: 'nope' }), baseline)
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
  const body = '我发送的内容还是会显示两遍'
  const units = buildUnits(plainState([
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: body }], source: { kind: 'user', rpcId: 'r-1' } }] } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'user', rpcId: 'r-1' }, content: [{ type: 'text', text: body }], role: 'user' } },
  ]), { width: 60, details: createDetails({}).values, theme: null })
  const plain = units.map(u => stripAnsi(u.lines.join('\n'))).join('\n')
  assert.equal(plain.split(body).length - 1, 1, 'the echo is dropped whichever order it lands in: ' + JSON.stringify(plain.slice(0, 240)))
})

test('a plugin injection recorded twice is drawn once', () => {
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

test('buildUnits cache invalidates leading separator spacing when events are prepended', () => {
  const theme = createTheme('midnight', { capability: 'none' })
  const cache = createUnitCache()
  const e10 = { seq: 10, type: 'assistant/message', time: 5000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Second part' }] } } }

  const before = buildUnits({ events: [e10], streaming: new Map() }, { width: 80, theme, processStyle: 2, cache })
  assert.equal(stripAnsi(before[0].lines[0]), '  Second part')

  const prepended = [
    { seq: 8, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'Read', arguments: '{"path":"x"}' } },
    { seq: 9, type: 'tool/result', time: 2000, data: { message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } } },
    e10,
  ]
  const after = buildUnits({ events: prepended, streaming: new Map() }, { width: 80, theme, processStyle: 2, cache })
  const fresh = buildUnits({ events: prepended, streaming: new Map() }, { width: 80, theme, processStyle: 2 })
  const cachedLast = after.find(u => u.id === before[0].id)
  const freshLast = fresh.find(u => u.id === before[0].id)
  assert.deepEqual(cachedLast.lines, freshLast.lines)
  assert.equal(cachedLast.lines[0], '')
})

test('streaming breathing cursor renders only when spin is finite and text is non-empty, and obeys width budget', () => {
  const details = createDetails({}).values
  const theme = createTheme('midnight', { capability: 'truecolor' })
  const makeState = (text, reasoning = '') => ({
    events: [],
    header: { id: 'session-stream' },
    projections: {},
    hasMore: false,
    streaming: new Map([['a1', { done: false, text, reasoning }]]),
  })

  // Omitted / null / non-finite spin never emits the breathing cursor
  for (const spin of [undefined, null, Number.NaN]) {
    const units = buildUnits(makeState('hello'), { width: 40, details, theme, spin })
    const streamUnit = units.find(u => u.id === 'stream')
    assert.equal(stripAnsi(streamUnit.lines.join('\n')).includes(BREATH_GLYPH), false)
  }

  // Empty or whitespace-only text (even with active reasoning) does not emit breathing cursor
  for (const text of ['', '   \n  ']) {
    const units = buildUnits(makeState(text, 'thinking'), { width: 40, details, theme, spin: 0 })
    const streamUnit = units.find(u => u.id === 'stream')
    assert.equal(stripAnsi(streamUnit.lines.join('\n')).includes(BREATH_GLYPH), false)
  }

  // Active finite spin appends breathing cursor on last non-empty line and alternates phase styling
  const u0 = buildUnits(makeState('first line\nsecond line'), { width: 40, details, theme, spin: 0 }).find(u => u.id === 'stream')
  const u5 = buildUnits(makeState('first line\nsecond line'), { width: 40, details, theme, spin: 5 }).find(u => u.id === 'stream')
  assert.equal(u0.lines.length, 2)
  assert.equal(stripAnsi(u0.lines[0]), '  first line')
  assert.equal(stripAnsi(u0.lines[1]), '  second line' + BREATH_GLYPH)
  assert.equal(stripAnsi(u5.lines[1]), '  second line' + BREATH_GLYPH)
  assert.notEqual(u0.lines[1], u5.lines[1])

  // Exact width boundary: '  a' (3 cells) + 1 = 4 fits in width=4; '  ab' (4 cells) + 1 > 4 omits cursor
  const fits = buildUnits(makeState('a'), { width: 4, details, theme: null, spin: 0 }).find(u => u.id === 'stream')
  assert.equal(fits.lines.length, 1)
  assert.equal(stripAnsi(fits.lines[0]), '  a' + BREATH_GLYPH)
  assert.equal(visibleWidth(fits.lines[0]), 4)

  const tight = buildUnits(makeState('ab'), { width: 4, details, theme: null, spin: 0 }).find(u => u.id === 'stream')
  assert.equal(tight.lines.length, 1)
  assert.equal(stripAnsi(tight.lines[0]), '  ab')
  assert.equal(visibleWidth(tight.lines[0]), 4)
})

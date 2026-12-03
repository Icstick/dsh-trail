import test from 'node:test'
import assert from 'node:assert/strict'
import {
  renderEvent,
  renderThinkingBlock,
  renderProcessGroup,
  buildPill,
  extractToolResultText,
} from '../src/ui/render-events.mjs'
import { buildUnits } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { DEFAULTS as DETAIL_DEFAULTS } from '../src/ui/detail.mjs'
import { S, CHECK, RAIL, THIN_RAIL, CARET_OPEN, CARET_CLOSED, TREE_BRANCH, TREE_LAST } from '../src/render/symbols.mjs'

// A context whose colours are empty strings, so assertions compare plain text.
const makeCtx = (levels = {}, width = 80, extra = {}) => {
  const lines = []
  const C = { reset: '', dim: '', bold: '', user: '', assistant: '', tool: '', job: '', error: '', reasoning: '', status: '' }
  const ctx = {
    push: (text) => lines.push(text),
    C,
    level: category => levels[category] ?? DETAIL_DEFAULTS[category] ?? 'summary',
    width,
    state: { collapsedHintShown: false, toolStarted: new Map() },
    approvalTools: new Map(),
    ...extra,
  }
  return { ctx, lines }
}

const render = (event, levels = {}, width = 80, extra = {}) => {
  const { ctx, lines } = makeCtx(levels, width, extra)
  renderEvent(event, ctx)
  return { lines, ctx }
}

test('assistant text is indented and split into lines', () => {
  const { lines } = render({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'one\ntwo' }] } } })
  assert.deepEqual(lines, ['  one', '  two'])
})

test('reasoning and the answer in one message are separated by a blank line', () => {
  const { lines } = render({
    type: 'assistant/message',
    data: { message: { content: [{ type: 'reasoning', text: '先看看现场' }, { type: 'text', text: '答案是四十二' }] } },
  })
  const reasoningAt = lines.findIndex(line => line.includes('先看看现场'))
  const answerAt = lines.findIndex(line => line.includes('答案是四十二'))
  assert.ok(reasoningAt >= 0 && answerAt > reasoningAt, JSON.stringify(lines))
  assert.equal(lines[answerAt - 1], '', 'the working-out does not run straight into the answer')
})

test('reasoning at summary shows only the collapsed header, full shows header plus rail lines, hidden produces nothing', () => {
  const msg = { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'first\nsecond' }] } } }

  const summary = render(msg, { reasoning: 'summary' })
  assert.equal(summary.lines.length, 1)
  assert.ok(summary.lines[0].includes(CARET_CLOSED))
  assert.ok(summary.lines[0].includes('first'))
  assert.ok(!summary.lines[0].includes('second'))
  assert.ok(summary.lines[0].includes('2 行'))

  const full = render(msg, { reasoning: 'full' })
  assert.equal(full.lines.length, 3)
  assert.ok(full.lines[0].includes(CARET_OPEN))
  assert.ok(full.lines[1].includes(THIN_RAIL) && full.lines[1].includes('first'))
  assert.ok(full.lines[2].includes(THIN_RAIL) && full.lines[2].includes('second'))

  assert.deepEqual(render(msg, { reasoning: 'hidden' }).lines, [])
})

test('a non-text block is shown as an attachment type', () => {
  const { lines } = render({ type: 'assistant/message', data: { message: { content: [{ type: 'image' }] } } })
  assert.ok(lines[0].includes('image'), lines[0])
})

test('an approval request records the tool for its decision', () => {
  const { lines, ctx } = render({ type: 'approval/asked', data: { id: 'a1', toolName: 'acp.promotion', reason: 'r' } })
  assert.ok(lines[0].includes('acp.promotion'))
  assert.equal(ctx.approvalTools.get('a1'), 'acp.promotion')
})

test('an approval request shows up to four reason lines', () => {
  const reason = 'one\ntwo\nthree\nfour\nfive'
  const { lines } = render({ type: 'approval/asked', data: { id: 'a1', toolName: 't', reason } })
  // one header + four reason lines
  assert.equal(lines.length, 5)
  assert.ok(!lines.join(' ').includes('five'))
})

test('a decision without a matching request still renders', () => {
  const { lines } = render({ type: 'approval/decided', data: { id: 'unknown', outcome: 'rejected' } })
  assert.ok(lines[0].includes('已拒绝'))
})

test('every outcome has a label', () => {
  for (const [outcome, expected] of [['allowed-once', '已允许'], ['rejected', '已拒绝'], ['cancelled', '已cancelled']]) {
    const { lines } = render({ type: 'approval/decided', data: { id: 'x', outcome } })
    assert.ok(lines[0].includes(expected), outcome + ' -> ' + lines[0])
  }
})

test('policy ask and never each render a line', () => {
  assert.ok(render({ type: 'approval/policy', data: { policy: 'ask' } }).lines[0].includes('每次询问'))
  assert.ok(render({ type: 'approval/policy', data: { policy: 'never' } }).lines[0].includes('从不询问'))
})

test('an unknown policy renders nothing', () => {
  assert.deepEqual(render({ type: 'approval/policy', data: { policy: 'sometimes' } }).lines, [])
})

test('toolCall=line shows one line, toolCall=full adds the arguments, toolCall=hidden shows nothing', () => {
  const event = { type: 'tool/call', data: { name: 'run_code', arguments: JSON.stringify({ description: 'd', code: 'a\nb' }) } }
  assert.equal(render(event).lines.length, 1)
  const full = render(event, { toolCall: 'full' })
  assert.ok(full.lines.length > 1)
  assert.ok(full.lines.some(l => l.includes('ptc') || l.includes('run_code')))
  assert.deepEqual(render({ type: 'tool/call', data: { name: 'x', arguments: '{}' } }, { toolCall: 'hidden' }).lines, [])
})

test('legacy /details toolResult summary boilerplate is completely removed across all styles', () => {
  const call = { type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: '{"path":"a.js"}' } }
  const result = { type: 'tool/result', time: 1200, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'l1\nl2\nl3' }] } } }

  for (const processStyle of [1, 2, 3]) {
    const { ctx, lines } = makeCtx({ toolResult: 'collapsed' }, 80, { processStyle })
    renderEvent(call, { ...ctx, pairedResult: result })
    renderEvent(result, ctx)
    const joined = lines.join('\n')
    assert.equal(joined.includes('行结果已折叠'), false, `style ${processStyle} leaked collapsed hint`)
    assert.equal(joined.includes('/details toolResult summary'), false, `style ${processStyle} leaked /details hint`)
  }
})

test('an empty tool result renders nothing in any mode', () => {
  for (const mode of ['collapsed', 'summary', 'full']) {
    const { lines } = render({ type: 'tool/result', data: { message: { content: [] } } }, { toolResult: mode })
    assert.deepEqual(lines, [], mode)
  }
})

test('an error result renders across modes including collapsed', () => {
  const errEv = { type: 'tool/result', data: { message: { isError: true, content: [{ type: 'text', text: 'boom' }] } } }
  assert.ok(render(errEv, { toolResult: 'summary' }).lines[0].includes('boom'))
  assert.ok(render(errEv, { toolResult: 'collapsed' }).lines[0].includes('boom'))
})

test('the full result caps at 40 lines and counts the rest', () => {
  const text = Array.from({ length: 50 }, (_, i) => 'line' + i).join('\n')
  const { lines } = render({ type: 'tool/result', data: { message: { content: [{ type: 'text', text }] } } }, { toolResult: 'full' })
  assert.equal(lines.length, 41, 'forty lines plus the remainder notice')
  assert.ok(lines[40].includes('10'))
})

test('jobs render a registered line and a settled line', () => {
  assert.ok(render({ type: 'job/registered', data: { kind: 'pwsh', label: 'run tests' } }).lines[0].includes('run tests'))
  assert.ok(render({ type: 'job/settled', data: { kind: 'pwsh' } }).lines[0].includes('完成'))
})

test('errors render short by default and verbose at full', () => {
  const event = { type: 'turn/error', data: { message: 'something broke' } }
  const short = render(event)
  assert.equal(short.lines.length, 1)
  assert.ok(short.lines[0].includes('something broke'))
  const full = render(event, { error: 'full' })
  assert.ok(full.lines.length > 1)
})

test('subagents render compactly at collapsed (default), include task at inline, and hide at hidden', () => {
  const event = { type: 'subagent/start', data: { name: 'helper', task: 'audit files' } }
  for (const processStyle of [1, 2, 3]) {
    const collapsed = render(event, { subagent: 'collapsed' }, 80, { processStyle }).lines
    assert.equal(collapsed.length, 1, `style ${processStyle} collapsed subagent`)
    assert.ok(collapsed[0].includes('helper'))
    assert.equal(collapsed[0].includes('audit files'), false)

    const inline = render(event, { subagent: 'inline' }, 80, { processStyle }).lines
    assert.equal(inline.length, 1)
    assert.ok(inline[0].includes('helper'))
    assert.ok(inline[0].includes('audit files'))

    assert.deepEqual(render(event, { subagent: 'hidden' }, 80, { processStyle }).lines, [])
  }
})

test('a tool result reports the time since its call', () => {
  const { ctx, lines } = makeCtx({ toolResult: 'summary' })
  renderEvent({ type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'run_code', arguments: '{}' } }, ctx)
  renderEvent({ type: 'tool/result', time: 2500, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'done' }] } } }, ctx)
  const result = lines.find(line => line.includes('done'))
  assert.match(result, /1\.5s/, result)
})

test('a result with no matching call shows no duration', () => {
  const { lines } = render({ type: 'tool/result', time: 2000, data: { message: { toolCallId: 'orphan', content: [{ type: 'text', text: 'x' }] } } }, { toolResult: 'summary' })
  assert.equal(/\d+ms|\d+\.\ds/.test(lines[0]), false, lines[0])
})

test('an unknown event type is a no-op', () => {
  assert.deepEqual(render({ type: 'not/real', data: {} }).lines, [])
})

test('a tool-call block does not print an attachment line of its own', () => {
  const { lines } = render({ type: 'assistant/message', data: { message: { content: [
    { type: 'text', text: 'checking' },
    { type: 'tool-call', name: 'read' },
  ] } } })
  assert.deepEqual(lines, ['  checking'], 'the tool call is drawn by its own event, once')
})

test('a ptc dispatch names the inner call and reads hint from arguments', () => {
  const read = render({
    type: 'tool/ptc-dispatch',
    data: { name: 'read', arguments: { file_path: 'src/main.mjs' }, content: [{ type: 'text', text: '1: hello' }] },
  })
  assert.equal(read.lines.length, 1)
  assert.ok(read.lines[0].includes('read'))
  assert.ok(read.lines[0].includes('src/main.mjs'))

  const err = render({ type: 'tool/ptc-dispatch', data: { name: 'grep', isError: true, content: 'no such file' } })
  assert.ok(err.lines[0].includes('grep'))
  assert.ok(err.lines[0].includes('no such file'))

  assert.deepEqual(render({ type: 'tool/ptc-dispatch', data: { name: 'read', content: 'x' } }, { toolCall: 'hidden' }).lines, [])
})

test('a settled job names the job it finished', () => {
  const { lines } = render({ type: 'job/settled', data: { kind: 'pwsh', label: 'npm test' } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('npm test'), lines[0])
})

test('renderEvent sanitizes OSC/CSI/C0 terminal control sequences across all external fields and styles', () => {
  const events = [
    { type: 'approval/asked', data: { id: 'a1', toolName: 'run\x1b]2;title\x07_code', reason: 'bad\x1b[2J\rline' } },
    { type: 'approval/decided', data: { id: 'a1', outcome: 'rejected\x1b[31m' } },
    { type: 'tool/call', data: { name: 'bash\x07', arguments: '{"cmd":"echo\x1bP123\x1b\\\\"}' } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'out\x1b[31mred\x9b2J' }] } } },
    { type: 'job/registered', data: { kind: 'pwsh\x1b[1m', label: 'task\x1b]8;;bad\x07' } },
    { type: 'turn/error', data: { message: 'err\x08\x1b[K' } },
    { type: 'subagent/start', data: { name: 'sub\x1b[2J' } },
  ]
  for (const processStyle of [1, 2, 3]) {
    for (const ev of events) {
      const { lines } = render(ev, { toolCall: 'full', toolResult: 'full', subagent: 'inline' }, 60, { processStyle })
      for (const l of lines) {
        assert.equal(l.includes('\x1b'), false, `style ${processStyle} raw ESC leaked in ${ev.type}: ${JSON.stringify(l)}`)
        assert.equal(l.includes('\x9b'), false)
        assert.equal(l.includes('\x07'), false)
        assert.ok(visibleWidth(l) <= 60, `style ${processStyle} overflow width 60: ${visibleWidth(l)}`)
      }
    }
  }
})

test('renderEvent clips CJK fields by display width without breaking surrogate pairs', () => {
  const emojiText = '中文测试👨‍👩‍👧‍👦'.repeat(10)
  const { lines } = render({ type: 'tool/result', data: { message: { content: [{ type: 'text', text: emojiText }] } } }, { toolResult: 'full' }, 30)
  assert.ok(lines.length >= 1)
  for (const line of lines) {
    assert.equal(line.includes('\uFFFD'), false)
    assert.ok(visibleWidth(line) <= 30)
  }
})

test('F11 Style 1 (rail): continuous left rail, 2-col status slot, right-aligned metrics, pre-wrapped rail, and thinking toggle', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const pairedResult = {
    type: 'tool/result',
    time: 1118,
    data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: Array.from({ length: 42 }, (_, i) => 'row ' + i).join('\n') }] } },
  }
  const { ctx, lines } = makeCtx({ toolCall: 'line', toolResult: 'collapsed' }, 80, {
    C: pal,
    palette: pal,
    processStyle: 1,
    pairedResult,
  })
  renderEvent({
    type: 'tool/call',
    time: 1000,
    data: { callId: 'c1', name: 'edit_file', arguments: { path: 'src/ui/view.mjs', old_string: 'a', new_string: 'b\nc' } },
  }, ctx)

  assert.equal(lines.length, 1)
  const plain = stripAnsi(lines[0])
  assert.ok(plain.startsWith('  ' + RAIL + ' ' + CHECK + ' '), plain)
  assert.ok(plain.includes('edit_file'))
  assert.ok(plain.includes('+2 -1'))
  assert.ok(plain.endsWith('42 lines \u00b7 118ms'), plain)
  assert.equal(visibleWidth(lines[0]), 80)

  // Expanded thinking wraps long text while keeping continuous left rail
  const thinkLines = renderThinkingBlock({
    text: '第一行推理内容'.repeat(12) + '\n第二行',
    expanded: true,
    durationMs: 420,
    style: 1,
    width: 50,
    palette: pal,
  })
  assert.ok(thinkLines.length >= 3)
  assert.ok(stripAnsi(thinkLines[0]).includes(S.reasoning + ' 推理'))
  assert.ok(stripAnsi(thinkLines[0]).includes('(收起)'))
  assert.ok(stripAnsi(thinkLines[0]).endsWith('420ms'))
  for (const l of thinkLines) {
    assert.ok(stripAnsi(l).startsWith('  ' + RAIL + ' '), 'rail preserved on wrapped line: ' + stripAnsi(l))
    assert.ok(visibleWidth(l) <= 50)
  }
})

test('F12 & F13 Style 2 (tree): process group header, branch connectors, inline edit diff width gate, and collapsed summary', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const group = {
    steps: [
      {
        kind: 'tool',
        name: 'read_file',
        verb: 'read',
        target: 'src/ui/view.mjs',
        status: 'done',
        durationMs: 42,
        resultLines: 10,
      },
      {
        kind: 'tool',
        name: 'edit_file',
        verb: 'edit',
        target: 'src/ui/diff.mjs',
        status: 'done',
        durationMs: 118,
        diffSummary: { isEdit: true, added: 1, removed: 1, pairs: [{ oldLines: ['oldVal'], newLines: ['newVal'] }], delLine: 'oldVal', addLine: 'newVal' },
      },
      {
        kind: 'job',
        kindName: 'pwsh',
        label: 'npm test',
        status: 'running',
        startedAt: 1000,
      },
    ],
  }

  // Wide (> 80): shows inline red/green edit diff
  const wide = renderProcessGroup(group, { palette: pal, width: 110, spin: 0, now: 2500, collapsed: false })
  const widePlain = wide.map(stripAnsi)
  assert.ok(widePlain[0].startsWith('  ' + CARET_OPEN + ' '))
  assert.ok(widePlain[0].includes('正在执行工具链'))
  assert.ok(widePlain[0].includes('2 已完成 \u00b7 1 进行中'))
  assert.ok(widePlain.some(l => l.includes(TREE_BRANCH + ' ' + CHECK + ' read')))
  assert.ok(widePlain.some(l => l.includes(TREE_BRANCH + ' ' + CHECK + ' edit') && l.includes('+1 -1')))
  assert.ok(widePlain.some(l => l.includes('- oldVal') && l.includes('+ newVal')), 'inline diff shown on width > 80')
  assert.ok(widePlain.some(l => l.includes(TREE_LAST) && l.includes('job') && l.includes('1.5s')))
  for (const l of wide) assert.ok(visibleWidth(l) <= 110)

  // Narrow (<= 80): hides inline diff automatically
  const narrow = renderProcessGroup(group, { palette: pal, width: 80, spin: 0, now: 2500, collapsed: false })
  const narrowPlain = narrow.map(stripAnsi)
  assert.equal(narrowPlain.some(l => l.includes('- oldVal')), false, 'inline diff hidden at width <= 80')
  for (const l of narrow) assert.ok(visibleWidth(l) <= 80)

  // Collapsed summary (1 line)
  const settledGroup = { steps: group.steps.slice(0, 2), durationMs: 160 }
  const collapsed = renderProcessGroup(settledGroup, { palette: pal, width: 80, collapsed: true })
  assert.equal(collapsed.length, 1)
  assert.ok(stripAnsi(collapsed[0]).includes(CARET_CLOSED + ' ' + CHECK + ' 工具链已完成 (2 步)'))
  assert.ok(stripAnsi(collapsed[0]).endsWith('160ms'))
})

test('F14 Style 3 (pill): compact semantic pills, capability degradation ([TAG] in basic16/none/mono), and 80-col fit', () => {
  const tcPal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const a256Pal = paletteOf(createTheme('midnight', { capability: 'ansi256' }), 'ansi256')
  const b16Pal = paletteOf(createTheme('midnight', { capability: 'basic16' }), 'basic16')
  const nonePal = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const monoPal = paletteOf(createTheme('mono', { capability: 'truecolor' }), 'truecolor')

  // Truecolor pill emits 48;2 bg + 38;2 fg and pill inner width <= 8 cols
  const tcPill = buildPill('READ ' + CHECK, 'info', tcPal, 'truecolor')
  assert.ok(tcPill.includes('48;2;'), tcPill)
  assert.ok(tcPill.includes('38;2;'), tcPill)
  assert.ok(visibleWidth(tcPill) <= 8, 'pill width <= 8: ' + visibleWidth(tcPill))

  // Ansi256 pill emits 48;5 / 38;5 and ZERO truecolor 38;2 / 48;2
  const a256Pill = buildPill('AGENT ' + CHECK, 'accent', a256Pal, 'ansi256')
  assert.ok(a256Pill.includes('48;5;'))
  assert.equal(a256Pill.includes('38;2;'), false)
  assert.equal(a256Pill.includes('48;2;'), false)
  assert.ok(visibleWidth(a256Pill) <= 8)

  // basic16, none, and mono degrade to [TAG]
  const b16Pill = buildPill('EDIT ' + CHECK, 'tool', b16Pal, 'basic16')
  assert.equal(stripAnsi(b16Pill), '[EDIT ' + CHECK + ']')
  const nonePill = buildPill('THINK', 'reasoning', nonePal, 'none')
  assert.equal(nonePill, '[THINK]')
  assert.equal(nonePill.includes('\x1b['), false)
  const monoPill = buildPill('BASH ' + S.error, 'error', monoPal, 'truecolor')
  assert.equal(stripAnsi(monoPill), '[BASH ' + S.error + ']')
  assert.equal(/3[0-7]|4[0-7]|9[0-7]|38;|48;/.test(monoPill), false, 'mono emits zero chromatic SGR')

  // Style 3 tool/call with pairedResult fits 80 cols with compact metrics "42L · 118ms"
  const pairedResult = {
    type: 'tool/result',
    time: 1118,
    data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: Array.from({ length: 42 }, (_, i) => 'x' + i).join('\n') }] } },
  }
  const { ctx, lines } = makeCtx({}, 80, { C: tcPal, palette: tcPal, processStyle: 3, capability: 'truecolor', pairedResult })
  renderEvent({ type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'src/main.mjs' } } }, ctx)
  assert.equal(lines.length, 1)
  const plain = stripAnsi(lines[0])
  assert.ok(plain.includes('READ ' + CHECK))
  assert.ok(plain.includes('src/main.mjs'))
  assert.ok(plain.endsWith('42L \u00b7 118ms'), plain)
  assert.ok(visibleWidth(lines[0]) <= 80)

  // Style 3 expanded thinking uses theme rail
  const think = renderThinkingBlock({ text: 'line1\nline2', expanded: true, style: 3, width: 60, palette: tcPal, capability: 'truecolor' })
  assert.ok(stripAnsi(think[0]).includes('THINK'))
  assert.ok(think[1].includes(tcPal.accent) && stripAnsi(think[1]).startsWith('  ' + RAIL + ' '))
})

test('renderEvent bounds markdown table width at width=20 and closes themed blockquote SGR cleanly', () => {
  const { lines: tblLines } = render(
    {
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: '| A | B | C |\n|---|---|---|\n| 11111111 | 22222222 | 33333333 |' }] } },
    },
    {},
    20,
  )
  assert.ok(tblLines.length >= 3)
  for (const l of tblLines) {
    assert.ok(visibleWidth(l) <= 20, `table line exceeded 20 cols (${visibleWidth(l)}): ${l}`)
  }

  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const pushed = []
  renderEvent(
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '> hello quote\n>> nested `code`' }] } } },
    {
      push: (t, c) => pushed.push(c ? c + t + pal.reset : t),
      C: pal,
      palette: pal,
      level: () => 'summary',
      width: 60,
      state: { collapsedHintShown: false, toolStarted: new Map() },
      approvalTools: new Map(),
    },
  )
  assert.equal(pushed.length, 2)
  assert.ok(pushed[0].endsWith(pal.reset), JSON.stringify(pushed[0]))
  assert.ok(pushed[1].endsWith(pal.reset), JSON.stringify(pushed[1]))
  assert.equal(pushed[0].endsWith(pal.reset + pal.reset), false)
})

test('regression M2-r2: non-text attachment with attachment=full fits width=32 and width=44', () => {
  const ev = {
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'image_url', url: 'https://example.com/assets/very-long-image-name-with-params.png?token=abcdef123456' },
        ],
      },
    },
  }
  for (const width of [32, 44]) {
    const { lines } = render(ev, { attachment: 'full' }, width)
    assert.equal(lines.length, 1)
    assert.ok(lines[0].includes('image_url'))
    assert.ok(visibleWidth(lines[0]) <= width, `width=${width} got ${visibleWidth(lines[0])}: ${lines[0]}`)
  }
})

test('regression M2-r2: buildPill degrades to [TAG] without truecolor SGR when truecolor palette is paired with ansi256 capability', () => {
  const tcPal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const pill = buildPill('READ ' + CHECK, 'info', tcPal, 'ansi256')
  assert.equal(stripAnsi(pill), '[READ ' + CHECK + ']')
  assert.equal(pill.includes('48;2;'), false, 'no 48;2 truecolor bg emitted')
  assert.equal(pill.includes('38;2;'), false, 'no 38;2 truecolor fg emitted')

  const { ctx, lines } = makeCtx({}, 80, { C: tcPal, palette: tcPal, processStyle: 3, capability: 'ansi256' })
  renderEvent({ type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'src/main.mjs' } } }, ctx)
  assert.equal(lines.length, 1)
  assert.ok(stripAnsi(lines[0]).includes('[READ '))
  assert.equal(lines[0].includes('48;2;'), false)
})

test('renderThinkingBlock rejects non-string text and strips controls before trimming', () => {
  assert.deepEqual(renderThinkingBlock({ text: 0 }), [])
  assert.deepEqual(renderThinkingBlock({ text: false }), [])
  assert.deepEqual(renderThinkingBlock({ text: {} }), [])
  assert.deepEqual(renderThinkingBlock({ text: '   \x1b[31m\x1b[0m\n' }), [])

  const trimmed = renderThinkingBlock({ text: 'line1   \n\x1b[0m', style: 2 })
  assert.equal(trimmed.length, 1)
  assert.ok(stripAnsi(trimmed[0]).includes('1 行'), trimmed[0])
})

test('assistant/message skips control-only and non-string text/reasoning blocks without spurious blank lines or TypeError', () => {
  const lead = render({
    type: 'assistant/message',
    data: { message: { content: [{ type: 'reasoning', text: '\x1b[31m\x1b[0m' }, { type: 'text', text: 'Answer' }] } },
  })
  assert.deepEqual(lead.lines, ['  Answer'])

  const mid = render({
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'text', text: 'One' },
          { type: 'reasoning', text: '\x1b[31m\x1b[0m' },
          { type: 'text', text: 'Two' },
        ],
      },
    },
  })
  assert.deepEqual(mid.lines, ['  One', '  Two'])

  const onlyAnsiText = render({
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: '\x1b[31m\x1b[0m   ' }] } },
  })
  assert.deepEqual(onlyAnsiText.lines, [])

  const numericBlocks = render({
    type: 'assistant/message',
    data: { message: { content: [{ type: 'reasoning', text: 0 }, { type: 'text', text: 0 }] } },
  })
  assert.deepEqual(numericBlocks.lines, [])
})

test('regression BUG-A1: extractToolResultText safely handles string, number, boolean, object, null/undefined, and mixed array message.content across renderEvent and Style 2 buildUnits', () => {
  assert.equal(extractToolResultText({ content: 'line1\x1b[31m\nline2\x07' }), 'line1\nline2')
  assert.equal(extractToolResultText({ content: 42 }), '')
  assert.equal(extractToolResultText({ content: true }), '')
  assert.equal(extractToolResultText({ content: { text: 'obj' } }), '')
  assert.equal(extractToolResultText({ content: null }), '')
  assert.equal(extractToolResultText(undefined), '')
  assert.equal(
    extractToolResultText({
      content: [
        { type: 'text', text: 'first\x1b[32m' },
        { type: 'text', text: 123 },
        { type: 'image', url: 'x' },
        { type: 'text', text: 'second' },
      ],
    }),
    'first\nsecond',
  )

  for (const content of ['plain string result', 42, false, { nested: 1 }, null]) {
    const toolResultEv = { type: 'tool/result', time: 1100, data: { message: { toolCallId: 'c1', content } } }
    const { lines: resLines } = render(toolResultEv, { toolResult: 'summary' }, 80, { processStyle: 1 })
    if (typeof content === 'string') {
      assert.ok(resLines.some(l => l.includes('plain string result')), JSON.stringify(resLines))
    } else {
      assert.deepEqual(resLines, [])
    }

    const { lines: callLines } = render(
      { type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } },
      { toolCall: 'line', toolResult: 'summary' },
      80,
      { processStyle: 1, pairedResult: toolResultEv },
    )
    assert.equal(callLines.length >= 1, true)

    const st = createSessionState()
    st.ingest({
      type: 'snapshot',
      header: { id: 's-bug-a1', title: 'bug-a1' },
      cursor: 2,
      hasMore: false,
      records: [
        { event: { seq: 1, type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'read_file', arguments: { path: 'a.mjs' } } } },
        { event: { seq: 2, ...toolResultEv } },
      ],
    })
    const units = buildUnits(st, { width: 80, processStyle: 2, details: { ...DETAIL_DEFAULTS, toolResult: 'summary' } })
    assert.equal(units.length, 1)
    assert.equal(units[0].kind, 'process')
  }
})

test('Style 3 unpaired error tool/result at toolResult=full renders ERR tag with error color', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'basic16' }), 'basic16')
  const { ctx, lines } = makeCtx({ toolResult: 'full' }, 80, { C: pal, palette: pal, processStyle: 3 })
  renderEvent(
    { seq: 1, type: 'tool/result', time: 1000, data: { message: { role: 'toolResult', toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'ENOENT\nline2' }] } } },
    ctx,
  )
  const plain0 = stripAnsi(lines[0])
  assert.doesNotMatch(plain0, /TOOL\s+✓/)
  assert.ok(plain0.includes('ERR ' + S.error), plain0)
  assert.ok(lines[0].includes(pal.error), 'ERR pill uses error role color')
  assert.ok(lines.some(l => stripAnsi(l).includes('line2')), 'full mode renders remaining lines')
})

test('approval/policy respects narrow width bounds across Styles 1, 2, and 3', () => {
  for (const processStyle of [1, 2, 3]) {
    for (const policy of ['ask', 'never']) {
      const { lines } = render({ type: 'approval/policy', data: { policy } }, { approval: 'line' }, 20, { processStyle })
      assert.equal(lines.length, 1)
      assert.ok(visibleWidth(lines[0]) <= 20, `style=${processStyle} policy=${policy} width=${visibleWidth(lines[0])}`)
    }
  }
})

test('attachment uses 1-cell ◇ prefix instead of emoji, and Style 2 thinking/process headers emit layered semantic colors', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const { lines: attLines } = render(
    { type: 'assistant/message', data: { message: { content: [{ type: 'image' }] } } },
    {},
    80,
    { C: pal, palette: pal },
  )
  assert.equal(attLines[0].includes('\ud83d\udcce'), false)
  assert.ok(stripAnsi(attLines[0]).startsWith('  \u25c7 image'))

  const thinkSettled = renderThinkingBlock({ text: 'alpha\nbeta', streaming: false, style: 2, width: 80, palette: pal })
  assert.equal(stripAnsi(thinkSettled[0]).startsWith('  ' + CARET_CLOSED + ' ' + S.reasoning + ' 思考完成 · alpha'), true)
  assert.ok(thinkSettled[0].includes(pal.codeHeader || pal.info || pal.reasoning))
  assert.ok(thinkSettled[0].includes(pal.reasoning))

  const settledGroup = renderProcessGroup(
    {
      steps: [
        { kind: 'tool', name: 'read_file', verb: 'read', target: 'a.mjs', status: 'done', durationMs: 25 },
        { kind: 'job', kindName: 'bash', label: 'ssh host', status: 'detached' },
      ],
    },
    { palette: pal, width: 80, collapsed: false },
  )
  const plainGroup = settledGroup.map(stripAnsi)
  assert.ok(plainGroup[0].includes('工具链已完成 (2 步)'))
  assert.ok(settledGroup[0].includes(pal.reasoning))
  assert.ok(settledGroup[0].includes(pal.systemMuted || pal.dim))
  assert.ok(plainGroup[2].includes('\u21b3 job bash · ssh host · 转后台'))
  assert.ok(settledGroup[2].includes(pal.job))

  const collapsedDetached = renderProcessGroup(
    { steps: [{ kind: 'job', kindName: 'bash', label: 'ssh host', status: 'detached' }] },
    { palette: pal, width: 80, collapsed: true },
  )
  assert.equal(collapsedDetached.length, 1)
  assert.ok(stripAnsi(collapsedDetached[0]).includes('工具链已完成 (1 步)'))
})

test('Journal v4 llm/retry, compaction/summary, and command/done render cleanly across modes', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')

  // llm/retry
  const retry = render({ type: 'llm/retry', time: 1500, data: { retryId: 'r1', attempt: 2, maxAttempts: 5 } }, {}, 80, { C: pal, palette: pal })
  assert.equal(retry.lines.length, 1)
  assert.equal(stripAnsi(retry.lines[0]), '  \u21bb 接口重试 \u00b7 第 2/5 次')
  assert.ok(retry.lines[0].includes(pal.warning))
  assert.deepEqual(render({ type: 'llm/retry', data: { attempt: 1, maxAttempts: 3 } }, { system: 'hidden' }).lines, [])

  // compaction/summary collapsed vs full vs hidden
  const compEv = { type: 'compaction/summary', time: 3000, data: { compactionId: 'cmp1', summary: '保留最近上下文\n归档早期工具输出' } }
  const compCollapsed = render(compEv, { system: 'collapsed' }, 80, { C: pal, palette: pal })
  assert.equal(compCollapsed.lines.length, 1)
  assert.equal(stripAnsi(compCollapsed.lines[0]), '  ' + S.reasoning + ' 上下文已自动压缩')
  const compFull = render(compEv, { system: 'full' }, 80, { C: pal, palette: pal })
  assert.equal(compFull.lines.length, 3)
  assert.ok(stripAnsi(compFull.lines[1]).includes('保留最近上下文'))
  assert.ok(stripAnsi(compFull.lines[2]).includes('归档早期工具输出'))
  assert.deepEqual(render(compEv, { system: 'hidden' }).lines, [])

  // command/done non-empty vs empty
  const cmd = render({ type: 'command/done', time: 2000, data: { commandId: 'cmd1', name: 'compact', text: '已压缩 12 条事件\n第二行详情' } }, {}, 80, { C: pal, palette: pal })
  assert.equal(cmd.lines.length, 1)
  assert.equal(stripAnsi(cmd.lines[0]), '  \u276f /compact \u00b7 已压缩 12 条事件')
  assert.deepEqual(render({ type: 'command/done', data: { commandId: 'cmd2', name: 'noop', text: '   \n' } }).lines, [])
})

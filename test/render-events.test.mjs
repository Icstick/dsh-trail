import test from 'node:test'
import assert from 'node:assert/strict'
import { renderEvent } from '../src/ui/render-events.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { visibleWidth } from '../src/ui/width.mjs'

// A context whose colours are empty strings, so assertions compare plain text.
const makeCtx = (levels = {}, width = 80) => {
  const lines = []
  const C = { reset: '', dim: '', bold: '', user: '', assistant: '', tool: '', job: '', error: '', reasoning: '', status: '' }
  const ctx = {
    push: (text) => lines.push(text),
    C,
    level: category => levels[category] ?? 'summary',
    width,
    state: { collapsedHintShown: false, toolStarted: new Map() },
    approvalTools: new Map(),
  }
  return { ctx, lines }
}

const render = (event, levels = {}, width = 80) => {
  const { ctx, lines } = makeCtx(levels, width)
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

test('reasoning at summary shows only the first line', () => {
  const { lines } = render({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'first\nsecond' }] } } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('first'))
  assert.ok(!lines[0].includes('second'))
})

test('reasoning at full shows every line', () => {
  const { lines } = render(
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'first\nsecond' }] } } },
    { reasoning: 'full' },
  )
  assert.equal(lines.length, 2)
})

test('reasoning at hidden produces nothing', () => {
  const { lines } = render(
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'x' }] } } },
    { reasoning: 'hidden' },
  )
  assert.deepEqual(lines, [])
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

test('toolCall=line shows one line, toolCall=full adds the arguments', () => {
  const event = { type: 'tool/call', data: { name: 'run_code', arguments: JSON.stringify({ description: 'd', code: 'a\nb' }) } }
  assert.equal(render(event).lines.length, 1)
  const full = render(event, { toolCall: 'full' })
  assert.ok(full.lines.length > 1)
  assert.ok(full.lines.some(l => l.includes('run_code')))
})

test('toolCall=hidden shows nothing', () => {
  const event = { type: 'tool/call', data: { name: 'x', arguments: '{}' } }
  assert.deepEqual(render(event, { toolCall: 'hidden' }).lines, [])
})

test('a collapsed result sets the shared hint flag once', () => {
  const event = () => ({ type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'a\nb' }] } } })
  const { ctx, lines } = makeCtx({ toolResult: 'collapsed' })
  renderEvent(event(1), ctx)
  renderEvent(event(2), ctx)
  assert.equal(lines.length, 1, 'only the first collapsed result gets a hint')
  assert.equal(ctx.state.collapsedHintShown, true)
})

test('a non-collapsed result clears the hint flag', () => {
  const { ctx } = makeCtx({ toolResult: 'summary' })
  ctx.state.collapsedHintShown = true
  renderEvent({ type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'x' }] } } }, ctx)
  assert.equal(ctx.state.collapsedHintShown, false)
})

test('an empty tool result renders nothing in any mode', () => {
  for (const mode of ['collapsed', 'summary', 'full']) {
    const { lines } = render({ type: 'tool/result', data: { message: { content: [] } } }, { toolResult: mode })
    assert.deepEqual(lines, [], mode)
  }
})

test('an error result is coloured as an error but still renders', () => {
  const { lines } = render({ type: 'tool/result', data: { message: { isError: true, content: [{ type: 'text', text: 'boom' }] } } }, { toolResult: 'summary' })
  assert.ok(lines[0].includes('boom'))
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

test('subagents only appear at the inline level', () => {
  const event = { type: 'subagent/start', data: { name: 'helper' } }
  assert.deepEqual(render(event, { subagent: 'collapsed' }).lines, [])
  assert.ok(render(event, { subagent: 'inline' }).lines[0].includes('helper'))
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

test('a collapsed result carries the duration too', () => {
  const { ctx, lines } = makeCtx({ toolResult: 'collapsed' })
  renderEvent({ type: 'tool/call', time: 0, data: { callId: 'c2', name: 'x', arguments: '{}' } }, ctx)
  renderEvent({ type: 'tool/result', time: 4200, data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: 'a\nb' }] } } }, ctx)
  const hint = lines.find(line => line.includes('折叠'))
  assert.match(hint, /4\.2s/, hint)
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

test('an image block still renders as an attachment', () => {
  const { lines } = render({ type: 'assistant/message', data: { message: { content: [{ type: 'image' }] } } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('image'))
})

test('a ptc dispatch names the inner call', () => {
  const { lines } = render({ type: 'tool/ptc-dispatch', data: { name: 'read', content: 'src/main.mjs' } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('read'))
  assert.ok(lines[0].includes('src/main.mjs'))
  assert.equal(lines[0].startsWith('    '), true, 'nested under the run_code call')
})

test('a ptc dispatch reads its hint from the arguments, not the result blocks', () => {
  // The host sends `content` as a block array, so keying off it alone left every
  // nested call as a bare "· read".
  const read = render({
    type: 'tool/ptc-dispatch',
    data: { name: 'read', arguments: { file_path: 'src/main.mjs' }, content: [{ type: 'text', text: '1: hello' }] },
  })
  assert.equal(read.lines.length, 1)
  assert.ok(read.lines[0].includes('src/main.mjs'), read.lines[0])

  const grep = render({ type: 'tool/ptc-dispatch', data: { name: 'grep', arguments: { pattern: 'cua', path: 'src' } } })
  assert.ok(grep.lines[0].includes('cua'), grep.lines[0])
})

test('a failing ptc dispatch keeps its message', () => {
  const { lines } = render({ type: 'tool/ptc-dispatch', data: { name: 'grep', isError: true, content: 'no such file' } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('grep'))
  assert.ok(lines[0].includes('no such file'))
})

test('ptc dispatches honour toolCall=hidden', () => {
  const { lines } = render({ type: 'tool/ptc-dispatch', data: { name: 'read', content: 'x' } }, { toolCall: 'hidden' })
  assert.deepEqual(lines, [])
})

test('a settled job names the job it finished', () => {
  const { lines } = render({ type: 'job/settled', data: { kind: 'pwsh', label: 'npm test' } })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('npm test'), lines[0])
})

test('renderEvent sanitizes OSC/CSI/C0 terminal control sequences across all external fields', () => {
  const events = [
    { type: 'approval/asked', data: { id: 'a1', toolName: 'run\x1b]2;title\x07_code', reason: 'bad\x1b[2J\rline' } },
    { type: 'approval/decided', data: { id: 'a1', outcome: 'rejected\x1b[31m' } },
    { type: 'tool/call', data: { name: 'bash\x07', arguments: '{"cmd":"echo\x1bP123\x1b\\\\"}' } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'out\x1b[31mred\x9b2J' }] } } },
    { type: 'job/registered', data: { kind: 'pwsh\x1b[1m', label: 'task\x1b]8;;bad\x07' } },
    { type: 'turn/error', data: { message: 'err\x08\x1b[K' } },
    { type: 'subagent/start', data: { name: 'sub\x1b[2J' } },
  ]
  for (const ev of events) {
    const { lines } = render(ev, { toolCall: 'full', toolResult: 'full', subagent: 'inline' }, 60)
    for (const l of lines) {
      assert.equal(l.includes('\x1b'), false, 'raw ESC leaked in ' + ev.type + ': ' + JSON.stringify(l))
      assert.equal(l.includes('\x9b'), false)
      assert.equal(l.includes('\x07'), false)
    }
  }
})

test('renderEvent respects details.job, details.approval, and details.system', () => {
  assert.deepEqual(render({ type: 'job/registered', data: { kind: 'pwsh', label: 'x' } }, { job: 'hidden' }).lines, [])
  assert.deepEqual(render({ type: 'approval/asked', data: { id: 'a1', toolName: 't', reason: 'r' } }, { approval: 'hidden' }).lines, [])
  assert.deepEqual(render({
    type: 'agent/inbox/spliced',
    data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: g' }] }] },
  }, { system: 'hidden' }).lines, [])
  const sysFull = render({
    type: 'agent/inbox/spliced',
    data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: g\nnext: n' }] }] },
  }, { system: 'full' }).lines
  assert.ok(sysFull.some(l => l.includes('goal: g')))
})

test('renderEvent clips CJK fields by display width without breaking surrogate pairs', () => {
  const emojiText = '中文测试👨‍👩‍👧‍👦'.repeat(10)
  const { lines } = render({ type: 'tool/result', data: { message: { content: [{ type: 'text', text: emojiText }] } } }, { toolResult: 'full' }, 30)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].includes('\uFFFD'), false)
  assert.ok(lines[0].length < emojiText.length)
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

// Tier 1 (Core Feature Coverage): F6–F11 Opaque-Box TUI & CLI E2E Tests.
// Covers context progress bar & streaming rate/duration (F6), /find highlighting & navigation (F7),
// numbered code blocks & /copy code OSC52/sanitization (F8), split ratio & recent switcher (F9),
// multi-format /export HTML/JSON/MD (F10), and extended whale-girl/cat sprites & /mascot (F11).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { runCli, spawnTui } from './harness/tui-runner.mjs'
import {
  visibleWidth,
  stripAnsi,
  assertSymbolSafety,
  assertHtmlXssSafe,
} from './harness/assertions.mjs'

const RUNNING_TELEMETRY_RE = /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f\u27f3]\s*(?:运行中|工具执行中)/
const SIDEPANEL_LAST_RE = /last\s+(?:\d+(?:\.\d+)?s|\d+ms)/

function makeTurnEvents(userText, assistantText, startSeq = 1) {
  return [
    {
      seq: startSeq,
      type: 'user/message',
      data: { role: 'user', content: [{ type: 'text', text: userText }] },
    },
    {
      seq: startSeq + 1,
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] } },
    },
  ]
}

async function setupTuiSession(t, {
  sessions = [],
  behavior = undefined,
  args = null,
  columns = 100,
  rows = 30,
  configToml = undefined,
  env = undefined,
} = {}) {
  const host = await createLoopbackHost({ sessions, behavior })
  let tui = null
  t.after(async () => {
    if (tui) await tui.close().catch(() => {})
    await host.close().catch(() => {})
  })
  const launchArgs = args ?? ['open', sessions[0].sessionId]
  tui = await spawnTui(launchArgs, {
    base: host.url,
    cookie: host.cookie,
    columns,
    rows,
    configToml,
    env,
  })
  return { host, tui }
}

function makeTempDir(t, prefix = 'dsh-e2e-tier1-tui-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function dividerColOf(frame) {
  const body = frame.plainRows.length > 6 ? frame.plainRows.slice(3, -3) : frame.plainRows
  for (const row of body) {
    const idx = row.indexOf(' │ ')
    if (idx > 0) return idx + 1
  }
  return -1
}

// ============================================================================
// F6: Context progress bar & streaming rate/duration (5 tests)
// ============================================================================

test('F6.1 wide (145x40) sidepanel & statusBar render context progress bar and token ratio', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    sessions: [{
      sessionId: 's-f6-1',
      title: 'F6 Wide Context',
      events: makeTurnEvents('Check context usage', 'F6_WIDE_READY'),
      projections: {
        contextPressure: { projectedTokens: 64000, contextWindow: 128000 },
      },
    }],
  })

  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_WIDE_READY') && /(?:64k|64000)\s*\/\s*(?:128k|128000)/.test(joined)
  }, { label: 'F6.1-wide' })
  const plain = frame.plainRows.join('\n')

  assert.match(plain, /上下文/)
  assert.match(plain, /[\u2593\u2591]+/)
  assert.ok(plain.includes('50%'), 'sidepanel shows 50%')
  assert.match(plain, /(?:64k|64000)\s*\/\s*(?:128k|128000)/, 'sidepanel shows token ratio')
  assert.ok(frame.plainRows.slice(0, 3).join('\n').includes('ctx 50%'), 'top status bar shows ctx 50%')
})

test('F6.2 high-watermark warning (>=85%) and critical alert (>=90%)', async t => {
  const host = await createLoopbackHost({
    sessions: [
      {
        sessionId: 's-f6-warn',
        title: 'F6 Warn',
        events: makeTurnEvents('Warn check', 'F6_WARN_READY'),
        projections: { contextPressure: { projectedTokens: 110080, contextWindow: 128000 } }, // 86%
      },
      {
        sessionId: 's-f6-crit',
        title: 'F6 Critical',
        events: makeTurnEvents('Crit check', 'F6_CRIT_READY'),
        projections: { contextPressure: { projectedTokens: 118000, contextWindow: 128000 } }, // 92%
      },
    ],
  })
  let tuiWarn = null
  let tuiCrit = null
  t.after(async () => {
    if (tuiWarn) await tuiWarn.close().catch(() => {})
    if (tuiCrit) await tuiCrit.close().catch(() => {})
    await host.close().catch(() => {})
  })

  tuiWarn = await spawnTui(['open', 's-f6-warn'], {
    base: host.url,
    cookie: host.cookie,
    columns: 145,
    rows: 40,
  })
  const warnFrame = await tuiWarn.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_WARN_READY') && joined.includes('接近上限')
  }, { label: 'F6.2-warn' })
  const warnPlain = warnFrame.plainRows.join('\n')
  assert.ok(warnPlain.includes('86% !'), 'warn percentage carries ! marker')
  assert.ok(warnPlain.includes('接近上限'), 'warn alert shown at 86%')
  assert.match(warnFrame.plainRows.slice(0, 3).join('\n'), /ctx\s*86%(?:\s*[\u2588\u2593\u2592\u2591]+)?!?/)
  await tuiWarn.close()
  tuiWarn = null

  tuiCrit = await spawnTui(['open', 's-f6-crit'], {
    base: host.url,
    cookie: host.cookie,
    columns: 145,
    rows: 40,
  })
  const critFrame = await tuiCrit.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_CRIT_READY') && joined.includes('高水位')
  }, { label: 'F6.2-crit' })
  const critPlain = critFrame.plainRows.join('\n')
  assert.ok(critPlain.includes('92% !'), 'critical percentage carries ! marker')
  assert.ok(critPlain.includes('高水位'), 'critical alert shown at 92%')
  assert.match(critFrame.plainRows.slice(0, 3).join('\n'), /ctx\s*92%(?:\s*[\u2588\u2593\u2592\u2591]+)?!?/)
})

test('F6.3 normal (80x24) and narrow (52x24) responsive graceful degradation via resize', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    sessions: [{
      sessionId: 's-f6-3',
      title: 'F6 Responsive',
      events: makeTurnEvents('Resize test', 'F6_RESIZE_READY'),
      projections: { contextPressure: { projectedTokens: 42000, contextWindow: 128000 } }, // 33%
    }],
  })

  const normalFrame = await tui.waitForScreenFrame(frame => {
    const joined = frame.plainRows.join('\n')
    return joined.includes('F6_RESIZE_READY') && /(?:ctx\s*)?33%/.test(joined)
  }, { label: 'F6.3-80x24' })
  const normalPlain = normalFrame.plainRows.join('\n')
  assert.equal(normalPlain.includes('上下文'), false, 'sidepanel omitted at 80 cols')
  assert.equal(/[\u2588\u2593\u2591]{5}/.test(normalFrame.plainRows.slice(0, 3).join('\n')), false, '80-col narrow top bar omits 5-cell gauge bar')

  const seqResize = tui.getUpdateSeq()
  tui.resize(52, 24)
  const narrowFrame = await tui.waitForScreenFrame(
    frame => frame.plainRows.length <= 24
      && frame.plainRows.every(r => visibleWidth(r) <= 52)
      && frame.plainRows.join('\n').includes('F6_RESIZE_READY')
      && /(?:ctx\s*)?33%/.test(frame.plainRows.join('\n'))
      && !/[\u2588\u2593\u2591]{2,}/.test(frame.plainRows.slice(0, 3).join('\n')),
    { fromSeq: seqResize, label: 'F6.3-52x24' },
  )
  assert.match(narrowFrame.plainRows.slice(0, 3).join('\n'), /(?:ctx\s*)?33%/)
})

test('F6.4 live streaming c/s rate, elapsed duration, and post-turn duration', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    sessions: [{
      sessionId: 's-f6-4',
      title: 'F6 Streaming Timing',
      events: makeTurnEvents('Initial prompt', 'F6_STREAM_READY'),
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 75,
      chunks: [
        'Streaming delta one ',
        'streaming delta two ',
        'streaming delta three ',
        'streaming delta four ',
        'STREAM_DONE_TOKEN',
      ],
    },
  })

  await tui.waitForText('F6_STREAM_READY')
  const offset = tui.getOutput().length
  const seq = tui.getUpdateSeq()
  tui.sendKeys('trigger stream\r')

  await tui.waitForText(RUNNING_TELEMETRY_RE, { fromOffset: offset })
  await tui.waitForText(/\d+\s*c\/s/, { fromOffset: offset })
  const doneFrame = await tui.waitForScreenFrame(frame => {
    const joined = frame.plainRows.join('\n')
    return joined.includes('STREAM_DONE_TOKEN')
      && SIDEPANEL_LAST_RE.test(joined)
      && !RUNNING_TELEMETRY_RE.test(joined)
  }, { fromSeq: seq, label: 'F6.4-done' })
  const donePlain = doneFrame.plainRows.join('\n')
  assert.match(donePlain, SIDEPANEL_LAST_RE)
})

test('F6.5 safe fallback when contextPressure is missing without NaN/Infinity/undefined', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 145,
    rows: 40,
    sessions: [{
      sessionId: 's-f6-5',
      title: 'F6 Missing Pressure',
      events: makeTurnEvents('Check pressure fallback', 'F6_FALLBACK_READY'),
      projections: { contextPressure: null },
    }],
  })

  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_FALLBACK_READY') && /tokens\s+\?/.test(joined)
  }, { label: 'F6.5-fallback' })
  const plain = frame.plainRows.join('\n')
  assert.match(plain, /tokens\s+\?/, 'sidepanel safely falls back to tokens ?')
  assert.equal(/\b(NaN|Infinity|undefined)\b/.test(plain), false, 'no NaN/Infinity/undefined rendered')
  assert.equal(/ctx\s*\d+%/.test(plain), false, 'top bar omits ctx item when contextPressure missing')
})

// ============================================================================
// F7: /find highlighting, navigation & reset (5 tests)
// ============================================================================

test('F7.1 /find <keyword> opens match list, shows active search rule bar, and highlights matches', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f7-1',
      title: 'F7 Find Highlight',
      events: makeTurnEvents('Look up alphaTarget now', 'Found betaTarget and alphaTarget here'),
    }],
  })

  await tui.waitForText('betaTarget')
  const off1 = tui.getOutput().length
  tui.sendKeys('/find alphaTarget\r')
  await tui.waitForText('搜索 "alphaTarget" · 2 条命中', { fromOffset: off1 })

  const seq2 = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('搜索 "alphaTarget" 2/2 · F3/Alt+G 跳转 · Esc 清除')
  }, { fromSeq: seq2, label: 'F7.1-highlight' })

  const rawMatchRow = frame.rows.find(r => stripAnsi(r).includes('alphaTarget') && !stripAnsi(r).includes('搜索 "alphaTarget"'))
  assert.ok(rawMatchRow, 'rendered transcript row contains alphaTarget')
  assert.match(rawMatchRow, /\x1b\[[0-9;]*malphaTarget\x1b\[0m/, 'alphaTarget carries active SGR highlight')
})

test('F7.2 /find highlights matches inside tool/call and tool/result content', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 110,
    rows: 32,
    configToml: 'processStyle = 1\n',
    sessions: [{
      sessionId: 's-f7-2',
      title: 'F7 Tool Search',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Inspect config' }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'read_file', arguments: '{"path":"needleConfig.toml"}' } },
        { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'loaded needleConfig ok' }] } } },
        { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Tool check done' }] } } },
      ],
    }],
  })

  await tui.waitForText('Tool check done')
  const offDet = tui.getOutput().length
  tui.sendKeys('/details toolCall full\r')
  await tui.waitForText('needleConfig.toml', { fromOffset: offDet })

  const offFind = tui.getOutput().length
  tui.sendKeys('/find needleConfig\r')
  await tui.waitForText(/搜索 "needleConfig" · \d+ 条命中/, { fromOffset: offFind })

  const seqEsc = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('搜索 "needleConfig"')
      && !joined.includes('条命中')
      && joined.includes('needleConfig.toml')
  }, { fromSeq: seqEsc, label: 'F7.2-highlight' })

  const rawToolRow = frame.rows.find(r => stripAnsi(r).includes('needleConfig.toml'))
  assert.ok(rawToolRow, 'expanded tool/call row rendered')
  assert.match(rawToolRow, /\x1b\[[0-9;]*mneedleConfig\x1b\[0m/, 'needleConfig highlighted inside tool/call')
})

test('F7.3 jump next/prev across hits with F3, Shift+F3, and /find --next', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f7-3',
      title: 'F7 Jump Nav',
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'multiHit first' }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'multiHit second' }] } } },
        { seq: 3, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'multiHit third' }] } },
      ],
    }],
  })

  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('multiHit third'), { label: 'F7.3-init' })
  const offFind = tui.getOutput().length
  tui.sendKeys('/find multiHit\r')
  await tui.waitForText('搜索 "multiHit" · 3 条命中', { fromOffset: offFind })

  const seqEsc = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('↑↓ 选') && joined.includes('搜索 "multiHit" 3/3')
    },
    { fromSeq: seqEsc, label: 'F7.3-esc' },
  )

  const offF3 = tui.getOutput().length
  tui.sendKeys('\u001bOR')
  await tui.waitForText('命中 1/3 (#1)', { fromOffset: offF3 })

  const offF3Next = tui.getOutput().length
  tui.sendKeys('\u001bOR')
  await tui.waitForText('命中 2/3 (#2)', { fromOffset: offF3Next })

  const offShiftF3 = tui.getOutput().length
  tui.sendKeys('\u001b[1;2R')
  await tui.waitForText('命中 1/3 (#1)', { fromOffset: offShiftF3 })

  const offCmdNext = tui.getOutput().length
  tui.sendKeys('/find --next\r')
  await tui.waitForText('命中 2/3 (#2)', { fromOffset: offCmdNext })
})

test('F7.4 clear active search via second Esc and via empty /find', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f7-4',
      title: 'F7 Clear Search',
      events: makeTurnEvents('Find clearTarget', 'Found clearTarget'),
    }],
  })

  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('Found clearTarget'), { label: 'F7.4-init' })

  // Clear via second Esc
  const off1 = tui.getOutput().length
  tui.sendKeys('/find clearTarget\r')
  await tui.waitForText('搜索 "clearTarget" · 2 条命中', { fromOffset: off1 })

  const seq2 = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('↑↓ 选') && f.plainRows.join('\n').includes('搜索 "clearTarget" 2/2'),
    { fromSeq: seq2, label: 'F7.4-esc1' },
  )

  const seq3 = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.join('\n').includes('搜索 "clearTarget"'),
    { fromSeq: seq3, label: 'F7.4-esc-clear' },
  )

  // Clear via empty /find
  const off4 = tui.getOutput().length
  tui.sendKeys('/find clearTarget\r')
  await tui.waitForText('搜索 "clearTarget" · 2 条命中', { fromOffset: off4 })

  const seq5 = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('↑↓ 选') && f.plainRows.join('\n').includes('搜索 "clearTarget" 2/2'),
    { fromSeq: seq5, label: 'F7.4-esc1-b' },
  )

  const seq6 = tui.getUpdateSeq()
  tui.sendKeys('/find\r')
  await tui.waitForScreenFrame(
    frame => {
      const joined = frame.plainRows.join('\n')
      return joined.includes('已清除搜索高亮') && !joined.includes('搜索 "clearTarget"')
    },
    { fromSeq: seq6, label: 'F7.4-cmd-clear' },
  )
})

test('F7.5 automatic search state reset on session switch', async t => {
  const now = Date.now()
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f7-5a'],
    sessions: [
      {
        sessionId: 's-f7-5a',
        title: 'Session Alpha',
        updatedAt: now,
        events: makeTurnEvents('alphaSwitch', 'ALPHA_SWITCH_BODY'),
      },
      {
        sessionId: 's-f7-5b',
        title: 'Session Beta',
        updatedAt: now + 60_000,
        events: makeTurnEvents('beta body', 'BETA_SWITCH_BODY'),
      },
    ],
  })

  await tui.waitForScreenFrame(f => f.plainRows.join('\n').includes('ALPHA_SWITCH_BODY'), { label: 'F7.5-init' })
  const offFind = tui.getOutput().length
  tui.sendKeys('/find alphaSwitch\r')
  await tui.waitForText('搜索 "alphaSwitch" · 1 条命中', { fromOffset: offFind })

  const seqEsc = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('↑↓ 选') && f.plainRows.join('\n').includes('搜索 "alphaSwitch" 1/1'),
    { fromSeq: seqEsc, label: 'F7.5-esc' },
  )

  const offRecent = tui.getOutput().length
  tui.sendKeys('\u0002r')
  await tui.waitForText('最近会话', { fromOffset: offRecent })

  const seqSwitch = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('BETA_SWITCH_BODY'),
    { fromSeq: seqSwitch, label: 'F7.5-switch' },
  )
  assert.equal(frame.plainRows.join('\n').includes('搜索 "alphaSwitch"'), false, 'search state cleared after session switch')
})

// ============================================================================
// F8: Numbered code blocks, /copy code [N] & clipboard fallback (5 tests)
// ============================================================================

test('F8.1 assistant message renders numbered code block fence headers', async t => {
  const md = [
    'Here are two blocks:',
    '```js',
    'const x = 1;',
    '```',
    '',
    '```py',
    'y = 2',
    '```',
  ].join('\n')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f8-1',
      title: 'F8 Numbered Blocks',
      events: makeTurnEvents('Show code', md),
    }],
  })

  await tui.waitForText('y = 2')
  const plain = tui.getLatestFrame({ columns: 100, rows: 30 }).plainRows.join('\n')
  assert.ok(plain.includes('── js · #1 ──'), 'first code block header numbered #1')
  assert.ok(plain.includes('── py · #2 ──'), 'second code block header numbered #2')
})

test('F8.2 /copy code 1 and /copy code 2 emit exact OSC52 payloads and channel feedback', async t => {
  const md = [
    '```js',
    'const first = 1;',
    '```',
    '```py',
    'print("second_block")',
    '```',
  ].join('\n')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f8-2',
      title: 'F8 Copy Indexed',
      events: makeTurnEvents('Two blocks', md),
    }],
  })

  await tui.waitForText('print("second_block")')
  const off1 = tui.getOutput().length
  tui.sendKeys('/copy code 1\r')
  await tui.waitForText('已复制代码块 16B (OSC52)', { fromOffset: off1 })
  assert.equal(tui.getOsc52().at(-1)?.text, 'const first = 1;')

  const off2 = tui.getOutput().length
  tui.sendKeys('/copy code 2\r')
  await tui.waitForText('已复制代码块 21B (OSC52)', { fromOffset: off2 })
  assert.equal(tui.getOsc52().at(-1)?.text, 'print("second_block")')
})

test('F8.3 /copy code without index defaults to block #1', async t => {
  const md = [
    '```sh',
    'echo block_one',
    '```',
    '```sh',
    'echo block_two',
    '```',
  ].join('\n')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f8-3',
      title: 'F8 Copy Default #1',
      events: makeTurnEvents('Default code', md),
    }],
  })

  await tui.waitForText('echo block_two')
  const off = tui.getOutput().length
  tui.sendKeys('/copy code\r')
  await tui.waitForText(/已复制代码块 \d+B \(OSC52\)/, { fromOffset: off })
  assert.equal(tui.getOsc52().at(-1)?.text, 'echo block_one')
})

test('F8.4 Alt+C cycles [已选] badge and /copy copies the selected block', async t => {
  const md = [
    '```ts',
    'const alpha = 10',
    '```',
    '```ts',
    'const beta = 20',
    '```',
  ].join('\n')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f8-4',
      title: 'F8 Alt+C Cycle',
      events: makeTurnEvents('Cycle blocks', md),
    }],
  })

  await tui.waitForText('const beta = 20')
  const off1 = tui.getOutput().length
  tui.sendKeys('\u001bc')
  await tui.waitForText('已选代码块 #1/2', { fromOffset: off1 })
  const frame1 = tui.getLatestFrame({ columns: 100, rows: 30, fromOffset: off1 }).plainRows.join('\n')
  assert.ok(frame1.includes('── ts · #1 ── [已选]'), 'block #1 displays [已选] badge')

  const off2 = tui.getOutput().length
  tui.sendKeys('\u001bc')
  await tui.waitForText('已选代码块 #2/2', { fromOffset: off2 })
  const frame2 = tui.getLatestFrame({ columns: 100, rows: 30, fromOffset: off2 }).plainRows.join('\n')
  assert.ok(frame2.includes('── ts · #2 ── [已选]'), 'block #2 displays [已选] badge')

  const off3 = tui.getOutput().length
  tui.sendKeys('/copy\r')
  await tui.waitForText('已复制代码块 15B (OSC52)', { fromOffset: off3 })
  assert.equal(tui.getOsc52().at(-1)?.text, 'const beta = 20')
})

test('F8.5 control-sequence sanitization preserves newline and indentation while stripping ESC/C0 controls', async t => {
  const rawBlock = '  line1\x1b[31mred\x1b[0m\n\tline2\x07'
  const md = ['```sh', rawBlock, '```'].join('\n')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f8-5',
      title: 'F8 Sanitization',
      events: makeTurnEvents('Sanitize copy', md),
    }],
  })

  await tui.waitForText('line2')
  const off = tui.getOutput().length
  tui.sendKeys('/copy code 1\r')
  await tui.waitForText(/已复制代码块 \d+B \(OSC52\)/, { fromOffset: off })

  const copied = tui.getOsc52().at(-1)?.text ?? ''
  // R7: what lands on the clipboard is `archive`, not `display`. The indentation
  // has to survive as the byte it was — a copied Makefile whose tabs became two
  // spaces no longer runs, and that is the whole point of the tier split.
  assert.equal(copied, '  line1red\n' + String.fromCharCode(9) + 'line2', 'archive keeps the tab and the newline while stripping ESC and BEL')
  assert.equal(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(copied), false, 'strips ESC, BEL, and unsafe C0 controls')
})

// ============================================================================
// F9: Split ratio adjust & recent session quick switch (5 tests)
// ============================================================================

test('F9.1 open <s1> <s2> renders vertical split and /help documents </>|= 比例 and r 最近', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f9-1a', 's-f9-1b'],
    sessions: [
      { sessionId: 's-f9-1a', title: 'Split Left', events: makeTurnEvents('L', 'MSG_LEFT_PANE') },
      { sessionId: 's-f9-1b', title: 'Split Right', events: makeTurnEvents('R', 'MSG_RIGHT_PANE') },
    ],
  })

  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('MSG_LEFT_PANE') && joined.includes('MSG_RIGHT_PANE')
  }, { label: 'F9.1-split' })
  const plain = frame.plainRows.join('\n')
  assert.ok(plain.includes(' │ '), 'vertical split divider rendered')
  assert.ok(dividerColOf(frame) > 20, 'divider sits inside split layout')

  const offHelp = tui.getOutput().length
  tui.sendKeys('/help\r')
  await tui.waitForText('帮助', { fromOffset: offHelp })
  const offScroll = tui.getOutput().length
  tui.sendKeys('\u001b[6~\u001b[6~')
  await tui.waitForText('</>|= 比例', { fromOffset: offScroll })
  await tui.waitForText('r 最近', { fromOffset: offScroll })
  const seqClose = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('Ctrl+B 子键'),
    { fromSeq: seqClose, label: 'F9.1-help-close' },
  )

  const seqPrefix = tui.getUpdateSeq()
  tui.sendKeys('\u0002')
  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return /(?:ctrl\+B|\u2303B|\^B)/i.test(joined)
      && joined.includes('w 焦点')
      && joined.includes('r 最近')
  }, { fromSeq: seqPrefix, label: 'F9.1-prefix' })
})

test('F9.2 Ctrl+B > and Ctrl+B < adjust split ratio and shift divider column', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f9-2a', 's-f9-2b'],
    sessions: [
      { sessionId: 's-f9-2a', title: 'Ratio Left', events: makeTurnEvents('L', 'RATIO_LEFT_READY') },
      { sessionId: 's-f9-2b', title: 'Ratio Right', events: makeTurnEvents('R', 'RATIO_RIGHT_READY') },
    ],
  })

  const baseFrame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('RATIO_LEFT_READY') && joined.includes('RATIO_RIGHT_READY')
  }, { label: 'F9.2-base' })
  const baseDiv = dividerColOf(baseFrame)
  assert.ok(baseDiv > 30)

  const seqGrow = tui.getUpdateSeq()
  tui.sendKeys('\u0002>')
  const rightFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('分屏比例 55% / 45%'),
    { fromSeq: seqGrow, label: 'F9.2-grow' },
  )
  const rightDiv = dividerColOf(rightFrame)
  assert.ok(rightDiv > baseDiv, `expected divider to shift right (${rightDiv} > ${baseDiv})`)

  const seqShrink = tui.getUpdateSeq()
  tui.sendKeys('\u0002<')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('分屏比例 50% / 50%'),
    { fromSeq: seqShrink, label: 'F9.2-shrink1' },
  )
  const seqShrink2 = tui.getUpdateSeq()
  tui.sendKeys('\u0002<')
  const leftFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('分屏比例 45% / 55%'),
    { fromSeq: seqShrink2, label: 'F9.2-shrink2' },
  )
  const leftDiv = dividerColOf(leftFrame)
  assert.ok(leftDiv < baseDiv, `expected divider to shift left (${leftDiv} < ${baseDiv})`)
})

test('F9.3 Ctrl+B = resets custom split ratio back to 50% / 50%', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f9-3a', 's-f9-3b'],
    sessions: [
      { sessionId: 's-f9-3a', title: 'Reset Left', events: makeTurnEvents('L', 'RESET_LEFT_READY') },
      { sessionId: 's-f9-3b', title: 'Reset Right', events: makeTurnEvents('R', 'RESET_RIGHT_READY') },
    ],
  })

  const baseFrame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('RESET_LEFT_READY') && joined.includes('RESET_RIGHT_READY')
  }, { label: 'F9.3-base' })
  const baseDiv = dividerColOf(baseFrame)

  const off1 = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForText('分屏比例 55% / 45%', { fromOffset: off1 })
  const off2 = tui.getOutput().length
  tui.sendKeys('\u0002>')
  await tui.waitForText('分屏比例 60% / 40%', { fromOffset: off2 })

  const seqReset = tui.getUpdateSeq()
  tui.sendKeys('\u0002=')
  const resetFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('分屏比例已重置为 50% / 50%'),
    { fromSeq: seqReset, label: 'F9.3-reset' },
  )
  const resetDiv = dividerColOf(resetFrame)
  assert.equal(resetDiv, baseDiv, 'divider returned to original 50/50 column')
})

test('F9.4 Ctrl+B r opens MRU recent switcher and switches focused pane', async t => {
  const now = Date.now()
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f9-4a', 's-f9-4b'],
    sessions: [
      { sessionId: 's-f9-4a', title: 'MRU Pane 1', updatedAt: now, events: makeTurnEvents('1', 'MRU_PANE_1') },
      { sessionId: 's-f9-4b', title: 'MRU Pane 2', updatedAt: now, events: makeTurnEvents('2', 'MRU_PANE_2') },
      { sessionId: 's-f9-4c', title: 'MRU Target S3', updatedAt: now + 60_000, events: makeTurnEvents('3', 'MRU_PANE_3_UNIQUE') },
    ],
  })

  await tui.waitForText('MRU_PANE_1')
  await tui.waitForText('MRU_PANE_2')

  const offPop = tui.getOutput().length
  tui.sendKeys('\u0002r')
  await tui.waitForText('最近会话 · 格 1', { fromOffset: offPop })
  await tui.waitForText('MRU Target S3', { fromOffset: offPop })

  const offPick = tui.getOutput().length
  tui.sendKeys('\r')
  await tui.waitForText('已切换当前格', { fromOffset: offPick })
  await tui.waitForText('MRU_PANE_3_UNIQUE', { fromOffset: offPick })
})

test('F9.5 /recent and s key opens target session in the other split pane', async t => {
  const now = Date.now()
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f9-5a'],
    sessions: [
      { sessionId: 's-f9-5a', title: 'Primary Single', updatedAt: now, events: makeTurnEvents('1', 'PRIMARY_SINGLE_BODY') },
      { sessionId: 's-f9-5b', title: 'Secondary Split', updatedAt: now + 60_000, events: makeTurnEvents('2', 'SECONDARY_SPLIT_BODY') },
    ],
  })

  await tui.waitForText('PRIMARY_SINGLE_BODY')

  const offRecent = tui.getOutput().length
  tui.sendKeys('/recent\r')
  await tui.waitForText('最近会话 · 格 1', { fromOffset: offRecent })
  await tui.waitForText('Secondary Split', { fromOffset: offRecent })

  const offSplit = tui.getOutput().length
  tui.sendKeys('s')
  await tui.waitForText('已切换分屏', { fromOffset: offSplit })
  await tui.waitForText('SECONDARY_SPLIT_BODY', { fromOffset: offSplit })

  const plain = tui.getLatestFrame({ columns: 100, rows: 30, fromOffset: offSplit }).plainRows.join('\n')
  assert.ok(plain.includes('PRIMARY_SINGLE_BODY') && plain.includes('SECONDARY_SPLIT_BODY'))
  assert.ok(plain.includes(' │ '), 'vertical split divider rendered after s key')
})

// ============================================================================
// F10: Multi-format /export (HTML / JSON / Markdown) (5 tests)
// ============================================================================

test('F10.1 /export <path> --format html generates standalone XSS-escaped HTML', async t => {
  const outDir = makeTempDir(t)
  const outHtml = path.join(outDir, 'xss-safe.out')
  const payloadScript = '<script>alert(1)</script>'
  const payloadImg = '<img src=x onerror=alert(1)>'
  const payloadSvg = '<svg onload=alert(1)>'

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f10-1',
      title: `Audit ${payloadScript}`,
      cwd: outDir,
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: payloadImg }] } },
        { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: `\`\`\`html\n${payloadSvg}\n\`\`\`` }] } } },
      ],
    }],
  })

  await tui.waitForText('Audit')
  const off = tui.getOutput().length
  tui.sendKeys(`/export ${outHtml} --format html\r`)
  await tui.waitForText('已导出 [HTML]', { fromOffset: off })

  const html = fs.readFileSync(outHtml, 'utf8')
  assertHtmlXssSafe(html, [payloadScript, payloadImg, payloadSvg], { label: 'F10.1-html' })
})

test('F10.2 /export <path> --format json --tools generates structured JSON with tool calls', async t => {
  const outDir = makeTempDir(t)
  const outJson = path.join(outDir, 'export-tools.out')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f10-2',
      title: 'JSON Tools Export',
      cwd: outDir,
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Run read_file' }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c-json', name: 'read_file', arguments: '{"path":"README.md"}' } },
        { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'JSON_EXPORT_READY' }] } } },
      ],
    }],
  })

  await tui.waitForText('JSON_EXPORT_READY')
  const off = tui.getOutput().length
  tui.sendKeys(`/export ${outJson} --format json --tools\r`)
  await tui.waitForText('已导出 [JSON]', { fromOffset: off })

  const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8'))
  assert.equal(parsed.version, 1)
  assert.equal(parsed.sessionId, 's-f10-2')
  assert.equal(parsed.includeTools, true)
  assert.ok(parsed.counts.user >= 1)
  assert.ok(parsed.counts.assistant >= 1)
  assert.ok(parsed.counts.toolCalls >= 1)
  assert.ok(parsed.turns.some(turn => turn.kind === 'tool_call' && turn.name === 'read_file'))
  assert.equal(parsed.metadata?.model?.model, 'deepseek-chat')
})

test('F10.3 /export <path> auto-detects .html and .json formats from extension', async t => {
  const outDir = makeTempDir(t)
  const autoHtml = path.join(outDir, 'auto-detect.html')
  const autoJson = path.join(outDir, 'auto-detect.json')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f10-3',
      title: 'Auto Detect Formats',
      cwd: outDir,
      events: makeTurnEvents('Hello', 'AUTO_EXT_READY'),
    }],
  })

  await tui.waitForText('AUTO_EXT_READY')

  const offHtml = tui.getOutput().length
  tui.sendKeys(`/export ${autoHtml}\r`)
  await tui.waitForText('已导出 [HTML]', { fromOffset: offHtml })
  assertHtmlXssSafe(fs.readFileSync(autoHtml, 'utf8'), [], { label: 'F10.3-auto-html' })

  const offJson = tui.getOutput().length
  tui.sendKeys(`/export ${autoJson}\r`)
  await tui.waitForText('已导出 [JSON]', { fromOffset: offJson })
  const data = JSON.parse(fs.readFileSync(autoJson, 'utf8'))
  assert.equal(data.version, 1)
  assert.equal(data.sessionId, 's-f10-3')
})

test('F10.4 default /export outputs Markdown and filters tools unless --tools is passed', async t => {
  const outDir = makeTempDir(t)
  const mdPlain = path.join(outDir, 'session-no-tools.md')
  const mdTools = path.join(outDir, 'session-with-tools.md')

  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f10-4',
      title: 'Markdown Filter Test',
      cwd: outDir,
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Ask markdown' }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c-md', name: 'grep_search', arguments: '{"q":"needle"}' } },
        { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'MD_EXPORT_READY' }] } } },
      ],
    }],
  })

  await tui.waitForText('MD_EXPORT_READY')

  const offPlain = tui.getOutput().length
  tui.sendKeys(`/export ${mdPlain}\r`)
  await tui.waitForText('session-no-tools.md', { fromOffset: offPlain })
  const plainText = fs.readFileSync(mdPlain, 'utf8')
  assert.ok(plainText.includes('## 用户'))
  assert.ok(plainText.includes('## 助手'))
  assert.equal(plainText.includes('grep_search'), false, 'tool_call omitted without --tools')

  const offTools = tui.getOutput().length
  tui.sendKeys(`/export ${mdTools} --tools\r`)
  await tui.waitForText('session-with-tools.md', { fromOffset: offTools })
  const toolsText = fs.readFileSync(mdTools, 'utf8')
  assert.ok(toolsText.includes('> 工具调用'))
  assert.ok(toolsText.includes('grep_search'))
})

test('F10.5 non-TTY CLI export subcommand writes .html and .json files cleanly', async t => {
  const outDir = makeTempDir(t)
  const cliHtml = path.join(outDir, 'cli-export.html')
  const cliJson = path.join(outDir, 'cli-export.json')
  const xssPayload = '<script>alert("cli")</script>'

  const host = await createLoopbackHost({
    sessions: [{
      sessionId: 's-f10-5',
      title: `CLI Export ${xssPayload}`,
      cwd: outDir,
      events: [
        { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: xssPayload }] } },
        { seq: 2, type: 'tool/call', data: { callId: 'c-cli', name: 'list_dir', arguments: '{"path":"."}' } },
        { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'CLI export ok' }] } } },
      ],
    }],
  })
  t.after(async () => { await host.close().catch(() => {}) })

  const resHtml = await runCli(['export', 's-f10-5', '--out', cliHtml, '--tools'], {
    base: host.url,
    cookie: host.cookie,
  })
  assert.equal(resHtml.code, 0)
  assertHtmlXssSafe(fs.readFileSync(cliHtml, 'utf8'), [xssPayload], { label: 'F10.5-cli-html' })

  const resJson = await runCli(['export', 's-f10-5', '--out', cliJson, '--tools'], {
    base: host.url,
    cookie: host.cookie,
  })
  assert.equal(resJson.code, 0)
  const parsed = JSON.parse(fs.readFileSync(cliJson, 'utf8'))
  assert.equal(parsed.version, 1)
  assert.equal(parsed.includeTools, true)
  assert.ok(parsed.counts.toolCalls >= 1)
})

// ============================================================================
// F11: Extended whale-girl/cat sprites & /mascot command (5 tests)
// ============================================================================

test('F11.1 idle empty session at 80x24 preserves centered prompt, half-blocks, and symbol safety', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 80,
    rows: 24,
    sessions: [{
      sessionId: 's-f11-1',
      title: 'Empty Mascot Idle',
      events: [],
    }],
  })

  const frame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('直接输入开始新会话'),
    { label: 'F11.1-80x24' },
  )
  assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', forbidBareEmoji: true, label: 'F11.1-symbols' })

  const plain = frame.plainRows.join('\n')
  assert.match(plain, /[\u2580\u2584\u2588]/, 'renders Unicode half-block sprite cells')
  const borderedRow = frame.plainRows.find(r => r.includes('直接输入开始新会话'))
  assert.ok(borderedRow, 'welcome prompt row present')
  assert.match(borderedRow, /^│ {30}直接输入开始新会话\s*│$/, 'centered with 30 leading spaces inside default 80-col outer border')

  const seqBorderOff = tui.getUpdateSeq()
  tui.sendKeys('/border off\r')
  const borderlessFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('外边框：关') && f.plainRows.join('\n').includes('直接输入开始新会话'),
    { fromSeq: seqBorderOff, label: 'F11.1-80x24-borderless' },
  )
  const welcomeRow = borderlessFrame.plainRows.find(r => r.includes('直接输入开始新会话'))
  assert.ok(welcomeRow, 'borderless welcome prompt row present')
  assert.equal(welcomeRow.match(/^ */)[0].length, 31, 'centered with 31 leading spaces at 80 cols')
})

test('F11.2 /mascot and /mascot list open pose selector with auto, idle, slacking, working, duo', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f11-2',
      title: 'Mascot List',
      events: [],
    }],
  })

  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('\u25cf') && f.plainRows.join('\n').includes('直接输入开始新会话'),
    { label: 'F11.2-init' },
  )

  const seq1 = tui.getUpdateSeq()
  tui.sendKeys('/mascot\r')
  const menuFrame = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('看板娘姿态 (当前: idle)'),
    { fromSeq: seq1, label: 'F11.2-menu1' },
  )
  const menuPlain = menuFrame.plainRows.join('\n')
  for (const mode of ['auto', 'idle', 'slacking', 'working', 'duo']) {
    assert.ok(menuPlain.includes(mode), `pose list includes ${mode}`)
  }

  const seqClose = tui.getUpdateSeq()
  tui.sendKeys('\u001b')
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.join('\n').includes('看板娘姿态'),
    { fromSeq: seqClose, label: 'F11.2-close' },
  )

  const seq2 = tui.getUpdateSeq()
  tui.sendKeys('/mascot list\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('看板娘姿态 (当前: idle)'),
    { fromSeq: seq2, label: 'F11.2-menu2' },
  )
})

test('F11.3 /mascot slacking, working, and duo update empty session and wide sidepanel', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 125,
    rows: 36,
    sessions: [{
      sessionId: 's-f11-3',
      title: 'Mascot Poses',
      events: [],
    }],
  })

  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('\u25cf') && f.plainRows.join('\n').includes('直接输入开始新会话'),
    { label: 'F11.3-init' },
  )

  const seqSlack = tui.getUpdateSeq()
  tui.sendKeys('/mascot slacking\r')
  await tui.waitForScreenFrame(
    f => {
      const j = f.plainRows.join('\n')
      return j.includes('摸鱼打盹中 · Zzz…') && /mood\s+摸鱼打盹/.test(j)
    },
    { fromSeq: seqSlack, label: 'F11.3-slacking' },
  )

  const seqWork = tui.getUpdateSeq()
  tui.sendKeys('/mascot working\r')
  await tui.waitForScreenFrame(
    f => {
      const j = f.plainRows.join('\n')
      return j.includes('全力推进中 · 星星能量满格') && /mood\s+认真干活/.test(j)
    },
    { fromSeq: seqWork, label: 'F11.3-working' },
  )

  const seqDuo = tui.getUpdateSeq()
  tui.sendKeys('/mascot duo\r')
  const frame = await tui.waitForScreenFrame(
    f => {
      const j = f.plainRows.join('\n')
      return /鲸鱼娘 \u2665\uFE0E? 哈基米 贴贴互动中/.test(j) && /mood\s+双人互动/.test(j)
    },
    { fromSeq: seqDuo, label: 'F11.3-duo' },
  )
  assertSymbolSafety(frame.rows.join('\n'), { mode: 'rendered', forbidBareEmoji: true, label: 'F11.3-duo-symbols' })
})

test('F11.4 /mascot preview working renders standalone preview card and closes on Esc', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 100,
    rows: 30,
    sessions: [{
      sessionId: 's-f11-4',
      title: 'Mascot Preview',
      events: makeTurnEvents('hi', 'F11_PREVIEW_BASE'),
    }],
  })

  await tui.waitForText('F11_PREVIEW_BASE')
  const offPrev = tui.getOutput().length
  tui.sendKeys('/mascot preview working\r')
  await tui.waitForText('看板娘预览 · 认真干活 (working)', { fromOffset: offPrev })
  await tui.waitForText('全力推进中 · 星星能量满格', { fromOffset: offPrev })

  const prevFrame = tui.getLatestFrame({ columns: 100, rows: 30, fromOffset: offPrev, label: 'F11.4-preview' })
  assertSymbolSafety(prevFrame.raw, { mode: 'rendered', forbidBareEmoji: true, label: 'F11.4-symbols' })

  const offEsc = tui.getOutput().length
  tui.sendKeys('\u001b')
  await tui.waitForFrame(
    frame => !frame.plainRows.join('\n').includes('看板娘预览'),
    { fromOffset: offEsc },
  )
})

test('F11.5 /mascot auto switches dynamically to working during active streaming', async t => {
  const { tui } = await setupTuiSession(t, {
    columns: 125,
    rows: 36,
    sessions: [{
      sessionId: 's-f11-5',
      title: 'Mascot Auto',
      events: makeTurnEvents('init', 'F11_AUTO_READY'),
    }],
    behavior: {
      turnDelayMs: 40,
      chunkDelayMs: 85,
      chunks: ['Auto ', 'mascot ', 'streaming ', 'AUTO_STREAM_DONE'],
    },
  })

  await tui.waitForText('F11_AUTO_READY')
  const offAuto = tui.getOutput().length
  tui.sendKeys('/mascot auto\r')
  await tui.waitForText('看板娘：auto', { fromOffset: offAuto })

  const seqRun = tui.getUpdateSeq()
  tui.sendKeys('trigger auto working\r')
  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return RUNNING_TELEMETRY_RE.test(joined) && /mood\s+认真干活/.test(joined)
  }, { fromSeq: seqRun, label: 'F11.5-running' })
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('AUTO_STREAM_DONE'),
    { fromSeq: seqRun, label: 'F11.5-done' },
  )
})

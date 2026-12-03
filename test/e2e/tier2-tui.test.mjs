// Tier 2 Opaque-Box E2E Tests: Boundary, Error & Corner Cases for TUI Features F6–F11.
// Uses ONLY node:* built-ins and ./harness/* (zero src/* or third-party imports).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnTui } from './harness/tui-runner.mjs'
import {
  visibleWidth,
  stripAnsi,
  parseOsc52,
  assertSymbolSafety,
  assertHtmlXssSafe,
  assertFrameBounds,
  assertJsonSchema,
} from './harness/assertions.mjs'

const RUNNING_TELEMETRY_RE = /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f\u27f3]\s*(?:运行中|工具执行中)/
const SIDEPANEL_LAST_RE = /last\s+(?:\d+(?:\.\d+)?s|\d+ms)/

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function setupTuiTest(t, {
  hostOptions = {},
  sessions = [],
  args = null,
  columns = 100,
  rows = 30,
  configToml,
  env,
  cwd,
  tempDirs = [],
} = {}) {
  const host = await createLoopbackHost(hostOptions)
  let tui = null
  t.after(async () => {
    try {
      if (tui) await tui.close()
    } finally {
      try {
        await host.close()
      } finally {
        for (const dir of tempDirs) {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    }
  })

  for (const spec of sessions) {
    host.seedSession(spec)
  }

  const firstId = sessions[0]?.sessionId ?? sessions[0]?.id
  const cliArgs = args ?? (firstId ? ['open', firstId] : [])
  tui = await spawnTui(cliArgs, {
    base: host.url,
    cookie: host.cookie,
    columns,
    rows,
    ...(configToml !== undefined ? { configToml } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
  })

  return { host, tui }
}

function makeTempDir(prefix = 'dsh-e2e-export-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function runSlash(tui, command) {
  const offset = tui.getOutput().length
  tui.sendKeys(`${command}\r`)
  return offset
}

// ============================================================================
// F6: Context Progress Bar & Streaming Rate/Duration (6 boundary tests)
// ============================================================================

test('F6-T1: missing or zero contextWindow falls back safely without NaN/Infinity', async t => {
  const { host, tui } = await setupTuiTest(t, {
    columns: 130,
    rows: 35,
    sessions: [
      {
        sessionId: 's-f6-zero',
        title: 'Zero Window',
        updatedAt: 2000,
        projections: {
          contextPressure: { projectedTokens: 5000, contextWindow: 0 },
        },
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'F6_ZERO_WINDOW' }] } },
        ],
      },
      {
        sessionId: 's-f6-null',
        title: 'Null Pressure',
        updatedAt: 1000,
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'F6_NULL_PRESSURE' }] } },
        ],
      },
    ],
  })

  // Force null contextPressure on second session snapshot
  host.state.sessions.get('s-f6-null').projections.contextPressure = null

  const frameZero = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_ZERO_WINDOW') && joined.includes('tokens') && joined.includes('?')
  }, { label: 'F6-T1-zero' })
  const plainZero = frameZero.plainRows.join('\n')
  assert.equal(/\bNaN\b|Infinity/i.test(plainZero), false, 'must not render NaN/Infinity')
  assert.equal(/\bctx\b/.test(plainZero), false, 'top bar must omit ctx when contextWindow is 0')
  assert.match(plainZero, /tokens\s+\?/)

  // Switch to null-pressure session and verify identical safe fallback
  const off = await runSlash(tui, '/sessions Null Pressure')
  await tui.waitForText('会话 1 个', { fromOffset: off })
  const seqSwitch = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const frameNull = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_NULL_PRESSURE') && joined.includes('tokens')
  }, { fromSeq: seqSwitch, label: 'F6-T1-null' })
  const plainNull = frameNull.plainRows.join('\n')
  assert.equal(/\bNaN\b|Infinity/i.test(plainNull), false)
  assert.equal(/\bctx\b/.test(plainNull), false)
  assert.match(plainNull, /tokens\s+\?/)
})

test('F6-T2: context overflow (>100%) shows critical high-watermark alert within frame bounds', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 130,
    rows: 35,
    sessions: [
      {
        sessionId: 's-f6-overflow',
        title: 'Overflow Context',
        projections: {
          contextPressure: { projectedTokens: 160000, contextWindow: 128000 },
        },
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_OVERFLOW_BODY' }] } } },
        ],
      },
    ],
  })

  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_OVERFLOW_BODY') && joined.includes('125%') && joined.includes('高水位')
  }, { label: 'F6-T2-overflow' })
  const plain = frame.plainRows.join('\n')
  assert.match(frame.plainRows.slice(0, 3).join('\n'), /ctx\s*125%(?:\s*[\u2588\u2593\u2592\u2591]+)?!?/)
  assert.match(plain, /[\u2593\u2591]+/)
  assert.match(plain, /125% !/)
  assert.match(plain, /(?:160k|160000)\s*\/\s*(?:128k|128000)/)
  assert.ok(plain.includes('高水位'))
})

test('F6-T3: narrow (52x24) and compact (40x24) breakpoints degrade context display gracefully', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 52,
    rows: 24,
    sessions: [
      {
        sessionId: 's-f6-75',
        title: 'Seventy Five',
        updatedAt: 2000,
        projections: {
          contextPressure: { projectedTokens: 75000, contextWindow: 100000 },
        },
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_BREAKPOINT_75' }] } } },
        ],
      },
      {
        sessionId: 's-f6-95',
        title: 'Ninety Five',
        updatedAt: 1000,
        projections: {
          contextPressure: { projectedTokens: 95000, contextWindow: 100000 },
        },
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_BREAKPOINT_95' }] } } },
        ],
      },
    ],
  })

  // At 52x24 (innerCols=50 -> narrow): keeps 75% without bar glyphs
  const frameNarrow = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('F6_BREAKPOINT_75') && /(?:ctx\s*)?75%/.test(joined)
  }, { label: 'F6-T3-narrow-52' })
  const statusNarrow = frameNarrow.plainRows.slice(0, 3).find(r => /(?:ctx\s*)?75%/.test(r))
  assert.ok(statusNarrow)
  assert.equal(/[\u2588\u2593\u2591]/.test(statusNarrow), false, 'narrow top bar must drop bar glyphs')

  // Resize to 40x24 (innerCols=38 -> compact <44): drops non-critical ctx label
  const seqCompact = tui.getUpdateSeq()
  tui.resize(40, 24)
  const frameCompact75 = await tui.waitForScreenFrame(
    f => f.plainRows.length <= 24
      && f.plainRows.every(r => visibleWidth(r) <= 40)
      && f.plainRows.join('\n').includes('F6_BREAKPOINT_75'),
    { fromSeq: seqCompact, label: 'F6-T3-compact-40-75' },
  )
  assert.equal(/\bctx\s+\d+%/.test(frameCompact75.plainRows.join('\n')), false)
  assert.equal(/[\u2588\u2593\u2591]{2,}/.test(frameCompact75.plainRows.slice(0, 3).join('\n')), false)

  // Switch to 95% critical session at 40x24 -> retains 95%!
  const offList = await runSlash(tui, '/sessions Ninety Five')
  await tui.waitForText('会话 1 个', { fromOffset: offList })
  const seq95 = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('F6_BREAKPOINT_95') && /(?:ctx\s*)?95%!/.test(f.plainRows.join('\n')),
    { fromSeq: seq95, label: 'F6-T3-compact-40-95' },
  )
})

test('F6-T4: zero and stalled streaming omits 0c/s and NaN while liveTick updates elapsed time', async t => {
  const { host, tui } = await setupTuiTest(t, {
    columns: 120,
    rows: 35,
    hostOptions: { behavior: { autoRespond: false } },
    sessions: [
      {
        sessionId: 's-f6-stall',
        title: 'Stalled Stream',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_INITIAL_MSG' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('F6_INITIAL_MSG')

  const offPrompt = tui.getOutput().length
  tui.sendKeys('trigger stall\r')
  await tui.waitForText('trigger stall', { fromOffset: offPrompt })

  // Emit turn/start and assistant-stream start with zero text-delta chunks
  const seqStream = tui.getUpdateSeq()
  host.emitSessionFrame('s-f6-stall', {
    type: 'event',
    event: { type: 'turn/start', data: { requestId: 'req-stall', prompt: 'trigger stall' } },
  })
  host.emitSessionFrame('s-f6-stall', {
    type: 'assistant-stream',
    frame: { type: 'start', attemptId: 'att-stall', turn: 1, step: 1 },
  })

  // Wait >1s for liveTick redraw to display elapsed time while streamChars === 0
  const frameZeroChunk = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return RUNNING_TELEMETRY_RE.test(joined) && /\d+\.\ds/.test(joined)
  }, { fromSeq: seqStream, timeoutMs: 5000, label: 'F6-T4-zero-chunk' })
  const plainZero = frameZeroChunk.plainRows.join('\n')
  assert.equal(/\b0\s*c\/s\b/i.test(plainZero), false, 'must not show 0c/s before any delta')
  assert.equal(/\bNaN\b|Infinity/i.test(plainZero), false)

  // Now emit an initial delta and verify rate appears cleanly on subsequent tick
  const seqChunk = tui.getUpdateSeq()
  host.emitSessionFrame('s-f6-stall', {
    type: 'assistant-stream',
    frame: { type: 'chunk', attemptId: 'att-stall', chunk: { type: 'text-delta', text: 'Streaming chunk payload for rate calculation.' } },
  })
  const frameRate = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('Streaming chunk payload') && /\d+\s*c\/s/.test(joined)
  }, { fromSeq: seqChunk, timeoutMs: 5000, label: 'F6-T4-with-chunk' })
  assert.equal(/\bNaN\b|Infinity/i.test(frameRate.plainRows.join('\n')), false)
})

test('F6-T5: post-turn duration is retained on wide screen and suppressed on narrow breakpoint', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 130,
    rows: 35,
    hostOptions: {
      behavior: {
        turnDelayMs: 120,
        chunkDelayMs: 10,
        chunks: ['Stream ', 'completed ', 'cleanly.'],
      },
    },
    sessions: [
      {
        sessionId: 's-f6-post',
        title: 'Post Turn',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_READY' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('F6_READY')
  const seqSend = tui.getUpdateSeq()
  tui.sendKeys('measure turn\r')

  const frameWide = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('Stream completed cleanly.')
      && SIDEPANEL_LAST_RE.test(joined)
      && !RUNNING_TELEMETRY_RE.test(joined)
  }, { fromSeq: seqSend, label: 'F6-T5-wide' })
  const plainWide = frameWide.plainRows.join('\n')
  assert.match(plainWide, SIDEPANEL_LAST_RE)
  assert.match(plainWide, /rate\s+\d+\s+c\/s/)

  // Resize to narrow (52x24 -> innerCols=50): sidepanel last duration is suppressed gracefully
  const seqResize = tui.getUpdateSeq()
  tui.resize(52, 24)
  const frameNarrow = await tui.waitForScreenFrame(
    f => f.plainRows.length <= 24
      && f.plainRows.every(r => visibleWidth(r) <= 52)
      && f.plainRows.join('\n').includes('Stream completed cleanly.')
      && !f.plainRows.join('\n').includes('上下文'),
    { fromSeq: seqResize, label: 'F6-T5-narrow' },
  )
  assert.equal(frameNarrow.plainRows.join('\n').includes('耗时 '), false)
  assert.equal(frameNarrow.plainRows.join('\n').includes('last '), false)
})

test('F6-T6: negative projectedTokens is rejected safely without negative percentages', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f6-neg',
        title: 'Negative Tokens',
        projections: {
          contextPressure: { projectedTokens: -100, contextWindow: 128000 },
        },
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F6_NEGATIVE_TOKENS' }] } } },
        ],
      },
    ],
  })

  const frame100 = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('F6_NEGATIVE_TOKENS'),
    { label: 'F6-T6-100' },
  )
  const plain100 = frame100.plainRows.join('\n')
  assert.equal(/\bctx\b/.test(plain100), false)
  assert.equal(/-\d+%/.test(plain100), false)

  const seqResize = tui.getUpdateSeq()
  tui.resize(130, 35)
  const frame130 = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('tokens') && f.plainRows.join('\n').includes('?'),
    { fromSeq: seqResize, label: 'F6-T6-130' },
  )
  const plain130 = frame130.plainRows.join('\n')
  assert.match(plain130, /tokens\s+\?/)
  assert.equal(/-\d+%/.test(plain130), false)
})

// ============================================================================
// F7: /find Highlighting, Jump & Reset (6 boundary tests)
// ============================================================================

test('F7-T1: /find treats regex metacharacters literally without crashing', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 110,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f7-regex',
        title: 'Regex Meta',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Literal match: arr[0] + fn(a.*b) end' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('arr[0] + fn(a.*b)')
  const offFind = await runSlash(tui, '/find [0] + fn(a.*b)')
  await tui.waitForText('1 条命中', { fromOffset: offFind })

  const seqEsc = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  const frame = await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('1 条命中') && joined.includes('搜索 "[0] + fn(a.*b)" 1/1')
    },
    { fromSeq: seqEsc, label: 'F7-T1' },
  )
  assert.ok(frame.plainRows.join('\n').includes('arr[0] + fn(a.*b)'))
})

test('F7-T2: bare /find shows usage when inactive and clears search when active', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f7-empty',
        title: 'Empty Find',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Findable needle line here' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('Findable needle line')

  // Bare /find with no active search -> usage hint
  const offNoop = await runSlash(tui, '/find')
  await tui.waitForText('用法：/find <关键词>（无参清除高亮）', { fromOffset: offNoop })

  // Start active search, close popup with 1st Esc
  const offSearch = await runSlash(tui, '/find needle')
  await tui.waitForText('1 条命中', { fromOffset: offSearch })
  const seqEsc1 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return !joined.includes('1 条命中') && joined.includes('搜索 "needle" 1/1')
  }, { fromSeq: seqEsc1, label: 'F7-T2-esc1' })

  // Bare /find now clears active search highlight
  const seqClear = tui.getUpdateSeq()
  await runSlash(tui, '/find')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('已清除搜索高亮') && !joined.includes('搜索 "needle"')
    },
    { fromSeq: seqClear, label: 'F7-T2-cleared' },
  )
})

test('F7-T3: /find miss clears prior active search state', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f7-miss',
        title: 'Miss Find',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'alpha line content' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('alpha line content')
  const offHit = await runSlash(tui, '/find alpha')
  await tui.waitForText('1 条命中', { fromOffset: offHit })
  const seqEsc = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return !joined.includes('1 条命中') && joined.includes('搜索 "alpha" 1/1')
  }, { fromSeq: seqEsc, label: 'F7-T3-esc' })

  const seqMiss = tui.getUpdateSeq()
  await runSlash(tui, '/find ZZZ_NO_MATCH_999')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('已加载记录里没找到 "ZZZ_NO_MATCH_999"') && !joined.includes('搜索 "')
    },
    { fromSeq: seqMiss, label: 'F7-T3' },
  )
})

test('F7-T4: two-step Esc dismissal, F3/--next/--prev navigation, and empty jump guard', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 110,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f7-nav',
        title: 'Nav Find',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'first target hit' }] } } },
          { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'second target hit' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('second target hit')

  // Guard when no search is active
  const offGuard = await runSlash(tui, '/find --next')
  await tui.waitForText('当前没有活跃的搜索结果', { fromOffset: offGuard })

  // Search for 2 hits -> popup opens
  const offFind = await runSlash(tui, '/find target')
  await tui.waitForText('2 条命中', { fromOffset: offFind })

  // 1st Esc closes list card while keeping active search highlight (starts at 2/2)
  const seqEsc1 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return !joined.includes('2 条命中') && joined.includes('搜索 "target" 2/2')
    },
    { fromSeq: seqEsc1, label: 'F7-T4-esc1' },
  )

  // F3 jumps to next hit (wraps 2/2 -> 1/2)
  const seqF3 = tui.getUpdateSeq()
  tui.sendKeys('\x1bOR')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('命中 1/2') && joined.includes('搜索 "target" 1/2')
    },
    { fromSeq: seqF3, label: 'F7-T4-f3' },
  )

  // /find --prev jumps back (1/2 -> 2/2)
  const seqPrev = tui.getUpdateSeq()
  await runSlash(tui, '/find --prev')
  await tui.waitForScreenFrame(
    f => {
      const joined = f.plainRows.join('\n')
      return joined.includes('命中 2/2') && joined.includes('搜索 "target" 2/2')
    },
    { fromSeq: seqPrev, label: 'F7-T4-prev' },
  )

  // 2nd Esc clears active search completely
  const seqEsc2 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('搜索 "target"'),
    { fromSeq: seqEsc2, label: 'F7-T4-esc2' },
  )
})

test('F7-T5: switching sessions automatically resets active search state', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f7-s1',
        title: 'Search One',
        updatedAt: 2000,
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 's1 uniqueTerm message' }] } } },
        ],
      },
      {
        sessionId: 's-f7-s2',
        title: 'Search Two',
        updatedAt: 1000,
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 's2 clean message' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('s1 uniqueTerm message')
  const offFind = await runSlash(tui, '/find uniqueTerm')
  await tui.waitForText('1 条命中', { fromOffset: offFind })
  const seqEsc1 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return !joined.includes('1 条命中') && joined.includes('搜索 "uniqueTerm" 1/1')
  }, { fromSeq: seqEsc1, label: 'F7-T5-esc1' })

  const offSessions = await runSlash(tui, '/sessions Search Two')
  await tui.waitForText('会话 1 个', { fromOffset: offSessions })
  const seqSwitch = tui.getUpdateSeq()
  tui.sendKeys('\r')
  const frameSwitched = await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('s2 clean message'),
    { fromSeq: seqSwitch, label: 'F7-T5' },
  )
  assert.equal(frameSwitched.plainRows.join('\n').includes('搜索 "uniqueTerm"'), false)
})

test('F7-T6: /find matches across tool/call arguments and turn/error events', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 120,
    rows: 35,
    sessions: [
      {
        sessionId: 's-f7-events',
        title: 'Tool and Error Search',
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'run check' }] } },
          { seq: 2, type: 'tool/call', data: { callId: 'c-1', name: 'read_file', arguments: '{"path":"secret_dir/file.mjs"}' } },
          { seq: 3, type: 'turn/error', data: { message: 'EACCES_TOKEN' } },
        ],
      },
    ],
  })

  await tui.waitForText('EACCES_TOKEN')

  const offTool = await runSlash(tui, '/find secret_dir')
  await tui.waitForText('1 条命中', { fromOffset: offTool })
  const offJump1 = tui.getOutput().length
  tui.sendKeys('\r')
  await tui.waitForText('已定位到 #2', { fromOffset: offJump1 })

  const offErr = await runSlash(tui, '/find EACCES_TOKEN')
  await tui.waitForText('1 条命中', { fromOffset: offErr })
  const offJump2 = tui.getOutput().length
  tui.sendKeys('\r')
  await tui.waitForText('已定位到 #3', { fromOffset: offJump2 })
})

// ============================================================================
// F8: Numbered Code Blocks, /copy code [N] & Clipboard Fallback (6 boundary tests)
// ============================================================================

test('F8-T1: /copy code out-of-range index and invalid syntax emit warnings without OSC52', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f8-range',
        title: 'Copy Range',
        events: [
          {
            seq: 1,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{
                  type: 'text',
                  text: '```js\nconst a = 1\n```\n\n```js\nconst b = 2\n```',
                }],
              },
            },
          },
        ],
      },
    ],
  })

  await tui.waitForText('const b = 2')

  const off99 = await runSlash(tui, '/copy code 99')
  await tui.waitForText('没有第 99 个代码块（共 2 个）', { fromOffset: off99 })

  const seq0 = tui.getUpdateSeq()
  await runSlash(tui, '/copy code 0')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('用法：/copy code [序号]'),
    { fromSeq: seq0, label: 'F8-T1-zero' },
  )

  const seqAbc = tui.getUpdateSeq()
  await runSlash(tui, '/copy code abc')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('用法：/copy code [序号]'),
    { fromSeq: seqAbc, label: 'F8-T1-abc' },
  )

  assert.equal(tui.getOsc52().length, 0)
})

test('F8-T2: /copy code on prose-only session without code blocks warns cleanly', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f8-none',
        title: 'No Code Blocks',
        events: [
          {
            seq: 1,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'Pure prose paragraph with no fenced code.' }],
              },
            },
          },
        ],
      },
    ],
  })

  await tui.waitForText('Pure prose paragraph')
  const off = await runSlash(tui, '/copy code 1')
  await tui.waitForText('没有可复制的代码块', { fromOffset: off })
  assert.equal(tui.getOsc52().length, 0)
})

test('F8-T3: oversized (>100KB) code block bypasses OSC52 and triggers fallback cleanly', async t => {
  const bigCode = Array.from({ length: 1150 }, () => 'x'.repeat(100)).join('\n') // ~116KB > 48KB MAX_OSC52_BYTES
  assert.ok(Buffer.byteLength(bigCode, 'utf8') > 100 * 1024)

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f8-huge',
        title: 'Oversized Code Block',
        events: [
          {
            seq: 1,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: '```txt\n' + bigCode + '\n```' }],
              },
            },
          },
        ],
      },
    ],
  })

  await tui.waitForText('xxxxxxxxxxxxxxxxxxxx')
  const off = await runSlash(tui, '/copy code 1')
  await tui.waitForText(
    /已复制代码块 \d+B \(系统剪贴板\)|代码块过长（\d+B），超出剪贴板上限/,
    { fromOffset: off },
  )

  // Strictly zero OSC52 escape sequences leaked to stdout for >48KB payload
  assert.equal(tui.getOsc52().length, 0)

  // Verify TUI remains responsive after oversized copy
  const offHelp = await runSlash(tui, '/help')
  await tui.waitForText('帮助', { fromOffset: offHelp })
  tui.sendKeys('\x1b')
})

test('F8-T4: /copy code strips ANSI/OSC/C0 controls while preserving multiline indentation', async t => {
  const dirtyCode = 'function f() {\n\tconst x = "\x1b[31mred\x1b[0m\x1b]0;evil\x07\x00";\n\treturn x;\n}'

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f8-ctrl',
        title: 'Sanitize Code Copy',
        events: [
          {
            seq: 1,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: '```js\n' + dirtyCode + '\n```' }],
              },
            },
          },
        ],
      },
    ],
  })

  await tui.waitForText('function f()')
  const off = await runSlash(tui, '/copy code 1')
  await tui.waitForText(/已复制代码块 \d+B \(OSC52\)/, { fromOffset: off })

  const osc = tui.getOsc52()
  assert.equal(osc.length, 1)
  const copied = osc[0].text
  assert.equal(copied.includes('\x1b'), false, 'must strip ESC')
  assert.equal(copied.includes('\x07'), false, 'must strip BEL')
  assert.equal(copied.includes('\x00'), false, 'must strip NUL')
  assert.equal(copied.includes('[31m'), false, 'must strip CSI sequence')
  assert.equal(copied.includes('0;evil'), false, 'must strip OSC payload')
  assert.ok(copied.includes('red'), 'printable text preserved')
  assert.ok(copied.includes('\n'), 'newlines preserved')
  assert.match(copied, /\n(?:  |\t)return x;/)
})

test('F8-T5: numbered code block headers align with /copy code [N] and report OSC52 channel', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f8-multi',
        title: 'Multi Code Blocks',
        events: [
          {
            seq: 1,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{
                  type: 'text',
                  text: '```js\nconst first = 1\n```\n\n```js\nconst second = 2\n```',
                }],
              },
            },
          },
        ],
      },
    ],
  })

  const frame = await tui.waitForFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('── js · #1 ──') && joined.includes('── js · #2 ──')
  })
  assertFrameBounds(frame.raw, 100, 30, 'F8-T5')

  const off = await runSlash(tui, '/copy code 2')
  await tui.waitForText(/已复制代码块 \d+B \(OSC52\)/, { fromOffset: off })
  const osc = tui.getOsc52()
  assert.equal(osc.length, 1)
  assert.equal(osc[0].text, 'const second = 2')
})

test('F8-T6: Alt+C selects code block badge [已选] and plain /copy copies selected block', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      {
        sessionId: 's-f8-altc',
        title: 'Alt+C Select Block',
        events: [
          {
            seq: 1,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{
                  type: 'text',
                  text: '```js\nconst alpha = 1\n```\n\n```js\nconst beta = 2\n```',
                }],
              },
            },
          },
        ],
      },
    ],
  })

  await tui.waitForText('const beta = 2')

  // 1st Alt+C selects #1/2
  const off1 = tui.getOutput().length
  tui.sendKeys('\x1bc')
  await tui.waitForText('已选代码块 #1/2', { fromOffset: off1 })

  // 2nd Alt+C advances to #2/2
  const off2 = tui.getOutput().length
  tui.sendKeys('\x1bc')
  await tui.waitForText('已选代码块 #2/2', { fromOffset: off2 })
  const frameSel2 = await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('── js · #2 ──') && r.includes('[已选]')),
    { fromOffset: off2 },
  )
  assertFrameBounds(frameSel2.raw, 100, 30, 'F8-T6-selected')

  // Plain /copy copies the selected block #2
  const offCopy = await runSlash(tui, '/copy')
  await tui.waitForText(/已复制代码块 \d+B \(OSC52\)/, { fromOffset: offCopy })
  const osc = tui.getOsc52()
  assert.equal(osc.length, 1)
  assert.equal(osc[0].text, 'const beta = 2')
})

// ============================================================================
// F9: Split Ratio Adjust & Recent Session Switcher (6 boundary tests)
// ============================================================================

test('F9-T1: extreme Ctrl+B < and Ctrl+B > clamp split ratio within MIN_VERTICAL_PANE_WIDTH on 60x24', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 60,
    rows: 24,
    args: ['open', 's-f9-a', 's-f9-b'],
    sessions: [
      { sessionId: 's-f9-a', title: 'Pane A', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F9_PANE_A' }] } } }] },
      { sessionId: 's-f9-b', title: 'Pane B', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F9_PANE_B' }] } } }] },
    ],
  })

  await tui.waitForText('F9_PANE_B')

  // Shrink left pane 10 times; innerCols=58, avail=55, min=20 -> min ratio 20/55 ≈ 36% / 64%
  let seq = tui.getUpdateSeq()
  for (let i = 0; i < 10; i += 1) {
    tui.sendKeys('\x02<')
    await delay(15)
  }
  const frameMin = await tui.waitForScreenFrame(
    f => /分屏比例 \d+% \/ \d+%/.test(f.plainRows.join('\n')),
    { fromSeq: seq, label: 'F9-T1-min' },
  )
  const minMatch = /分屏比例 (\d+)% \/ (\d+)%/.exec(frameMin.plainRows.join('\n'))
  assert.ok(minMatch)
  const minLeftPct = Number(minMatch[1])
  assert.ok(minLeftPct >= 35 && minLeftPct <= 40, `expected clamped min left %, got ${minLeftPct}%`)
  assert.equal(minLeftPct + Number(minMatch[2]), 100)

  // Grow left pane 15 times -> symmetric clamp ≈ 64% / 36%
  seq = tui.getUpdateSeq()
  for (let i = 0; i < 15; i += 1) {
    tui.sendKeys('\x02>')
    await delay(15)
  }
  const frameMax = await tui.waitForScreenFrame(
    f => {
      const m = /分屏比例 (\d+)% \/ (\d+)%/.exec(f.plainRows.join('\n'))
      return Boolean(m && Number(m[1]) >= 60)
    },
    { fromSeq: seq, label: 'F9-T1-max' },
  )
  const maxMatch = /分屏比例 (\d+)% \/ (\d+)%/.exec(frameMax.plainRows.join('\n'))
  assert.ok(maxMatch)
  const maxLeftPct = Number(maxMatch[1])
  assert.ok(maxLeftPct >= 60 && maxLeftPct <= 65, `expected clamped max left %, got ${maxLeftPct}%`)
  assert.equal(maxLeftPct + Number(maxMatch[2]), 100)
})

test('F9-T2: narrow 42x24 terminal refuses split ratio adjustment cleanly', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 42,
    rows: 24,
    args: ['open', 's-f9-na', 's-f9-nb'],
    sessions: [
      { sessionId: 's-f9-na', title: 'Narrow A', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'NA_1' }] } } }] },
      { sessionId: 's-f9-nb', title: 'Narrow B', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'NB_2' }] } } }] },
    ],
  })

  await tui.waitForText('NB_2')
  const off = tui.getOutput().length
  tui.sendKeys('\x02<')
  await tui.waitForText('终端尺寸过小，无法继续调整分屏比例', { fromOffset: off })
  const frame = tui.getLatestFrame({ columns: 42, rows: 24, fromOffset: off })
  assertFrameBounds(frame.raw, 42, 24, 'F9-T2')
})

test('F9-T3: Ctrl+B = resets split ratio back to 50% / 50%', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    args: ['open', 's-f9-ra', 's-f9-rb'],
    sessions: [
      { sessionId: 's-f9-ra', title: 'Reset A', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'RA_1' }] } } }] },
      { sessionId: 's-f9-rb', title: 'Reset B', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'RB_2' }] } } }] },
    ],
  })

  await tui.waitForText('RB_2')
  let off = tui.getOutput().length
  for (let i = 0; i < 4; i += 1) {
    tui.sendKeys('\x02>')
    await delay(20)
  }
  await tui.waitForText('分屏比例 70% / 30%', { fromOffset: off })

  off = tui.getOutput().length
  tui.sendKeys('\x02=')
  await tui.waitForText('分屏比例已重置为 50% / 50%', { fromOffset: off })
})

test('F9-T4: split ratio shortcuts warn cleanly when not in split mode', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      { sessionId: 's-f9-single', title: 'Single Pane', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'SINGLE_ONLY' }] } } }] },
    ],
  })

  await tui.waitForText('SINGLE_ONLY')

  for (const ch of ['<', '>', '=']) {
    const seq = tui.getUpdateSeq()
    tui.sendKeys(`\x02${ch}`)
    await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes('当前未开启分屏'),
      { fromSeq: seq, label: `F9-T4-${ch}` },
    )
  }

  const frame = tui.getScreenFrame({ columns: 100, rows: 30 })
  const plain = frame.plainRows.join('\n')
  assert.equal(plain.includes('左右分屏'), false)
  assert.equal(plain.includes('上下分屏'), false)
})

test('F9-T5: Ctrl+B r MRU switcher handles single-candidate [当前] and zero-candidate empty state', async t => {
  const { host, tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    hostOptions: {
      archivedSessionIds: ['s-f9-arch'],
    },
    sessions: [
      { sessionId: 's-f9-cur', title: 'Current Active', origin: 'loopback', updatedAt: 3000, events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F9_MRU_ACTIVE' }] } } }] },
      { sessionId: 's-f9-sub', title: 'Subagent Hidden', origin: 'subagent', updatedAt: 2000 },
      { sessionId: 's-f9-arch', title: 'Archived Hidden', origin: 'loopback', updatedAt: 1000 },
    ],
  })

  await tui.waitForText('F9_MRU_ACTIVE')

  // (a) Only 1 eligible session (subagent & archived filtered out) -> [当前] in 1-row card
  const off1 = tui.getOutput().length
  tui.sendKeys('\x02r')
  const cardFrame = await tui.waitForFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('最近会话 · 格 1 (1)') && joined.includes('[当前]')
  }, { fromOffset: off1 })
  assert.equal(cardFrame.plainRows.join('\n').includes('Subagent Hidden'), false)
  assert.equal(cardFrame.plainRows.join('\n').includes('Archived Hidden'), false)

  const offEnter = tui.getOutput().length
  tui.sendKeys('\r')
  await tui.waitForText('已切换当前格', { fromOffset: offEnter })

  // (b) Override session/list to return only subagent items -> zero eligible candidates toast
  host.setBehavior({
    onRpc: method => (method === 'session/list'
      ? { items: [{ sessionId: 's-only-sub', origin: 'subagent', updatedAt: Date.now(), projections: { values: { title: 'Only Sub' } } }] }
      : undefined),
  })
  const off2 = tui.getOutput().length
  tui.sendKeys('\x02r')
  await tui.waitForText('没有可切换的最近会话', { fromOffset: off2 })
})

test('F9-T6: /help card and Ctrl+B prefix status hint advertise split ratio and recent keys', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 120,
    rows: 35,
    sessions: [
      { sessionId: 's-f9-help', title: 'Help Hints', events: [{ seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F9_HELP_READY' }] } } }] },
    ],
  })

  await tui.waitForText('F9_HELP_READY')
  const offHelp = await runSlash(tui, '/help')
  await tui.waitForFrame(f => f.plainRows.join('\n').includes('帮助'), { fromOffset: offHelp })
  const offPage = tui.getOutput().length
  tui.sendKeys('\x1b[6~\x1b[6~')
  const helpFrame = await tui.waitForFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('帮助') && joined.includes('Ctrl+B 子键')
  }, { fromOffset: offPage })
  const helpText = helpFrame.plainRows.join('\n')
  assert.ok(helpText.includes('</>|= 比例'))
  assert.ok(helpText.includes('r 最近'))

  const offEsc = tui.getOutput().length
  tui.sendKeys('\x1b')
  await tui.waitForFrame(f => !f.plainRows.join('\n').includes('Ctrl+B 子键'), { fromOffset: offEsc })

  const seqPrefix = tui.getUpdateSeq()
  tui.sendKeys('\x02')
  const prefixFrame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return /(?:ctrl\+B|\u2303B|\^B)/i.test(joined)
      && joined.includes('w 焦点')
      && joined.includes('r 最近')
  }, { fromSeq: seqPrefix, label: 'F9-T6-prefix' })
  assert.match(prefixFrame.plainRows.join('\n'), /(?:ctrl\+B|\u2303B|\^B)/i)
})

// ============================================================================
// F10: Multi-Format /export (6 boundary tests)
// ============================================================================

test('F10-T1: HTML export escapes XSS payloads across title, messages, code blocks, and tool args', async t => {
  const tmpExportDir = makeTempDir('dsh-e2e-f10-xss-')
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(2)>',
    '<svg/onload=alert(3)>',
    '[click](javascript:alert(4))',
  ]

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    cwd: tmpExportDir,
    tempDirs: [tmpExportDir],
    sessions: [
      {
        sessionId: 's-f10-xss',
        title: `XSS ${payloads[0]}`,
        cwd: tmpExportDir,
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: `User ${payloads[1]}` }] } },
          { seq: 2, type: 'tool/call', data: { callId: 'c-xss', name: 'eval_tool', arguments: JSON.stringify({ html: payloads[1] }) } },
          {
            seq: 3,
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{
                  type: 'text',
                  text: `${payloads[2]} and ${payloads[3]}\n\n\`\`\`html\n${payloads[0]}\n\`\`\``,
                }],
              },
            },
          },
        ],
      },
    ],
  })

  await tui.waitForText('<script>alert(1)</script>')
  const off = await runSlash(tui, '/export xss.html --tools')
  await tui.waitForText(/已导出 \[HTML\]：xss\.html/, { fromOffset: off })

  const outFile = path.join(tmpExportDir, 'xss.html')
  assert.equal(fs.existsSync(outFile), true)
  const html = fs.readFileSync(outFile, 'utf8')
  assertHtmlXssSafe(html, payloads, { label: 'F10-T1-html' })
})

test('F10-T2: invalid --format and malformed /export flags fail cleanly without writing files', async t => {
  const tmpExportDir = makeTempDir('dsh-e2e-f10-inv-')

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    cwd: tmpExportDir,
    tempDirs: [tmpExportDir],
    sessions: [
      {
        sessionId: 's-f10-inv',
        title: 'Invalid Export Flags',
        cwd: tmpExportDir,
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F10_INV_READY' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('F10_INV_READY')

  const offPdf = await runSlash(tui, '/export out.txt --format pdf')
  await tui.waitForText('导出失败：不支持的导出格式 "pdf"', { fromOffset: offPdf })

  const offEmptyFmt = await runSlash(tui, '/export --format=')
  await tui.waitForText('用法：/export [文件] [--format md|html|json] [--tools]', { fromOffset: offEmptyFmt })

  const offBogus = await runSlash(tui, '/export --bogus')
  await tui.waitForText('未知选项：--bogus', { fromOffset: offBogus })

  assert.deepEqual(fs.readdirSync(tmpExportDir), [])
})

test('F10-T3: unwritable / blocked output path reports 导出失败 without crashing TUI', async t => {
  const tmpExportDir = makeTempDir('dsh-e2e-f10-badpath-')
  fs.writeFileSync(path.join(tmpExportDir, 'blocker'), 'not-a-directory', 'utf8')

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    cwd: tmpExportDir,
    tempDirs: [tmpExportDir],
    sessions: [
      {
        sessionId: 's-f10-badpath',
        title: 'Blocked Path',
        cwd: tmpExportDir,
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F10_BADPATH_READY' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('F10_BADPATH_READY')
  const off = await runSlash(tui, '/export blocker/out.md')
  await tui.waitForText('导出失败：', { fromOffset: off })

  // TUI stays responsive
  const offHelp = await runSlash(tui, '/help')
  await tui.waitForText('帮助', { fromOffset: offHelp })
  tui.sendKeys('\x1b')
})

test('F10-T4: empty session (0 messages) exports valid JSON schema and HTML empty placeholder', async t => {
  const tmpExportDir = makeTempDir('dsh-e2e-f10-empty-')

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    cwd: tmpExportDir,
    tempDirs: [tmpExportDir],
    sessions: [
      {
        sessionId: 's-f10-empty',
        title: 'Empty Export Session',
        cwd: tmpExportDir,
        events: [],
      },
    ],
  })

  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('\u25cf') && joined.includes('直接输入开始新会话')
  }, { label: 'F10-T4-empty' })

  const offJson = await runSlash(tui, '/export empty.json')
  await tui.waitForText(/已导出 \[JSON\]：empty\.json/, { fromOffset: offJson })

  const offHtml = await runSlash(tui, '/export empty.html')
  await tui.waitForText(/已导出 \[HTML\]：empty\.html/, { fromOffset: offHtml })

  const jsonObj = JSON.parse(fs.readFileSync(path.join(tmpExportDir, 'empty.json'), 'utf8'))
  assertJsonSchema(jsonObj, {
    type: 'object',
    required: ['version', 'sessionId', 'title', 'exportedAt', 'includeTools', 'metadata', 'turns', 'counts'],
    properties: {
      version: { const: 1 },
      sessionId: { const: 's-f10-empty' },
      title: { const: 'Empty Export Session' },
      exportedAt: { type: 'string', minLength: 1 },
      includeTools: { const: false },
      metadata: { type: 'object' },
      turns: { type: 'array', maxItems: 0 },
      counts: {
        type: 'object',
        required: ['user', 'assistant', 'toolCalls', 'toolErrors'],
        properties: {
          user: { const: 0 },
          assistant: { const: 0 },
          toolCalls: { const: 0 },
          toolErrors: { const: 0 },
        },
      },
    },
  }, 'F10-T4-json')

  const html = fs.readFileSync(path.join(tmpExportDir, 'empty.html'), 'utf8')
  assert.ok(html.includes('暂无可导出的消息记录'))
  assertHtmlXssSafe(html, [], { label: 'F10-T4-html' })
})

test('F10-T5: tool-heavy session omits tool events by default and includes them with --tools', async t => {
  const tmpExportDir = makeTempDir('dsh-e2e-f10-tools-')

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    cwd: tmpExportDir,
    tempDirs: [tmpExportDir],
    sessions: [
      {
        sessionId: 's-f10-tools',
        title: 'Tool Heavy Export',
        cwd: tmpExportDir,
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Turn 1 user' }] } },
          { seq: 2, type: 'tool/call', data: { callId: 't1', name: 'read', arguments: '{"path":"a.js"}' } },
          { seq: 3, type: 'tool/call', data: { callId: 't2', name: 'grep', arguments: '{"pattern":"x"}' } },
          { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Turn 1 reply' }] } } },
          { seq: 5, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Turn 2 user' }] } },
          { seq: 6, type: 'tool/call', data: { callId: 't3', name: 'write', arguments: '{"path":"b.js"}' } },
          { seq: 7, type: 'tool/error', data: { error: 'EACCES_WRITE_FAILED' } },
          { seq: 8, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Turn 2 reply' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('Turn 2 reply')

  const offNoTools = await runSlash(tui, '/export no-tools.json')
  await tui.waitForText(/已导出 \[JSON\]：no-tools\.json/, { fromOffset: offNoTools })

  const offWithTools = await runSlash(tui, '/export with-tools.json --tools')
  await tui.waitForText(/已导出 \[JSON\]：with-tools\.json/, { fromOffset: offWithTools })

  const noTools = JSON.parse(fs.readFileSync(path.join(tmpExportDir, 'no-tools.json'), 'utf8'))
  assert.equal(noTools.includeTools, false)
  assert.deepEqual(noTools.counts, { user: 2, assistant: 2, toolCalls: 0, toolErrors: 0 })
  assert.equal(noTools.turns.some(e => e.kind === 'tool_call' || e.kind === 'tool_error'), false)

  const withTools = JSON.parse(fs.readFileSync(path.join(tmpExportDir, 'with-tools.json'), 'utf8'))
  assert.equal(withTools.includeTools, true)
  assert.deepEqual(withTools.counts, { user: 2, assistant: 2, toolCalls: 3, toolErrors: 1 })
  assert.equal(withTools.turns.some(e => e.kind === 'tool_error' && e.error === 'EACCES_WRITE_FAILED'), true)
})

test('F10-T6: /export auto-detects .html, .json, and default .md filename without --format', async t => {
  const tmpExportDir = makeTempDir('dsh-e2e-f10-auto-')

  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    cwd: tmpExportDir,
    tempDirs: [tmpExportDir],
    sessions: [
      {
        sessionId: 'session-autoext1234',
        title: 'Auto Format Detect',
        cwd: tmpExportDir,
        events: [
          { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Hello export' }] } },
          { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Exported body' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('Exported body')

  const offHtml = await runSlash(tui, '/export auto.html')
  await tui.waitForText(/已导出 \[HTML\]：auto\.html/, { fromOffset: offHtml })

  const offJson = await runSlash(tui, '/export auto.json')
  await tui.waitForText(/已导出 \[JSON\]：auto\.json/, { fromOffset: offJson })

  const offMd = await runSlash(tui, '/export')
  await tui.waitForText(/已导出 \[MD\]：dsh-session-autoext1\.md/, { fromOffset: offMd })

  const html = fs.readFileSync(path.join(tmpExportDir, 'auto.html'), 'utf8')
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assertHtmlXssSafe(html, [], { label: 'F10-T6-html' })

  const jsonObj = JSON.parse(fs.readFileSync(path.join(tmpExportDir, 'auto.json'), 'utf8'))
  assert.equal(jsonObj.version, 1)
  assert.equal(jsonObj.counts.user, 1)
  assert.equal(jsonObj.counts.assistant, 1)

  const md = fs.readFileSync(path.join(tmpExportDir, 'dsh-session-autoext1.md'), 'utf8')
  assert.ok(md.startsWith('# Auto Format Detect'))
  assert.ok(md.includes('Exported body'))
})

// ============================================================================
// F11: Extended Whale-Girl/Cat Sprites & /mascot (6 boundary tests)
// ============================================================================

test('F11-T1: invalid /mascot pose and preview error feedback preserve active idle pose', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    sessions: [
      { sessionId: 's-f11-err', title: 'Mascot Error', events: [] },
    ],
  })

  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('\u25cf') && joined.includes('直接输入开始新会话')
  }, { label: 'F11-T1-init' })

  const offPose = await runSlash(tui, '/mascot dragon')
  await tui.waitForText('用法：/mascot [auto|idle|slacking|working|duo|list|preview]', { fromOffset: offPose })

  const offPreview = await runSlash(tui, '/mascot preview dragon')
  await tui.waitForText('未知看板娘姿态：dragon', { fromOffset: offPreview })

  const frame = tui.getScreenFrame({ columns: 100, rows: 30 })
  assert.ok(frame.plainRows.join('\n').includes('直接输入开始新会话'))
})

test('F11-T2: narrow 36x20 and 50x24 terminals render mascot poses and previews without overflow', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 36,
    rows: 20,
    sessions: [
      { sessionId: 's-f11-narrow', title: 'Narrow Mascot', events: [] },
    ],
  })

  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('\u25cf') && joined.includes('直接输入开始新会话')
  }, { label: 'F11-T2-36-idle' })

  const seqWork36 = tui.getUpdateSeq()
  await runSlash(tui, '/mascot working')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('全力推进中'),
    { fromSeq: seqWork36, label: 'F11-T2-36-working' },
  )

  const seqDuo36 = tui.getUpdateSeq()
  await runSlash(tui, '/mascot duo')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('贴贴互动中'),
    { fromSeq: seqDuo36, label: 'F11-T2-36-duo' },
  )

  const seqPrev36 = tui.getUpdateSeq()
  await runSlash(tui, '/mascot preview duo')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('看板娘预览'),
    { fromSeq: seqPrev36, label: 'F11-T2-36-preview' },
  )
  const seqEsc36 = tui.getUpdateSeq()
  tui.sendKeys('\x1b')
  await tui.waitForScreenFrame(
    f => !f.plainRows.join('\n').includes('看板娘预览'),
    { fromSeq: seqEsc36, label: 'F11-T2-36-esc' },
  )

  // Resize to 50x24 and repeat pose + preview checks
  const seqResize = tui.getUpdateSeq()
  tui.resize(50, 24)
  await tui.waitForScreenFrame(
    f => f.plainRows.length <= 24 && f.plainRows.every(r => visibleWidth(r) <= 50) && f.plainRows.join('\n').includes('贴贴互动中'),
    { fromSeq: seqResize, columns: 50, rows: 24, label: 'F11-T2-50-duo' },
  )

  const seqPrev50 = tui.getUpdateSeq()
  await runSlash(tui, '/mascot preview duo')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('看板娘预览'),
    { fromSeq: seqPrev50, columns: 50, rows: 24, label: 'F11-T2-50-preview' },
  )
})

test('F11-T3: U+FE0E and 1-cell symbol safety holds across all 4 mascot poses and previews', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 120,
    rows: 35,
    sessions: [
      { sessionId: 's-f11-sym', title: 'Symbol Safe Mascot', events: [] },
    ],
  })

  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('\u25cf') && joined.includes('直接输入开始新会话')
  }, { label: 'F11-T3-init' })

  const expectedCaptions = {
    idle: /直接输入开始新会话/,
    slacking: /摸鱼打盹中/,
    working: /全力推进中/,
    duo: /鲸鱼娘 \u2665\uFE0E? 哈基米 贴贴互动中/,
  }

  for (const pose of ['idle', 'slacking', 'working', 'duo']) {
    const seqPose = tui.getUpdateSeq()
    await runSlash(tui, `/mascot ${pose}`)
    const emptyFrame = await tui.waitForScreenFrame(
      f => expectedCaptions[pose].test(f.plainRows.join('\n')),
      { fromSeq: seqPose, label: `F11-T3-empty-${pose}` },
    )
    assertSymbolSafety(emptyFrame.rows.join('\n'), {
      mode: 'rendered',
      forbidBareEmoji: true,
      label: `F11-T3-empty-${pose}`,
    })

    const seqPrev = tui.getUpdateSeq()
    await runSlash(tui, `/mascot preview ${pose}`)
    const prevFrame = await tui.waitForScreenFrame(
      f => f.plainRows.join('\n').includes(`(${pose})`),
      { fromSeq: seqPrev, label: `F11-T3-preview-${pose}` },
    )
    assertSymbolSafety(prevFrame.rows.join('\n'), {
      mode: 'rendered',
      forbidBareEmoji: true,
      label: `F11-T3-preview-${pose}`,
    })

    const seqEsc = tui.getUpdateSeq()
    tui.sendKeys('\x1b')
    await tui.waitForScreenFrame(
      f => !f.plainRows.join('\n').includes('看板娘预览'),
      { fromSeq: seqEsc, label: `F11-T3-esc-${pose}` },
    )
  }
})

test('F11-T4: /mascot auto dynamically switches sidepanel mood to 认真干活 during streaming turn', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 130,
    rows: 35,
    hostOptions: {
      behavior: {
        turnDelayMs: 450,
        chunkDelayMs: 80,
        chunks: ['Working ', 'hard ', 'now!'],
      },
    },
    sessions: [
      {
        sessionId: 's-f11-auto',
        title: 'Mascot Auto',
        events: [
          { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'F11_AUTO_READY' }] } } },
        ],
      },
    ],
  })

  await tui.waitForText('F11_AUTO_READY')
  const seqAuto = tui.getUpdateSeq()
  tui.sendKeys('/mascot auto\r')
  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('看板娘：auto (自动联动)') && f.plainRows.join('\n').includes('看板娘'),
    { fromSeq: seqAuto, label: 'F11-T4-auto' },
  )

  const seqPrompt = tui.getUpdateSeq()
  tui.sendKeys('go work\r')
  const runningFrame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return RUNNING_TELEMETRY_RE.test(joined) && joined.includes('认真干活')
  }, { fromSeq: seqPrompt, label: 'F11-T4-running' })
  assert.match(runningFrame.plainRows.join('\n'), /mood\s+认真干活/)

  await tui.waitForScreenFrame(
    f => f.plainRows.join('\n').includes('Working hard now!'),
    { fromSeq: seqPrompt, label: 'F11-T4-done' },
  )
})

test('F11-T5: default idle mode preserves Golden Frame 4 empty baseline (31 leading spaces) and omits sidepanel mascot', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 80,
    rows: 24,
    configToml: 'outerBorder = false\n',
    sessions: [
      { sessionId: 's-f11-golden', title: 'Golden Baseline', events: [] },
    ],
  })

  const frame80 = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('\u25cf') && joined.includes('直接输入开始新会话')
  }, { label: 'F11-T5-80x24' })
  const hintRow = frame80.plainRows.find(r => r.includes('直接输入开始新会话'))
  assert.ok(hintRow)
  const leadingSpaces = hintRow.indexOf('直接输入开始新会话')
  assert.equal(leadingSpaces, 31, `expected 31 leading spaces on Golden Frame 4 row, got ${leadingSpaces}`)

  // Resize to wide 120x35 -> sidepanel renders without 看板娘 section in default idle mode
  const seqWide = tui.getUpdateSeq()
  tui.resize(120, 35)
  const frame120 = await tui.waitForScreenFrame(
    f => f.columns === 120 && f.plainRows.join('\n').includes('上下文') && f.plainRows.join('\n').includes('模型'),
    { fromSeq: seqWide, columns: 120, rows: 35, label: 'F11-T5-120x35' },
  )
  assert.equal(frame120.plainRows.join('\n').includes('看板娘'), false)
})

test('F11-T6: NO_COLOR=1 and TERM=dumb degrade mascot sprites to colorless half-blocks cleanly', async t => {
  const { tui } = await setupTuiTest(t, {
    columns: 100,
    rows: 30,
    env: { NO_COLOR: '1', TERM: 'dumb', COLORTERM: '' },
    sessions: [
      { sessionId: 's-f11-nocolor', title: 'No Color Mascot', events: [] },
    ],
  })

  await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('\u25cf') && joined.includes('直接输入开始新会话')
  }, { label: 'F11-T6-init' })
  const seqPrev = tui.getUpdateSeq()
  await runSlash(tui, '/mascot preview duo')
  const frame = await tui.waitForScreenFrame(f => {
    const joined = f.plainRows.join('\n')
    return joined.includes('看板娘预览') && joined.includes('双人互动')
  }, { fromSeq: seqPrev, label: 'F11-T6' })
  const rawJoined = frame.rows.join('\n')

  // Must emit zero foreground/background SGR color codes (only match 'm'-terminated SGR sequences)
  assert.equal(/\x1b\[(?:[0-9;]*;)?(?:38|48);[25];[0-9;]*m|\x1b\[(?:[0-9;]*;)?(?:3[0-7]|4[0-7]|9[0-7]|10[0-7])(?:;[0-9;]*)*m/.test(rawJoined), false)
  // Must retain half-block pixel geometry
  assert.match(frame.plainRows.join('\n'), /[\u2580\u2584\u2588]/)
})

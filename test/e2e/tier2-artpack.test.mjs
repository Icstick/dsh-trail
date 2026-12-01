// Tier 2 opaque-box E2E tests for Feature F12 (built-in runtime artPack visual styles).
// Covers validation errors, narrow/wide frame bounds, capability degradation,
// symbol safety, and live `/artpack` switching.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import {
  assertFrameBounds,
  assertSymbolSafety,
} from './harness/assertions.mjs'
import { createLoopbackHost } from './harness/loopback-host.mjs'
import {
  REPO_ROOT,
  runCli,
  spawnTui,
} from './harness/tui-runner.mjs'

const ENTRY = path.join(REPO_ROOT, 'src', 'main.mjs')
const PACKS = ['engineering', 'atelier']

function inspectSgrColors(rawText) {
  let hasColor = false
  let hasTruecolor = false
  let hasAnsi256 = false
  const sgrRe = /\x1b\[([0-9;]*)m/g
  let match

  while ((match = sgrRe.exec(String(rawText ?? ''))) !== null) {
    if (!match[1]) continue
    const params = match[1].split(';').map(part => (part === '' ? 0 : Number(part)))
    for (let i = 0; i < params.length; i += 1) {
      const p = params[i]
      if (p === 38 || p === 48) {
        hasColor = true
        if (params[i + 1] === 2) {
          hasTruecolor = true
          i += 4
          continue
        }
        if (params[i + 1] === 5) {
          hasAnsi256 = true
          i += 2
          continue
        }
      } else if ((p >= 30 && p <= 37) || (p >= 40 && p <= 47) || (p >= 90 && p <= 97) || (p >= 100 && p <= 107)) {
        hasColor = true
      }
    }
  }

  return { hasColor, hasTruecolor, hasAnsi256 }
}

test('F12-T1: invalid artPack in config.toml fails cleanly with explicit schema diagnostic', async () => {
  const bad = await runCli(['list'], {
    entry: ENTRY,
    configToml: 'artPack = "vaporwave"\n',
  })
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /config: artPack/)
})

test('F12-T2: narrow 50x24 frame bounds hold for /home and active session across engineering and atelier', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-narrow-art',
    title: 'Narrow ArtPack Session',
    projections: {
      contextPressure: { projectedTokens: 45000, contextWindow: 128000 },
    },
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '测试窄屏 50x24 art-pack 边界' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c-narrow-1', name: 'read', arguments: '{"path":"src/ui/theme.mjs"}' } },
      { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-narrow-1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'NARROW_ART_REPLY\n```js\nconst narrowOk = true\n```' }] } } },
    ],
  })

  for (const pack of PACKS) {
    const configToml = `artPack = "${pack}"\n`
    const homeTui = await spawnTui([], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 50,
      rows: 24,
    })
    try {
      await homeTui.waitForText('继续最近会话')
      const homeFrame = homeTui.getLatestFrame({ columns: 50, rows: 24, label: `${pack}-home-50x24` })
      const homePlain = homeFrame.plainRows.join('\n')
      assert.ok(homePlain.includes('主菜单') || homePlain.includes('继续最近会话'))
    } finally {
      await homeTui.close()
    }

    const sessionTui = await spawnTui(['open', 's-narrow-art'], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 50,
      rows: 24,
    })
    try {
      await sessionTui.waitForText('NARROW_ART_REPLY')
      const sessionFrame = sessionTui.getLatestFrame({ columns: 50, rows: 24, label: `${pack}-session-50x24` })
      const sessionPlain = sessionFrame.plainRows.join('\n')
      assert.ok(sessionPlain.includes('NARROW_ART_REPLY'))
      assert.ok(sessionPlain.includes('narrowOk'))
    } finally {
      await sessionTui.close()
    }
  }
})

test('F12-T3: wide 160x45 frame bounds, empty welcome, sidepanel & distinct styling across engineering and atelier', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-empty-art',
    title: 'Empty ArtPack Session',
    projections: { contextPressure: { projectedTokens: 12000, contextWindow: 128000 } },
    events: [],
  })

  host.seedSession({
    sessionId: 's-wide-art',
    title: 'Wide ArtPack Session',
    projections: {
      contextPressure: { projectedTokens: 64000, contextWindow: 128000 },
      tokenUsage: { inputTokens: 32000, outputTokens: 32000 },
    },
    events: [
      { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 验证 art-pack 宽屏视觉\nnext: 对比两套风格渲染差异' }] }] } },
      { seq: 2, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '请展示卡片、代码块与侧栏' }] } },
      { seq: 3, type: 'tool/call', data: { callId: 'c-wide-1', name: 'grep_search', arguments: '{"query":"SEMANTIC_ROLES"}' } },
      { seq: 4, type: 'tool/result', data: { message: { toolCallId: 'c-wide-1', isError: false, content: [{ type: 'text', text: 'matched 1 file' }] } } },
      { seq: 5, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'WIDE_ART_READY\n\n> 引用块样式检查\n\n```js\nconst artPackCheck = true\n```' }] } } },
    ],
  })

  const emptyFrames = []
  const activeFrames = []

  for (const pack of PACKS) {
    const configToml = `artPack = "${pack}"\n`

    const emptyTui = await spawnTui(['open', 's-empty-art'], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 160,
      rows: 45,
    })
    try {
      await emptyTui.waitForText('直接输入开始新会话')
      emptyFrames.push(emptyTui.getLatestFrame({ columns: 160, rows: 45, label: `${pack}-empty-160x45` }).raw)
    } finally {
      await emptyTui.close()
    }

    const activeTui = await spawnTui(['open', 's-wide-art'], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 160,
      rows: 45,
    })
    try {
      await activeTui.waitForText('WIDE_ART_READY')
      const frame = activeTui.getLatestFrame({ columns: 160, rows: 45, label: `${pack}-active-160x45` })
      const plain = frame.plainRows.join('\n')
      assert.ok(plain.includes('验证 art-pack 宽屏视觉'))
      assert.ok(plain.includes('artPackCheck'))
      assert.ok(plain.includes('50%'))
      activeFrames.push(frame.raw)
    } finally {
      await activeTui.close()
    }
  }

  assert.notEqual(emptyFrames[0], emptyFrames[1])
  assert.notEqual(activeFrames[0], activeFrames[1])
})

test('F12-T4: NO_COLOR, ansi256, and truecolor capability degradation across dark and light themes', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-cap-art',
    title: 'Capability Matrix Session',
    projections: { contextPressure: { projectedTokens: 32000, contextWindow: 128000 } },
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '测试颜色分级降级' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c-cap-1', name: 'read', arguments: '{"path":"package.json"}' } },
      { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-cap-1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 4, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'COLOR_MATRIX_READY\n```js\nconst themeProbe = 42\n```' }] } } },
    ],
  })

  const themes = ['midnight', 'paper-light']
  const capabilities = [
    { name: 'NO_COLOR', term: 'xterm-256color', colorterm: '', env: { NO_COLOR: '1', WT_SESSION: null, TERM_PROGRAM: null } },
    { name: 'ansi256', term: 'xterm-256color', colorterm: '', env: { WT_SESSION: null, TERM_PROGRAM: null } },
    { name: 'truecolor', term: 'xterm-256color', colorterm: 'truecolor', env: { WT_SESSION: null, TERM_PROGRAM: null } },
  ]

  for (const pack of PACKS) {
    for (const theme of themes) {
      for (const cap of capabilities) {
        const label = `${pack}-${theme}-${cap.name}`
        const tui = await spawnTui(['open', 's-cap-art'], {
          entry: ENTRY,
          base: host.url,
          cookie: host.cookie,
          columns: 100,
          rows: 30,
          term: cap.term,
          colorterm: cap.colorterm,
          configToml: `theme = "${theme}"\nartPack = "${pack}"\n`,
          env: cap.env,
        })
        try {
          await tui.waitForText('COLOR_MATRIX_READY')
          const frame = tui.getLatestFrame({ columns: 100, rows: 30, label })
          const sgr = inspectSgrColors(frame.raw)
          if (cap.name === 'NO_COLOR') {
            assert.equal(sgr.hasColor, false, `${label}: NO_COLOR=1 must emit zero SGR color`)
          } else if (cap.name === 'ansi256') {
            assert.equal(sgr.hasTruecolor, false, `${label}: ansi256 must not emit 38;2/48;2`)
            assert.equal(sgr.hasColor, true, `${label}: ansi256 must emit SGR color`)
          } else {
            assert.equal(sgr.hasColor, true, `${label}: truecolor must emit SGR color`)
            assert.equal(sgr.hasTruecolor, true, `${label}: truecolor must emit 38;2/48;2`)
          }
        } finally {
          await tui.close()
        }
      }
    }
  }
})

test('F12-T5: U+FE0E and 1-cell symbol safety holds in live rendered frames across engineering and atelier', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({ sessionId: 's-sym-empty', title: 'Symbol Empty Session', events: [] })
  host.seedSession({
    sessionId: 's-sym-tools',
    title: 'Symbol Tool Session',
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '检查符号安全' }] } },
      { seq: 2, type: 'tool/call', data: { callId: 'c-sym-1', name: 'run_shell', arguments: '{"cmd":"echo ok"}' } },
      { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'c-sym-1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 4, type: 'turn/error', data: { message: 'SYMBOL_CHECK_ERROR' } },
      { seq: 5, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'SYMBOL_SESSION_READY\n\n# Heading\n\n- bullet\n\n```js\nconst safe = true\n```' }] } } },
    ],
  })

  for (const pack of PACKS) {
    const configToml = `artPack = "${pack}"\n`

    const homeTui = await spawnTui([], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 100,
      rows: 30,
    })
    try {
      await homeTui.waitForText('继续最近会话')
      const frame = homeTui.getLatestFrame({ columns: 100, rows: 30, label: `${pack}-home-sym` })
      assertSymbolSafety(frame.raw, { mode: 'rendered', forbidBareEmoji: true, label: `${pack}-home` })
    } finally {
      await homeTui.close()
    }

    const emptyTui = await spawnTui(['open', 's-sym-empty'], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 120,
      rows: 35,
    })
    try {
      await emptyTui.waitForText('直接输入开始新会话')
      const off = emptyTui.getOutput().length
      emptyTui.sendKeys('/mascot preview duo\r')
      await emptyTui.waitForText('Esc 关闭', { fromOffset: off })
      const frame = emptyTui.getLatestFrame({ columns: 120, rows: 35, label: `${pack}-empty-mascot-sym` })
      assertSymbolSafety(frame.raw, { mode: 'rendered', forbidBareEmoji: true, label: `${pack}-empty-mascot` })
    } finally {
      await emptyTui.close()
    }

    const toolTui = await spawnTui(['open', 's-sym-tools'], {
      entry: ENTRY,
      base: host.url,
      cookie: host.cookie,
      configToml,
      columns: 120,
      rows: 35,
    })
    try {
      await toolTui.waitForText('SYMBOL_SESSION_READY')
      const frame = toolTui.getLatestFrame({ columns: 120, rows: 35, label: `${pack}-tools-sym` })
      assertSymbolSafety(frame.raw, { mode: 'rendered', forbidBareEmoji: true, label: `${pack}-tools` })
    } finally {
      await toolTui.close()
    }
  }
})

test('F12-T6: interactive /artpack picker list and unknown value rejection work inside session', async t => {
  const host = await createLoopbackHost()
  t.after(() => host.close())

  host.seedSession({
    sessionId: 's-art-cmd',
    title: 'ArtPack Command Session',
    events: [
      { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'CMD_ART_READY' }] } } },
    ],
  })

  const tui = await spawnTui(['open', 's-art-cmd'], {
    entry: ENTRY,
    base: host.url,
    cookie: host.cookie,
    columns: 100,
    rows: 30,
  })
  t.after(() => tui.close())

  await tui.waitForText('CMD_ART_READY')

  const badOff = tui.getOutput().length
  tui.sendKeys('/artpack nope\r')
  await tui.waitForText('未知视觉风格', { fromOffset: badOff })

  const listOff = tui.getOutput().length
  tui.sendKeys('/artpack\r')
  const pickerFrame = await tui.waitForFrame(
    f => f.plainRows.join('\n').includes('视觉风格 (3)'),
    { fromOffset: listOff },
  )
  assertFrameBounds(pickerFrame.raw, 100, 30, 'artpack-picker-list')
  tui.sendKeys('\u001b[B\r') // select engineering
  const switchedFrame = await tui.waitForFrame(
    f => f.plainRows.some(r => r.includes('已切换视觉风格：engineering')),
    { fromOffset: listOff },
  )
  assertFrameBounds(switchedFrame.raw, 100, 30, 'artpack-picker-switched')
})

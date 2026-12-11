// Runtime visual style (`artPack = "default" | "engineering" | "atelier"`) unit & matrix verification suite.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  ART_PACKS,
  ART_PACK_OPTIONS,
  isValidArtPack,
  normalizeArtPack,
  artPackOf,
  applyArtPackTokens,
} from '../src/ui/art-pack.mjs'
import { COMMANDS, completionFor } from '../src/ui/commands.mjs'
import { runCommand } from '../src/ui/commands-run.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createDetails } from '../src/ui/detail.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createToast } from '../src/ui/toast.mjs'
import { createPendingLayer } from '../src/ui/pending-layer.mjs'
import { buildUnits, createFoldState, resolveContextPressure } from '../src/ui/view.mjs'
import { buildThemeSig } from '../src/ui/view-cache.mjs'
import { renderEmptySessionArt, renderMascotPreview } from '../src/ui/ascii-art.mjs'
import { buildMenuPage } from '../src/cli/home-pages.mjs'
import { renderHomeFrame } from '../src/cli/home-render.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { createPending } from '../src/session/pending.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..')

const SELECTOR = '\uFE0E'
const RISKY = ['\u2699', '\u2696', '\u2726', '\u2716']

function inspectSgr(raw) {
  let hasColor = false
  let hasTruecolor = false
  let hasChromatic = false
  const sgrRe = /\x1b\[([0-9;]*)m/g
  let m
  while ((m = sgrRe.exec(String(raw ?? ''))) !== null) {
    if (!m[1]) continue
    const params = m[1].split(';').map(x => (x === '' ? 0 : Number(x)))
    for (let i = 0; i < params.length; i += 1) {
      const p = params[i]
      if (p === 38 || p === 48) {
        hasColor = true
        hasChromatic = true
        if (params[i + 1] === 2) { hasTruecolor = true; i += 4 }
        else if (params[i + 1] === 5) { i += 2 }
      } else if ((p >= 30 && p <= 37) || (p >= 40 && p <= 47) || (p >= 90 && p <= 97) || (p >= 100 && p <= 107)) {
        hasColor = true
        hasChromatic = true
      }
    }
  }
  return { hasColor, hasTruecolor, hasChromatic }
}

function assertCleanControlsAndSymbols(raw, label, { theme, cap }) {
  const str = String(raw ?? '')
  assert.equal(str.includes('NaN'), false, `${label}: unexpected NaN`)
  assert.equal(str.includes('undefined'), false, `${label}: unexpected undefined`)

  const plain = stripAnsi(str)
  assert.equal(plain.includes('\x1b'), false, `${label}: unclosed/stray ESC sequence`)

  for (const glyph of RISKY) {
    let at = plain.indexOf(glyph)
    while (at !== -1) {
      assert.equal(plain[at + 1], SELECTOR, `${label}: bare glyph ${glyph} missing U+FE0E`)
      at = plain.indexOf(glyph, at + 1)
    }
  }
  for (const ch of plain) {
    const cp = ch.codePointAt(0)
    if (cp === 0x1f4c1) continue // 📁 Files tab icon from v0.7.0 spec
    assert.equal(cp >= 0x1f300 && cp <= 0x1faff, false, `${label}: supplementary emoji U+${cp.toString(16)}`)
  }

  const sgr = inspectSgr(str)
  if (cap === 'none') {
    assert.equal(sgr.hasColor, false, `${label}: NO_COLOR/none must emit 0 color SGR`)
  } else if (theme === 'mono') {
    assert.equal(sgr.hasChromatic, false, `${label}: mono must emit 0 chromatic SGR`)
  } else if (cap === 'ansi256') {
    assert.equal(sgr.hasTruecolor, false, `${label}: ansi256 must emit 0 truecolor 38;2/48;2 sequences`)
  }
}

function assertScreenFrameBounds(rawText, cols, rows, label, opts) {
  const withoutCursor = rawText.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '')
  const body = withoutCursor.replace(/^(?:\x1b\]2;[^\x07]*\x07)*\x1b\[H/u, '')
  const frameRows = body.split('\r\n')
  assert.ok(frameRows.length <= rows, `${label}: rows ${frameRows.length} > ${rows}`)
  for (let i = 0; i < frameRows.length; i += 1) {
    const row = frameRows[i]
    const vw = visibleWidth(row)
    assert.ok(vw <= cols, `${label} row ${i}: width ${vw} > ${cols}`)
    assertCleanControlsAndSymbols(row, `${label} row ${i}`, opts)
  }
  return frameRows.map(stripAnsi).join('\n')
}

function makeStream(columns, rows) {
  const chunks = []
  return {
    columns,
    rows,
    write(t) { chunks.push(t); return true },
    get text() { return chunks.join('') },
  }
}

function buildActiveState(pct = 50) {
  const projectedTokens = pct === 92 ? 92000 : 64000
  const contextWindow = pct === 92 ? 100000 : 128000
  const state = createSessionState()
  state.ingest({
    type: 'snapshot',
    header: { id: 'session-art9988', agentPreset: 'engineer', title: '视觉验证会话', cwd: REPO_ROOT },
    projections: {
      values: {
        title: '视觉验证会话',
        contextPressure: { projectedTokens, contextWindow },
        modelSelection: { next: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' } },
        tokenUsage: { outputTokens: 2048 },
      },
    },
    cursor: 5,
    hasMore: false,
    records: [
      {
        event: {
          seq: 1,
          type: 'agent/inbox/spliced',
          data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 验证 art-pack 宽屏视觉\nnext: 校验主题与排版' }] }] },
        },
      },
      {
        event: {
          seq: 2,
          type: 'user/message',
          data: { role: 'user', content: [{ type: 'text', text: '这是一段用于检查自动折行连续竖线保持效果的长中文与英文混合用户消息，确保不会断掉' }] },
        },
      },
      {
        event: {
          seq: 3,
          type: 'tool/call',
          data: { callId: 'c1', name: 'read_file', arguments: '{"path":"src/ui/theme.mjs"}' },
        },
      },
      {
        event: {
          seq: 4,
          type: 'tool/result',
          data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'read_file ok' }] } },
        },
      },
      {
        event: {
          seq: 5,
          type: 'assistant/message',
          data: {
            message: {
              role: 'assistant',
              content: [{
                type: 'text',
                text: '# 主标题\n\n## 次标题\n\n正文与 `inline` [链接](https://example.com)\n\n---\n\n> 引用文本\n\n```js\nconst artPackProbe = 42\n```',
              }],
            },
          },
        },
      },
    ],
  })
  return state
}

function runMatrixForArtPack(artPack) {
  const THEMES = ['midnight', 'nord-mist', 'catppuccin-mocha', 'paper-light', 'violet-frost', 'mono']
  const CAPS = ['truecolor', 'ansi256', 'basic16', 'none']
  const SIZES = [
    { name: 'compact', cols: 32, rows: 16 },
    { name: 'narrow', cols: 50, rows: 24 },
    { name: 'normal-80', cols: 80, rows: 24 },
    { name: 'normal-100', cols: 100, rows: 30 },
    { name: 'wide-145', cols: 145, rows: 40 },
    { name: 'wide-160', cols: 160, rows: 45 },
  ]

  const snapshots = {}

  for (const theme of THEMES) {
    for (const cap of CAPS) {
      const themeObj = createTheme(theme, { capability: cap, artPack })
      const pal = paletteOf(themeObj, cap)
      assert.equal(themeObj.artPack, artPack, `${theme}/${cap} theme.artPack`)
      assert.equal(pal.artPack, artPack, `${theme}/${cap} pal.artPack`)

      for (const sz of SIZES) {
        const labelBase = `${artPack}/${theme}/${cap}/${sz.name}`

        // 1. /home frame
        const connStatus = {
          status: 'connected',
          base: 'http://127.0.0.1:3080',
          sourceLabel: '自动发现',
          totalCount: 3,
          runningCount: 1,
          recentSession: { id: 'session-recent1', title: '最近任务', updatedAt: Date.now() },
          sessions: [{ id: 'session-recent1', title: '最近任务', updatedAt: Date.now() }],
        }
        const page = buildMenuPage('root', { connStatus, config: { theme, artPack }, cwd: REPO_ROOT })
        const homeRendered = renderHomeFrame({
          columns: sz.cols,
          rows: sz.rows,
          mode: 'menu',
          breadcrumb: ['主菜单'],
          version: '0.2.0',
          connStatus,
          busyText: '',
          page,
          selectedIndex: 0,
          scrollOffset: 0,
          pal,
          compact: sz.cols < 44,
          asciiArt: true,
          capability: cap,
        })
        const homeStream = makeStream(sz.cols, sz.rows)
        const homeScreen = new Screen(homeStream)
        homeScreen.draw(homeRendered.lines, {
          input: '',
          prompt: '',
          footer: homeRendered.statusBarText,
          noRule: true,
          palette: pal,
          capability: cap,
          align: 'top',
          cursorRow: homeRendered.cursorRow,
          cursorColumn: homeRendered.cursorColumn,
        })
        const homePlain = assertScreenFrameBounds(homeStream.text, sz.cols, sz.rows, `${labelBase}/home`, { theme, cap })
        assert.ok(homePlain.includes('dsh-trail'), `${labelBase}/home missing dsh-trail`)
        assert.ok(homePlain.includes('已连接'), `${labelBase}/home missing 已连接`)
        assert.ok(homePlain.includes('继续最近会话'), `${labelBase}/home missing 继续最近会话`)

        // 2. Empty session (all poses when cap === 'truecolor', idle otherwise)
        const poses = cap === 'truecolor' && sz.name === 'normal-100' ? ['idle', 'slacking', 'working', 'duo'] : ['idle']
        for (const pose of poses) {
          const emptyArt = renderEmptySessionArt(sz.cols, pal, { asciiArt: true, capability: cap, pose })
          const emptyJoined = emptyArt.map(stripAnsi).join('\n')
          assert.ok(emptyJoined.includes('dsh-trail'), `${labelBase}/empty/${pose} missing dsh-trail`)
          if (pose === 'idle') {
            assert.ok(emptyJoined.includes('直接输入开始新会话'), `${labelBase}/empty/${pose} missing 直接输入开始新会话`)
          } else {
            assert.ok(emptyJoined.includes('@ 文件'), `${labelBase}/empty/${pose} missing @ 文件 hint`)
          }
          if (sz.cols >= 30) {
            assert.match(emptyJoined, /[\u2580\u2584\u2588]/, `${labelBase}/empty/${pose} missing half-block sprite`)
          }
          for (const r of emptyArt) {
            assert.ok(visibleWidth(r) <= sz.cols, `${labelBase}/empty/${pose} overflow`)
            assertCleanControlsAndSymbols(r, `${labelBase}/empty/${pose}`, { theme, cap })
          }
        }

        // 3. Active session (50% ctx + running + approval card + toast + sidepanel on wide)
        const activeState = buildActiveState(50)
        const activeStream = makeStream(sz.cols, sz.rows)
        const activeScreen = new Screen(activeStream)
        const keymap = createKeymap()
        const details = createDetails()
        const layers = createLayers()
        const pending = createPending()
        pending.add({
          type: 'waterfall',
          eventId: 'ev-ap',
          agentId: 'session-art9988',
          event: 'approval/request',
          request: { toolName: 'run_shell', callId: 'c-ap', reason: '确认执行验证命令' },
        })
        const toast = createToast(() => {})
        toast.show('已复制代码块', { level: 'success', durationMs: 0, paneIndex: 0 })
        const ui = {
          input: '',
          cursor: 0,
          steer: false,
          completions: [],
          completionIndex: 0,
          folded: createFoldState(),
          anchor: null,
          selectedCodeBlock: { unitId: 'e5', blockIndex: 1 },
        }
        layers.push(createPendingLayer({ pending, ui, panes: [{ sessionId: 'session-art9988' }], settlePending: () => {} }))
        const extra = { connected: true, running: true, turnStartedAt: 1000, streamStartedAt: 1000, streamUpdatedAt: 2000, streamChars: 80, queueSize: 1 }
        const appearance = createAppearanceStore({
          config: { theme, artPack, colorMode: cap, outerBorder: false },
          env: {},
        })
        const panes = createPaneManager({
          initialPanes: [{ sessionId: 'session-art9988', state: activeState, extra, scroll: 0 }],
        })
        const view = createScreenView({
          screen: activeScreen,
          keymap,
          appearance,
          panes,
          layers,
          ui,
          toast,
        })
        view.draw()
        toast.dispose()
        const activePlain = assertScreenFrameBounds(activeStream.text, sz.cols, sz.rows, `${labelBase}/active`, { theme, cap })
        assert.ok(activePlain.includes('[授权]'), `${labelBase}/active missing [授权]`)
        assert.ok(activePlain.includes('⟳ 运行中'), `${labelBase}/active missing ⟳ 运行中`)
        if (sz.cols >= 50) {
          assert.ok(activePlain.includes('50%'), `${labelBase}/active missing 50%`)
        }

        if (cap === 'truecolor' && (theme === 'midnight' || theme === 'paper-light') && (sz.name === 'normal-100' || sz.name === 'wide-160')) {
          snapshots[`${theme}:${sz.name}:home`] = homeStream.text
          snapshots[`${theme}:${sz.name}:empty`] = renderEmptySessionArt(sz.cols, pal, { asciiArt: true, capability: cap, pose: 'idle' }).join('\n')
          snapshots[`${theme}:${sz.name}:active`] = activeStream.text
        }
      }

      // 4. Question card, 92% high-watermark, code block [已选], mascot preview duo
      const qPending = createPending()
      qPending.add({
        type: 'waterfall',
        eventId: 'ev-q',
        agentId: 'session-art9988',
        event: 'user-questions/request',
        request: { questions: [{ id: 'q1', question: '选择方案？', options: [{ label: '方案A' }, { label: '方案B' }] }] },
      })
      const qLines = createPendingLayer({ pending: qPending, ui: { input: '' }, settlePending: () => {} }).lines({ width: 80, palette: pal })
      assert.ok(qLines.map(stripAnsi).join('\n').includes('需要确认'), `${artPack}/${theme}/${cap} missing 需要确认`)
      for (const r of qLines) assertCleanControlsAndSymbols(r, `${artPack}/${theme}/${cap}/question`, { theme, cap })

      const highState = buildActiveState(92)
      assert.equal(resolveContextPressure(highState)?.percent, 92, `${artPack}/${theme}/${cap} resolveContextPressure 92%`)

      const richProcessState = createSessionState()
      richProcessState.ingest({
        type: 'snapshot',
        header: { id: 'session-proc' },
        projections: {},
        cursor: 6,
        hasMore: false,
        records: [
          {
            event: {
              seq: 1,
              type: 'assistant/message',
              data: { message: { content: [{ type: 'reasoning', text: '分析上下文\n第二行' }, { type: 'text', text: '处理中' }] } },
            },
          },
          { event: { seq: 2, type: 'tool/call', time: 1000, data: { callId: 'ce', name: 'edit_file', arguments: { path: 'src/a.mjs', old_string: 'oldA', new_string: 'newA' } } } },
          { event: { seq: 3, type: 'tool/result', time: 1120, data: { message: { toolCallId: 'ce', content: [{ type: 'text', text: 'ok' }] } } } },
          { event: { seq: 4, type: 'job/registered', time: 1200, data: { kind: 'pwsh', label: 'npm test' } } },
          { event: { seq: 5, type: 'subagent/start', time: 1300, data: { name: 'reviewer' } } },
          { event: { seq: 6, type: 'approval/asked', time: 1400, data: { id: 'ap1', toolName: 'bash', reason: 'run check' } } },
        ],
      })
      for (const pStyle of [1, 2, 3]) {
        for (const pWidth of [80, 120]) {
          const pUnits = buildUnits(richProcessState, {
            width: pWidth,
            details: createDetails({ reasoning: 'full', toolResult: 'summary' }).values,
            theme: themeObj,
            capability: cap,
            processStyle: pStyle,
            spin: 0,
            now: 2000,
          })
          for (const u of pUnits) {
            for (const row of u.lines) {
              assert.ok(visibleWidth(row) <= pWidth, `${artPack}/${theme}/${cap}/style${pStyle}/w${pWidth} overflow: ${visibleWidth(row)}`)
              assertCleanControlsAndSymbols(row, `${artPack}/${theme}/${cap}/style${pStyle}/w${pWidth}`, { theme, cap })
            }
          }
        }
      }

      const units = buildUnits(highState, { width: 80, theme: themeObj, capability: cap, codeBlockNumbers: true, selectedCodeBlock: { unitId: 'e5', blockIndex: 1 } })
      const e5PlainLines = units.find(u => u.id === 'e5').lines.map(stripAnsi)
      const e5Plain = e5PlainLines.join('\n')
      assert.ok(e5Plain.includes('\u2500\u2500 js \u00b7 #1 \u2500\u2500'), `${artPack}/${theme}/${cap} missing ── js · #1 ── code block header`)
      assert.ok(e5Plain.includes('[已选]'), `${artPack}/${theme}/${cap} missing [已选] code block header tag`)
      assert.ok(
        e5PlainLines.some(l => l.includes('\u2500\u2500 js \u00b7 #1 \u2500\u2500') && l.includes('[已选]')),
        `${artPack}/${theme}/${cap} [已选] must attach to ── js · #1 ── header line`,
      )

      const preview = renderMascotPreview('duo', 60, pal, { capability: cap })
      assert.ok(preview.map(stripAnsi).join('\n').includes('Esc 关闭'), `${artPack}/${theme}/${cap} missing Esc 关闭`)
      for (const r of preview) {
        assert.ok(visibleWidth(r) <= 60)
        assertCleanControlsAndSymbols(r, `${artPack}/${theme}/${cap}/preview`, { theme, cap })
      }
    }
  }

  return snapshots
}

test('art-pack helpers expose default/engineering/atelier metadata and propagate through theme/palette', () => {
  assert.deepEqual(ART_PACKS, ['default', 'engineering', 'atelier'])
  assert.equal(ART_PACK_OPTIONS.length, 3)
  assert.deepEqual(ART_PACK_OPTIONS.map(o => o.id), ART_PACKS)

  assert.equal(isValidArtPack('default'), true)
  assert.equal(isValidArtPack('engineering'), true)
  assert.equal(isValidArtPack('atelier'), true)
  assert.equal(isValidArtPack('invalid'), false)
  assert.equal(isValidArtPack(123), false)

  assert.equal(normalizeArtPack('engineering-order'), 'engineering')
  assert.equal(normalizeArtPack('whale-cat-atelier'), 'atelier')
  assert.equal(normalizeArtPack('1'), 'engineering')
  assert.equal(normalizeArtPack('2'), 'atelier')
  assert.equal(normalizeArtPack('unknown'), 'default')

  const baseTokens = { brand: '#112233', ok: '#00aa00' }
  assert.deepEqual(applyArtPackTokens('midnight', baseTokens, 'default'), baseTokens)
  const engTokens = applyArtPackTokens('midnight', baseTokens, 'engineering')
  assert.notEqual(engTokens.brand, baseTokens.brand)

  // Legacy preset names alias a canonical preset's token table, so the art-pack
  // overrides have to be reachable through them as well.
  for (const alias of ['default', 'dark', 'light']) {
    const plainAlias = createTheme(alias, { capability: 'truecolor', artPack: 'default' }).values
    const packedAlias = createTheme(alias, { capability: 'truecolor', artPack: 'engineering' }).values
    assert.notDeepEqual(packedAlias, plainAlias, `${alias} theme must pick up the engineering art-pack overrides`)
  }

  for (const pack of ART_PACKS) {
    for (const cap of ['truecolor', 'ansi256', 'basic16', 'none']) {
      const th = createTheme('midnight', { artPack: pack, capability: cap })
      const pal = paletteOf(th, cap)
      assert.equal(th.artPack, pack)
      assert.equal(pal.artPack, pack)
      assert.equal(artPackOf(pal), pack)
      assert.equal(artPackOf(th), pack)
    }
  }
})

test('buildThemeSig follows artPack so switching the pack invalidates cached frames', () => {
  const plain = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const withPack = pack => {
    const pal = { ...plain }
    Object.defineProperty(pal, 'artPack', { value: pack, enumerable: false, configurable: true })
    return buildThemeSig(pal)
  }
  // Identical token values, different pack: the signature still has to change.
  assert.notEqual(withPack('default'), withPack('engineering'))
  assert.notEqual(withPack('engineering'), withPack('atelier'))

  const sigOf = pack => buildThemeSig(
    paletteOf(createTheme('dark', { capability: 'truecolor', artPack: pack }), 'truecolor'),
  )
  assert.notEqual(sigOf('default'), sigOf('engineering'))
})

test('/artpack command supports Tab completion, interactive picker, direct switches, and validation', async () => {
  assert.ok(COMMANDS.some(c => c.name === '/artpack'))
  assert.deepEqual(completionFor('/art').map(c => c.text), ['/artpack'])
  assert.deepEqual(completionFor('/artpack ').map(c => c.text), ['default', 'engineering', 'atelier'])
  assert.deepEqual(completionFor('/artpack e').map(c => c.text), ['engineering'])
  assert.deepEqual(completionFor('/artpack a').map(c => c.text), ['atelier'])

  const notes = []
  let redrawCount = 0
  const ui = { input: '', cursor: 0, completions: [], completionIndex: 0, list: null, popupOverride: null }
  const appearance = createAppearanceStore({ config: { artPack: 'default' } })
  const ctx = {
    ui,
    appearance,
    state: { events: [], pending: [] },
    toast: { show: (msg, opts) => notes.push({ msg, level: opts?.level ?? 'info' }) },
    note: (msg, level) => notes.push({ msg, level }),
    notify: (msg, opts) => notes.push({ msg, level: opts?.level ?? 'info' }),
    redraw: () => { redrawCount += 1 },
  }

  assert.equal(await runCommand('/artpack engineering', ctx), true)
  assert.equal(appearance.artPack, 'engineering')
  assert.match(notes.at(-1).msg, /engineering/)

  assert.equal(await runCommand('/artpack atelier', ctx), true)
  assert.equal(appearance.artPack, 'atelier')
  assert.match(notes.at(-1).msg, /atelier/)

  assert.equal(await runCommand('/artpack bogus', ctx), true)
  assert.equal(appearance.artPack, 'atelier')
  assert.equal(notes.at(-1).level, 'warn')
  assert.match(notes.at(-1).msg, /未知视觉风格/)

  assert.equal(await runCommand('/artpack', ctx), true)
  assert.ok(ui.list && ui.list.rows.length === 3)
  ui.list.rows[0].onEnter() // default
  assert.equal(appearance.artPack, 'default')
  assert.equal(ui.list, null)
  assert.ok(redrawCount >= 4)
})

test('built-in default/engineering/atelier artPacks pass full 6-theme x 4-cap x 6-size render matrix and differ visually', () => {
  const snapsDefault = runMatrixForArtPack('default')
  const snapsEngineering = runMatrixForArtPack('engineering')
  const snapsAtelier = runMatrixForArtPack('atelier')

  for (const key of Object.keys(snapsDefault)) {
    assert.notEqual(snapsEngineering[key], snapsDefault[key], `engineering vs default must differ on ${key}`)
    assert.notEqual(snapsAtelier[key], snapsDefault[key], `atelier vs default must differ on ${key}`)
    assert.notEqual(snapsEngineering[key], snapsAtelier[key], `engineering vs atelier must differ on ${key}`)
  }
})

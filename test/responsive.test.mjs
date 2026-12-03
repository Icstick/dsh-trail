import test from 'node:test'
import assert from 'node:assert/strict'
import { breakpoint, isWide, sidePanelWidth, BREAKPOINTS } from '../src/ui/responsive.mjs'
import { renderTopStatusBar, renderBottomDivider } from '../src/ui/status-bar.mjs'
import { visibleWidth, stripAnsi } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

const state = () => ({
  events: [{ seq: 1 }, { seq: 2 }],
  header: { id: 'session-abcdef12', title: '响应式会话', agentPreset: 'yuki', cwd: '/work/dsh-trail' },
  projections: {
    values: { title: '响应式会话' },
    modelSelection: { lastUsed: { model: 'deepseek-flash' } },
    contextPressure: { projectedTokens: 25, contextWindow: 100 },
  },
  hasMore: true,
})

test('the thresholds split at 60 and 120', () => {
  assert.equal(breakpoint(20), 'narrow')
  assert.equal(breakpoint(59), 'narrow')
  assert.equal(breakpoint(60), 'normal')
  assert.equal(breakpoint(119), 'normal')
  assert.equal(breakpoint(120), 'wide')
  assert.equal(breakpoint(400), 'wide')
})

test('a missing or silly width is narrow', () => {
  assert.equal(breakpoint(0), 'narrow')
  assert.equal(breakpoint(undefined), 'narrow')
  assert.equal(breakpoint(-10), 'narrow')
})

test('the helpers agree with breakpoint', () => {
  assert.equal(isWide(40), breakpoint(40) === 'wide')
  assert.equal(isWide(160), true)
  assert.equal(breakpoint(160), 'wide')
})

test('the side panel only exists at the wide breakpoint', () => {
  assert.equal(sidePanelWidth(80), 0)
  assert.ok(sidePanelWidth(160) > 0)
  assert.ok(sidePanelWidth(400) <= 40, 'the panel is capped')
  assert.ok(sidePanelWidth(120) >= 26, 'the panel has a floor')
})

test('a narrow top bar drops branch and preset while preserving dot, model, and ctx%', () => {
  const [text] = renderTopStatusBar(state(), { connected: true, running: true }, 80, { layout: 'C', branch: 'feat/x' })
  assert.ok(text.includes('●'), 'the connection dot survives a narrow bar: ' + text)
  assert.ok(text.includes('deepseek-flash'), text)
  assert.ok(text.includes('25%'), text)
  assert.equal(text.includes('feat/x'), false, text)
  assert.equal(text.includes('yuki ·'), false, text)
  assert.equal(text.includes('ctx '), false, text)
})

test('Layout C bottom divider keeps the running state even on narrow screens', () => {
  const div = renderBottomDivider(state(), { connected: true, running: true }, 40, { layout: 'C' })
  assert.ok(div.ruleLabel.includes('运行中'), div.ruleLabel)
})

test('a normal top bar carries branch, preset, model, and full ctx bar', () => {
  const [text] = renderTopStatusBar(state(), { connected: true }, 110, { layout: 'C', branch: 'main' })
  assert.ok(text.includes('deepseek-flash'), text)
  assert.ok(text.includes('ctx 25%'), text)
  assert.ok(text.includes('main'), text)
})

test('a narrow top bar still fits the width even with long CJK title and palette', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const longCjkState = { ...state(), header: { ...state().header, title: '中文超长会话标题'.repeat(6) } }
  const [plain] = renderTopStatusBar(longCjkState, { connected: true, running: true }, 40)
  assert.ok(visibleWidth(plain) <= 40, 'status exceeded the width: ' + JSON.stringify(plain))

  const [cjk] = renderTopStatusBar(longCjkState, { connected: true, running: true }, 40, { palette: pal })
  assert.ok(visibleWidth(cjk) <= 40, 'themed CJK status exceeded width: ' + visibleWidth(cjk))
  assert.ok(stripAnsi(cjk).includes('●'))
})

test('renderTopStatusBar and renderBottomDivider stay within width across 40/80/120 cols with CJK and palette', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const longState = {
    ...state(),
    header: { id: 'session-abcdef12', title: '中文长标题响应式验证'.repeat(3), agentPreset: 'yuki', cwd: '/work/dsh-trail' },
  }
  for (const layout of ['B', 'C']) {
    for (const width of [40, 80, 120]) {
      const rows = renderTopStatusBar(longState, { connected: true, running: true, spin: 2 }, width, { layout, palette: pal, branch: 'main' })
      for (const row of rows) {
        assert.ok(visibleWidth(row) <= width, `layout=${layout} w=${width} vw=${visibleWidth(row)}`)
      }
      const div = renderBottomDivider(longState, { connected: true, running: true, spin: 2 }, width, { layout, palette: pal })
      assert.ok(visibleWidth(div.ruleLabel) <= width)
      assert.ok(visibleWidth(div.ruleRight) <= width)
    }
  }
})

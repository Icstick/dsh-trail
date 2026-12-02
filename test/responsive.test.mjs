import test from 'node:test'
import assert from 'node:assert/strict'
import { breakpoint, isWide, sidePanelWidth, BREAKPOINTS } from '../src/ui/responsive.mjs'
import { statusBar } from '../src/ui/view.mjs'
import { visibleWidth, stripAnsi } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

const state = () => ({
  events: [{ seq: 1 }, { seq: 2 }],
  header: { id: 'session-abcdef12', agentPreset: 'yuki' },
  projections: {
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

test('a narrow status bar drops the fields you can infer from the screen', () => {
  const text = statusBar(state(), { connected: true, running: true }, 40)
  assert.ok(text.includes('●'), 'the connection dot survives a narrow bar: ' + text)
  // The identity is the preset; the session id only shows when there is none.
  assert.ok(text.includes('yuki'), text)
  assert.equal(text.includes('abcdef12'), false, text)
  // dropped: event count, model, ctx, more-history
  assert.equal(text.includes('2 条'), false, text)
  assert.equal(text.includes('deepseek-flash'), false, text)
  assert.equal(text.includes('ctx'), false, text)
  assert.equal(text.includes('更多历史'), false, text)
})

test('a narrow status bar keeps the running state', () => {
  const text = statusBar(state(), { connected: true, running: true }, 40)
  assert.ok(text.includes('运行中'), text)
})

test('a normal status bar carries the fields you cannot infer and omits 更多历史', () => {
  const text = statusBar(state(), { connected: true }, 90)
  // The event count and 更多历史 moved out on purpose.
  assert.equal(text.includes('2 条'), false, text)
  assert.ok(text.includes('deepseek-flash'), text)
  assert.ok(text.includes('ctx 25%'), text)
  assert.equal(text.includes('更多历史'), false, text)
})

test('a narrow status bar still fits the width even with CJK notes and palette', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const plain = statusBar(state(), { connected: true, running: true, note: 'x'.repeat(40) }, 40)
  assert.ok(visibleWidth(plain) <= 40, 'status exceeded the width: ' + JSON.stringify(plain))

  const cjk = statusBar(state(), { connected: true, running: true, note: '中文超长通知文本'.repeat(4) }, 40, { palette: pal })
  assert.ok(visibleWidth(cjk) <= 40, 'themed CJK status exceeded width: ' + visibleWidth(cjk))
  assert.ok(stripAnsi(cjk).includes('●'))
})

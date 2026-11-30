import test from 'node:test'
import assert from 'node:assert/strict'
import { HOME_LOGO_LINES, COMPACT_LOGO_LINES, renderHomeBanner, renderEmptySessionArt } from '../src/ui/ascii-art.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

test('HOME_LOGO_LINES and COMPACT_LOGO_LINES use 1-cell safe ASCII within 50 cols', () => {
  for (const line of HOME_LOGO_LINES) {
    assert.ok(visibleWidth(line) <= 50)
    assert.equal(stripAnsi(line), line)
  }
  for (const line of COMPACT_LOGO_LINES) {
    assert.ok(visibleWidth(line) <= 42)
    assert.equal(stripAnsi(line), line)
  }
})

test('renderHomeBanner adapts across widths, disables cleanly, and respects capability=none', () => {
  const palNone = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const wide = renderHomeBanner(90, palNone)
  assert.equal(wide.length, HOME_LOGO_LINES.length)
  for (const line of wide) {
    assert.equal(stripAnsi(line), line)
    assert.ok(visibleWidth(line) <= 90)
  }

  const compact = renderHomeBanner(38, palNone)
  assert.equal(compact.length, COMPACT_LOGO_LINES.length)
  for (const line of compact) assert.ok(visibleWidth(line) <= 38)

  assert.deepEqual(renderHomeBanner(28, palNone), [])
  assert.deepEqual(renderHomeBanner(90, palNone, { asciiArt: false }), [])

  const palColor = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const styled = renderHomeBanner(90, palColor)
  assert.ok(styled.some(l => l.includes('\x1b[')))
  for (const line of styled) assert.ok(visibleWidth(stripAnsi(line)) <= 90)
})

test('renderEmptySessionArt preserves centered welcome text and respects asciiArt=false', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const artLines = renderEmptySessionArt(80, pal, { asciiArt: true })
  const plainArt = artLines.map(stripAnsi)
  const welcome = plainArt.find(l => l.includes('直接输入开始新会话'))
  assert.ok(welcome)
  assert.equal(welcome.match(/^ */)[0].length, 31)
  assert.ok(plainArt.some(l => l.includes('Tab 补全命令')))

  const minimal = renderEmptySessionArt(80, pal, { asciiArt: false }).map(stripAnsi)
  assert.ok(minimal.some(l => l.includes('attach to a running DSH host')))
  assert.equal(minimal.some(l => l.includes('/\\_/\\')), false)
})

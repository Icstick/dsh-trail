import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WORDMARK_LINES,
  COMPACT_WORDMARK_LINES,
  WHALE_GIRL_SPRITE,
  GEMINI_CAT_SPRITE,
  HOME_CHIBI_SPRITE,
  COMPACT_CHIBI_SPRITE,
  COMPACT_CAT_SPRITE,
  WHALE_GIRL_SLACKING_SPRITE,
  GEMINI_CAT_SLACKING_SPRITE,
  WHALE_GIRL_WORKING_SPRITE,
  GEMINI_CAT_WORKING_SPRITE,
  WHALE_GIRL_DUO_SPRITE,
  GEMINI_CAT_DUO_SPRITE,
  MASCOT_DUO_SCENE_SPRITE,
  MASCOT_POSES,
  MASCOT_MODES,
  resolveMascotPose,
  renderPixelSprite,
  renderHomeBanner,
  renderEmptySessionArt,
  renderMascotPreview,
} from '../src/ui/ascii-art.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'

test('pixel sprites and wordmark use strictly 1-cell safe glyphs with uniform dimensions', () => {
  const sprites = [WHALE_GIRL_SPRITE, GEMINI_CAT_SPRITE, HOME_CHIBI_SPRITE, COMPACT_CHIBI_SPRITE]
  for (const sprite of sprites) {
    assert.ok(sprite.width > 0 && sprite.height > 0)
    assert.equal(sprite.height % 2, 0, 'even height ensures clean top/bottom pixel pairs')
    assert.equal(sprite.rows.length, sprite.height)
    for (const row of sprite.rows) {
      assert.equal(row.length, sprite.width)
      for (const ch of row) {
        if (ch === '.') continue
        const rgb = sprite.palette[ch]
        assert.ok(Array.isArray(rgb) && rgb.length === 3, `missing palette entry for ${ch}`)
      }
    }
    const plainRows = renderPixelSprite(sprite, 'none')
    assert.equal(plainRows.length, sprite.height / 2)
    for (const r of plainRows) {
      assert.equal(stripAnsi(r), r)
      assert.equal(visibleWidth(r), r.length, 'must be strictly 1-cell safe')
      assert.equal(visibleWidth(r), sprite.width)
    }
  }

  const wmWidth = visibleWidth(WORDMARK_LINES[0])
  assert.equal(wmWidth, 48)
  for (const line of WORDMARK_LINES) {
    assert.equal(stripAnsi(line), line)
    assert.equal(visibleWidth(line), line.length)
    assert.equal(visibleWidth(line), wmWidth)
  }

  const cwmWidth = visibleWidth(COMPACT_WORDMARK_LINES[0])
  assert.equal(cwmWidth, 33)
  for (const line of COMPACT_WORDMARK_LINES) {
    assert.equal(stripAnsi(line), line)
    assert.equal(visibleWidth(line), line.length)
    assert.equal(visibleWidth(line), cwmWidth)
  }
})

const hasUnclosedSgr = line => {
  const matches = [...line.matchAll(/\x1b\[([0-9;]*)m/g)]
  if (matches.length === 0) return false
  return matches[matches.length - 1][1] !== '0'
}

test('renderPixelSprite degrades cleanly across truecolor, ansi256, basic16, and none', () => {
  const tc = renderPixelSprite(COMPACT_CHIBI_SPRITE, 'truecolor')
  assert.ok(tc.some(l => l.includes('38;2;')))
  for (const l of tc) {
    assert.equal(hasUnclosedSgr(l), false, 'row must close SGR cleanly')
    assert.equal(visibleWidth(stripAnsi(l)), COMPACT_CHIBI_SPRITE.width)
  }

  const c256 = renderPixelSprite(COMPACT_CHIBI_SPRITE, 'ansi256')
  assert.ok(c256.some(l => l.includes('38;5;')))
  assert.equal(c256.some(l => l.includes('38;2;')), false)
  for (const l of c256) {
    assert.equal(hasUnclosedSgr(l), false)
    assert.equal(visibleWidth(stripAnsi(l)), COMPACT_CHIBI_SPRITE.width)
  }

  const c16 = renderPixelSprite(COMPACT_CHIBI_SPRITE, 'basic16')
  assert.ok(c16.some(l => l.includes('\x1b[')))
  assert.equal(c16.some(l => l.includes('38;2;') || l.includes('38;5;')), false)
  for (const l of c16) {
    assert.equal(hasUnclosedSgr(l), false)
    assert.equal(visibleWidth(stripAnsi(l)), COMPACT_CHIBI_SPRITE.width)
  }

  const none = renderPixelSprite(COMPACT_CHIBI_SPRITE, 'none')
  assert.equal(none.some(l => l.includes('\x1b[')), false)
  for (const l of none) assert.equal(visibleWidth(l), COMPACT_CHIBI_SPRITE.width)
})

test('renderHomeBanner adapts across widths, capabilities, and disables cleanly', () => {
  const palNone = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const wideNone = renderHomeBanner(90, palNone, { capability: 'none' })
  assert.equal(wideNone.length, HOME_CHIBI_SPRITE.height / 2)
  assert.ok(wideNone.some(l => l.includes('███▙')))
  assert.ok(wideNone.some(l => l.includes('DeepSeek Harness')))
  for (const line of wideNone) {
    assert.equal(stripAnsi(line), line)
    assert.ok(visibleWidth(line) <= 90)
  }

  const mediumNone = renderHomeBanner(48, palNone, { capability: 'none' })
  assert.equal(mediumNone.length, COMPACT_CHIBI_SPRITE.height / 2)
  assert.ok(mediumNone.some(l => l.includes('█▀▙')))
  for (const line of mediumNone) {
    assert.equal(stripAnsi(line), line)
    assert.ok(visibleWidth(line) <= 48)
  }

  const narrowNone = renderHomeBanner(30, palNone, { capability: 'none' })
  assert.equal(narrowNone.length, COMPACT_CHIBI_SPRITE.height / 2)
  assert.ok(narrowNone.some(l => l.includes('dsh-trail')))
  for (const line of narrowNone) assert.ok(visibleWidth(line) <= 30)

  assert.deepEqual(renderHomeBanner(20, palNone), [])
  assert.deepEqual(renderHomeBanner(90, palNone, { asciiArt: false }), [])

  for (const cap of ['truecolor', 'ansi256', 'basic16']) {
    const palColor = paletteOf(createTheme('midnight', { capability: cap }), cap)
    const styled = renderHomeBanner(90, palColor, { capability: cap })
    assert.equal(styled.length, HOME_CHIBI_SPRITE.height / 2)
    assert.ok(styled.some(l => l.includes('\x1b[')))
    for (const line of styled) {
      assert.equal(hasUnclosedSgr(line), false)
      assert.ok(visibleWidth(stripAnsi(line)) <= 90)
    }

    const styledCompact = renderHomeBanner(40, palColor, { compact: true, capability: cap })
    assert.equal(styledCompact.length, COMPACT_CHIBI_SPRITE.height / 2)
    assert.ok(styledCompact.some(l => l.includes('\x1b[')))
    for (const line of styledCompact) {
      assert.equal(hasUnclosedSgr(line), false)
      assert.ok(visibleWidth(stripAnsi(line)) <= 40)
    }
  }
})

test('renderEmptySessionArt renders Whale-Girl + Gemini Cat on wide panes, Whale-Girl only on medium, and styled fallback when narrow/disabled', () => {
  const palNone = paletteOf(createTheme('midnight', { capability: 'none' }), 'none')
  const palTc = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')

  const expectedWideRows = (WHALE_GIRL_SPRITE.height / 2) + 5
  const wideNone = renderEmptySessionArt(80, palNone, { asciiArt: true, capability: 'none' })
  assert.equal(wideNone.length, expectedWideRows)
  const welcome = wideNone.find(l => l.includes('直接输入开始新会话'))
  assert.ok(welcome)
  assert.equal(welcome.match(/^ */)[0].length, 31)
  assert.ok(wideNone.some(l => l.includes('Tab 补全')))
  for (const line of wideNone) {
    assert.equal(stripAnsi(line), line)
    assert.ok(visibleWidth(line) <= 80)
  }

  // On wide panes (>=62), sprite rows include Whale-Girl (28) + gap (4) + Gemini Cat (26) = 58 cells + left pad
  const expectedDuoWidth = WHALE_GIRL_SPRITE.width + 4 + GEMINI_CAT_SPRITE.width
  const lastSpritePlain = wideNone[WHALE_GIRL_SPRITE.height / 2 - 1]
  const widePad = Math.floor((80 - expectedDuoWidth) / 2)
  assert.equal(visibleWidth(lastSpritePlain.slice(widePad)), expectedDuoWidth)

  const wideStyled = renderEmptySessionArt(80, palTc, { asciiArt: true, capability: 'truecolor' })
  assert.equal(wideStyled.length, expectedWideRows)
  assert.ok(wideStyled.some(l => l.includes('38;2;')))
  for (const line of wideStyled) assert.ok(visibleWidth(stripAnsi(line)) <= 80)

  // Medium width (30..61): Whale-Girl alone (28 cells), no Gemini Cat
  const medium = renderEmptySessionArt(50, palNone, { asciiArt: true, capability: 'none' })
  const medLastSprite = medium[WHALE_GIRL_SPRITE.height / 2 - 1]
  assert.ok(visibleWidth(medLastSprite.trimStart()) <= WHALE_GIRL_SPRITE.width)
  for (const line of medium) assert.ok(visibleWidth(line) <= 50)

  // Short terminal height (e.g., 80x24 outerBorder -> 19 inner rows): drops cleanly to compact 8-row bust + cat (13 lines)
  const shortRows = renderEmptySessionArt(78, palNone, { asciiArt: true, capability: 'none', maxRows: 19 })
  assert.equal(shortRows.length, (HOME_CHIBI_SPRITE.height / 2) + 5)
  assert.ok(shortRows.some(l => l.includes('直接输入开始新会话')))
  for (const line of shortRows) assert.ok(visibleWidth(line) <= 78)

  // Disabled or narrow (<30): minimal centered text without sprites, still palette-styled when colored
  const minimal = renderEmptySessionArt(80, palNone, { asciiArt: false })
  assert.ok(minimal.some(l => l.includes('dsh-trail')))
  assert.ok(minimal.some(l => l.includes('直接输入开始新会话')))
  assert.equal(minimal.some(l => l.includes('\u2580') || l.includes('\u2588')), false)

  const minimalStyled = renderEmptySessionArt(80, palTc, { asciiArt: false, capability: 'truecolor' })
  assert.ok(minimalStyled.some(l => l.includes('\x1b[')))
  for (const line of minimalStyled) assert.ok(visibleWidth(stripAnsi(line)) <= 80)

  const narrow = renderEmptySessionArt(28, palTc, { asciiArt: true, capability: 'truecolor' })
  assert.ok(narrow.some(l => stripAnsi(l).includes('直接输入开始新会话')))
  assert.ok(narrow.some(l => l.includes('\x1b[')))
  for (const line of narrow) assert.ok(visibleWidth(stripAnsi(line)) <= 28)
})

test('extended mascot sprites are even-height, uniform-width, palette-valid, and 1-cell safe across all capabilities', () => {
  const newSprites = [
    COMPACT_CAT_SPRITE,
    WHALE_GIRL_SLACKING_SPRITE,
    GEMINI_CAT_SLACKING_SPRITE,
    WHALE_GIRL_WORKING_SPRITE,
    GEMINI_CAT_WORKING_SPRITE,
    WHALE_GIRL_DUO_SPRITE,
    GEMINI_CAT_DUO_SPRITE,
    MASCOT_DUO_SCENE_SPRITE,
  ]
  for (const sprite of newSprites) {
    assert.ok(sprite.width > 0 && sprite.height > 0)
    assert.equal(sprite.height % 2, 0)
    assert.equal(sprite.rows.length, sprite.height)
    for (const row of sprite.rows) {
      assert.equal(row.length, sprite.width)
      for (const ch of row) {
        if (ch === '.') continue
        const rgb = sprite.palette[ch]
        assert.ok(Array.isArray(rgb) && rgb.length === 3, `missing palette key ${ch}`)
      }
    }
    for (const cap of ['truecolor', 'ansi256', 'basic16', 'none']) {
      const rendered = renderPixelSprite(sprite, cap)
      assert.equal(rendered.length, sprite.height / 2)
      for (const r of rendered) {
        assert.equal(hasUnclosedSgr(r), false)
        assert.equal(visibleWidth(stripAnsi(r)), sprite.width)
        if (cap === 'none') assert.equal(stripAnsi(r), r)
      }
    }
  }
  assert.deepEqual(MASCOT_MODES, ['auto', 'idle', 'slacking', 'working', 'duo'])
  assert.ok(MASCOT_POSES.duo.combined === MASCOT_DUO_SCENE_SPRITE)
})

test('resolveMascotPose, renderEmptySessionArt poses, and renderMascotPreview work across modes and widths', () => {
  assert.equal(resolveMascotPose({ mode: 'slacking', running: true }), 'slacking')
  assert.equal(resolveMascotPose({ mode: 'auto', running: true, now: new Date(2026, 0, 1, 10, 0) }), 'working')
  assert.equal(resolveMascotPose({ mode: 'auto', running: false, now: new Date(2026, 0, 1, 23, 0) }), 'slacking')
  assert.equal(resolveMascotPose({ mode: 'auto', running: false, now: new Date(2026, 0, 1, 12, 30) }), 'slacking')
  assert.equal(resolveMascotPose({ mode: 'auto', running: false, now: new Date(2026, 0, 1, 20, 0) }), 'duo')
  assert.equal(resolveMascotPose({ mode: 'auto', running: false, now: new Date(2026, 0, 1, 10, 0) }), 'idle')

  const palTc = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  for (const pose of ['slacking', 'working', 'duo']) {
    for (const w of [80, 50, 28]) {
      const art = renderEmptySessionArt(w, palTc, { asciiArt: true, capability: 'truecolor', pose })
      assert.ok(art.some(l => stripAnsi(l).includes(MASCOT_POSES[pose].caption)))
      for (const line of art) assert.ok(visibleWidth(stripAnsi(line)) <= w)
    }
    const previewWide = renderMascotPreview(pose, 60, palTc, { capability: 'truecolor' })
    assert.ok(previewWide.some(l => stripAnsi(l).includes(MASCOT_POSES[pose].label)))
    for (const line of previewWide) assert.ok(visibleWidth(stripAnsi(line)) <= 60)

    const previewNarrow = renderMascotPreview(pose, 36, palTc, { capability: 'truecolor' })
    assert.equal(previewNarrow.length, (MASCOT_POSES[pose].compact.height / 2) + 5)
    for (const line of previewNarrow) assert.ok(visibleWidth(stripAnsi(line)) <= 36)
  }
})

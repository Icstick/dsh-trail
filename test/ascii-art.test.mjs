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
  getDuoSceneSprite,
  MASCOT_POSES,
  MASCOT_MODES,
  resolveMascotPose,
  resolveWordmarkGradient,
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
  assert.strictEqual(MASCOT_POSES.duo.combined, getDuoSceneSprite())
})

test('duo scene sprite uses lazy memoized evaluation while preserving MASCOT_DUO_SCENE_SPRITE compatibility', () => {
  const poseDesc = Object.getOwnPropertyDescriptor(MASCOT_POSES.duo, 'combined')
  assert.equal(typeof poseDesc?.get, 'function', 'MASCOT_POSES.duo.combined must be a lazy getter')
  const compatDesc = Object.getOwnPropertyDescriptor(MASCOT_DUO_SCENE_SPRITE, 'rows')
  assert.equal(typeof compatDesc?.get, 'function', 'MASCOT_DUO_SCENE_SPRITE must expose lazy getters')

  const first = getDuoSceneSprite()
  const second = getDuoSceneSprite()
  assert.strictEqual(first, second, 'getDuoSceneSprite must memoize')
  assert.strictEqual(MASCOT_POSES.duo.combined, first)
  assert.equal(MASCOT_DUO_SCENE_SPRITE.width, first.width)
  assert.equal(MASCOT_DUO_SCENE_SPRITE.height, first.height)
  assert.deepEqual(MASCOT_DUO_SCENE_SPRITE.palette, first.palette)
  assert.deepEqual(MASCOT_DUO_SCENE_SPRITE.rows, first.rows)
  assert.deepEqual(
    renderPixelSprite(MASCOT_DUO_SCENE_SPRITE, 'truecolor'),
    renderPixelSprite(first, 'truecolor'),
  )
})

test('renderPixelSprite applies OKLab + Bayer spatial dithering in ansi256 mode', () => {
  const gradSprite = {
    width: 4,
    height: 4,
    palette: { a: [56, 156, 248] },
    rows: ['aaaa', 'aaaa', 'aaaa', 'aaaa'],
  }
  const dithered = renderPixelSprite(gradSprite, 'ansi256')
  const undithered = renderPixelSprite(gradSprite, 'ansi256', { dither: false })
  const extract256Codes = rows => new Set(
    rows.flatMap(r => [...r.matchAll(/(?:38|48);5;(\d+)/g)].map(m => Number(m[1]))),
  )
  const ditherCodes = extract256Codes(dithered)
  const flatCodes = extract256Codes(undithered)
  assert.equal(flatCodes.size, 1)
  assert.ok(ditherCodes.size >= 2, 'Bayer dithering must vary 256-color indices across the 4x4 tile')
  for (const r of dithered) {
    assert.equal(hasUnclosedSgr(r), false)
    assert.equal(visibleWidth(stripAnsi(r)), 4)
  }
})

test('Logo B wordmark adapts gradient colors across themes and artPacks and degrades cleanly', () => {
  const rgbLuma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  const extractTruecolorFg = rows => rows.flatMap(
    r => [...r.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m/g)].map(m => [Number(m[1]), Number(m[2]), Number(m[3])]),
  )

  const darkThemes = ['default', 'midnight', 'nord-mist', 'catppuccin-mocha']
  const lightThemes = ['paper-light', 'light', 'violet-frost']
  const packs = ['default', 'engineering', 'atelier']

  const packSigs = new Set()
  for (const pack of packs) {
    const pal = paletteOf(createTheme('midnight', { capability: 'truecolor', artPack: pack }), 'truecolor')
    const grad = resolveWordmarkGradient(pal)
    packSigs.add(JSON.stringify(grad))
    const banner = renderHomeBanner(90, pal, { capability: 'truecolor' })
    assert.ok(extractTruecolorFg(banner).length > 0)
  }
  assert.equal(packSigs.size, 3, 'default, engineering, and atelier must have distinct Logo B gradients')

  const themeSigs = new Set()
  for (const themeName of [...darkThemes, ...lightThemes]) {
    const palTc = paletteOf(createTheme(themeName, { capability: 'truecolor', artPack: 'default' }), 'truecolor')
    const grad = resolveWordmarkGradient(palTc)
    themeSigs.add(JSON.stringify(grad))

    // Also test ansi256 inference (without explicit theme option, matching home-render.mjs)
    const pal256 = paletteOf(createTheme(themeName, { capability: 'ansi256', artPack: 'atelier' }), 'ansi256')
    const banner256 = renderHomeBanner(90, pal256, { capability: 'ansi256' })
    assert.ok(banner256.some(l => l.includes('38;5;')))
    assert.equal(banner256.some(l => l.includes('38;2;')), false)
    for (const line of banner256) {
      assert.equal(hasUnclosedSgr(line), false)
      assert.ok(visibleWidth(stripAnsi(line)) <= 90)
    }
  }
  assert.ok(themeSigs.size >= 5, 'themes must produce coordinated distinct gradients')

  // Light themes must use dark high-contrast ink stops across every artPack (never washed-out pale text)
  for (const themeName of lightThemes) {
    for (const pack of packs) {
      const palLight = paletteOf(createTheme(themeName, { capability: 'truecolor', artPack: pack }), 'truecolor')
      const [left, right] = resolveWordmarkGradient(palLight)
      assert.ok(rgbLuma(left) < 0.35, `${themeName}/${pack} left stop too bright: ${left}`)
      assert.ok(rgbLuma(right) < 0.35, `${themeName}/${pack} right stop too bright: ${right}`)
    }
  }

  // basic16, mono, and NO_COLOR/none keep clean fallback
  const palB16 = paletteOf(createTheme('paper-light', { capability: 'basic16', artPack: 'engineering' }), 'basic16')
  const bannerB16 = renderHomeBanner(90, palB16, { capability: 'basic16' })
  assert.ok(bannerB16.some(l => l.includes('\x1b[')))
  assert.equal(bannerB16.some(l => l.includes('38;2;') || l.includes('38;5;')), false)

  const palMono = paletteOf(createTheme('mono', { capability: 'truecolor', artPack: 'atelier' }), 'truecolor')
  const bannerMono = renderHomeBanner(90, palMono, { capability: 'truecolor' })
  assert.equal(bannerMono.some(l => l.includes('\x1b[')), false, 'mono palette emits zero ANSI escapes in banner')

  const palNoColor = paletteOf(createTheme('midnight', { env: { NO_COLOR: '1' }, artPack: 'atelier' }))
  const bannerNoColor = renderHomeBanner(90, palNoColor)
  assert.equal(bannerNoColor.some(l => l.includes('\x1b[')), false, 'NO_COLOR emits zero ANSI escapes in banner')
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

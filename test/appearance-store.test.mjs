import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG } from '../src/config.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'

test('createAppearanceStore initializes defaults aligned with DEFAULT_CONFIG and normalizes invalid config values', () => {
  const store = createAppearanceStore({ config: {}, env: {} })
  assert.equal(store.theme, DEFAULT_CONFIG.theme)
  assert.equal(store.themeName, 'midnight')
  assert.equal(store.artPack, DEFAULT_CONFIG.artPack)
  assert.equal(store.contrast, DEFAULT_CONFIG.contrast)
  assert.equal(store.statusBarLayout, DEFAULT_CONFIG.statusBarLayout)
  assert.equal(store.processStyle, DEFAULT_CONFIG.processStyle)
  assert.equal(store.outerBorder, DEFAULT_CONFIG.outerBorder)
  assert.equal(store.showSessionId, DEFAULT_CONFIG.showSessionId)
  assert.equal(store.showBranch, DEFAULT_CONFIG.showBranch)
  assert.equal(store.showSparkline, DEFAULT_CONFIG.showSparkline)
  assert.equal(store.asciiArt, DEFAULT_CONFIG.asciiArt)
  assert.equal(store.syntaxHighlight, DEFAULT_CONFIG.syntaxHighlight)
  assert.equal(store.codeBlockPrefix, DEFAULT_CONFIG.codeBlockPrefix)
  assert.equal(store.sidepanelWorkState, DEFAULT_CONFIG.sidepanelWorkState)
  assert.equal(store.bellOnPending, DEFAULT_CONFIG.bellOnPending)
  assert.equal(store.bellOnTurnEnd, DEFAULT_CONFIG.bellOnTurnEnd)
  assert.equal(store.orientation, DEFAULT_CONFIG.orientation)
  assert.equal(store.splitKeys, DEFAULT_CONFIG.splitKeys)
  assert.equal(store.mascotMode, 'idle')

  const normalized = createAppearanceStore({
    config: {
      theme: 'midnight',
      artPack: 'unknown-pack',
      contrast: 99,
      statusBarLayout: 'top-double',
      processStyle: 'pill',
      mascotMode: 'invalid-pose',
      orientation: 'horizontal',
      splitKeys: 'alt',
      colorMode: 'none',
    },
    env: {},
  })
  assert.equal(normalized.theme, 'midnight')
  normalized.setTheme('unknown-theme')
  assert.equal(normalized.theme, 'midnight')
  assert.equal(normalized.artPack, 'default')
  assert.equal(normalized.contrast, 1.0)
  assert.equal(normalized.statusBarLayout, 'B')
  assert.equal(normalized.processStyle, 3)
  assert.equal(normalized.mascotMode, 'idle')
  assert.equal(normalized.orientation, 'horizontal')
  assert.equal(normalized.splitKeys, 'alt')
  assert.equal(normalized.capability, 'none')
})

test('createAppearanceStore rebuilds theme/palette/capability, notifies subscribers, and unsubscribes cleanly', () => {
  const store = createAppearanceStore({
    config: { theme: 'midnight', colorMode: 'truecolor' },
    env: {},
  })
  const initialThemeObj = store.themeObject
  const initialPalette = store.palette
  const seen = []
  const unsub = store.subscribe(change => seen.push(change))

  store.setTheme('nord-mist')
  assert.equal(store.theme, 'nord-mist')
  assert.equal(store.themeName, 'nord-mist')
  assert.notEqual(store.themeObject, initialThemeObj)
  assert.notEqual(store.palette, initialPalette)
  assert.deepEqual(seen.at(-1), {
    key: 'theme',
    value: 'nord-mist',
    visualRebuild: true,
    fullInvalidate: true,
  })

  assert.equal(store.cycleContrast(), 1.15)
  assert.equal(store.cycleContrast(), 0.9)
  assert.equal(store.cycleContrast(), 1.0)

  store.setArtPack('engineering')
  assert.equal(store.artPack, 'engineering')
  assert.equal(seen.at(-1).visualRebuild, true)
  assert.equal(seen.at(-1).fullInvalidate, true)

  store.setStatusBarLayout('B')
  assert.equal(store.statusBarLayout, 'B')
  assert.equal(seen.at(-1).visualRebuild, true)
  assert.equal(seen.at(-1).fullInvalidate, false)

  store.toggle('outerBorder')
  assert.equal(store.outerBorder, false)
  assert.equal(seen.at(-1).visualRebuild, false)
  assert.equal(seen.at(-1).fullInvalidate, false)
  store.toggle('orientation')
  assert.equal(store.orientation, 'horizontal')
  store.toggle('splitKeys')
  assert.equal(store.splitKeys, 'alt')

  const countBeforeUnsub = seen.length
  unsub()
  store.setProcessStyle(1)
  assert.equal(seen.length, countBeforeUnsub)
})

test('createAppearanceStore supports set, setDetail, bindTerminal, snapshot, and toPreferences', () => {
  const store = createAppearanceStore({ config: { colorMode: 'none' }, env: {} })
  assert.equal(store.capability, 'none')

  store.bindTerminal({
    env: { COLORTERM: 'truecolor' },
    stream: { isTTY: true },
    colorMode: 'truecolor',
  })
  assert.equal(store.capability, 'truecolor')

  assert.equal(store.set('showBranch', false), false)
  assert.equal(store.get('showBranch'), false)
  assert.equal(store.set('mascotMode', 'duo'), 'duo')
  assert.throws(() => store.set('unknownKey', 1), /Unknown appearance key/)
  assert.throws(() => store.toggle('theme'), /Cannot toggle appearance key/)

  assert.equal(store.setDetail('reasoning', 'full'), null)
  assert.equal(store.details.get('reasoning'), 'full')
  assert.ok(typeof store.setDetail('nonexistent', 'full') === 'string')

  const snap = store.snapshot()
  assert.equal(snap.themeName, 'midnight')
  assert.equal(snap.showBranch, false)
  assert.equal(snap.mascotMode, 'duo')
  assert.equal(snap.details.reasoning, 'full')

  const prefs = store.toPreferences()
  assert.equal(prefs.showBranch, false)
  assert.equal(prefs.details.reasoning, 'full')
})

test('resolveAutoTheme detects light terminal background and returns trailing stdin input', async () => {
  const store = createAppearanceStore({ config: { theme: 'auto', colorMode: 'truecolor' }, env: {} })
  const input = new EventEmitter()
  input.isTTY = true
  input.isRaw = false
  input.setRawMode = () => {}
  const writes = []
  const stream = {
    isTTY: true,
    write(chunk) {
      writes.push(chunk)
      return true
    },
  }

  const pending = store.resolveAutoTheme(input, stream)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(writes.some(w => String(w).includes('\x1b]11;?\x07')))
  input.emit('data', Buffer.from('\x1b]11;rgb:ffff/ffff/ffff\x07abc'))
  const leftover = await pending

  assert.equal(leftover, 'abc')
  assert.equal(store.theme, 'auto')
  assert.equal(store.themeName, 'paper-light')
  // Second call is a no-op once resolved
  assert.equal(await store.resolveAutoTheme(input, stream), '')
})

test('save writes preferences atomically to config.toml while preserving comments and hosts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-appearance-'))
  try {
    const cfgPath = join(dir, 'config.toml')
    writeFileSync(cfgPath, [
      '# Existing user comment',
      '[[hosts]]',
      'name = "local"',
      'url = "http://127.0.0.1:4321"',
      '',
    ].join('\n'))

    const configObj = { theme: 'midnight', colorMode: 'truecolor' }
    const store = createAppearanceStore({ config: configObj, configPath: cfgPath, env: {} })
    store.setTheme('nord-mist')
    store.setProcessStyle(3)
    store.setDetail('system', 'full')
    await store.save()

    const saved = readFileSync(cfgPath, 'utf8')
    assert.match(saved, /# Existing user comment/)
    assert.match(saved, /\[\[hosts\]\]/)
    assert.match(saved, /theme = "nord-mist"/)
    assert.match(saved, /processStyle = 3/)
    assert.match(saved, /system = "full"/)
    assert.deepEqual(readdirSync(dir), ['config.toml'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createAppearanceStore mutates safely when config is frozen or non-extensible', () => {
  const frozenConfig = Object.freeze({ theme: 'midnight', colorMode: 'none' })
  const store1 = createAppearanceStore({ config: frozenConfig, env: {} })
  store1.setTheme('nord-mist')
  store1.setDetail('toolCall', 'full')
  assert.equal(store1.theme, 'nord-mist')
  assert.equal(frozenConfig.theme, 'midnight')

  const sealedConfig = Object.preventExtensions({ processStyle: 2 })
  const store2 = createAppearanceStore({ config: sealedConfig, overrides: { processStyle: 3 }, env: {} })
  assert.equal(store2.processStyle, 3)
  assert.equal(sealedConfig.processStyle, 3)
  store2.setTheme('catppuccin-mocha')
  assert.equal(store2.theme, 'catppuccin-mocha')
})

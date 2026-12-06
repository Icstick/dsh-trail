import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parse } from 'smol-toml'

// config.mjs reads the environment at import time, so each case imports a fresh
// copy by busting the module cache with a query string.
const load = async () => {
  const url = new URL('../src/config.mjs', import.meta.url)
  url.search = '?t=' + Math.random()
  return import(url.href)
}

const sandbox = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-cfg-'))

test('the default config path lives under ~/.dsh-trail', async () => {
  delete process.env.DSH_TRAIL_CONFIG
  delete process.env.DSH_TUI_CONFIG
  const config = await load()
  assert.equal(config.CONFIG_DIR, path.join(os.homedir(), '.dsh-trail'))
  assert.equal(config.CONFIG_FILE, path.join(os.homedir(), '.dsh-trail', 'config.toml'))
})

test('DSH_TRAIL_CONFIG overrides the file', async () => {
  process.env.DSH_TRAIL_CONFIG = 'C:\\tmp\\custom.toml'
  delete process.env.DSH_TUI_CONFIG
  const config = await load()
  assert.equal(config.CONFIG_FILE, 'C:\\tmp\\custom.toml')
  delete process.env.DSH_TRAIL_CONFIG
})

test('the legacy DSH_TUI_CONFIG name is still honoured', async () => {
  delete process.env.DSH_TRAIL_CONFIG
  process.env.DSH_TUI_CONFIG = 'C:\\tmp\\legacy.toml'
  const config = await load()
  assert.equal(config.CONFIG_FILE, 'C:\\tmp\\legacy.toml')
  delete process.env.DSH_TUI_CONFIG
})

test('the new name wins when both are set', async () => {
  process.env.DSH_TRAIL_CONFIG = 'C:\\tmp\\new.toml'
  process.env.DSH_TUI_CONFIG = 'C:\\tmp\\old.toml'
  const config = await load()
  assert.equal(config.CONFIG_FILE, 'C:\\tmp\\new.toml')
  delete process.env.DSH_TRAIL_CONFIG
  delete process.env.DSH_TUI_CONFIG
})

test('loadConfig returns defaults when file does not exist and validates full Phase 2 schema when present', async () => {
  const dir = sandbox()
  const missing = path.join(dir, 'missing.toml')
  const configMod = await load()

  const defaults = configMod.loadConfig(missing)
  assert.equal(defaults.base, 'http://127.0.0.1:3080')
  assert.equal(defaults.theme, 'midnight')
  assert.equal(defaults.artPack, 'default')
  assert.equal(defaults.contrast, 1.0)
  assert.equal(defaults.statusBarLayout, 'C')
  assert.equal(defaults.processStyle, 2)
  assert.equal(defaults.showSessionId, true)
  assert.equal(defaults.showBranch, true)
  assert.equal(defaults.showSparkline, true)
  assert.equal(defaults.colorMode, 'auto')
  assert.equal(defaults.syntaxHighlight, true)
  assert.equal(defaults.codeBlockPrefix, true)
  assert.equal(defaults.sidepanelWorkState, true)
  assert.equal(defaults.mcpPermission, 'read-only')
  assert.deepEqual(defaults.hosts, [])

  const fullFile = path.join(dir, 'full.toml')
  fs.writeFileSync(fullFile, [
    'base = "http://127.0.0.1:2830"',
    'splitKeys = "alt"',
    'orientation = "horizontal"',
    'theme = "violet-frost"',
    'colorMode = "256"',
    'syntaxHighlight = false',
    'codeBlockPrefix = false',
    'sidepanelWorkState = false',
    'mcpPermission = "allow-prompt-and-readwrite"',
    '',
    '[[hosts]]',
    'name = "lan"',
    'base = "http://192.168.1.10:3080"',
    'authority = "127.0.0.1:3080"',
    'cookie_file = "cookies/lan.cookie"',
    'allow_insecure = true',
    '',
    '[[hosts]]',
    'name = "tunnel"',
    'base = "http://127.0.0.1:13080"',
    'ssh = "cloud-box"',
    'ssh_local_port = 13080',
    'ssh_remote_port = 3080',
    '',
    '[details]',
    'system = "hidden"',
    'job = "full"',
    'approval = "line"',
    'reasoning = "full"',
    '',
    '[keybindings]',
    '"app:prefix" = "ctrl+t"',
    '"app:cancel" = false',
  ].join('\n'))

  const loaded = configMod.loadConfig(fullFile)
  assert.equal(loaded.splitKeys, 'alt')
  assert.equal(loaded.orientation, 'horizontal')
  assert.equal(loaded.theme, 'violet-frost')
  assert.equal(loaded.colorMode, 'ansi256')
  assert.equal(loaded.syntaxHighlight, false)
  assert.equal(loaded.codeBlockPrefix, false)
  assert.equal(loaded.sidepanelWorkState, false)
  assert.equal(loaded.mcpPermission, 'allow-prompt-and-readwrite')
  assert.equal(loaded.hosts.length, 2)
  assert.equal(loaded.hosts[0].allow_insecure, true)
  assert.equal(loaded.hosts[1].allow_insecure, false)
  assert.equal(loaded.details.system, 'hidden')
  assert.equal(loaded.details.job, 'full')
  assert.equal(loaded.details.approval, 'line')
  assert.equal(loaded.keybindings['app:prefix'], 'ctrl+t')
  assert.equal(loaded.keybindings['app:cancel'], false)
})

test('loadConfig rejects oversized config and invalid schema values', async () => {
  const dir = sandbox()
  const configMod = await load()

  const bigFile = path.join(dir, 'big.toml')
  fs.writeFileSync(bigFile, '# ' + 'x'.repeat(configMod.MAX_CONFIG_BYTES + 100) + '\n')
  assert.throws(() => configMod.loadConfig(bigFile), /exceeds 262144 bytes/)

  const badCases = [
    ['invalid base protocol', 'base = "ftp://127.0.0.1:21"\n'],
    ['invalid host name control chars', '[[hosts]]\nname = "bad\\u001b]2;title\\u0007host"\n'],
    ['invalid ssh leading dash', '[[hosts]]\nname = "a"\nssh = "-oProxyCommand=evil"\n'],
    ['invalid ssh whitespace', '[[hosts]]\nname = "a"\nssh = "host name"\n'],
    ['invalid ssh_local_port', '[[hosts]]\nname = "a"\nssh_local_port = 70000\n'],
    ['invalid allow_insecure type', '[[hosts]]\nname = "a"\nallow_insecure = "yes"\n'],
    ['unknown theme preset', 'theme = "unknown-theme"\n'],
    ['unknown artPack preset', 'artPack = "cyberpunk"\n'],
    ['non-string artPack', 'artPack = 123\n'],
    ['invalid theme SGR', 'theme = { user = "not-sgr" }\n'],
    ['invalid colorMode', 'colorMode = "rainbow"\n'],
    ['non-boolean syntaxHighlight', 'syntaxHighlight = "true"\n'],
    ['invalid details category', '[details]\nbogus = "full"\n'],
    ['invalid details level', '[details]\nsystem = "summary"\n'],
    ['invalid keybinding', '[keybindings]\n"app:prefix" = "not-a-valid-key-spec"\n'],
    ['invalid splitKeys', 'splitKeys = "emacs"\n'],
    ['invalid orientation', 'orientation = "diagonal"\n'],
    ['invalid mcpPermission readwrite', 'mcpPermission = "readwrite"\n'],
    ['invalid mcpPermission read-write', 'mcpPermission = "read-write"\n'],
    ['invalid mcpPermission empty', 'mcpPermission = ""\n'],
    ['invalid mcpPermission whitespace', 'mcpPermission = " read-only"\n'],
    ['invalid mcpPermission case', 'mcpPermission = "READ-ONLY"\n'],
    ['invalid mcpPermission bool', 'mcpPermission = true\n'],
    ['invalid mcpPermission number', 'mcpPermission = 123\n'],
    ['invalid mcpPermission table', 'mcpPermission = {}\n'],
    ['invalid mcpPermission array', 'mcpPermission = ["read-only"]\n'],
  ]

  for (const [label, toml] of badCases) {
    assert.throws(() => configMod.parseConfigText(toml, 'test.toml'), /config:/, label)
  }
  assert.throws(
    () => configMod.parseConfigText('mcpPermission = "invalid"\n', 'test.toml'),
    /config: mcpPermission/,
  )
})

test('resolveHost and cookiePathFor handle defaults, names, and safe tilde expansion', async () => {
  const configMod = await load()
  const cfg = configMod.parseConfigText([
    'base = "http://127.0.0.1:2830"',
    '[[hosts]]',
    'name = "local"',
    '[[hosts]]',
    'name = "remote"',
    'base = "http://127.0.0.1:13080"',
    'allow_insecure = true',
  ].join('\n'))

  const first = configMod.resolveHost(cfg, undefined)
  assert.equal(first.name, 'local')
  assert.equal(first.base, 'http://127.0.0.1:2830')
  assert.equal(first.allow_insecure, false)

  const second = configMod.resolveHost(cfg, 'remote')
  assert.equal(second.allow_insecure, true)

  assert.throws(() => configMod.resolveHost(cfg, 'missing'), /no host named "missing"/)

  assert.equal(configMod.cookiePathFor(null), undefined)
  assert.equal(configMod.cookiePathFor({}), undefined)
  assert.equal(configMod.cookiePathFor({ cookie_file: '~' }), os.homedir())
  assert.equal(configMod.cookiePathFor({ cookie_file: '~/cookies/a' }), path.join(os.homedir(), 'cookies/a'))
  assert.equal(configMod.cookiePathFor({ cookie_file: '~\\cookies\\a' }), path.join(os.homedir(), 'cookies\\a'))
  assert.equal(
    configMod.cookiePathFor({ cookie_file: '~other/x' }),
    path.join(configMod.CONFIG_DIR, '~other/x'),
    '~other/x must NOT expand to current user homedir',
  )
})

test('sampleConfig produces valid TOML accepted by smol-toml and validateConfig', async () => {
  const configMod = await load()
  const text = configMod.sampleConfig()
  const parsed = parse(text)
  assert.equal(parsed.base, 'http://127.0.0.1:3080')
  assert.equal(parsed.hosts[0].name, 'local')
  const validated = configMod.parseConfigText(text, 'sample.toml')
  assert.equal(validated.hosts.length, 1)
  assert.match(text, /allow_insecure = false/)
  assert.match(text, /artPack/)
  assert.match(text, /# contrast = 1\.0/)
  assert.match(text, /violet-frost/)
  assert.match(text, /catppuccin-mocha/)
  assert.match(text, /codeBlockPrefix/)
  assert.match(text, /sidepanelWorkState/)
  assert.match(text, /outerBorder/)
  assert.match(text, /asciiArt/)
  assert.match(text, /bellOnPending/)
  assert.match(text, /bellOnTurnEnd/)
  assert.match(text, /mcpPermission/)
  assert.match(text, /allow-prompt-and-readwrite/)
  assert.equal(validated.mcpPermission, 'read-only')
  assert.match(text, /system = "collapsed"/)
})

test('saveUserPreferences persists preferences safely while preserving [[hosts]] and comments', async () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'nested', 'config.toml')
  const configMod = await load()

  // 1. Creates new file from sampleConfig when missing
  configMod.saveUserPreferences({
    theme: 'nord-mist',
    artPack: 'engineering',
    outerBorder: false,
    asciiArt: true,
    bellOnTurnEnd: true,
    details: { system: 'full' },
  }, cfgPath)
  const firstLoaded = configMod.loadConfig(cfgPath)
  assert.equal(firstLoaded.theme, 'nord-mist')
  assert.equal(firstLoaded.artPack, 'engineering')
  assert.equal(firstLoaded.outerBorder, false)
  assert.equal(firstLoaded.asciiArt, true)
  assert.equal(firstLoaded.bellOnTurnEnd, true)
  assert.equal(firstLoaded.details.system, 'full')

  // 2. Updates existing file containing [[hosts]] and custom comments without losing them
  const customFile = path.join(dir, 'custom.toml')
  fs.writeFileSync(customFile, [
    '# my custom comment',
    'base = "http://127.0.0.1:2830"',
    'theme = "midnight"',
    'mcpPermission = "allow-prompt-and-readwrite"',
    '',
    '[[hosts]]',
    'name = "prod"',
    'base = "http://127.0.0.1:13080"',
    'ssh = "prod-box"',
  ].join('\n'))
  configMod.saveUserPreferences({
    theme: 'catppuccin-mocha',
    outerBorder: true,
    bellOnPending: false,
    mcpPermission: 'read-only',
    details: { system: 'hidden' },
  }, customFile)
  const rawAfter = fs.readFileSync(customFile, 'utf8')
  assert.match(rawAfter, /# my custom comment/)
  const secondLoaded = configMod.loadConfig(customFile)
  assert.equal(secondLoaded.theme, 'catppuccin-mocha')
  assert.equal(secondLoaded.outerBorder, true)
  assert.equal(secondLoaded.bellOnPending, false)
  assert.equal(secondLoaded.mcpPermission, 'allow-prompt-and-readwrite')
  assert.equal(secondLoaded.details.system, 'hidden')
  assert.equal(secondLoaded.hosts.length, 1)
  assert.equal(secondLoaded.hosts[0].name, 'prod')
})

test('saveUserPreferences keeps every details.*, treats [theme] as a table, and never leaves a temp file', async () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'config.toml')
  const configMod = await load()

  fs.writeFileSync(cfgPath, [
    'base = "http://127.0.0.1:3080"',
    '',
    '[theme]',
    'preset = "midnight"',
    'user = "36"',
    '',
    '[details]',
    'system = "collapsed"',
    '',
    '[[hosts]]',
    'name = "local"',
    'base = "http://127.0.0.1:3080"',
  ].join('\n'))

  configMod.saveUserPreferences({
    theme: { preset: 'nord-mist', user: '1;36', accent: '96' },
    details: { system: 'full', toolCall: 'full', approval: 'hidden' },
  }, cfgPath)

  const raw = fs.readFileSync(cfgPath, 'utf8')
  assert.match(raw, /^\[theme\]$/m)
  assert.equal(/^theme\s*=/m.test(raw), false, 'the [theme] table must not be flattened: ' + raw)
  const loaded = configMod.loadConfig(cfgPath)
  assert.equal(loaded.theme.preset, 'nord-mist')
  assert.equal(loaded.theme.user, '1;36')
  assert.equal(loaded.theme.accent, '96')
  assert.equal(loaded.details.system, 'full')
  assert.equal(loaded.details.toolCall, 'full')
  assert.equal(loaded.details.approval, 'hidden')
  assert.equal(loaded.hosts.length, 1)
  assert.deepEqual(
    fs.readdirSync(dir).filter(name => name.endsWith('.tmp')),
    [],
    'the temp file is renamed away, never left behind',
  )

  // A preset picked from the menu keeps the table's role overrides.
  configMod.saveUserPreferences({ theme: 'paper-light' }, cfgPath)
  const afterPreset = configMod.loadConfig(cfgPath)
  assert.equal(afterPreset.theme.preset, 'paper-light')
  assert.equal(afterPreset.theme.user, '1;36')

  // From sampleConfig the commented [details] template becomes a real table.
  const fresh = path.join(dir, 'fresh.toml')
  configMod.saveUserPreferences({ details: { job: 'full', subagent: 'inline' } }, fresh)
  const freshLoaded = configMod.loadConfig(fresh)
  assert.equal(freshLoaded.details.job, 'full')
  assert.equal(freshLoaded.details.subagent, 'inline')
})

test('an inline theme table is normalised to a [theme] heading instead of colliding with it', async () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'config.toml')
  const configMod = await load()

  fs.writeFileSync(cfgPath, [
    'base = "http://127.0.0.1:3080"',
    'theme = { preset = "dark", user = "1;36" }',
    'processStyle = 1',
  ].join('\n'))

  // Saving something unrelated still has to leave a parseable file: writing the
  // root key or a [theme] heading beside that inline table is a duplicate key.
  configMod.saveUserPreferences({ processStyle: 3 }, cfgPath)
  const raw = fs.readFileSync(cfgPath, 'utf8')
  assert.equal(/^theme\s*=\s*\{/m.test(raw), false, 'the inline table must be gone: ' + raw)
  assert.match(raw, /^\[theme\]$/m)
  const loaded = configMod.loadConfig(cfgPath)
  assert.equal(loaded.theme.preset, 'dark', 'the preset from the inline table survives')
  assert.equal(loaded.theme.user, '1;36', 'role overrides survive')
  assert.equal(loaded.processStyle, 3)

  // Choosing a preset from the menu updates the preset and keeps the roles.
  configMod.saveUserPreferences({ theme: 'paper-light' }, cfgPath)
  const afterPreset = configMod.loadConfig(cfgPath)
  assert.equal(afterPreset.theme.preset, 'paper-light')
  assert.equal(afterPreset.theme.user, '1;36')
})

test('a multi-line inline theme table is refused with an actionable message', async () => {
  const dir = sandbox()
  const cfgPath = path.join(dir, 'config.toml')
  const configMod = await load()

  fs.writeFileSync(cfgPath, [
    'base = "http://127.0.0.1:3080"',
    'theme = {',
    '  preset = "dark",',
    '}',
  ].join('\n'))

  // Rewriting a table that spans lines needs a real parser; say so rather than
  // failing later with a duplicate-key error the user cannot act on.
  assert.throws(
    () => configMod.saveUserPreferences({ theme: 'light' }, cfgPath),
    /spans several lines/,
  )
})

test('appearance normalizers, non-throwing fallbacks, sampleConfig, and round-trip persistence work', async () => {
  const dir = sandbox()
  const configMod = await load()

  // 1. Direct normalization helper tests (aliases, whitespace, case, invalid never throws)
  assert.equal(configMod.normalizeStatusBarLayout('B'), 'B')
  assert.equal(configMod.normalizeStatusBarLayout('b'), 'B')
  assert.equal(configMod.normalizeStatusBarLayout(' top-double '), 'B')
  assert.equal(configMod.normalizeStatusBarLayout('DOUBLE'), 'B')
  assert.equal(configMod.normalizeStatusBarLayout('C'), 'C')
  assert.equal(configMod.normalizeStatusBarLayout('c'), 'C')
  assert.equal(configMod.normalizeStatusBarLayout('split-anchor'), 'C')
  assert.equal(configMod.normalizeStatusBarLayout(' split '), 'C')
  assert.equal(configMod.normalizeStatusBarLayout('invalid'), 'C')
  assert.equal(configMod.normalizeStatusBarLayout(undefined), 'C')
  assert.equal(configMod.normalizeStatusBarLayout(null), 'C')
  assert.equal(configMod.normalizeStatusBarLayout(123), 'C')
  assert.equal(configMod.normalizeStatusBarLayout({}), 'C')

  assert.equal(configMod.normalizeProcessStyle(1), 1)
  assert.equal(configMod.normalizeProcessStyle('1'), 1)
  assert.equal(configMod.normalizeProcessStyle(' RAIL '), 1)
  assert.equal(configMod.normalizeProcessStyle(2), 2)
  assert.equal(configMod.normalizeProcessStyle('2'), 2)
  assert.equal(configMod.normalizeProcessStyle('tree'), 2)
  assert.equal(configMod.normalizeProcessStyle(3), 3)
  assert.equal(configMod.normalizeProcessStyle('3'), 3)
  assert.equal(configMod.normalizeProcessStyle(' Pill '), 3)
  assert.equal(configMod.normalizeProcessStyle(0), 2)
  assert.equal(configMod.normalizeProcessStyle(99), 2)
  assert.equal(configMod.normalizeProcessStyle(1.5), 2)
  assert.equal(configMod.normalizeProcessStyle('unknown'), 2)
  assert.equal(configMod.normalizeProcessStyle(true), 2)
  assert.equal(configMod.normalizeProcessStyle(null), 2)
  assert.equal(configMod.normalizeProcessStyle(undefined), 2)

  // 2. parseConfigText / validateConfig safely fall back on invalid appearance keys (never throw)
  const fallbackCfg = configMod.parseConfigText([
    'statusBarLayout = "Z"',
    'processStyle = 99',
    'showSessionId = "no"',
    'showBranch = 0',
    'showSparkline = []',
  ].join('\n'), 'fallback.toml')
  assert.equal(fallbackCfg.statusBarLayout, 'C')
  assert.equal(fallbackCfg.processStyle, 2)
  assert.equal(fallbackCfg.showSessionId, true)
  assert.equal(fallbackCfg.showBranch, true)
  assert.equal(fallbackCfg.showSparkline, true)

  const directFallback = configMod.validateConfig({
    statusBarLayout: 123,
    processStyle: true,
    showSessionId: 'false',
    showBranch: null,
    showSparkline: 1,
  })
  assert.equal(directFallback.statusBarLayout, 'C')
  assert.equal(directFallback.processStyle, 2)
  assert.equal(directFallback.showSessionId, true)
  assert.equal(directFallback.showBranch, true)
  assert.equal(directFallback.showSparkline, true)

  // 3. Aliases and booleans parse cleanly via TOML
  const aliasCfg = configMod.parseConfigText([
    'statusBarLayout = "top-double"',
    'processStyle = "pill"',
    'showSessionId = false',
    'showBranch = false',
    'showSparkline = false',
  ].join('\n'), 'alias.toml')
  assert.equal(aliasCfg.statusBarLayout, 'B')
  assert.equal(aliasCfg.processStyle, 3)
  assert.equal(aliasCfg.showSessionId, false)
  assert.equal(aliasCfg.showBranch, false)
  assert.equal(aliasCfg.showSparkline, false)

  // 4. sampleConfig documents all 5 new appearance keys
  const sample = configMod.sampleConfig()
  for (const key of ['statusBarLayout', 'processStyle', 'showSessionId', 'showBranch', 'showSparkline']) {
    assert.match(sample, new RegExp(key))
  }

  // 5. saveUserPreferences round-trip including integer processStyle and alias normalization
  const cfgPath = path.join(dir, 'appearance.toml')
  configMod.saveUserPreferences({
    statusBarLayout: 'top-double',
    processStyle: 1,
    showSessionId: false,
    showBranch: true,
    showSparkline: false,
  }, cfgPath)
  const rawSaved = fs.readFileSync(cfgPath, 'utf8')
  assert.match(rawSaved, /^statusBarLayout = "B"$/m)
  assert.match(rawSaved, /^processStyle = 1$/m)
  assert.match(rawSaved, /^showSessionId = false$/m)
  assert.match(rawSaved, /^showBranch = true$/m)
  assert.match(rawSaved, /^showSparkline = false$/m)

  const reloaded = configMod.loadConfig(cfgPath)
  assert.equal(reloaded.statusBarLayout, 'B')
  assert.equal(reloaded.processStyle, 1)
  assert.equal(reloaded.showSessionId, false)
  assert.equal(reloaded.showBranch, true)
  assert.equal(reloaded.showSparkline, false)

  // Updating with string/invalid values normalizes cleanly and passes TOML validation
  configMod.saveUserPreferences({
    statusBarLayout: 'split-anchor',
    processStyle: 'pill',
    showSessionId: 'bogus',
  }, cfgPath)
  const reloaded2 = configMod.loadConfig(cfgPath)
  assert.equal(reloaded2.statusBarLayout, 'C')
  assert.equal(reloaded2.processStyle, 3)
  assert.equal(reloaded2.showSessionId, true)
})

test('contrast config validates strictly, normalizes safely, and round-trips through saveUserPreferences', async () => {
  const dir = sandbox()
  const configMod = await load()

  assert.deepEqual(configMod.CONTRAST_VALUES, [0.9, 1.0, 1.15])
  assert.ok(configMod.USER_PREF_KEYS.includes('contrast'))
  assert.equal(configMod.normalizeContrast(0.9), 0.9)
  assert.equal(configMod.normalizeContrast(1), 1.0)
  assert.equal(configMod.normalizeContrast(1.0), 1.0)
  assert.equal(configMod.normalizeContrast(1.15), 1.15)
  assert.equal(configMod.normalizeContrast('0.9'), 0.9)
  assert.equal(configMod.normalizeContrast(' 1 '), 1.0)
  assert.equal(configMod.normalizeContrast('1.0'), 1.0)
  assert.equal(configMod.normalizeContrast('1.15'), 1.15)
  assert.equal(configMod.normalizeContrast('bad'), 1.0)
  assert.equal(configMod.normalizeContrast(1.5), 1.0)
  assert.equal(configMod.normalizeContrast(true), 1.0)
  assert.equal(configMod.normalizeContrast(undefined), 1.0)

  assert.equal(configMod.parseConfigText('contrast = 0.9\n').contrast, 0.9)
  assert.equal(configMod.parseConfigText('contrast = 1\n').contrast, 1.0)
  assert.equal(configMod.parseConfigText('contrast = 1.0\n').contrast, 1.0)
  assert.equal(configMod.parseConfigText('contrast = 1.15\n').contrast, 1.15)

  for (const bad of ['contrast = 0.5\n', 'contrast = 1.2\n', 'contrast = "1.15"\n', 'contrast = true\n']) {
    assert.throws(() => configMod.parseConfigText(bad, 'contrast.toml'), /config: contrast must be one of: 0\.9, 1\.0, 1\.15/)
  }
  for (const badVal of [NaN, Infinity, -Infinity, 1.05, '0.9', null, {}]) {
    assert.throws(() => configMod.validateConfig({ contrast: badVal }), /config: contrast must be one of: 0\.9, 1\.0, 1\.15/)
  }

  const cfgPath = path.join(dir, 'contrast.toml')
  configMod.saveUserPreferences({ contrast: 1.15 }, cfgPath)
  assert.match(fs.readFileSync(cfgPath, 'utf8'), /^contrast = 1\.15$/m)
  assert.equal(configMod.loadConfig(cfgPath).contrast, 1.15)

  configMod.saveUserPreferences({ contrast: 0.9 }, cfgPath)
  assert.match(fs.readFileSync(cfgPath, 'utf8'), /^contrast = 0\.9$/m)
  assert.equal(configMod.loadConfig(cfgPath).contrast, 0.9)

  configMod.saveUserPreferences({ contrast: 1.0 }, cfgPath)
  assert.match(fs.readFileSync(cfgPath, 'utf8'), /^contrast = 1\.0$/m)
  assert.equal(configMod.loadConfig(cfgPath).contrast, 1.0)
})

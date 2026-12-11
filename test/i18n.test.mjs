import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  parseLocale,
  normalizeLocale,
  isValidLocale,
  resolveLocale,
  getLocale,
  setLocale,
  withLocale,
  defineLabels,
  getRegisteredNamespaces,
  getLabelTable,
} from '../src/i18n.mjs'
import { EN_LABELS } from '../src/i18n/en.mjs'
import {
  DEFAULT_CONFIG,
  LOCALE_OPTIONS,
  THEME_OPTIONS,
  BOOLEAN_PREF_OPTIONS,
  loadConfig,
  parseConfigText,
} from '../src/config.mjs'
import { createAppearanceStore } from '../src/ui/appearance-store.mjs'
import { createPaneManager } from '../src/ui/pane-manager.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { Screen } from '../src/ui/screen.mjs'
import { createScreenView } from '../src/ui/session-screen.mjs'
import { createFoldState } from '../src/ui/view.mjs'
import { createSessionState } from '../src/session/store.mjs'
import { renderThinkingBlock, renderProcessGroup } from '../src/ui/render-process-group.mjs'
import { renderInlineEditDiff, extractEditStats } from '../src/ui/diff.mjs'
import { renderEvent } from '../src/render/text.mjs'
import { sidePanel } from '../src/ui/sidepanel.mjs'
import { renderDrawerTabBar } from '../src/ui/sidepanel-drawer.mjs'
import { renderTopStatusBar, renderBottomDivider } from '../src/ui/status-bar.mjs'
import { COMMANDS, completionFor } from '../src/ui/commands.mjs'
import { runCommand } from '../src/ui/commands-run.mjs'
import { MASCOT_POSES } from '../src/ui/ascii-sprites.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'
import { buildMenuPage } from '../src/cli/home-pages.mjs'
import { createHomeActions } from '../src/cli/home-actions.mjs'

// Import remaining modules that register defineLabels namespaces so the coverage guard inspects all of them.
import '../src/connect/attach.mjs'
import '../src/session/pending.mjs'
import '../src/ui/art-pack.mjs'
import '../src/ui/ascii-art.mjs'
import '../src/ui/background.mjs'
import '../src/ui/cmd-queue.mjs'
import '../src/ui/cmd-session.mjs'
import '../src/ui/cmd-sidebar.mjs'
import '../src/ui/cmd-view.mjs'
import '../src/ui/cmd-workspace.mjs'
import '../src/ui/completion-layer.mjs'
import '../src/ui/export-format.mjs'
import '../src/ui/export-md.mjs'
import '../src/ui/file-browser.mjs'
import '../src/ui/file-reference.mjs'
import '../src/ui/git-panel.mjs'
import '../src/ui/list-layer.mjs'
import '../src/ui/pane.mjs'
import '../src/ui/pending-layer.mjs'
import '../src/ui/render-events.mjs'
import '../src/ui/render-tools.mjs'
import '../src/ui/session-actions.mjs'
import '../src/ui/session-events.mjs'
import '../src/ui/session-keys.mjs'
import '../src/ui/session-view.mjs'
import '../src/ui/view-folding.mjs'
import '../src/ui/view-grouping.mjs'
import '../src/cli/args.mjs'
import '../src/cli/cache.mjs'
import '../src/cli/doctor.mjs'
import '../src/cli/doctor/auth.mjs'
import '../src/cli/doctor/config-daemon.mjs'
import '../src/cli/doctor/hosts.mjs'
import '../src/cli/doctor/runtime.mjs'
import '../src/cli/doctor/tools.mjs'
import '../src/cli/home.mjs'
import '../src/cli/home-render.mjs'
import '../src/cli/home-viewers.mjs'
import '../src/cli/mcp-cmd.mjs'
import '../src/cli/picker.mjs'
import '../src/cli/plain.mjs'
import '../src/cli/serve-cmd.mjs'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

test.afterEach(() => {
  setLocale('zh-CN')
})

test('i18n core API normalizes locales, ignores host LANG, supports withLocale, and exposes read-only Proxy', () => {
  assert.deepEqual(SUPPORTED_LOCALES, ['zh-CN', 'en'])
  assert.equal(DEFAULT_LOCALE, 'zh-CN')
  assert.equal(getLocale(), 'zh-CN')

  assert.equal(parseLocale('en'), 'en')
  assert.equal(parseLocale('en-US.UTF-8'), 'en')
  assert.equal(parseLocale('zh'), 'zh-CN')
  assert.equal(parseLocale('zh_CN.UTF-8'), 'zh-CN')
  assert.equal(parseLocale('fr'), null)
  assert.equal(isValidLocale('en'), true)
  assert.equal(isValidLocale('fr'), false)
  assert.equal(normalizeLocale('fr'), 'zh-CN')
  assert.equal(normalizeLocale('en-GB'), 'en')

  // Never auto-reads host LANG / LC_ALL
  assert.equal(resolveLocale({ config: {}, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } }), 'zh-CN')
  assert.equal(resolveLocale({ config: { locale: 'en' }, env: { LANG: 'zh_CN.UTF-8' } }), 'en')
  assert.equal(resolveLocale({ config: { locale: 'zh-CN' }, env: { DSH_TRAIL_LANG: 'en' } }), 'en')
  assert.equal(resolveLocale({ config: { locale: 'zh-CN' }, env: { DSH_TRAIL_LOCALE: 'en' } }), 'en')

  const sample = defineLabels('commands', { cmdHelp: '本地' }, { register: false })
  assert.equal('cmdHelp' in sample, true)
  assert.equal(sample.cmdHelp, '本地')
  assert.equal(withLocale('en', () => sample.cmdHelp), 'Shortcuts & commands')
  assert.throws(() => { sample.cmdHelp = 'x' }, TypeError)
  assert.throws(() => { delete sample.cmdHelp }, TypeError)

  const seenInside = withLocale('en', () => getLocale())
  assert.equal(seenInside, 'en')
  assert.equal(getLocale(), 'zh-CN')

  assert.throws(() => withLocale('en', () => { throw new Error('boom') }), /boom/)
  assert.equal(getLocale(), 'zh-CN', 'withLocale restores locale on throw')
})

test('structural coverage guard: EN_LABELS covers 100% of registered defineLabels namespaces with matching types and arity', () => {
  const namespaces = getRegisteredNamespaces()
  assert.ok(namespaces.length >= 55, `expected >= 55 registered namespaces, got ${namespaces.length}`)

  const cjkRe = /[\u4e00-\u9fff]/u
  for (const ns of namespaces) {
    const { zh, en } = getLabelTable(ns)
    assert.ok(zh, `missing zh table for ${ns}`)
    assert.ok(en, `missing en table for ${ns}`)

    const zhKeys = Object.keys(zh)
    const enKeys = Object.keys(en)
    assert.deepEqual(enKeys.sort(), [...zhKeys].sort(), `key mismatch in namespace ${ns}`)

    for (const key of zhKeys) {
      const zVal = zh[key]
      const eVal = en[key]
      if (Array.isArray(zVal)) {
        assert.ok(Array.isArray(eVal), `${ns}.${key}: expected array in en`)
        assert.ok(eVal.length > 0, `${ns}.${key}: empty array in en`)
        for (const item of eVal) {
          assert.equal(typeof item, 'string', `${ns}.${key}: array elements must be strings`)
          assert.equal(cjkRe.test(item), false, `${ns}.${key}: unexpected CJK in en array`)
        }
      } else {
        assert.equal(typeof eVal, typeof zVal, `${ns}.${key}: typeof mismatch (${typeof zVal} vs ${typeof eVal})`)
        if (typeof zVal === 'function') {
          assert.equal(eVal.length, zVal.length, `${ns}.${key}: function arity mismatch`)
          const sampleArgs = Array.from({ length: zVal.length }, (_, idx) => idx + 1)
          const zOut = zVal(...sampleArgs)
          const eOut = eVal(...sampleArgs)
          assert.equal(typeof zOut, 'string', `${ns}.${key}: zh formatter must return string`)
          assert.equal(typeof eOut, 'string', `${ns}.${key}: en formatter must return string`)
          assert.equal(cjkRe.test(eOut), false, `${ns}.${key}: unexpected CJK in en output "${eOut}"`)
        } else {
          assert.equal(typeof eVal, 'string', `${ns}.${key}: expected string`)
          assert.equal(cjkRe.test(eVal), false, `${ns}.${key}: unexpected CJK in en string "${eVal}"`)
        }
      }
    }
  }

  // Also check main.mjs EN_LABELS namespace integrity
  assert.ok(EN_LABELS.main && Object.keys(EN_LABELS.main).length >= 15)
  for (const [k, v] of Object.entries(EN_LABELS.main)) {
    const out = typeof v === 'function' ? v('arg1', 'arg2') : v
    assert.equal(typeof out, 'string', `main.${k} must produce string`)
    assert.equal(cjkRe.test(out), false, `main.${k} contains CJK`)
  }
})

test('render-process-group, diff, and renderEvent switch cleanly without truncation/overflow or mixed units', () => {
  const thinkingZh = renderThinkingBlock({
    text: '第一行推理内容\n第二行推理内容',
    style: 1,
    width: 48,
  })
  assert.match(stripAnsi(thinkingZh[0]), /推理 · /)
  assert.ok(visibleWidth(thinkingZh[0]) <= 48)

  const thinkingEn = withLocale('en', () => renderThinkingBlock({
    text: 'First reasoning line that is long enough to test clipping budget cleanly\nSecond line',
    style: 1,
    width: 48,
  }))
  assert.match(stripAnsi(thinkingEn[0]), /Thinking · /)
  assert.ok(visibleWidth(thinkingEn[0]) <= 48)

  const group = {
    steps: [
      { kind: 'tool', name: 'read_file', status: 'done', durationMs: 120 },
      { kind: 'tool', name: 'edit_file', status: 'done', durationMs: 80 },
    ],
  }
  const grpZh = stripAnsi(renderProcessGroup(group, { collapsed: true, width: 60 })[0])
  const grpEn = withLocale('en', () => stripAnsi(renderProcessGroup(group, { collapsed: true, width: 60 })[0]))
  assert.match(grpZh, /工具链已完成 \(2 步\)/)
  assert.match(grpEn, /Tools finished \(2 steps\)/)

  // Pure Chinese job/settled in zh-CN, English in en
  const settledZh = renderEvent({ type: 'job/settled', data: { kind: 'pwsh', label: 'build' } })[0]
  const settledEn = withLocale('en', () => renderEvent({ type: 'job/settled', data: { kind: 'pwsh', label: 'build' } })[0])
  assert.match(settledZh, /pwsh 已完成/)
  assert.equal(settledZh.includes('finished'), false)
  assert.match(settledEn, /pwsh finished/)

  const diffStats = extractEditStats('edit', { old_string: 'a\nb\nc', new_string: 'd\ne\nf' })
  const diffZh = renderInlineEditDiff(diffStats, { width: 100, maxLines: 4 })
  const diffEn = withLocale('en', () => renderInlineEditDiff(diffStats, { width: 100, maxLines: 4 }))
  assert.match(diffZh.at(-1), /另有 2 行/)
  assert.match(diffEn.at(-1), /\+2 more/)
})

test('sidepanel and sidepanel-drawer switch dynamically while preserving SECTION_ICONS', () => {
  const st = {
    events: [
      { seq: 1, type: 'job/registered', data: { jobId: 'j1' } },
      { seq: 2, type: 'subagent/start', data: { subagentId: 'a1' } },
      { seq: 3, type: 'subagent/start', data: { subagentId: 'a2' } },
    ],
    header: { agentPreset: 'engineer', cwd: 'D:\\repo\\dsh-trail' },
    projections: {
      contextPressure: { projectedTokens: 42000, contextWindow: 128000 },
      modelSelection: { next: { model: 'gpt-5', reasoningEffort: 'high' } },
      goal: { objective: 'Ship bilingual pack' },
      todos: [{ id: '1', content: 'Wire i18n', status: 'completed' }],
    },
    hasMore: true,
  }

  const zhBody = sidePanel(st, {}, 145, { mascotPose: 'idle' }).body.map(stripAnsi).join('\n')
  assert.match(zhBody, /▤ 上下文/)
  assert.match(zhBody, /◈ 模型/)
  assert.match(zhBody, /▣ 会话/)
  assert.match(zhBody, /◎ 当前进展/)
  assert.match(zhBody, /✦︎ 看板娘/)
  assert.match(zhBody, /1\/1 完成/)
  assert.match(zhBody, /更多可加载/)

  const enBody = withLocale('en', () => sidePanel(st, {}, 145, { mascotPose: 'idle' }).body.map(stripAnsi).join('\n'))
  assert.match(enBody, /▤ Context/)
  assert.match(enBody, /◈ Model/)
  assert.match(enBody, /▣ Session/)
  assert.match(enBody, /◎ Progress/)
  assert.match(enBody, /✦︎ Mascot/)
  assert.match(enBody, /1\/1 done/)
  assert.match(enBody, /more available/)
  assert.match(enBody, /1 job · 2 agents/)
  assert.match(enBody, /Idle/)

  const tabsZh = stripAnsi(renderDrawerTabBar(38, null, { tab: 'status', focused: true }).join('\n'))
  const tabsEn = withLocale('en', () => stripAnsi(renderDrawerTabBar(38, null, { tab: 'status', focused: true }).join('\n')))
  assert.match(tabsZh, /\[◎总览\].*◉并行.*📁文件.*⎇Git/)
  assert.match(tabsEn, /\[◎Overview\].*◉Agents.*📁Files.*⎇Git/)
})

test('status-bar switches dynamically between zh-CN and en', () => {
  const st = {
    header: { id: 'session-stat1234', title: 'Demo' },
    events: [
      { type: 'job/registered', data: { jobId: 'j1' } },
      { type: 'subagent/start', data: { subagentId: 'a1' } },
      { type: 'subagent/start', data: { subagentId: 'a2' } },
    ],
    projections: { contextPressure: { projectedTokens: 20000, contextWindow: 100000 } },
  }
  const bZh = renderTopStatusBar(st, { connected: true, running: false, queueSize: 2 }, 120, { layout: 'B' }).map(stripAnsi).join('\n')
  const bEn = withLocale('en', () => renderTopStatusBar(st, { connected: true, running: false, queueSize: 2 }, 120, { layout: 'B' }).map(stripAnsi).join('\n'))
  assert.match(bZh, /1 job · 2 agent/)
  assert.match(bZh, /队列 2/)
  assert.match(bEn, /1 job · 2 agents/)
  assert.match(bEn, /queue 2/)

  const divZh = renderBottomDivider(st, { connected: true, running: false, queueSize: 0 }, 120, { layout: 'C' }).ruleRight
  const divEn = withLocale('en', () => renderBottomDivider(st, { connected: true, running: false, queueSize: 0 }, 120, { layout: 'C' }).ruleRight)
  assert.match(divZh, /折叠/)
  assert.match(divEn, /fold/)
})

test('module-level getters, completionFor, /help, and /lang command update in real time', async () => {
  // Module-level getters react immediately without re-importing
  const detailsZh = COMMANDS.find(c => c.name === '/details').description
  const mascotZh = MASCOT_POSES.idle.caption
  const themeZh = THEME_OPTIONS[0].desc
  const boolZh = BOOLEAN_PREF_OPTIONS[0].label

  setLocale('en')
  assert.notEqual(COMMANDS.find(c => c.name === '/details').description, detailsZh)
  assert.match(COMMANDS.find(c => c.name === '/details').description, /detail levels/i)
  assert.notEqual(MASCOT_POSES.idle.caption, mascotZh)
  assert.match(MASCOT_POSES.idle.caption, /Idle/)
  assert.notEqual(THEME_OPTIONS[0].desc, themeZh)
  assert.notEqual(BOOLEAN_PREF_OPTIONS[0].label, boolZh)

  assert.deepEqual(completionFor('/lang ').map(i => i.text), ['zh-CN', 'en'])
  assert.deepEqual(completionFor('/locale e').map(i => i.text), ['en'])
  assert.match(completionFor('/lang ')[1].description, /English/)

  const appearance = createAppearanceStore({ env: {} })
  const notes = []
  const ctx = {
    state: { projections: {} },
    appearance,
    details: appearance.details,
    rpc: async () => ({}),
    ui: { popupOverride: null, completions: [], completionIndex: 0 },
    extra: { note: '' },
    noteTimer: () => {},
    redraw: () => {},
    notifyNote: (_c, msg) => notes.push(msg),
    sessionId: 'session-test',
  }

  // /help reflects active locale
  await runCommand('/help', ctx)
  assert.equal(ctx.ui.list.title, 'Help')
  assert.ok(ctx.ui.list.rows.some(r => r.label.includes('Quit')))

  // /lang with no args opens filterable picker
  await runCommand('/lang', ctx)
  assert.equal(ctx.ui.list.filterable, true)
  assert.equal(ctx.ui.list.rows.length, 2)
  await ctx.ui.list.rows[0].onEnter() // select zh-CN
  assert.equal(appearance.locale, 'zh-CN')
  assert.equal(getLocale(), 'zh-CN')
  assert.match(notes.at(-1), /zh-CN/)

  // /locale en switches directly
  await runCommand('/locale en', ctx)
  assert.equal(appearance.locale, 'en')
  assert.equal(getLocale(), 'en')
  assert.match(notes.at(-1), /en/)

  // Unknown locale warns without changing locale
  await runCommand('/lang fr', ctx)
  assert.equal(appearance.locale, 'en')
  assert.match(notes.at(-1), /Unknown language/)
})

test('Home menu pages and AppearanceStore persist locale to config.toml', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-i18n-'))
  try {
    const cfgPath = join(dir, 'config.toml')
    writeFileSync(cfgPath, '# keep comment\nbase = "http://127.0.0.1:3080"\n')

    const store = createAppearanceStore({ config: { theme: 'midnight' }, configPath: cfgPath, env: {} })
    assert.equal(store.locale, DEFAULT_CONFIG.locale)
    assert.deepEqual(LOCALE_OPTIONS.map(o => o.id), ['zh-CN', 'en'])

    const events = []
    store.subscribe(ev => events.push(ev))

    const notices = []
    let draws = 0
    const homeActions = createHomeActions({
      rpc: async () => ({}),
      actions: null,
      daemon: null,
      runDoctorInline: null,
      whereInfo: null,
      initConfig: null,
      appearance: store,
      localConfig: {},
      version: '0.5.6',
      editor: { text: '', reset() {} },
      getWorkdir: () => dir,
      getConnStatus: () => ({ status: 'disconnected' }),
      setConnStatus: () => {},
      getDaemonStatus: () => null,
      refreshDaemonStatus: async () => {},
      getInputSpec: () => null,
      exitInputToMenu: () => {},
      getLastInnerWidth: () => 48,
      clearHomeCompletions: () => {},
      setNotice: msg => notices.push(msg),
      draw: () => { draws += 1 },
      pushMenu: () => {},
      popMenu: () => {},
      setSplitFirst: () => {},
      enterInputMode: () => {},
      openNewPromptInput: () => {},
      openViewer: () => {},
      runAsyncOp: async (_t, fn) => fn(),
      finish: () => {},
      isBusy: () => false,
      isFinished: () => false,
    })

    const prefsZh = buildMenuPage('prefs', { appearance: store })
    assert.equal(prefsZh.title, '偏好设置')
    assert.ok(prefsZh.items.some(i => i.id === 'pref-locale' && i.submenu === 'prefs-locale'))

    const localeSubZh = buildMenuPage('prefs-locale', { appearance: store })
    assert.equal(localeSubZh.items[1].action.type, 'set-locale')
    assert.equal(localeSubZh.items[1].action.value, 'en')

    await homeActions.activateItem(localeSubZh.items[1])
    assert.equal(store.locale, 'en')
    assert.equal(getLocale(), 'en')
    assert.ok(draws >= 1)
    assert.deepEqual(events.at(-1), {
      key: 'locale',
      value: 'en',
      visualRebuild: true,
      fullInvalidate: true,
    })
    assert.match(notices.at(-1), /Language: en/)

    const prefsEn = buildMenuPage('prefs', { appearance: store })
    assert.equal(prefsEn.title, 'Preferences')

    await store.save()
    const savedText = readFileSync(cfgPath, 'utf8')
    assert.match(savedText, /locale = "en"/)
    assert.match(savedText, /# keep comment/)
    assert.equal(loadConfig(cfgPath).locale, 'en')

    assert.throws(() => parseConfigText('locale = "fr"\n', 'bad.toml'), /config: locale must be one of/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI main.mjs honors DSH_TRAIL_LANG and restoring zh-CN preserves golden-frame bytes identically', () => {
  const enHelp = execFileSync(process.execPath, ['src/main.mjs', '--help'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DSH_TRAIL_LANG: 'en' },
    encoding: 'utf8',
  })
  assert.match(enHelp, /Open Home menu/)

  const zhHelp = execFileSync(process.execPath, ['src/main.mjs', '--help'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DSH_TRAIL_LANG: 'zh-CN' },
    encoding: 'utf8',
  })
  assert.match(zhHelp, /打开主菜单/)

  // Render a full screen frame in zh-CN, switch to en, restore zh-CN, and verify byte-identical output
  const makeFrame = locale => {
    const state = createSessionState()
    state.ingest({
      type: 'snapshot',
      header: { id: 'session-restore12', title: '还原校验' },
      projections: { values: { title: '还原校验', contextPressure: { projectedTokens: 32000, contextWindow: 128000 } } },
      cursor: 1,
      hasMore: true,
      records: [
        { event: { seq: 1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '推演' }, { type: 'text', text: '完成' }] } } } },
      ],
    })
    const chunks = []
    const stream = { columns: 140, rows: 36, write(t) { chunks.push(t); return true } }
    const screen = new Screen(stream)
    const appearance = createAppearanceStore({
      config: { theme: 'midnight', colorMode: 'truecolor', outerBorder: false, locale },
      env: {},
    })
    const panes = createPaneManager({
      initialPanes: [{ sessionId: 'session-restore12', state, extra: { connected: true, running: false, note: '', queueSize: 0 }, scroll: 0 }],
    })
    const view = createScreenView({
      screen,
      keymap: createKeymap(),
      appearance,
      panes,
      layers: createLayers(),
      ui: { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0, folded: createFoldState(), anchor: null },
    })
    view.draw()
    return chunks.join('')
  }

  const baselineZh = makeFrame('zh-CN')
  const englishFrame = makeFrame('en')
  assert.notEqual(englishFrame, baselineZh)
  assert.match(stripAnsi(englishFrame), /Context/)
  const restoredZh = makeFrame('zh-CN')
  assert.equal(restoredZh, baselineZh)
})

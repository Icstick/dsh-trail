// Multi-level menu workbench entry screen (Scheme A): displays honest live
// Host attachment status, navigates submenus cleanly, and supports inline
// session prompt creation, Host reprobe/switch/boot, serve daemon control,
// live theme/preference toggles, and scrollable doctor/cache/where viewers.
import process from 'node:process'
import { Screen } from '../ui/screen.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { clipFlat } from '../ui/width.mjs'
import { normalizeKey } from '../ui/keymap.mjs'
import { isCompact } from '../ui/responsive.mjs'
import { detectColorCapability, createTheme } from '../ui/theme.mjs'
import { normalizeContrast } from '../config.mjs'
import { detectTerminalBackground } from '../ui/terminal-query.mjs'
import { paletteOf } from '../ui/palette.mjs'
import { extractAtMention, listLocalFileCandidates, buildCompletionItemsFromCandidates } from '../ui/file-reference.mjs'
import { applyCompletion } from '../ui/commands.mjs'
import { createInputProcessor, createLineEditor, windowSlice } from './home-input.mjs'
import { buildMenuPage, renderHomeFrame } from './home-menu.mjs'
import { createHomeActions } from './home-actions.mjs'

// Composer prompts and the disconnected notice.
const LABELS = Object.freeze({
  sourceDefault: '默认',
  newConversation: '新建对话',
  newInWorkspace: title => '在工作区「' + title + '」新建对话',
  firstPromptHint: '输入首句按 Enter 创建会话',
  composerHint: ' · @ 引用文件 · 空回车建空白会话 · Esc 返回',
  notConnected: '未连接 Host（按 r 扫描端口）',
})

export const home = async ({
  rpc,
  open,
  list,
  picker,
  stdin = process.stdin,
  stdout = process.stdout,
  screen: injectedScreen = null,
  theme,
  colorMode,
  env = process.env,
  cwd = () => process.cwd(),
  version = '0.4.0',
  base = 'http://127.0.0.1:3080',
  config = null,
  initialStatus = null,
  initialDaemonStatus = null,
  actions = null,
  daemon = null,
  runDoctorInline = null,
  whereInfo = null,
  initConfig = null,
  saveConfig = null,
} = {}) => {
  if (!stdout?.isTTY) {
    await list()
    return
  }

  const screen = injectedScreen ?? new Screen(stdout)
  const localConfig = config ?? {
    hosts: [],
    base,
    splitKeys: 'tmux',
    orientation: 'vertical',
    theme: theme ?? 'midnight',
    artPack: 'default',
    contrast: 1.0,
    statusBarLayout: 'C',
    processStyle: 2,
    showSessionId: true,
    showBranch: true,
    showSparkline: true,
    colorMode: colorMode ?? 'auto',
    syntaxHighlight: true,
    codeBlockPrefix: true,
    sidepanelWorkState: true,
    outerBorder: true,
    asciiArt: true,
    bellOnPending: true,
    bellOnTurnEnd: false,
    details: {},
    keybindings: {},
  }
  if (theme && !config) localConfig.theme = theme

  let autoPreset = 'midnight'
  let pendingReplay = ''
  if ((localConfig.theme ?? theme) === 'auto') {
    const detected = await detectTerminalBackground(stdin, stdout)
    autoPreset = detected.kind === 'light' ? 'paper-light' : 'midnight'
    pendingReplay = detected.leftover
  }
  const resolveThemeName = () => {
    const raw = localConfig.theme ?? theme
    return raw === 'auto' ? autoPreset : raw
  }

  let capability = detectColorCapability(env, stdout, localConfig.colorMode ?? colorMode)
  let pal = paletteOf(createTheme(resolveThemeName(), {
    capability,
    env,
    stream: stdout,
    colorMode: localConfig.colorMode ?? colorMode,
    artPack: localConfig.artPack,
    contrast: normalizeContrast(localConfig.contrast),
  }), capability)
  const refreshPalette = () => {
    capability = detectColorCapability(env, stdout, localConfig.colorMode ?? colorMode)
    const themeObj = createTheme(resolveThemeName(), {
      capability,
      env,
      stream: stdout,
      colorMode: localConfig.colorMode ?? colorMode,
      artPack: localConfig.artPack,
      contrast: normalizeContrast(localConfig.contrast),
    })
    pal = paletteOf(themeObj, capability)
  }

  let connStatus = initialStatus ?? {
    status: 'connected',
    base: base ?? localConfig.base ?? 'http://127.0.0.1:3080',
    sourceLabel: LABELS.sourceDefault,
    sessions: [],
    totalCount: 0,
    runningCount: 0,
    recentSession: null,
    error: null,
    hint: null,
  }

  let daemonStatus = initialDaemonStatus
  const refreshDaemonStatus = async () => {
    if (typeof daemon?.status === 'function') {
      try {
        daemonStatus = await daemon.status()
      } catch {
        daemonStatus = null
      }
    }
  }

  let mode = 'menu' // 'menu' | 'input' | 'viewer'
  const stack = ['root']
  const cursorMap = new Map()
  const scrollMap = new Map()
  let splitFirst = null
  let inputSpec = null
  const editor = createLineEditor('')
  let homeCompletions = []
  let homeCompIndex = 0
  let homeCompDismissedFor = null
  let viewerSpec = null
  let viewerScroll = 0
  let notice = null
  let busyText = ''
  let busy = false
  let finished = false
  let lastInnerWidth = 48
  let resolveOutcome = null
  let activeScreenEntered = false
  const processChunk = createInputProcessor()

  const currentMenuId = () => stack[stack.length - 1] ?? 'root'

  const getWorkdir = () => (typeof cwd === 'function' ? cwd() : process.cwd())

  const getPage = () => buildMenuPage(currentMenuId(), {
    connStatus,
    config: localConfig,
    daemonStatus,
    splitFirst,
    cwd: getWorkdir(),
  })

  const breadcrumbFor = page => {
    const labelMap = {
      root: '主菜单',
      sessions: '会话',
      'new-workspace': '选择工作区',
      'split-first': '分屏',
      'split-second': '第 2 格',
      host: '连接与 Host',
      'host-select': '切换节点',
      'host-boot': '启动本地 Host',
      serve: '后台缓存',
      prefs: '偏好设置',
      'prefs-theme': '主题',
      'prefs-art-pack': '视觉风格',
      'prefs-layout': '顶栏布局',
      'prefs-process-style': '过程风格',
      'prefs-system-detail': '后台消息',
    }
    const trail = stack.map(id => labelMap[id] ?? page?.title ?? id)
    if (mode === 'input' && inputSpec?.crumb) trail.push(inputSpec.crumb)
    if (mode === 'viewer' && viewerSpec?.crumb) trail.push(viewerSpec.crumb)
    return trail
  }

  const setNotice = (text, isError = false) => {
    const clean = cleanInline(text)
    notice = clean ? { text: clean, isError } : null
  }

  const finish = outcome => {
    if (finished) return
    finished = true
    resolveOutcome?.(outcome)
  }

  const draw = () => {
    const { columns: rawCols, rows: rawRows } = screen.size()
    const useOuterBorder = Boolean(localConfig.outerBorder) && rawCols >= 30 && rawRows >= 8
    const columns = useOuterBorder ? rawCols - 2 : rawCols
    const rows = useOuterBorder ? rawRows - 2 : rawRows
    const compact = isCompact(columns)
    const page = getPage()
    const menuId = page.id
    const selectedIndex = cursorMap.get(menuId) ?? 0
    const scrollOffset = scrollMap.get(menuId) ?? 0

    let inputState = null
    if (mode === 'input' && inputSpec) {
      const preferred = Math.min(82, Math.max(40, Math.floor(columns * 0.78)))
      const boxW = columns >= 10
        ? Math.max(8, Math.min(columns - 2, preferred))
        : Math.max(6, columns)
      const calcInputInner = Math.max(1, boxW - 8)
      const win = windowSlice(editor.text, editor.cursor, calcInputInner, editor.viewStartSeg)
      editor.viewStartSeg = win.viewStartSeg
      inputState = {
        ...inputSpec,
        window: win,
        completions: homeCompletions,
        completionIndex: homeCompIndex,
      }
    }

    const rendered = renderHomeFrame({
      columns,
      rows,
      mode,
      breadcrumb: breadcrumbFor(page),
      version,
      connStatus,
      busyText,
      page,
      selectedIndex,
      scrollOffset: mode === 'viewer' ? viewerScroll : scrollOffset,
      inputState,
      viewerState: viewerSpec,
      notice,
      pal,
      compact,
      asciiArt: localConfig.asciiArt !== false,
      capability,
    })

    if (mode === 'menu') {
      scrollMap.set(menuId, rendered.clampedScroll)
      const count = page.items.length
      if (count > 0) cursorMap.set(menuId, Math.max(0, Math.min(count - 1, selectedIndex)))
    } else if (mode === 'viewer') {
      viewerScroll = rendered.clampedScroll
    } else if (mode === 'input') {
      lastInnerWidth = Math.max(8, rendered.inputInner)
    }

    screen.draw(rendered.lines, {
      input: '',
      prompt: '',
      footer: rendered.statusBarText,
      noRule: true,
      outerBorder: useOuterBorder,
      outerTitle: 'dsh-trail',
      outerBadge: breadcrumbFor(page).join(' \u25b8 '),
      palette: pal,
      capability,
      align: 'top',
      cursorRow: rendered.cursorRow,
      cursorColumn: rendered.cursorColumn,
    })
  }

  const refreshHomeCompletions = ({ force = false } = {}) => {
    if (mode !== 'input' || inputSpec?.kind !== 'new-prompt') {
      homeCompletions = []
      homeCompIndex = 0
      homeCompDismissedFor = null
      return
    }
    const sig = editor.text + '@' + editor.cursor
    if (!force && homeCompDismissedFor === sig) return
    homeCompDismissedFor = null
    const mention = extractAtMention(editor.text, editor.cursor)
    if (!mention) {
      homeCompletions = []
      homeCompIndex = 0
      return
    }
    const baseDir = inputSpec.workspace?.path || inputSpec.targetCwd || getWorkdir()
    const cands = listLocalFileCandidates(mention.raw, baseDir)
    homeCompletions = buildCompletionItemsFromCandidates(cands, mention, { maxItems: 8 })
    if (homeCompIndex >= homeCompletions.length || homeCompIndex < 0) {
      homeCompIndex = 0
    }
  }

  const openNewPromptInput = ({ workspace = null, targetCwd = null } = {}) => {
    const dir = workspace?.path || targetCwd || getWorkdir()
    const wsTitle = workspace?.title ? cleanInline(workspace.title) : ''
    enterInputMode({
      kind: 'new-prompt',
      crumb: wsTitle ? clipFlat(wsTitle, 18) : LABELS.newConversation,
      workspace,
      targetCwd: dir,
      allowBlank: true,
      title: wsTitle
        ? LABELS.newInWorkspace(wsTitle)
        : LABELS.firstPromptHint,
      help: dir + LABELS.composerHint,
    })
  }

  const enterInputMode = spec => {
    inputSpec = spec
    editor.reset(spec.initialValue ?? '')
    homeCompletions = []
    homeCompIndex = 0
    homeCompDismissedFor = null
    notice = null
    mode = 'input'
    draw()
  }

  const openViewer = spec => {
    viewerSpec = spec
    viewerScroll = 0
    notice = null
    mode = 'viewer'
    draw()
  }

  const popMenu = () => {
    notice = null
    if (mode === 'input' || mode === 'viewer') {
      mode = 'menu'
      inputSpec = null
      viewerSpec = null
      homeCompletions = []
      homeCompIndex = 0
      homeCompDismissedFor = null
      draw()
      return true
    }
    if (stack.length > 1) {
      stack.pop()
      draw()
      return true
    }
    return false
  }

  const pushMenu = nextId => {
    notice = null
    mode = 'menu'
    stack.push(nextId)
    if (!cursorMap.has(nextId)) cursorMap.set(nextId, 0)
    if (!scrollMap.has(nextId)) scrollMap.set(nextId, 0)
    draw()
  }

  const runAsyncOp = async (label, fn) => {
    if (busy || finished) return
    busy = true
    busyText = label
    notice = null
    draw()
    try {
      await fn()
    } catch (error) {
      if (!finished) {
        setNotice(error?.message ?? String(error), true)
      }
    } finally {
      busy = false
      busyText = ''
      if (!finished && mode !== 'none') draw()
    }
  }

  const {
    doReprobe,
    loadDoctorViewer,
    loadWhereViewer,
    loadCacheViewer,
    loadServeStatusViewer,
    activateItem,
    submitInput,
  } = createHomeActions({
    rpc,
    actions,
    daemon,
    runDoctorInline,
    whereInfo,
    initConfig,
    saveConfig,
    localConfig,
    version,
    editor,
    getWorkdir,
    getConnStatus: () => connStatus,
    setConnStatus: v => { connStatus = v },
    getDaemonStatus: () => daemonStatus,
    refreshDaemonStatus,
    getInputSpec: () => inputSpec,
    exitInputToMenu: () => { mode = 'menu'; inputSpec = null },
    getLastInnerWidth: () => lastInnerWidth,
    clearHomeCompletions: () => { homeCompletions = []; homeCompIndex = 0 },
    setNotice,
    draw,
    refreshPalette,
    pushMenu,
    popMenu,
    setSplitFirst: v => { splitFirst = v },
    enterInputMode,
    openNewPromptInput,
    openViewer,
    runAsyncOp,
    finish,
    isBusy: () => busy,
    isFinished: () => finished,
  })

  const handleMenuKey = key => {
    if (key === '\u0004' || key === '\u0003' || key === 'q') {
      finish({ quit: true })
      return
    }
    const page = getPage()
    const items = page.items
    const count = items.length
    const cur = cursorMap.get(page.id) ?? 0

    if (key === '\u001b' || key === '\u001b[D' || key === '\u007f' || key === '\b') {
      popMenu()
      return
    }
    if (key === '\u001b[A' || key === '\u0010' || key === 'k') {
      if (count > 0) {
        cursorMap.set(page.id, (cur - 1 + count) % count)
        notice = null
        draw()
      }
      return
    }
    if (key === '\u001b[B' || key === '\u000e' || key === 'j') {
      if (count > 0) {
        cursorMap.set(page.id, (cur + 1) % count)
        notice = null
        draw()
      }
      return
    }
    if (key === '\u001b[5~') {
      if (count > 0) {
        cursorMap.set(page.id, Math.max(0, cur - 5))
        draw()
      }
      return
    }
    if (key === '\u001b[6~') {
      if (count > 0) {
        cursorMap.set(page.id, Math.min(count - 1, cur + 5))
        draw()
      }
      return
    }
    if (key === '\u001b[H' || key === '\u0001') {
      if (count > 0) {
        cursorMap.set(page.id, 0)
        draw()
      }
      return
    }
    if (key === '\u001b[F' || key === '\u0005') {
      if (count > 0) {
        cursorMap.set(page.id, count - 1)
        draw()
      }
      return
    }
    if (key === '\r' || key === '\n' || key === '\u001b[C') {
      void activateItem(items[cur])
      return
    }
    if (/^[1-9]$/.test(key)) {
      const target = items.find(it => it.shortcut === key) ?? items[Number(key) - 1]
      if (target) {
        const idx = items.indexOf(target)
        if (idx >= 0) cursorMap.set(page.id, idx)
        void activateItem(target)
      }
      return
    }
    if (key === 'r' || key === 'R') {
      void doReprobe()
      return
    }
    if (key === 'd' || key === 'D') {
      void loadDoctorViewer({ verbose: false })
      return
    }
    if (key === 'n' || key === 'N') {
      if (connStatus?.status !== 'connected') {
        setNotice(LABELS.notConnected, true)
        draw()
        return
      }
      if (Array.isArray(connStatus?.workspaces) && connStatus.workspaces.length > 0) {
        pushMenu('new-workspace')
      } else {
        openNewPromptInput()
      }
    }
  }

  const handleViewerKey = key => {
    if (key === '\u0004' || key === '\u0003') {
      finish({ quit: true })
      return
    }
    if (key === '\u001b' || key === '\u001b[D' || key === '\u007f' || key === '\b' || key === 'q') {
      popMenu()
      return
    }
    if (key === '\u001b[A' || key === '\u0010' || key === 'k') {
      viewerScroll = Math.max(0, viewerScroll - 1)
      draw()
      return
    }
    if (key === '\u001b[B' || key === '\u000e' || key === 'j') {
      viewerScroll += 1
      draw()
      return
    }
    if (key === '\u001b[5~') {
      viewerScroll = Math.max(0, viewerScroll - 10)
      draw()
      return
    }
    if (key === '\u001b[6~') {
      viewerScroll += 10
      draw()
      return
    }
    if (key === '\u001b[H') {
      viewerScroll = 0
      draw()
      return
    }
    if (key === '\u001b[F') {
      viewerScroll = 1e9
      draw()
      return
    }
    if (key === 'r' || key === 'R') {
      if (viewerSpec?.kind === 'doctor') void loadDoctorViewer({ verbose: Boolean(viewerSpec.verbose) })
      else if (viewerSpec?.kind === 'where') loadWhereViewer()
      else if (viewerSpec?.kind === 'cache') loadCacheViewer()
      else if (viewerSpec?.kind === 'serve-status') void loadServeStatusViewer()
      return
    }
    if ((key === 'v' || key === 'V') && viewerSpec?.kind === 'doctor') {
      void loadDoctorViewer({ verbose: !viewerSpec.verbose })
    }
  }

  const applyHomeCompletion = picked => {
    if (!picked) return
    const next = applyCompletion(editor.text, picked)
    editor.setText(next, typeof picked.nextCursor === 'number' ? picked.nextCursor : next.length)
    if (picked.kind === 'directory') {
      refreshHomeCompletions({ force: true })
    } else {
      homeCompletions = []
      homeCompIndex = 0
      homeCompDismissedFor = editor.text + '@' + editor.cursor
    }
  }

  const handleInputEvent = ev => {
    if (ev.type === 'paste') {
      editor.insert(ev.text)
      refreshHomeCompletions({ force: true })
      draw()
      return
    }
    const key = normalizeKey(ev.key)
    if (key === '\u0004' || key === '\u0003') {
      finish({ quit: true })
      return
    }
    if (homeCompletions.length > 0) {
      if (key === '\u001b') {
        homeCompDismissedFor = editor.text + '@' + editor.cursor
        homeCompletions = []
        homeCompIndex = 0
        draw()
        return
      }
      if (key === '\u001b[A' || key === '\u001b[B') {
        const step = key === '\u001b[A' ? -1 : 1
        const size = homeCompletions.length
        homeCompIndex = ((homeCompIndex + step) % size + size) % size
        draw()
        return
      }
      if (key === '\t' || key === '\r' || key === '\n') {
        applyHomeCompletion(homeCompletions[homeCompIndex] ?? homeCompletions[0])
        draw()
        return
      }
    }
    if (key === '\u001b') {
      popMenu()
      return
    }
    if (key === '\r' || key === '\n') {
      void submitInput()
      return
    }
    if (editor.handleKey(key)) {
      refreshHomeCompletions()
      draw()
    }
  }

  const resetToRoot = async () => {
    stack.length = 0
    stack.push('root')
    mode = 'menu'
    splitFirst = null
    inputSpec = null
    viewerSpec = null
    viewerScroll = 0
    homeCompletions = []
    homeCompIndex = 0
    homeCompDismissedFor = null
    editor.reset('')
    notice = null
    refreshPalette()
    if (typeof actions?.refresh === 'function') {
      try { connStatus = await actions.refresh() } catch {}
    }
    await refreshDaemonStatus()
  }

  // Loop allows returning seamlessly from picker or session (/home) into Home Menu.
  while (true) {
    finished = false
    const wasRaw = Boolean(stdin?.isRaw)
    let onData = null
    let outcome = { quit: true }

    try {
      screen.enter()
      activeScreenEntered = true
      screen.onResize = draw
      if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(true)
      stdin?.resume?.()
      stdin?.setEncoding?.('utf8')

      outcome = await new Promise(resolve => {
        resolveOutcome = resolve
        onData = chunk => {
          if (finished || busy) return
          for (const ev of processChunk(chunk)) {
            if (finished || busy) return
            if (mode === 'input') {
              handleInputEvent(ev)
              continue
            }
            if (ev.type === 'paste') continue
            const key = normalizeKey(ev.key)
            if (mode === 'viewer') handleViewerKey(key)
            else handleMenuKey(key)
          }
        }
        stdin?.on?.('data', onData)
        draw()
        if (pendingReplay) {
          const replay = pendingReplay
          pendingReplay = ''
          queueMicrotask(() => { if (!finished) onData?.(replay) })
        }
      })
    } finally {
      finished = true
      if (onData) stdin?.off?.('data', onData)
      try {
        if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(wasRaw)
      } catch {}
      stdin?.pause?.()
      screen.onResize = null
      if (activeScreenEntered) {
        screen.exit()
        activeScreenEntered = false
      }
    }

    if (outcome?.runPicker || outcome?.sessions) {
      const pickRes = await picker()
      if ((outcome?.runPicker && pickRes?.quit) || pickRes?.action === 'home') {
        await resetToRoot()
        continue
      }
      return outcome?.sessions ? { sessions: true } : (pickRes ?? outcome)
    }
    if (outcome?.created) {
      const openRes = await open(outcome.created.id, undefined, outcome.created.text)
      if (openRes?.action === 'home') {
        await resetToRoot()
        continue
      }
      return outcome
    }
    if (outcome?.openId) {
      const openRes = await open(outcome.openId, outcome.secondId)
      if (openRes?.action === 'home') {
        await resetToRoot()
        continue
      }
      return outcome
    }
    return outcome
  }
}

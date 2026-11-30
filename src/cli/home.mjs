// Multi-level menu workbench entry screen (Scheme A): displays honest live
// Host attachment status, navigates submenus cleanly, and supports inline
// session prompt creation, Host reprobe/switch/boot, serve daemon control,
// live theme/preference toggles, and scrollable doctor/cache/where viewers.
import process from 'node:process'
import { Screen } from '../ui/screen.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { shortCwd } from '../render/text.mjs'
import { clipFlat } from '../ui/width.mjs'
import { normalizeKey } from '../ui/keymap.mjs'
import { isCompact } from '../ui/responsive.mjs'
import { detectColorCapability, createTheme } from '../ui/theme.mjs'
import { paletteOf } from '../ui/palette.mjs'
import { extractAtMention, listLocalFileCandidates, buildCompletionItemsFromCandidates } from '../ui/file-reference.mjs'
import { applyCompletion } from '../ui/commands.mjs'
import { createInputProcessor, createLineEditor, windowSlice } from './home-input.mjs'
import { buildMenuPage, renderHomeFrame } from './home-menu.mjs'

const cleanInline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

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
  version = '0.2.0',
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
    colorMode: colorMode ?? 'auto',
    syntaxHighlight: true,
    codeBlockPrefix: true,
    sidepanelWorkState: true,
    outerBorder: false,
    asciiArt: true,
    bellOnPending: true,
    bellOnTurnEnd: false,
    details: {},
    keybindings: {},
  }
  if (theme && !config) localConfig.theme = theme

  let capability = detectColorCapability(env, stdout, localConfig.colorMode ?? colorMode)
  let pal = paletteOf(createTheme(localConfig.theme ?? theme, { capability, env, stream: stdout, colorMode: localConfig.colorMode ?? colorMode }), capability)
  const refreshPalette = () => {
    capability = detectColorCapability(env, stdout, localConfig.colorMode ?? colorMode)
    const themeObj = createTheme(localConfig.theme ?? theme, { capability, env, stream: stdout, colorMode: localConfig.colorMode ?? colorMode })
    pal = paletteOf(themeObj, capability)
  }

  let connStatus = initialStatus ?? {
    status: 'connected',
    base: base ?? localConfig.base ?? 'http://127.0.0.1:3080',
    sourceLabel: '默认',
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
      sessions: '会话工作台',
      'new-workspace': '选择工作区',
      'split-first': '双窗格分屏',
      'split-second': '选择第 2 格',
      host: '连接与 Host',
      'host-select': '切换节点',
      'host-boot': '启动本地 Host',
      serve: '缓存守护',
      prefs: '偏好设置',
      'prefs-theme': '主题配色',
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
      status: rendered.statusBarText,
      noRule: true,
      outerBorder: useOuterBorder,
      outerTitle: 'dsh-trail 工作台',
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
      crumb: wsTitle ? clipFlat(wsTitle, 18) : '新建对话',
      workspace,
      targetCwd: dir,
      allowBlank: true,
      title: wsTitle
        ? `在工作区「${wsTitle}」新建对话`
        : '输入首句并按 Enter 创建新会话',
      help: `目录：${dir} · 输入 @ 引用文件/目录 · 空回车建空白会话 · Esc 返回`,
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

  const doReprobe = () => runAsyncOp('正在自动扫描并挂钩本机 DSH 端口…', async () => {
    if (typeof actions?.reprobe === 'function') {
      connStatus = await actions.reprobe()
    } else if (typeof actions?.refresh === 'function') {
      connStatus = await actions.refresh()
    }
    if (connStatus?.status === 'connected') {
      setNotice(`已挂钩 ${connStatus.base}（${connStatus.totalCount ?? 0} 个会话）`, false)
    } else {
      setNotice(connStatus?.error || '未发现运行中的本机 Host', true)
    }
  })

  const doRefresh = () => runAsyncOp('正在刷新 Host 连接状态…', async () => {
    if (typeof actions?.refresh === 'function') {
      connStatus = await actions.refresh()
    }
    if (connStatus?.status === 'connected') {
      setNotice(`连接正常：${connStatus.base}`, false)
    } else {
      setNotice(connStatus?.error || '连接未就绪', true)
    }
  })

  const loadDoctorViewer = ({ verbose = false } = {}) =>
    runAsyncOp('正在执行 5 域只读自检…', async () => {
      if (typeof runDoctorInline !== 'function') {
        openViewer({
          kind: 'doctor',
          crumb: 'doctor 自检',
          title: 'dsh-trail doctor',
          lines: ['当前未挂载内联自检模块。'],
          hint: 'Esc / q 返回主菜单',
          verbose,
        })
        return
      }
      const res = await runDoctorInline({ verbose })
      const rawLines = String(res?.text ?? '').split(/\r?\n/u).map(l => cleanInline(l))
      openViewer({
        kind: 'doctor',
        crumb: 'doctor 自检',
        title: `dsh-trail doctor (exitCode=${res?.exitCode ?? 0}${verbose ? ' · verbose' : ''})`,
        lines: rawLines,
        hint: '↑↓ 滚动 · r 重跑 · v 切换详细 · Esc/q 返回',
        verbose,
      })
    })

  const loadWhereViewer = () => {
    const info = typeof whereInfo === 'function' ? whereInfo() : {
      version,
      host: connStatus?.base,
      authority: connStatus?.authority,
      sourceLabel: connStatus?.sourceLabel,
    }
    const lines = [
      `version     : ${info.version ?? version}`,
      `runtime     : ${info.runtime ?? 'unknown'}`,
      `host        : ${info.host ?? connStatus?.base ?? ''}`,
      `authority   : ${info.authority ?? connStatus?.authority ?? ''}`,
      `source      : ${info.sourceLabel ?? connStatus?.sourceLabel ?? ''}`,
      `status      : ${connStatus?.status ?? 'unknown'}`,
      `configFile  : ${info.configFile ?? '(未提供)'}`,
      `credentials : ${info.credentials ?? '(未提供)'}`,
      `cacheDir    : ${info.cacheDir ?? '(未提供)'}`,
      `hosts       : ${(info.hosts?.length ? info.hosts.join(', ') : '(无)')}`,
      `home        : ${info.home ?? ''}`,
    ]
    openViewer({
      kind: 'where',
      crumb: 'where 详情',
      title: '连接与路径详情 (where)',
      lines,
      hint: '↑↓ 滚动 · r 刷新 · Esc/q 返回',
    })
  }

  const loadCacheViewer = () => {
    const lines = typeof daemon?.cacheLines === 'function'
      ? daemon.cacheLines().map(l => cleanInline(l))
      : ['当前未提供缓存读取函数。']
    openViewer({
      kind: 'cache',
      crumb: '帧缓存清单',
      title: '本地帧缓存 (~/.dsh-trail/cache)',
      lines: lines.length ? lines : ['缓存目录为空。'],
      hint: '↑↓ 滚动 · r 刷新 · Esc/q 返回',
    })
  }

  const loadServeStatusViewer = () => runAsyncOp('正在查询 serve 守护状态…', async () => {
    await refreshDaemonStatus()
    const lines = typeof daemon?.statusLines === 'function'
      ? await daemon.statusLines()
      : [daemonStatus?.running ? `serve 运行中 pid=${daemonStatus.pid}` : '没有在跑的 serve。']
    openViewer({
      kind: 'serve-status',
      crumb: '守护状态',
      title: '常驻缓存守护状态 (serve --status)',
      lines: lines.map(l => cleanInline(l)),
      hint: '↑↓ 滚动 · r 刷新 · Esc/q 返回',
    })
  })

  const ensurePicker = async () => {
    // Temporarily exit home screen cleanly, invoke picker, and re-enter only if
    // the user backed out of picker without choosing a session.
    finish({ runPicker: true })
  }

  const findMatchingWorkspace = dir => {
    const norm = p => String(p ?? '').replace(/[\\/]+$/u, '').toLowerCase()
    const target = norm(dir)
    if (!target) return null
    const list = Array.isArray(connStatus?.workspaces) ? connStatus.workspaces : []
    return list.find(ws => norm(ws.path) === target) ?? null
  }

  const createAndOpenSession = async ({ workspaceId, targetCwd, text }) => {
    await runAsyncOp('正在创建会话…', async () => {
      let req
      if (workspaceId) {
        req = { workspaceId }
      } else {
        const workdir = targetCwd || getWorkdir()
        const matched = findMatchingWorkspace(workdir)
        req = matched?.workspaceId ? { workspaceId: matched.workspaceId } : { cwd: workdir }
      }
      const result = await rpc('session/create', { request: req })
      if (finished) return
      const id = result?.sessionId ?? result?.id
      if (!id) throw new Error('Host 没有返回会话 id')
      finish({ created: { id, text: text || undefined } })
    })
  }

  const openSessionByInput = async rawId => {
    const needle = cleanInline(rawId)
    if (!needle) return
    const listItems = connStatus?.sessions ?? []
    const exact = listItems.find(s => s.id === needle)
    if (exact) {
      finish({ openId: exact.id })
      return
    }
    const prefixMatches = listItems.filter(s =>
      s.id.startsWith(needle) || s.id.replace(/^session-/, '').startsWith(needle),
    )
    if (prefixMatches.length === 1) {
      finish({ openId: prefixMatches[0].id })
      return
    }
    if (prefixMatches.length > 1) {
      setNotice(`匹配到 ${prefixMatches.length} 个会话，请输入更长前缀`, true)
      return
    }
    // Not in cached list (or disconnected list): still allow direct open validation
    finish({ openId: needle })
  }

  const activateItem = async item => {
    if (!item || busy || finished) return
    if (item.submenu) {
      if (item.disabled) {
        setNotice(item.description || '当前条件未满足', true)
        draw()
        return
      }
      pushMenu(item.submenu)
      return
    }
    const act = item.action
    if (!act) return
    if (item.disabled) {
      setNotice(item.description || '请先挂钩 Host', true)
      draw()
      return
    }

    switch (act.type) {
      case 'back':
        popMenu()
        return
      case 'quit':
        finish({ quit: true })
        return
      case 'resume-recent':
        if (connStatus?.recentSession?.id) {
          finish({ openId: connStatus.recentSession.id })
        }
        return
      case 'prompt-new':
        openNewPromptInput({ workspace: act.workspace ?? null, targetCwd: act.targetCwd ?? null })
        return
      case 'create-blank':
        await createAndOpenSession({ targetCwd: getWorkdir(), text: undefined })
        return
      case 'prompt-register-workspace':
        enterInputMode({
          kind: 'register-workspace',
          crumb: '注册工作区',
          title: '输入要注册为 DSH 工作区的目录路径',
          help: '提交后将在该工作区中新建会话 · Esc 返回',
          initialValue: getWorkdir(),
        })
        return
      case 'prompt-cwd':
        enterInputMode({
          kind: 'new-cwd',
          crumb: '指定目录新建',
          title: '输入工作目录路径并按 Enter 创建会话',
          help: '提交后将打开空白会话 · Esc 返回',
          initialValue: getWorkdir(),
        })
        return
      case 'prompt-id':
        enterInputMode({
          kind: 'open-id',
          crumb: '按 ID 打开',
          title: '输入会话 ID 或唯一前缀',
          help: '例如 session-... 或前 8 位短 ID · Esc 返回',
        })
        return
      case 'choose-split-first':
        splitFirst = act.session
        pushMenu('split-second')
        return
      case 'open-split':
        finish({ openId: act.firstId, secondId: act.secondId })
        return
      case 'picker':
        await ensurePicker()
        return
      case 'reprobe':
        await doReprobe()
        return
      case 'refresh':
        await doRefresh()
        return
      case 'switch-host':
        await runAsyncOp(`正在切换到 ${act.name}…`, async () => {
          if (typeof actions?.switchHost === 'function') {
            connStatus = await actions.switchHost(act.name)
          }
          if (connStatus?.status === 'connected') {
            setNotice(`已挂钩 ${act.name} (${connStatus.base})`, false)
          } else {
            setNotice(connStatus?.error || `已切换目标到 ${connStatus.base}（未连通）`, true)
          }
        })
        return
      case 'prompt-base':
        enterInputMode({
          kind: 'manual-base',
          crumb: '手动指定 Host',
          title: '输入目标 Host 地址（如 http://127.0.0.1:3080）',
          help: '非回环明文 http 将按安全策略拒绝 · Esc 返回',
          initialValue: connStatus?.base ?? localConfig.base ?? 'http://127.0.0.1:3080',
        })
        return
      case 'boot-host':
        await runAsyncOp(`正在启动本地 dsh --profile ${act.profile} (端口 ${act.port})…`, async () => {
          if (typeof actions?.bootLocalHost !== 'function') {
            throw new Error('当前运行环境未提供交互式 --boot 启动能力')
          }
          connStatus = await actions.bootLocalHost({ profile: act.profile, port: act.port })
          if (connStatus?.status === 'connected') {
            setNotice(`Host 已启动并挂钩：${connStatus.base}`, false)
          } else {
            setNotice(connStatus?.error || 'Host 已启动但暂未通过校验', true)
          }
        })
        return
      case 'prompt-boot':
        enterInputMode({
          kind: 'boot-custom',
          crumb: '自定义启动',
          title: '输入 <profile> 或 <profile>:<port>（默认端口 3080）',
          help: '例如 web:3080 或 headless:3080 · Esc 返回',
          initialValue: 'web:3080',
        })
        return
      case 'where':
        loadWhereViewer()
        return
      case 'doctor':
        await loadDoctorViewer({ verbose: false })
        return
      case 'serve-status':
        await loadServeStatusViewer()
        return
      case 'serve-start':
        await runAsyncOp(`正在后台启动 serve --recent ${act.recent}…`, async () => {
          if (typeof daemon?.start !== 'function') throw new Error('当前环境不支持启动 serve')
          const msg = await daemon.start({ recent: act.recent })
          await refreshDaemonStatus()
          setNotice(msg || `serve 已后台启动（最近 ${act.recent} 个会话）`, false)
        })
        return
      case 'serve-stop':
        await runAsyncOp('正在停止后台 serve…', async () => {
          if (typeof daemon?.stop !== 'function') throw new Error('当前环境不支持停止 serve')
          const msg = await daemon.stop()
          await refreshDaemonStatus()
          setNotice(msg || '已停止后台 serve', false)
        })
        return
      case 'cache-view':
        loadCacheViewer()
        return
      case 'set-theme':
        localConfig.theme = act.value
        refreshPalette()
        setNotice(`已切换主题：${act.value}`, false)
        draw()
        return
      case 'set-system-detail':
        localConfig.details = { ...(localConfig.details ?? {}), system: act.value }
        setNotice(`后台消息显示已设为：${act.value}`, false)
        draw()
        return
      case 'toggle-pref':
        if (act.key === 'orientation') {
          localConfig.orientation = localConfig.orientation === 'horizontal' ? 'vertical' : 'horizontal'
          setNotice(`分屏方向已设为：${localConfig.orientation}`, false)
        } else if (act.key === 'splitKeys') {
          localConfig.splitKeys = localConfig.splitKeys === 'alt' ? 'tmux' : 'alt'
          setNotice(`分屏前缀键已设为：${localConfig.splitKeys}`, false)
        } else if (act.key === 'syntaxHighlight') {
          localConfig.syntaxHighlight = localConfig.syntaxHighlight === false
          setNotice(`代码块语法高亮：${localConfig.syntaxHighlight ? '开启' : '关闭'}`, false)
        } else if (act.key === 'codeBlockPrefix') {
          localConfig.codeBlockPrefix = localConfig.codeBlockPrefix === false
          setNotice(`代码块左侧竖轨：${localConfig.codeBlockPrefix ? '开启' : '关闭（零前缀）'}`, false)
        } else if (act.key === 'sidepanelWorkState') {
          localConfig.sidepanelWorkState = localConfig.sidepanelWorkState === false
          setNotice(`宽屏右侧栏 [work-state]：${localConfig.sidepanelWorkState ? '开启' : '关闭'}`, false)
        } else if (act.key === 'outerBorder') {
          localConfig.outerBorder = localConfig.outerBorder === false
          setNotice(`全屏 TUI 外边框：${localConfig.outerBorder ? '开启' : '关闭'}`, false)
        } else if (act.key === 'asciiArt') {
          localConfig.asciiArt = localConfig.asciiArt === false
          setNotice(`ASCII-Art 欢迎装饰：${localConfig.asciiArt ? '开启' : '关闭'}`, false)
        } else if (act.key === 'bellOnPending') {
          localConfig.bellOnPending = localConfig.bellOnPending === false
          setNotice(`待审批/提问终端响铃：${localConfig.bellOnPending ? '开启' : '关闭'}`, false)
        } else if (act.key === 'bellOnTurnEnd') {
          localConfig.bellOnTurnEnd = !(localConfig.bellOnTurnEnd === true)
          setNotice(`回合结束终端响铃：${localConfig.bellOnTurnEnd ? '开启' : '关闭'}`, false)
        }
        draw()
        return
      case 'save-prefs':
        if (typeof saveConfig !== 'function') {
          setNotice('当前模式未提供配置文件写入器', true)
          draw()
          return
        }
        try {
          const savedPath = await saveConfig(localConfig)
          setNotice(`已保存偏好到 ${savedPath || 'config.toml'}`, false)
        } catch (error) {
          setNotice(error?.message ?? String(error), true)
        }
        draw()
        return
      case 'init-config':
        if (typeof initConfig !== 'function') {
          setNotice('当前模式未提供 initConfig 写入器', true)
          draw()
          return
        }
        try {
          const msg = await initConfig()
          setNotice(msg, false)
        } catch (error) {
          setNotice(error?.message ?? String(error), true)
        }
        draw()
        return
      default:
        break
    }
  }

  const submitInput = async () => {
    if (busy || finished || !inputSpec) return
    const rawText = editor.text
    const trimmed = rawText.trim()

    if (inputSpec.kind === 'new-prompt') {
      if (!trimmed) {
        if (!inputSpec.allowBlank) return
        await createAndOpenSession({
          workspaceId: inputSpec.workspace?.workspaceId,
          targetCwd: inputSpec.targetCwd || getWorkdir(),
          text: undefined,
        })
        return
      }
      if (trimmed === '/sessions') {
        finish({ sessions: true })
        return
      }
      if (trimmed === '/quit' || trimmed === '/exit') {
        finish({ quit: true })
        return
      }
      if (trimmed.startsWith('/')) {
        setNotice('未知命令：' + clipFlat(trimmed, Math.max(12, lastInnerWidth - 6)), true)
        editor.reset('')
        homeCompletions = []
        draw()
        return
      }
      await createAndOpenSession({
        workspaceId: inputSpec.workspace?.workspaceId,
        targetCwd: inputSpec.targetCwd || getWorkdir(),
        text: trimmed,
      })
      return
    }

    if (inputSpec.kind === 'register-workspace') {
      if (!trimmed) return
      await runAsyncOp(`正在注册工作区 ${shortCwd(trimmed)}…`, async () => {
        const res = await rpc('workspace/create', { request: { path: trimmed } })
        const ws = res?.workspace
        if (!ws?.workspaceId) throw new Error('Host 没有返回工作区信息')
        if (typeof actions?.refresh === 'function') {
          try { connStatus = await actions.refresh() } catch {}
        }
        openNewPromptInput({ workspace: ws, targetCwd: ws.path || trimmed })
        setNotice((res?.created ? '已注册工作区：' : '工作区已在册：') + cleanInline(ws.title || shortCwd(trimmed)), false)
      })
      return
    }

    if (inputSpec.kind === 'new-cwd') {
      if (!trimmed) return
      await createAndOpenSession({ targetCwd: trimmed, text: undefined })
      return
    }

    if (inputSpec.kind === 'open-id') {
      if (!trimmed) return
      await openSessionByInput(trimmed)
      return
    }

    if (inputSpec.kind === 'manual-base') {
      if (!trimmed) return
      await runAsyncOp(`正在连接 ${trimmed}…`, async () => {
        if (typeof actions?.connectCustomBase === 'function') {
          connStatus = await actions.connectCustomBase(trimmed)
        }
        mode = 'menu'
        inputSpec = null
        if (connStatus?.status === 'connected') {
          setNotice(`已挂钩 ${connStatus.base}`, false)
        } else {
          setNotice(connStatus?.error || '连接校验未通过', true)
        }
      })
      return
    }

    if (inputSpec.kind === 'boot-custom') {
      if (!trimmed) return
      const parts = trimmed.split(':')
      const profile = (parts[0] ?? '').trim()
      const port = parts[1] ? Number(parts[1].trim()) : 3080
      await runAsyncOp(`正在启动 ${profile} (端口 ${port})…`, async () => {
        if (typeof actions?.bootLocalHost !== 'function') {
          throw new Error('当前环境不支持交互启动 Host')
        }
        connStatus = await actions.bootLocalHost({ profile, port })
        mode = 'menu'
        inputSpec = null
        if (connStatus?.status === 'connected') {
          setNotice(`Host 已启动并挂钩：${connStatus.base}`, false)
        } else {
          setNotice(connStatus?.error || '启动后暂未通过校验', true)
        }
      })
    }
  }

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
        setNotice('请先挂钩 Host（按 r 自动扫描本机端口）', true)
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

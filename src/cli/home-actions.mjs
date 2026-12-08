// Home Menu action & input submission controller.
import { shortCwd } from '../render/text.mjs'
import { cleanInline, normPath } from '../render/text-utils.mjs'
import { clipFlat } from '../ui/width.mjs'
import { normalizeStatusBarLayout, normalizeProcessStyle, CONTRAST_VALUES, normalizeContrast } from '../config.mjs'
import {
  buildWhereViewer,
  buildDoctorViewer,
  buildCacheViewer,
  buildServeStatusViewer,
} from './home-viewers.mjs'

// Busy text, action prompts and status notes for the Home Menu.
const LABELS = Object.freeze({
  busyReprobe: '扫描本机端口…',
  busyRefresh: '刷新状态…',
  busyDoctor: '检查环境与连接…',
  busyServeStatus: '查询 serve 状态…',
  busyServeStart: recent => '启动 serve --recent ' + recent + '…',
  busyServeStop: '停止 serve…',
  busyCreateSession: '创建会话…',
  busySwitchHost: name => '切换到 ' + name + '…',
  busyBootHost: (profile, port) => '启动 dsh --profile ' + profile + ' (:' + port + ')…',
  busyBootCustom: (profile, port) => '启动 ' + profile + ' (:' + port + ')…',
  busyConnect: target => '连接 ' + target + '…',
  busyRegisterWorkspace: path => '注册工作区 ' + path + '…',
  reprobeConnected: (base, count) => '已连接 ' + base + '（' + count + ' 会话）',
  connected: base => '已连接 ' + base,
  connectedVia: (name, base) => '已连接 ' + name + ' (' + base + ')',
  switchedDisconnected: base => '已切换 ' + base + '（未连接）',
  bootedConnected: base => '已启动并连接 ' + base,
  hostNotFound: '未找到本机 Host',
  disconnected: '未连接',
  connectFailed: '连接失败',
  bootNotConnected: 'Host 已启动，暂未连上',
  needHost: '请先连接 Host',
  conditionUnmet: '当前条件未满足',
  prefixAmbiguous: count => '匹配到 ' + count + ' 个会话，请输入更长前缀',
  workspaceNotice: (created, name) => (created ? '已注册工作区：' : '工作区已存在：') + name,
  themeSet: value => '已切换主题：' + value,
  artPackSet: value => '已切换视觉风格：' + value,
  layoutSet: value => '已切换顶栏布局：' + value,
  processStyleSet: value => '已切换过程风格：' + value,
  systemDetailSet: value => '后台消息显示已设为：' + value,
  orientationSet: value => '分屏方向已设为：' + value,
  splitKeysSet: value => '分屏前缀键已设为：' + value,
  syntaxHighlightSet: on => '语法高亮：' + (on ? '开' : '关'),
  codeBlockPrefixSet: on => '代码块竖线：' + (on ? '开' : '关'),
  sidepanelWorkStateSet: on => '侧栏 [work-state]：' + (on ? '开' : '关'),
  outerBorderSet: on => '全屏外边框：' + (on ? '开' : '关'),
  showSessionIdSet: on => '顶栏短 #ID：' + (on ? '开' : '关'),
  showBranchSet: on => '顶栏目录/分支：' + (on ? '开' : '关'),
  showSparklineSet: on => '速率微图：' + (on ? '开' : '关'),
  asciiArtSet: on => 'ASCII 装饰：' + (on ? '开' : '关'),
  bellOnPendingSet: on => '待审批/提问响铃：' + (on ? '开' : '关'),
  bellOnTurnEndSet: on => '回合结束响铃：' + (on ? '开' : '关'),
  savedTo: path => '已保存：' + path,
  serveStarted: recent => 'serve 已启动（最近 ' + recent + ' 个会话）',
  serveStopped: '已停止 serve',
  unknownCommand: text => '未知命令：' + text,
  crumbRegisterWorkspace: '注册工作区',
  titleRegisterWorkspace: '输入工作区目录路径',
  helpRegisterWorkspace: '注册后新建会话 · Esc 返回',
  crumbNewCwd: '指定目录',
  titleNewCwd: '输入目录路径',
  helpNewCwd: 'Enter 创建空白会话 · Esc 返回',
  crumbOpenId: '按 ID 打开',
  titleOpenId: '输入会话 ID 或唯一前缀',
  helpOpenId: '如 session-... 或前 8 位 · Esc 返回',
  crumbManualBase: '输入地址',
  titleManualBase: '输入 Host 地址（如 http://127.0.0.1:3080）',
  helpManualBase: '非回环地址需用 https · Esc 返回',
  crumbBootCustom: '自定义启动',
  titleBootCustom: '输入 profile 或 profile:port',
  helpBootCustom: '默认端口 3080，如 web:3080 · Esc 返回',
  noSessionId: 'Host 没有返回会话 id',
  noWorkspace: 'Host 未返回工作区信息',
  noBootHost: '当前环境不支持启动 Host',
  noServeStart: '当前环境不支持启动 serve',
  noServeStop: '当前环境不支持停止 serve',
  noSaveConfig: '不支持写入配置',
  noInitConfig: '不支持初始化配置',
  contrastSoft: '0.9 柔和',
  contrastHigh: '1.15 高对比',
  contrastStandard: '1.0 标准（默认）',
  contrastSet: label => '对比度：' + label,
  profileEmpty: 'profile 不能为空：输入 profile 或 profile:port',
  badPort: raw => '端口要是 1-65535 的整数：' + raw,
})

export function createHomeActions(ctx) {
  const {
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
    getConnStatus,
    setConnStatus,
    getDaemonStatus,
    refreshDaemonStatus,
    getInputSpec,
    exitInputToMenu,
    getLastInnerWidth,
    clearHomeCompletions,
    setNotice,
    draw,
    refreshPalette,
    pushMenu,
    popMenu,
    setSplitFirst,
    enterInputMode,
    openNewPromptInput,
    openViewer,
    runAsyncOp,
    finish,
    isBusy,
    isFinished,
  } = ctx

  const doReprobe = () => runAsyncOp(LABELS.busyReprobe, async () => {
    const next = typeof actions?.reprobe === 'function'
      ? await actions.reprobe()
      : (typeof actions?.refresh === 'function' ? await actions.refresh() : getConnStatus())
    setConnStatus(next)
    if (next?.status === 'connected') {
      setNotice(LABELS.reprobeConnected(next.base, next.totalCount ?? 0), false)
    } else {
      setNotice(next?.error || LABELS.hostNotFound, true)
    }
  })

  const doRefresh = () => runAsyncOp(LABELS.busyRefresh, async () => {
    if (typeof actions?.refresh === 'function') {
      setConnStatus(await actions.refresh())
    }
    const cur = getConnStatus()
    if (cur?.status === 'connected') {
      setNotice(LABELS.connected(cur.base), false)
    } else {
      setNotice(cur?.error || LABELS.disconnected, true)
    }
  })

  const loadDoctorViewer = ({ verbose = false } = {}) =>
    runAsyncOp(LABELS.busyDoctor, async () => {
      openViewer(await buildDoctorViewer({ runDoctorInline, verbose }))
    })

  const loadWhereViewer = () => {
    openViewer(buildWhereViewer({ whereInfo, version, connStatus: getConnStatus() }))
  }

  const loadCacheViewer = () => {
    openViewer(buildCacheViewer({ daemon }))
  }

  const loadServeStatusViewer = () => runAsyncOp(LABELS.busyServeStatus, async () => {
    await refreshDaemonStatus()
    openViewer(await buildServeStatusViewer({ daemon, daemonStatus: getDaemonStatus() }))
  })

  const findMatchingWorkspace = dir => {
    const target = normPath(dir)
    if (!target) return null
    const list = Array.isArray(getConnStatus()?.workspaces) ? getConnStatus().workspaces : []
    return list.find(ws => normPath(ws.path) === target) ?? null
  }

  const createAndOpenSession = async ({ workspaceId, targetCwd, text }) => {
    await runAsyncOp(LABELS.busyCreateSession, async () => {
      let req
      if (workspaceId) {
        req = { workspaceId }
      } else {
        const workdir = targetCwd || getWorkdir()
        const matched = findMatchingWorkspace(workdir)
        req = matched?.workspaceId ? { workspaceId: matched.workspaceId } : { cwd: workdir }
      }
      const result = await rpc('session/create', { request: req })
      if (isFinished()) return
      const id = result?.sessionId ?? result?.id
      if (!id) throw new Error(LABELS.noSessionId)
      finish({ created: { id, text: text || undefined } })
    })
  }

  const openSessionByInput = async rawId => {
    const needle = cleanInline(rawId)
    if (!needle) return
    const listItems = getConnStatus()?.sessions ?? []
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
      setNotice(LABELS.prefixAmbiguous(prefixMatches.length), true)
      return
    }
    finish({ openId: needle })
  }

  const activateItem = async item => {
    if (!item || isBusy() || isFinished()) return
    if (item.submenu) {
      if (item.disabled) {
        setNotice(item.description || LABELS.conditionUnmet, true)
        draw()
        return
      }
      pushMenu(item.submenu)
      return
    }
    const act = item.action
    if (!act) return
    if (item.disabled) {
      setNotice(item.description || LABELS.needHost, true)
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
        if (getConnStatus()?.recentSession?.id) {
          finish({ openId: getConnStatus().recentSession.id })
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
          crumb: LABELS.crumbRegisterWorkspace,
          title: LABELS.titleRegisterWorkspace,
          help: LABELS.helpRegisterWorkspace,
          initialValue: getWorkdir(),
        })
        return
      case 'prompt-cwd':
        enterInputMode({
          kind: 'new-cwd',
          crumb: LABELS.crumbNewCwd,
          title: LABELS.titleNewCwd,
          help: LABELS.helpNewCwd,
          initialValue: getWorkdir(),
        })
        return
      case 'prompt-id':
        enterInputMode({
          kind: 'open-id',
          crumb: LABELS.crumbOpenId,
          title: LABELS.titleOpenId,
          help: LABELS.helpOpenId,
        })
        return
      case 'choose-split-first':
        setSplitFirst(act.session)
        pushMenu('split-second')
        return
      case 'open-split':
        finish({ openId: act.firstId, secondId: act.secondId })
        return
      case 'picker':
        finish({ runPicker: true })
        return
      case 'reprobe':
        await doReprobe()
        return
      case 'refresh':
        await doRefresh()
        return
      case 'switch-host':
        await runAsyncOp(LABELS.busySwitchHost(act.name), async () => {
          const next = typeof actions?.switchHost === 'function'
            ? await actions.switchHost(act.name)
            : getConnStatus()
          setConnStatus(next)
          if (next?.status === 'connected') {
            setNotice(LABELS.connectedVia(act.name, next.base), false)
          } else {
            setNotice(next?.error || LABELS.switchedDisconnected(next?.base), true)
          }
        })
        return
      case 'prompt-base':
        enterInputMode({
          kind: 'manual-base',
          crumb: LABELS.crumbManualBase,
          title: LABELS.titleManualBase,
          help: LABELS.helpManualBase,
          initialValue: getConnStatus()?.base ?? localConfig.base ?? 'http://127.0.0.1:3080',
        })
        return
      case 'boot-host':
        await runAsyncOp(LABELS.busyBootHost(act.profile, act.port), async () => {
          if (typeof actions?.bootLocalHost !== 'function') {
            throw new Error(LABELS.noBootHost)
          }
          const next = await actions.bootLocalHost({ profile: act.profile, port: act.port })
          setConnStatus(next)
          if (next?.status === 'connected') {
            setNotice(LABELS.bootedConnected(next.base), false)
          } else {
            setNotice(next?.error || LABELS.bootNotConnected, true)
          }
        })
        return
      case 'prompt-boot':
        enterInputMode({
          kind: 'boot-custom',
          crumb: LABELS.crumbBootCustom,
          title: LABELS.titleBootCustom,
          help: LABELS.helpBootCustom,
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
        await runAsyncOp(LABELS.busyServeStart(act.recent), async () => {
          if (typeof daemon?.start !== 'function') throw new Error(LABELS.noServeStart)
          const msg = await daemon.start({ recent: act.recent })
          await refreshDaemonStatus()
          setNotice(msg || LABELS.serveStarted(act.recent), false)
        })
        return
      case 'serve-stop':
        await runAsyncOp(LABELS.busyServeStop, async () => {
          if (typeof daemon?.stop !== 'function') throw new Error(LABELS.noServeStop)
          const msg = await daemon.stop()
          await refreshDaemonStatus()
          setNotice(msg || LABELS.serveStopped, false)
        })
        return
      case 'cache-view':
        loadCacheViewer()
        return
      case 'set-theme':
        localConfig.theme = act.value
        refreshPalette()
        setNotice(LABELS.themeSet(act.value), false)
        draw()
        return
      case 'set-art-pack':
        localConfig.artPack = act.value
        refreshPalette()
        setNotice(LABELS.artPackSet(act.value), false)
        draw()
        return
      case 'set-status-bar-layout':
        localConfig.statusBarLayout = normalizeStatusBarLayout(act.value)
        setNotice(LABELS.layoutSet(localConfig.statusBarLayout), false)
        draw()
        return
      case 'set-process-style':
        localConfig.processStyle = normalizeProcessStyle(act.value)
        setNotice(LABELS.processStyleSet(localConfig.processStyle), false)
        draw()
        return
      case 'set-system-detail':
        localConfig.details = { ...(localConfig.details ?? {}), system: act.value }
        setNotice(LABELS.systemDetailSet(act.value), false)
        draw()
        return
      case 'toggle-pref':
        if (act.key === 'orientation') {
          localConfig.orientation = localConfig.orientation === 'horizontal' ? 'vertical' : 'horizontal'
          setNotice(LABELS.orientationSet(localConfig.orientation), false)
        } else if (act.key === 'splitKeys') {
          localConfig.splitKeys = localConfig.splitKeys === 'alt' ? 'tmux' : 'alt'
          setNotice(LABELS.splitKeysSet(localConfig.splitKeys), false)
        } else if (act.key === 'syntaxHighlight') {
          localConfig.syntaxHighlight = localConfig.syntaxHighlight === false
          setNotice(LABELS.syntaxHighlightSet(localConfig.syntaxHighlight), false)
        } else if (act.key === 'codeBlockPrefix') {
          localConfig.codeBlockPrefix = localConfig.codeBlockPrefix === false
          setNotice(LABELS.codeBlockPrefixSet(localConfig.codeBlockPrefix), false)
        } else if (act.key === 'sidepanelWorkState') {
          localConfig.sidepanelWorkState = localConfig.sidepanelWorkState === false
          setNotice(LABELS.sidepanelWorkStateSet(localConfig.sidepanelWorkState), false)
        } else if (act.key === 'outerBorder') {
          localConfig.outerBorder = localConfig.outerBorder === false
          setNotice(LABELS.outerBorderSet(localConfig.outerBorder), false)
        } else if (act.key === 'showSessionId') {
          localConfig.showSessionId = localConfig.showSessionId === false
          setNotice(LABELS.showSessionIdSet(localConfig.showSessionId), false)
        } else if (act.key === 'showBranch') {
          localConfig.showBranch = localConfig.showBranch === false
          setNotice(LABELS.showBranchSet(localConfig.showBranch), false)
        } else if (act.key === 'showSparkline') {
          localConfig.showSparkline = localConfig.showSparkline === false
          setNotice(LABELS.showSparklineSet(localConfig.showSparkline), false)
        } else if (act.key === 'asciiArt') {
          localConfig.asciiArt = localConfig.asciiArt === false
          setNotice(LABELS.asciiArtSet(localConfig.asciiArt), false)
        } else if (act.key === 'bellOnPending') {
          localConfig.bellOnPending = localConfig.bellOnPending === false
          setNotice(LABELS.bellOnPendingSet(localConfig.bellOnPending), false)
        } else if (act.key === 'contrast') {
          const cur = normalizeContrast(localConfig.contrast)
          const idx = CONTRAST_VALUES.indexOf(cur)
          const next = CONTRAST_VALUES[(idx + 1) % CONTRAST_VALUES.length]
          localConfig.contrast = next
          refreshPalette()
          const label = next === 0.9 ? LABELS.contrastSoft : (next === 1.15 ? LABELS.contrastHigh : LABELS.contrastStandard)
          setNotice(LABELS.contrastSet(label), false)
        } else if (act.key === 'bellOnTurnEnd') {
          localConfig.bellOnTurnEnd = !(localConfig.bellOnTurnEnd === true)
          setNotice(LABELS.bellOnTurnEndSet(localConfig.bellOnTurnEnd), false)
        }
        draw()
        return
      case 'save-prefs':
        if (typeof saveConfig !== 'function') {
          setNotice(LABELS.noSaveConfig, true)
          draw()
          return
        }
        try {
          const savedPath = await saveConfig(localConfig)
          setNotice(LABELS.savedTo(savedPath || 'config.toml'), false)
        } catch (error) {
          setNotice(error?.message ?? String(error), true)
        }
        draw()
        return
      case 'init-config':
        if (typeof initConfig !== 'function') {
          setNotice(LABELS.noInitConfig, true)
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
    const inputSpec = getInputSpec()
    if (isBusy() || isFinished() || !inputSpec) return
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
      if (trimmed === '/sessions') { finish({ sessions: true }); return }
      if (trimmed === '/quit' || trimmed === '/exit') { finish({ quit: true }); return }
      if (trimmed.startsWith('/')) {
        setNotice(LABELS.unknownCommand(clipFlat(trimmed, Math.max(12, getLastInnerWidth() - 6))), true)
        editor.reset('')
        clearHomeCompletions()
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
      await runAsyncOp(LABELS.busyRegisterWorkspace(shortCwd(trimmed)), async () => {
        const res = await rpc('workspace/create', { request: { path: trimmed } })
        const ws = res?.workspace
        if (!ws?.workspaceId) throw new Error(LABELS.noWorkspace)
        if (typeof actions?.refresh === 'function') {
          try { setConnStatus(await actions.refresh()) } catch {}
        }
        openNewPromptInput({ workspace: ws, targetCwd: ws.path || trimmed })
        setNotice(LABELS.workspaceNotice(res?.created, cleanInline(ws.title || shortCwd(trimmed))), false)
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
      await runAsyncOp(LABELS.busyConnect(trimmed), async () => {
        const next = typeof actions?.connectCustomBase === 'function'
          ? await actions.connectCustomBase(trimmed)
          : getConnStatus()
        setConnStatus(next)
        exitInputToMenu()
        if (next?.status === 'connected') {
          setNotice(LABELS.connected(next.base), false)
        } else {
          setNotice(next?.error || LABELS.connectFailed, true)
        }
      })
      return
    }

    if (inputSpec.kind === 'boot-custom') {
      if (!trimmed) return
      const parts = trimmed.split(':')
      const profile = (parts[0] ?? '').trim()
      const rawPort = (parts[1] ?? '').trim()
      const port = rawPort ? Number(rawPort) : 3080
      if (!profile) {
        setNotice(LABELS.profileEmpty, true)
        draw()
        return
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        setNotice(LABELS.badPort(rawPort), true)
        draw()
        return
      }
      await runAsyncOp(LABELS.busyBootCustom(profile, port), async () => {
        if (typeof actions?.bootLocalHost !== 'function') {
          throw new Error(LABELS.noBootHost)
        }
        const next = await actions.bootLocalHost({ profile, port })
        setConnStatus(next)
        exitInputToMenu()
        if (next?.status === 'connected') {
          setNotice(LABELS.bootedConnected(next.base), false)
        } else {
          setNotice(next?.error || LABELS.bootNotConnected, true)
        }
      })
    }
  }

  return {
    doReprobe,
    doRefresh,
    loadDoctorViewer,
    loadWhereViewer,
    loadCacheViewer,
    loadServeStatusViewer,
    activateItem,
    submitInput,
  }
}

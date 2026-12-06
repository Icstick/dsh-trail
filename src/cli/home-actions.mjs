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

  const doReprobe = () => runAsyncOp('扫描本机端口…', async () => {
    const next = typeof actions?.reprobe === 'function'
      ? await actions.reprobe()
      : (typeof actions?.refresh === 'function' ? await actions.refresh() : getConnStatus())
    setConnStatus(next)
    if (next?.status === 'connected') {
      setNotice(`已连接 ${next.base}（${next.totalCount ?? 0} 会话）`, false)
    } else {
      setNotice(next?.error || '未找到本机 Host', true)
    }
  })

  const doRefresh = () => runAsyncOp('刷新状态…', async () => {
    if (typeof actions?.refresh === 'function') {
      setConnStatus(await actions.refresh())
    }
    const cur = getConnStatus()
    if (cur?.status === 'connected') {
      setNotice(`已连接 ${cur.base}`, false)
    } else {
      setNotice(cur?.error || '未连接', true)
    }
  })

  const loadDoctorViewer = ({ verbose = false } = {}) =>
    runAsyncOp('检查环境与连接…', async () => {
      openViewer(await buildDoctorViewer({ runDoctorInline, verbose }))
    })

  const loadWhereViewer = () => {
    openViewer(buildWhereViewer({ whereInfo, version, connStatus: getConnStatus() }))
  }

  const loadCacheViewer = () => {
    openViewer(buildCacheViewer({ daemon }))
  }

  const loadServeStatusViewer = () => runAsyncOp('查询 serve 状态…', async () => {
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
    await runAsyncOp('创建会话…', async () => {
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
      if (!id) throw new Error('Host 没有返回会话 id')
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
      setNotice(`匹配到 ${prefixMatches.length} 个会话，请输入更长前缀`, true)
      return
    }
    finish({ openId: needle })
  }

  const activateItem = async item => {
    if (!item || isBusy() || isFinished()) return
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
      setNotice(item.description || '请先连接 Host', true)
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
          crumb: '注册工作区',
          title: '输入工作区目录路径',
          help: '注册后新建会话 · Esc 返回',
          initialValue: getWorkdir(),
        })
        return
      case 'prompt-cwd':
        enterInputMode({
          kind: 'new-cwd',
          crumb: '指定目录',
          title: '输入目录路径',
          help: 'Enter 创建空白会话 · Esc 返回',
          initialValue: getWorkdir(),
        })
        return
      case 'prompt-id':
        enterInputMode({
          kind: 'open-id',
          crumb: '按 ID 打开',
          title: '输入会话 ID 或唯一前缀',
          help: '如 session-... 或前 8 位 · Esc 返回',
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
        await runAsyncOp(`切换到 ${act.name}…`, async () => {
          const next = typeof actions?.switchHost === 'function'
            ? await actions.switchHost(act.name)
            : getConnStatus()
          setConnStatus(next)
          if (next?.status === 'connected') {
            setNotice(`已连接 ${act.name} (${next.base})`, false)
          } else {
            setNotice(next?.error || `已切换 ${next?.base}（未连接）`, true)
          }
        })
        return
      case 'prompt-base':
        enterInputMode({
          kind: 'manual-base',
          crumb: '输入地址',
          title: '输入 Host 地址（如 http://127.0.0.1:3080）',
          help: '非回环地址需用 https · Esc 返回',
          initialValue: getConnStatus()?.base ?? localConfig.base ?? 'http://127.0.0.1:3080',
        })
        return
      case 'boot-host':
        await runAsyncOp(`启动 dsh --profile ${act.profile} (:${act.port})…`, async () => {
          if (typeof actions?.bootLocalHost !== 'function') {
            throw new Error('当前环境不支持启动 Host')
          }
          const next = await actions.bootLocalHost({ profile: act.profile, port: act.port })
          setConnStatus(next)
          if (next?.status === 'connected') {
            setNotice(`已启动并连接 ${next.base}`, false)
          } else {
            setNotice(next?.error || 'Host 已启动，暂未连上', true)
          }
        })
        return
      case 'prompt-boot':
        enterInputMode({
          kind: 'boot-custom',
          crumb: '自定义启动',
          title: '输入 profile 或 profile:port',
          help: '默认端口 3080，如 web:3080 · Esc 返回',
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
        await runAsyncOp(`启动 serve --recent ${act.recent}…`, async () => {
          if (typeof daemon?.start !== 'function') throw new Error('当前环境不支持启动 serve')
          const msg = await daemon.start({ recent: act.recent })
          await refreshDaemonStatus()
          setNotice(msg || `serve 已启动（最近 ${act.recent} 个会话）`, false)
        })
        return
      case 'serve-stop':
        await runAsyncOp('停止 serve…', async () => {
          if (typeof daemon?.stop !== 'function') throw new Error('当前环境不支持停止 serve')
          const msg = await daemon.stop()
          await refreshDaemonStatus()
          setNotice(msg || '已停止 serve', false)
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
      case 'set-art-pack':
        localConfig.artPack = act.value
        refreshPalette()
        setNotice(`已切换视觉风格：${act.value}`, false)
        draw()
        return
      case 'set-status-bar-layout':
        localConfig.statusBarLayout = normalizeStatusBarLayout(act.value)
        setNotice(`已切换顶栏布局：${localConfig.statusBarLayout}`, false)
        draw()
        return
      case 'set-process-style':
        localConfig.processStyle = normalizeProcessStyle(act.value)
        setNotice(`已切换过程风格：${localConfig.processStyle}`, false)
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
          setNotice(`语法高亮：${localConfig.syntaxHighlight ? '开' : '关'}`, false)
        } else if (act.key === 'codeBlockPrefix') {
          localConfig.codeBlockPrefix = localConfig.codeBlockPrefix === false
          setNotice(`代码块竖线：${localConfig.codeBlockPrefix ? '开' : '关'}`, false)
        } else if (act.key === 'sidepanelWorkState') {
          localConfig.sidepanelWorkState = localConfig.sidepanelWorkState === false
          setNotice(`侧栏 [work-state]：${localConfig.sidepanelWorkState ? '开' : '关'}`, false)
        } else if (act.key === 'outerBorder') {
          localConfig.outerBorder = localConfig.outerBorder === false
          setNotice(`全屏外边框：${localConfig.outerBorder ? '开' : '关'}`, false)
        } else if (act.key === 'showSessionId') {
          localConfig.showSessionId = localConfig.showSessionId === false
          setNotice(`顶栏短 #ID：${localConfig.showSessionId ? '开' : '关'}`, false)
        } else if (act.key === 'showBranch') {
          localConfig.showBranch = localConfig.showBranch === false
          setNotice(`顶栏目录/分支：${localConfig.showBranch ? '开' : '关'}`, false)
        } else if (act.key === 'showSparkline') {
          localConfig.showSparkline = localConfig.showSparkline === false
          setNotice(`速率微图：${localConfig.showSparkline ? '开' : '关'}`, false)
        } else if (act.key === 'asciiArt') {
          localConfig.asciiArt = localConfig.asciiArt === false
          setNotice(`ASCII 装饰：${localConfig.asciiArt ? '开' : '关'}`, false)
        } else if (act.key === 'bellOnPending') {
          localConfig.bellOnPending = localConfig.bellOnPending === false
          setNotice(`待审批/提问响铃：${localConfig.bellOnPending ? '开' : '关'}`, false)
        } else if (act.key === 'contrast') {
          const cur = normalizeContrast(localConfig.contrast)
          const idx = CONTRAST_VALUES.indexOf(cur)
          const next = CONTRAST_VALUES[(idx + 1) % CONTRAST_VALUES.length]
          localConfig.contrast = next
          refreshPalette()
          const label = next === 0.9 ? '0.9 柔和' : (next === 1.15 ? '1.15 高对比' : '1.0 标准（默认）')
          setNotice(`对比度：${label}`, false)
        } else if (act.key === 'bellOnTurnEnd') {
          localConfig.bellOnTurnEnd = !(localConfig.bellOnTurnEnd === true)
          setNotice(`回合结束响铃：${localConfig.bellOnTurnEnd ? '开' : '关'}`, false)
        }
        draw()
        return
      case 'save-prefs':
        if (typeof saveConfig !== 'function') {
          setNotice('不支持写入配置', true)
          draw()
          return
        }
        try {
          const savedPath = await saveConfig(localConfig)
          setNotice(`已保存：${savedPath || 'config.toml'}`, false)
        } catch (error) {
          setNotice(error?.message ?? String(error), true)
        }
        draw()
        return
      case 'init-config':
        if (typeof initConfig !== 'function') {
          setNotice('不支持初始化配置', true)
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
        setNotice('未知命令：' + clipFlat(trimmed, Math.max(12, getLastInnerWidth() - 6)), true)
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
      await runAsyncOp(`注册工作区 ${shortCwd(trimmed)}…`, async () => {
        const res = await rpc('workspace/create', { request: { path: trimmed } })
        const ws = res?.workspace
        if (!ws?.workspaceId) throw new Error('Host 未返回工作区信息')
        if (typeof actions?.refresh === 'function') {
          try { setConnStatus(await actions.refresh()) } catch {}
        }
        openNewPromptInput({ workspace: ws, targetCwd: ws.path || trimmed })
        setNotice((res?.created ? '已注册工作区：' : '工作区已存在：') + cleanInline(ws.title || shortCwd(trimmed)), false)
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
      await runAsyncOp(`连接 ${trimmed}…`, async () => {
        const next = typeof actions?.connectCustomBase === 'function'
          ? await actions.connectCustomBase(trimmed)
          : getConnStatus()
        setConnStatus(next)
        exitInputToMenu()
        if (next?.status === 'connected') {
          setNotice(`已连接 ${next.base}`, false)
        } else {
          setNotice(next?.error || '连接失败', true)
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
        setNotice('profile 不能为空：输入 profile 或 profile:port', true)
        draw()
        return
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        setNotice('端口要是 1-65535 的整数：' + rawPort, true)
        draw()
        return
      }
      await runAsyncOp(`启动 ${profile} (:${port})…`, async () => {
        if (typeof actions?.bootLocalHost !== 'function') {
          throw new Error('当前环境不支持启动 Host')
        }
        const next = await actions.bootLocalHost({ profile, port })
        setConnStatus(next)
        exitInputToMenu()
        if (next?.status === 'connected') {
          setNotice(`已启动并连接 ${next.base}`, false)
        } else {
          setNotice(next?.error || 'Host 已启动，暂未连上', true)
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

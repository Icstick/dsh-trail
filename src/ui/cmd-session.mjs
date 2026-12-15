// Session-management slash commands: /rename, /new, /archive, /unarchive,
// /fork, /trajectory, /sessions, /split, /find, /export.
import fs from 'node:fs'
import path from 'node:path'
import { shortCwd, shortAge, eventText } from '../render/text.mjs'
import { cleanInline, normPath } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipFlat, clipWithEllipsis } from './width.mjs'
import { openList, closeList } from './list-layer.mjs'
import { openUsageList } from './usage-list.mjs'
import { resolveExportFormat, formatSession } from './export-format.mjs'
import { buildSessionIndex, filterSessions, groupByWorkspace } from '../session/session-index.mjs'
import { formatNoteError, notifyNote } from './cmd-helpers.mjs'
import { defineLabels } from '../i18n.mjs'

// Notes, titles and hints for the session commands.
const LABELS = defineLabels('cmdSession', {
  usageRename: '用法：/rename 新标题',
  renamed: '已改名：',
  renameFailed: '改名失败：',
  missingSessionId: 'Host 没有返回会话 id',
  created: '已新建：',
  createdMid: ' · ',
  createFailed: '新建失败：',
  sessionsSuffix: ' 个会话',
  currentDirTag: '○ [当前会话目录]  ·  ',
  pickWsTitlePrefix: '选择工作区新建会话 (',
  pickWsTitleSuffix: ')',
  pickWsHint: '↑↓ 选 · Enter 新建 · Esc 关闭',
  noSuchWsPrefix: '没有第 ',
  noSuchWsMid: ' 个工作区（共 ',
  noSuchWsSuffix: ' 个）',
  usageNew: '用法：/new [工作区序号|目录]',
  archived: '已归档',
  archiveNotApplied: '归档未生效',
  unarchived: '已取消归档',
  runningCannotArchive: '会话运行中，先 Ctrl+C 停止再归档',
  archiveFailed: '归档失败：',
  unarchiveFailed: '取消归档失败：',
  missingNewSessionId: 'Host 没有返回新会话 id',
  forked: '已 fork 到 ',
  forkFailed: 'fork 失败：',
  outlineLabel: '轨迹',
  outlineEmpty: '  这个会话还没有轮次记录',
  escClose: 'Esc 关闭',
  outlineTitlePrefix: '轨迹 · ',
  outlineRoundsMid: ' 轮 · ',
  outlineStepsMid: ' 步 · LLM ',
  outlineToolsMid: ' · 工具 ',
  outlineHint: '↑↓ 选 · Enter 跳转 · Esc 关闭',
  jumpedPrefix: '已跳到第 ',
  jumpedSuffix: ' 轮',
  turnNotLoaded: '这一轮不在已加载的历史里（往上翻会拉更早）',
  noMatchingSessions: '没有匹配的会话',
  usageFailed: '无法获取用量信息',
  withSubagents: '含子代理',
  archiveUnknown: '归档未知',
  archivedCountSuffix: ' 条归档',
  subagentsCountSuffix: ' 条子代理',
  hiddenPrefix: '隐藏 ',
  noteSep: ' · ',
  sessionsTitlePrefix: '会话 ',
  sessionsTitleSuffix: ' 个',
  noteWrapOpen: '（',
  noteWrapClose: '）',
  pickSessHintBoth: '↑↓ 选 · Enter 切换会话 · s 分屏打开 · 组头 Enter 折叠 · Esc 收起',
  pickSessHintOne: '↑↓ 选 · Enter 切换会话 · 组头 Enter 折叠 · Esc 收起',
  switched: '已切换：',
  splitOpened: '已分屏打开：',
  searchFailed: '搜索失败：',
  noRecentSupport: '当前视图不支持最近会话切换',
  noSplitPicker: '当前视图不支持分屏选择器',
  noSplitSupport: '当前视图不支持分屏',
  splitCreated: '已新建分屏会话：',
  splitCreateFailed: '分屏新建失败：',
  noMatchPrefix: '没有匹配 "',
  noMatchSuffix: '" 的会话',
  splitMatchTitlePrefix: '分屏匹配 "',
  splitMatchTitleMid: '" (',
  splitMatchTitleSuffix: ')',
  splitPickHint: '↑↓ 选 · Enter 分屏打开 · Esc 关闭',
  splitFetchFailed: '分屏拉取失败：',
  searchCleared: '已清除搜索高亮',
  usageFind: '用法：/find <关键词>（无参清除高亮）',
  hitPrefix: '命中 ',
  noSearchResults: '当前没有活跃的搜索结果',
  notInLoadedPrefix: '已加载记录里没找到 "',
  quoteSuffix: '"',
  streamHitPrefix: '流式输出命中 "',
  streamHitSuffix: '"（Esc 清除）',
  searchTitlePrefix: '搜索 "',
  searchTitleMid: '" · ',
  searchTitleSuffix: ' 条命中',
  searchHint: '↑↓ 选 · Enter 跳转 · F3/Alt+G 下一处 · Esc 关',
  locatedPrefix: '已定位到 #',
  notInVisibleHistory: '这一条不在当前可见历史中',
  usageExport: '用法：/export [文件] [--format md|html|json] [--tools]',
  unknownOptionPrefix: '未知选项：',
  unknownOptionSuffix: '（用法：/export [文件] [--format md|html|json] [--tools]）',
  exportedPrefix: '已导出 [',
  exportedMid: ']：',
  exportedOpen: ' (',
  exportedClose: 'B)',
  exportFailed: '导出失败：',
  noFilesSplit: '当前视图不支持分屏文件浏览',
  noGitSplit: '当前视图不支持分屏 Git 面板',
  noInboxSupport: '当前视图不支持跨会话待答收件箱',
  noMonitorSupport: '当前视图不支持并行监控面板',
  noMonitorSplit: '当前视图不支持分屏并行监控',
  noPinSupport: '当前视图不支持会话置顶',
  usagePin: '用法：/pin [list|next|prev|clear]',
})

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

/**
 * 折叠组是否要在这次渲染里真的收起。
 * 2026-12-04（unresolved #18）：搜索命中比折叠优先——折叠是用户显式动作，
 * 但藏在折叠组里的命中等于没搜到，所以组里有命中就强制展开。
 */
export function shouldFoldGroup(group, hits, needle, foldedGroups) {
  if (!foldedGroups.has(group.cwd)) return false
  if (needle === '') return true
  return !group.entries.some(entry => hits.has(entry.id))
}

export function searchableEventText(ev) {
  if (!ev || typeof ev !== 'object') return ''
  const parts = []
  const base = eventText(ev)
  if (base) parts.push(base)

  if (ev.type === 'assistant/message') {
    const content = ev.data?.message?.content ?? ev.data?.content
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'reasoning' && block.text) parts.push(String(block.text))
      }
    }
  } else if (ev.type === 'tool/call' && !base) {
    parts.push(String(ev.data?.name ?? ev.data?.toolName ?? ''))
    if (ev.data?.arguments !== undefined || ev.data?.input !== undefined) {
      parts.push(typeof ev.data?.arguments === 'string'
        ? ev.data.arguments
        : JSON.stringify(ev.data?.arguments ?? ev.data?.input ?? ''))
    }
  } else if (ev.type === 'tool/ptc-dispatch') {
    parts.push(String(ev.data?.name ?? ev.data?.toolName ?? ''))
    if (ev.data?.content !== undefined) {
      parts.push(typeof ev.data.content === 'string' ? ev.data.content : JSON.stringify(ev.data.content))
    }
    if (ev.data?.arguments !== undefined) {
      parts.push(typeof ev.data.arguments === 'string' ? ev.data.arguments : JSON.stringify(ev.data.arguments))
    }
  } else if (ev.type === 'approval/asked') {
    parts.push(String(ev.data?.toolName ?? ev.data?.tool ?? ''))
    if (ev.data?.reason) parts.push(String(ev.data.reason))
  } else if (ev.type === 'turn/error' || ev.type === 'agent/error') {
    const msg = ev.data?.message ?? ev.data?.error?.message ?? ev.data?.reason ?? ''
    if (msg) parts.push(typeof msg === 'string' ? msg : JSON.stringify(msg))
  } else if (ev.type === 'job/registered' || ev.type === 'job/settled') {
    if (ev.data?.kind) parts.push(String(ev.data.kind))
    if (ev.data?.label) parts.push(String(ev.data.label))
  }

  return cleanInline(parts.filter(Boolean).join(' '))
}

export async function runSessionCommand(text, ctx) {
  const { state, rpc, ui, noteTimer, redraw, panes, workspaces, jumpToSeq } = ctx
  const fmtError = ctx.formatNoteError ?? formatNoteError
  const notify = ctx.notifyNote ?? notifyNote
  const sessionId = ctx.sessionId ?? panes?.activeSessionPane?.()?.sessionId
  const openInPane = nextId => (typeof panes?.retargetPane === 'function'
    ? panes.retargetPane(panes.activeSessionPane?.(), nextId)
    : ctx.openInPane?.(nextId))
  const openSplit = typeof panes?.openSplit === 'function'
    ? id => panes.openSplit(id)
    : ctx.openSplit
  const registry = workspaces?.state

  if (text === '/rename' || text.startsWith('/rename ')) {
    const title = cleanInline(text.slice(7))
    if (!title) {
      notify(ctx, LABELS.usageRename, { level: 'warn' })
    } else {
      try {
        const value = await rpc('session/rename', { request: { sessionId, title } })
        state?.mergeProjections?.({ title: value?.title ?? title })
        notify(ctx, LABELS.renamed + clipFlat(value?.title ?? title, 40), { level: 'success' })
      } catch (error) {
        notify(ctx, fmtError(LABELS.renameFailed, error, 60), { level: 'error' })
      }
    }
    redraw(); return true
  }

  if (text === '/new' || text.startsWith('/new ')) {
    const rawArg = text.slice(4).trim()
    const wsItems = registry?.items ?? []

    const createInTarget = async ({ workspaceId, cwd, label }) => {
      try {
        const request = workspaceId ? { workspaceId } : { cwd }
        const value = await rpc('session/create', { request })
        if (!value?.sessionId) throw new Error(LABELS.missingSessionId)
        openInPane(value.sessionId)
        const shortId = cleanInline(value.sessionId).replace('session-', '').slice(0, 8)
        notify(ctx, LABELS.created + shortId + LABELS.createdMid + label, { level: 'success' })
      } catch (error) {
        notify(ctx, fmtError(LABELS.createFailed, error, 60), { level: 'error' })
      }
    }

    if (!rawArg && wsItems.length > 0) {
      ui.popupOverride = null
      const rows = wsItems.map((ws, idx) => {
        const total = ws.sessionIds?.length ?? 0
        const archivedCount = (ws.sessionIds ?? []).filter(id => registry.isArchived(id)).length
        const here = Boolean(state.header?.cwd && normPath(ws.path) === normPath(state.header.cwd))
        const title = cleanInline(ws.title) || shortCwd(ws.path)
        return {
          label: (here ? '● ' : '○ ') + (idx + 1) + '. ' + title + '  ·  ' + shortCwd(ws.path) + '  ·  ' + (total - archivedCount) + LABELS.sessionsSuffix,
          onEnter: async () => {
            closeList(ui)
            await createInTarget({ workspaceId: ws.workspaceId, label: clipFlat(title, 32) })
            redraw()
          },
        }
      })
      const currentCwd = state.header?.cwd ? stripTerminalControls(state.header.cwd, { preserveNewlines: false }).trim() : ''
      if (currentCwd && !wsItems.some(ws => normPath(ws.path) === normPath(currentCwd))) {
        rows.push({
          label: LABELS.currentDirTag + shortCwd(currentCwd),
          onEnter: async () => {
            closeList(ui)
            await createInTarget({ cwd: currentCwd, label: shortCwd(currentCwd) })
            redraw()
          },
        })
      }
      const list = openList(ui, {
        title: LABELS.pickWsTitlePrefix + wsItems.length + LABELS.pickWsTitleSuffix,
        hint: LABELS.pickWsHint,
        rows,
      })
      const hereIdx = state.header?.cwd
        ? wsItems.findIndex(ws => normPath(ws.path) === normPath(state.header.cwd))
        : -1
      list.index = hereIdx >= 0 ? hereIdx : 0
      if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
      redraw(); return true
    }

    if (/^\d+$/u.test(rawArg) && wsItems.length > 0) {
      const idx = Number(rawArg) - 1
      const chosen = idx >= 0 && idx < wsItems.length ? wsItems[idx] : null
      if (!chosen) {
        notify(ctx, LABELS.noSuchWsPrefix + rawArg + LABELS.noSuchWsMid + wsItems.length + LABELS.noSuchWsSuffix, { level: 'warn' })
        redraw(); return true
      }
      const title = cleanInline(chosen.title) || shortCwd(chosen.path)
      await createInTarget({ workspaceId: chosen.workspaceId, label: clipFlat(title, 32) })
      redraw(); return true
    }

    const rawTarget = (rawArg === '.' ? state.header?.cwd : rawArg) || state.header?.cwd
    const target = rawTarget ? stripTerminalControls(rawTarget, { preserveNewlines: false }).trim() : ''
    if (!target) {
      notify(ctx, LABELS.usageNew, { level: 'warn' })
    } else {
      const matched = wsItems.find(ws => normPath(ws.path) === normPath(target))
      if (matched) {
        await createInTarget({ workspaceId: matched.workspaceId, label: clipFlat(cleanInline(matched.title) || shortCwd(target), 32) })
      } else {
        await createInTarget({ cwd: target, label: shortCwd(target) })
      }
    }
    redraw(); return true
  }

  if (text === '/archive' || text === '/unarchive') {
    const archive = text === '/archive'
    try {
      const value = await rpc(archive ? 'workspace/archiveSession' : 'workspace/unarchiveSession', { request: { sessionId } })
      const ids = value?.archivedSessionIds ?? []
      notify(
        ctx,
        archive
          ? (ids.includes(sessionId) ? LABELS.archived : LABELS.archiveNotApplied)
          : LABELS.unarchived,
        { level: 'info' },
      )
    } catch (error) {
      const message = String(error?.message ?? error)
      if (/session-active/.test(message)) {
        notify(ctx, LABELS.runningCannotArchive, { level: 'warn' })
      } else {
        notify(ctx, fmtError(archive ? LABELS.archiveFailed : LABELS.unarchiveFailed, error, 50), { level: 'error' })
      }
    }
    redraw(); return true
  }

  if (text === '/fork' || text.startsWith('/fork ')) {
    const atSeq = Number(text.slice(5).trim())
    try {
      const request = { sessionId }
      if (Number.isFinite(atSeq) && atSeq > 0) request.atSeq = atSeq
      const value = await rpc('session/fork', { request })
      if (!value?.sessionId) throw new Error(LABELS.missingNewSessionId)
      openInPane(value.sessionId)
      const shortId = cleanInline(value.sessionId).replace('session-', '').slice(0, 8)
      notify(ctx, LABELS.forked + shortId, { level: 'success' })
    } catch (error) {
      notify(ctx, fmtError(LABELS.forkFailed, error, 60), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/trajectory' || text === '/traj') {
    const outline = state.projections?.turnOutline ?? []
    const stats = state.projections?.sessionStats ?? {}
    if (outline.length === 0) {
      closeList(ui)
      ui.popupOverride = [LABELS.outlineLabel, LABELS.outlineEmpty]
      notify(ctx, LABELS.escClose, { level: 'info' })
      redraw(); return true
    }
    const recent = outline.slice(-20).reverse()
    ui.popupOverride = null
    openList(ui, {
      title: LABELS.outlineTitlePrefix + (stats.turns ?? outline.length) + LABELS.outlineRoundsMid + (stats.steps ?? '?') + LABELS.outlineStepsMid
        + seconds(stats.llmMs) + LABELS.outlineToolsMid + seconds(stats.toolMs),
      hint: LABELS.outlineHint,
      filterable: true,
      rows: recent.map(item => ({
        label: '#' + String(item.turn).padStart(3) + '  ' + clipFlat(item.prompt ?? '', 48),
        onEnter: () => {
          const moved = jumpToSeq ? jumpToSeq(item.seq) : false
          closeList(ui)
          notify(
            ctx,
            moved ? LABELS.jumpedPrefix + item.turn + LABELS.jumpedSuffix : LABELS.turnNotLoaded,
            { level: moved ? 'info' : 'warn' },
          )
          redraw()
        },
      })),
    })
    if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    redraw(); return true
  }

  if (text === '/usage') {
    try {
      const result = await rpc('session/list', { _request: {} })
      const items = Array.isArray(result) ? result : result?.items
      if (!Array.isArray(items)) throw new Error('session/list')
      if (!openUsageList(ui, items, panes?.panes ?? [], registry)) {
        notify(ctx, LABELS.noMatchingSessions, { level: 'info' })
      }
    } catch (error) {
      notify(ctx, fmtError(LABELS.usageFailed, error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/sessions' || text.startsWith('/sessions ')) {
    const args = cleanInline(text.slice(9)).split(' ').filter(Boolean)
    const includeSubagents = args.includes('--all') || args.includes('-a')
    const query = args.filter(arg => arg !== '--all' && arg !== '-a').join(' ')
    try {
      const result = await rpc('session/list', { _request: {} })
      const all = Array.isArray(result?.items) ? result.items : []
      const archivedIds = new Set()
      for (const item of all) {
        if (item?.sessionId && registry?.isArchived(item.sessionId)) archivedIds.add(item.sessionId)
      }
      const index = buildSessionIndex(all, { archived: archivedIds, includeSubagents })
      const { hidden, hiddenSubagents } = index
      const { matched, hits } = filterSessions(index.entries, query)
      const needle = String(query ?? '').trim()
      if (matched.length === 0) {
        closeList(ui)
        notify(ctx, LABELS.noMatchingSessions, { level: 'info' })
        redraw(); return true
      }
      const groups = groupByWorkspace(matched)
      const notes = []
      if (includeSubagents) notes.push(LABELS.withSubagents)
      if (!registry?.loaded) notes.push(LABELS.archiveUnknown)
      const hiddenNotes = []
      if (hidden > 0) hiddenNotes.push(hidden + LABELS.archivedCountSuffix)
      if (hiddenSubagents > 0) hiddenNotes.push(hiddenSubagents + LABELS.subagentsCountSuffix)
      if (hiddenNotes.length > 0) notes.push(LABELS.hiddenPrefix + hiddenNotes.join(LABELS.noteSep))
      const title = LABELS.sessionsTitlePrefix + matched.length + LABELS.sessionsTitleSuffix + (notes.length > 0 ? LABELS.noteWrapOpen + notes.join(LABELS.noteSep) + LABELS.noteWrapClose : '')
      if (!(ui.sessionGroupsCollapsed instanceof Set)) ui.sessionGroupsCollapsed = new Set()
      const foldedGroups = ui.sessionGroupsCollapsed
      ui.completions = []
      ui.popupOverride = null
      const hint = typeof openSplit === 'function'
        ? LABELS.pickSessHintBoth
        : LABELS.pickSessHintOne
      const isPinned = id => (typeof ctx.isPinned === 'function' ? Boolean(ctx.isPinned(id)) : Boolean(ctx.pinStore?.has?.(id)))
      const showPanel = focusCwd => {
        const previousOffset = focusCwd === undefined ? 0 : (ui.list?.scrollOffset ?? 0)
        const rows = []
        for (const group of groups) {
          const isFolded = shouldFoldGroup(group, hits, needle, foldedGroups)
          rows.push({
            groupCwd: group.cwd,
            label: (isFolded ? '\u25b8 ' : '\u25be ') + group.label + '  ' + group.entries.length,
            onEnter: () => {
              if (isFolded) foldedGroups.delete(group.cwd)
              else foldedGroups.add(group.cwd)
              showPanel(group.cwd)
              redraw()
            },
          })
          if (isFolded) continue
          const sortedEntries = [...group.entries].sort((a, b) => {
            const ap = isPinned(a.id) ? 1 : 0
            const bp = isPinned(b.id) ? 1 : 0
            return bp - ap
          })
          sortedEntries.forEach((entry, position) => {
            const branch = position === sortedEntries.length - 1 ? '\u2514 ' : '\u251c '
            const head = branch + (entry.running ? '\u25cf ' : '  ') + (isPinned(entry.id) ? '★ ' : '')
            const titleText = clipWithEllipsis(entry.title, 28)
            const tail = '  ·  ' + shortCwd(entry.cwd) + '  ·  ' + shortAge(entry.updatedAt)
            const row = {
              label: head + titleText + tail,
              onEnter: () => {
                closeList(ui)
                openInPane(entry.id)
                notify(ctx, LABELS.switched + clipWithEllipsis(entry.title, 24), { level: 'info' })
                redraw()
              },
              ...(typeof openSplit === 'function'
                ? {
                  keystrokes: {
                    s: () => {
                      closeList(ui)
                      openSplit(entry.id)
                      notify(ctx, LABELS.splitOpened + clipWithEllipsis(entry.title, 24), { level: 'success' })
                      redraw()
                    },
                  },
                }
                : {}),
            }
            if (needle !== '' && hits.get(entry.id) === 'title') {
              row.parts = [{ text: head }, { text: titleText, match: needle }, { text: tail }]
            }
            rows.push(row)
          })
        }
        const list = openList(ui, { title, hint, rows, filterable: true })
        const firstMember = rows.findIndex(row => !row.groupCwd)
        const target = focusCwd === undefined
          ? (firstMember >= 0 ? firstMember : 0)
          : rows.findIndex(row => row.groupCwd === focusCwd)
        list.index = target >= 0 ? Math.min(target, Math.max(0, rows.length - 1)) : 0
        list.scrollOffset = Math.max(0, Math.min(previousOffset, Math.max(0, rows.length - 1)))
      }
      showPanel()
      if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    } catch (error) {
      notify(ctx, fmtError(LABELS.searchFailed, error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/recent') {
    if (typeof ctx.openRecentSwitcher === 'function') await ctx.openRecentSwitcher()
    else notify(ctx, LABELS.noRecentSupport, { level: 'warn' })
    redraw(); return true
  }

  if (text === '/inbox') {
    if (typeof ctx.openInbox === 'function') await ctx.openInbox()
    else notify(ctx, LABELS.noInboxSupport, { level: 'warn' })
    redraw(); return true
  }

  if (text === '/monitor' || text === '/tasks') {
    if (typeof ctx.openMonitor === 'function') await ctx.openMonitor(text)
    else notify(ctx, LABELS.noMonitorSupport, { level: 'warn' })
    redraw(); return true
  }

  if (text === '/pins') {
    if (typeof ctx.openPins === 'function') await ctx.openPins()
    else notify(ctx, LABELS.noPinSupport, { level: 'warn' })
    redraw(); return true
  }

  if (text === '/pin' || text.startsWith('/pin ')) {
    const sub = cleanInline(text.slice(4)).toLowerCase()
    if (!sub) {
      if (typeof ctx.togglePin === 'function') await ctx.togglePin()
      else notify(ctx, LABELS.noPinSupport, { level: 'warn' })
    } else if (sub === 'list') {
      if (typeof ctx.openPins === 'function') await ctx.openPins()
      else notify(ctx, LABELS.noPinSupport, { level: 'warn' })
    } else if (sub === 'next') {
      if (typeof ctx.cyclePin === 'function') await ctx.cyclePin(1)
      else notify(ctx, LABELS.noPinSupport, { level: 'warn' })
    } else if (sub === 'prev') {
      if (typeof ctx.cyclePin === 'function') await ctx.cyclePin(-1)
      else notify(ctx, LABELS.noPinSupport, { level: 'warn' })
    } else if (sub === 'clear') {
      if (typeof ctx.clearPins === 'function') await ctx.clearPins()
      else notify(ctx, LABELS.noPinSupport, { level: 'warn' })
    } else {
      notify(ctx, LABELS.usagePin, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/split' || text.startsWith('/split ')) {
    const arg = cleanInline(text.slice(6))
    if (!arg) {
      if (typeof ctx.openSplitPicker === 'function') await ctx.openSplitPicker(null)
      else notify(ctx, LABELS.noSplitPicker, { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'recent') {
      if (typeof ctx.openRecentSwitcher === 'function') await ctx.openRecentSwitcher()
      else notify(ctx, LABELS.noRecentSupport, { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'vertical' || arg === 'v') {
      if (typeof ctx.openSplitPicker === 'function') await ctx.openSplitPicker('vertical')
      else notify(ctx, LABELS.noSplitPicker, { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'horizontal' || arg === 'h') {
      if (typeof ctx.openSplitPicker === 'function') await ctx.openSplitPicker('horizontal')
      else notify(ctx, LABELS.noSplitPicker, { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'new') {
      if (typeof ctx.openSplitNew === 'function') {
        await ctx.openSplitNew()
      } else if (typeof openSplit === 'function') {
        try {
          const targetCwd = state.header?.cwd || ctx.cwd || process.cwd()
          const created = await rpc('session/create', { request: { cwd: targetCwd } })
          if (!created?.sessionId) throw new Error(LABELS.missingSessionId)
          openSplit(created.sessionId)
          notify(ctx, LABELS.splitCreated + cleanInline(created.sessionId).replace('session-', '').slice(0, 8), { level: 'success' })
        } catch (error) {
          notify(ctx, fmtError(LABELS.splitCreateFailed, error, 50), { level: 'error' })
        }
      } else {
        notify(ctx, LABELS.noSplitSupport, { level: 'warn' })
      }
      redraw(); return true
    }
    if (arg === 'monitor') {
      if (typeof ctx.openMonitorSplit === 'function') {
        ctx.openMonitorSplit()
      } else {
        notify(ctx, LABELS.noMonitorSplit, { level: 'warn' })
      }
      redraw(); return true
    }
    if (arg === 'files' || arg.startsWith('files ')) {
      const subpath = arg.slice(5).trim()
      if (typeof ctx.openFilesSplit === 'function') {
        ctx.openFilesSplit(subpath)
      } else {
        notify(ctx, LABELS.noFilesSplit, { level: 'warn' })
      }
      redraw(); return true
    }
    if (arg === 'git') {
      if (typeof ctx.openGitSplit === 'function') {
        ctx.openGitSplit()
      } else {
        notify(ctx, LABELS.noGitSplit, { level: 'warn' })
      }
      redraw(); return true
    }
    try {
      const result = await rpc('session/list', { _request: {} })
      const all = Array.isArray(result?.items) ? result.items : []
      const archivedIds = new Set()
      for (const item of all) {
        if (item?.sessionId && registry?.isArchived(item.sessionId)) archivedIds.add(item.sessionId)
      }
      const { entries } = buildSessionIndex(all, { archived: archivedIds })
      const needle = arg.toLowerCase()
      const exact = entries.find(item => item.id.toLowerCase() === needle)
      const matches = exact ? [exact] : filterSessions(entries, arg).matched
      if (matches.length === 0) {
        notify(ctx, LABELS.noMatchPrefix + clipFlat(arg, 24) + LABELS.noMatchSuffix, { level: 'warn' })
      } else if (matches.length === 1 && typeof openSplit === 'function') {
        openSplit(matches[0].id)
        notify(ctx, LABELS.splitOpened + clipWithEllipsis(matches[0].title, 24), { level: 'success' })
      } else if (typeof openSplit === 'function') {
        ui.completions = []
        ui.popupOverride = null
        openList(ui, {
          title: LABELS.splitMatchTitlePrefix + clipFlat(arg, 16) + LABELS.splitMatchTitleMid + matches.length + LABELS.splitMatchTitleSuffix,
          hint: LABELS.splitPickHint,
          filterable: true,
          rows: matches.slice(0, 40).map(item => ({
            label: clipWithEllipsis(item.title, 28) + '  ·  ' + shortCwd(item.cwd) + '  ·  ' + shortAge(item.updatedAt),
            onEnter: () => {
              closeList(ui)
              openSplit(item.id)
              notify(ctx, LABELS.splitOpened + clipWithEllipsis(item.title, 24), { level: 'success' })
              redraw()
            },
          })),
        })
      }
    } catch (error) {
      notify(ctx, fmtError(LABELS.splitFetchFailed, error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/find' || text.startsWith('/find ')) {
    const query = cleanInline(text.slice(5))
    if (!query) {
      if (ui.search?.query) {
        ui.search = null
        closeList(ui)
        notify(ctx, LABELS.searchCleared, { level: 'info' })
      } else {
        notify(ctx, LABELS.usageFind, { level: 'warn' })
      }
      redraw(); return true
    }
    if (query === '--next' || query === '--prev') {
      const delta = query === '--prev' ? -1 : 1
      if (typeof ctx.jumpSearch === 'function') {
        ctx.jumpSearch(delta)
      } else if (ui.search?.matches?.length > 0) {
        const len = ui.search.matches.length
        const cur = typeof ui.search.index === 'number' ? ui.search.index : -1
        const nextIdx = (((cur + delta) % len) + len) % len
        ui.search.index = nextIdx
        const hit = ui.search.matches[nextIdx]
        ui.anchor = hit.unitId
        jumpToSeq?.(hit.seq)
        notify(ctx, LABELS.hitPrefix + (nextIdx + 1) + '/' + len + ' (#' + hit.seq + ')', { level: 'info' })
      } else {
        notify(ctx, LABELS.noSearchResults, { level: 'info' })
      }
      redraw(); return true
    }
    const needle = query.toLowerCase()
    const chronoMatches = []
    const events = state.events ?? []
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i]
      if (!ev || typeof ev.seq !== 'number') continue
      const clean = searchableEventText(ev)
      if (!clean) continue
      const idx = clean.toLowerCase().indexOf(needle)
      if (idx === -1) continue
      const start = Math.max(0, idx - 12)
      const snippet = (start > 0 ? '…' : '') + clean.slice(start)
      chronoMatches.push({ seq: ev.seq, unitId: 'e' + ev.seq, snippet: clipWithEllipsis(snippet, 56) })
    }
    let hasStreamMatch = false
    for (const [, entry] of state?.streaming ?? []) {
      if (!entry || entry.done) continue
      const combined = cleanInline((entry.text ?? '') + ' ' + (entry.reasoning ?? ''))
      if (combined.toLowerCase().includes(needle)) {
        hasStreamMatch = true
        break
      }
    }
    if (chronoMatches.length === 0 && !hasStreamMatch) {
      ui.search = null
      closeList(ui)
      notify(ctx, LABELS.notInLoadedPrefix + clipFlat(query, 24) + LABELS.quoteSuffix, { level: 'info' })
      redraw(); return true
    }
    ui.search = {
      query,
      sessionId: sessionId ?? null,
      matches: chronoMatches,
      index: chronoMatches.length > 0 ? chronoMatches.length - 1 : -1,
    }
    if (chronoMatches.length === 0 && hasStreamMatch) {
      closeList(ui)
      ui.anchor = 'stream'
      notify(ctx, LABELS.streamHitPrefix + clipFlat(query, 20) + LABELS.streamHitSuffix, { level: 'info' })
      redraw(); return true
    }
    const popupMatches = chronoMatches.slice(-40).reverse()
    ui.completions = []
    ui.popupOverride = null
    openList(ui, {
      title: LABELS.searchTitlePrefix + clipFlat(query, 18) + LABELS.searchTitleMid + chronoMatches.length + LABELS.searchTitleSuffix,
      hint: LABELS.searchHint,
      rows: popupMatches.map(hit => ({
        label: '#' + String(hit.seq).padStart(4) + '  ' + hit.snippet,
        onEnter: () => {
          closeList(ui)
          ui.anchor = 'e' + hit.seq
          if (ui.search) {
            const foundIdx = chronoMatches.findIndex(m => m.seq === hit.seq)
            if (foundIdx >= 0) ui.search.index = foundIdx
          }
          const moved = jumpToSeq ? jumpToSeq(hit.seq) : false
          notify(
            ctx,
            moved ? LABELS.locatedPrefix + hit.seq : LABELS.notInVisibleHistory,
            { level: moved ? 'info' : 'warn' },
          )
          redraw()
        },
      })),
    })
    redraw(); return true
  }

  if (text === '/export' || text.startsWith('/export ')) {
    const tokens = text.slice(7).trim().split(/\s+/u).filter(Boolean)
    let includeTools = false
    let explicitFormat = null
    let rawTarget = ''
    let parseError = null

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]
      if (tok === '--tools') {
        includeTools = true
      } else if (tok === '--format') {
        const next = tokens[i + 1]
        if (!next || next.startsWith('--')) {
          parseError = LABELS.usageExport
          break
        }
        explicitFormat = next
        i += 1
      } else if (tok.startsWith('--format=')) {
        explicitFormat = tok.slice(9)
        if (!explicitFormat) {
          parseError = LABELS.usageExport
          break
        }
      } else if (tok.startsWith('--')) {
        parseError = LABELS.unknownOptionPrefix + clipFlat(tok, 20) + LABELS.unknownOptionSuffix
        break
      } else if (!rawTarget) {
        rawTarget = tok
      } else {
        parseError = LABELS.usageExport
        break
      }
    }

    if (parseError) {
      notify(ctx, parseError, { level: 'warn' })
      redraw(); return true
    }

    const cleanTarget = rawTarget ? stripTerminalControls(rawTarget, { preserveNewlines: false }).trim() : ''
    const shortId = cleanInline(sessionId).replace(/^session-/, '').slice(0, 8) || 'session'
    const baseDir = state.header?.cwd || ctx.cwd || process.cwd()
    try {
      const resolvedFormat = resolveExportFormat({ format: explicitFormat, path: cleanTarget })
      const outPath = cleanTarget
        ? (path.isAbsolute(cleanTarget) ? cleanTarget : path.resolve(baseDir, cleanTarget))
        : path.join(baseDir, 'dsh-session-' + shortId + '.' + resolvedFormat)
      const content = formatSession(state, { sessionId, format: resolvedFormat, includeTools })
      const writer = typeof ctx.writeFile === 'function'
        ? ctx.writeFile
        : (p, body) => {
            fs.mkdirSync(path.dirname(p), { recursive: true })
            fs.writeFileSync(p, body, 'utf8')
          }
      await writer(outPath, content)
      const bytes = Buffer.byteLength(content, 'utf8')
      notify(
        ctx,
        LABELS.exportedPrefix + resolvedFormat.toUpperCase() + LABELS.exportedMid + clipFlat(path.basename(outPath), 24) + LABELS.exportedOpen + bytes + LABELS.exportedClose,
        { level: 'success' },
      )
    } catch (error) {
      notify(ctx, fmtError(LABELS.exportFailed, error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  return false
}

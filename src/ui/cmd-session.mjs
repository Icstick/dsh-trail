// Session-management slash commands: /rename, /new, /archive, /unarchive,
// /fork, /trajectory, /sessions, /split, /find, /export.
import fs from 'node:fs'
import path from 'node:path'
import { titleOf, shortCwd, shortAge, eventText } from '../render/text.mjs'
import { cleanInline, normPath } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clipFlat, clipWithEllipsis } from './width.mjs'
import { openList, closeList } from './list-layer.mjs'
import { formatSessionMarkdown } from './export-md.mjs'

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

export async function runSessionCommand(text, ctx) {
  const { state, rpc, ui, noteTimer, redraw, openInPane, sessionId, workspaces, jumpToSeq, formatNoteError, notifyNote } = ctx
  const registry = workspaces?.state

  if (text === '/rename' || text.startsWith('/rename ')) {
    const title = cleanInline(text.slice(7))
    if (!title) {
      notifyNote(ctx, '用法：/rename 新标题', { level: 'warn' })
    } else {
      try {
        const value = await rpc('session/rename', { request: { sessionId, title } })
        notifyNote(ctx, '已改名：' + clipFlat(value?.title ?? title, 40), { level: 'success' })
      } catch (error) {
        notifyNote(ctx, formatNoteError('改名失败：', error, 60), { level: 'error' })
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
        if (!value?.sessionId) throw new Error('Host 没有返回会话 id')
        openInPane(value.sessionId)
        const shortId = cleanInline(value.sessionId).replace('session-', '').slice(0, 8)
        notifyNote(ctx, '已新建：' + shortId + ' · ' + label, { level: 'success' })
      } catch (error) {
        notifyNote(ctx, formatNoteError('新建失败：', error, 60), { level: 'error' })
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
          label: (here ? '● ' : '○ ') + (idx + 1) + '. ' + title + '  ·  ' + shortCwd(ws.path) + '  ·  ' + (total - archivedCount) + ' 个会话',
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
          label: '○ [当前会话目录]  ·  ' + shortCwd(currentCwd),
          onEnter: async () => {
            closeList(ui)
            await createInTarget({ cwd: currentCwd, label: shortCwd(currentCwd) })
            redraw()
          },
        })
      }
      const list = openList(ui, {
        title: '选择工作区新建会话 (' + wsItems.length + ')',
        hint: '↑↓ 选 · Enter 新建 · Esc 关闭',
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
        notifyNote(ctx, '没有第 ' + rawArg + ' 个工作区（共 ' + wsItems.length + ' 个）', { level: 'warn' })
        redraw(); return true
      }
      const title = cleanInline(chosen.title) || shortCwd(chosen.path)
      await createInTarget({ workspaceId: chosen.workspaceId, label: clipFlat(title, 32) })
      redraw(); return true
    }

    const rawTarget = (rawArg === '.' ? state.header?.cwd : rawArg) || state.header?.cwd
    const target = rawTarget ? stripTerminalControls(rawTarget, { preserveNewlines: false }).trim() : ''
    if (!target) {
      notifyNote(ctx, '用法：/new [工作区序号|目录]', { level: 'warn' })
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
      notifyNote(
        ctx,
        archive
          ? (ids.includes(sessionId) ? '已归档' : '归档未生效')
          : '已取消归档',
        { level: 'info' },
      )
    } catch (error) {
      const message = String(error?.message ?? error)
      if (/session-active/.test(message)) {
        notifyNote(ctx, '会话运行中，先 Ctrl+C 停止再归档', { level: 'warn' })
      } else {
        notifyNote(ctx, formatNoteError(archive ? '归档失败：' : '取消归档失败：', error, 50), { level: 'error' })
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
      if (!value?.sessionId) throw new Error('Host 没有返回新会话 id')
      openInPane(value.sessionId)
      const shortId = cleanInline(value.sessionId).replace('session-', '').slice(0, 8)
      notifyNote(ctx, '已 fork 到 ' + shortId, { level: 'success' })
    } catch (error) {
      notifyNote(ctx, formatNoteError('fork 失败：', error, 60), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/trajectory' || text === '/traj') {
    const outline = state.projections?.turnOutline ?? []
    const stats = state.projections?.sessionStats ?? {}
    if (outline.length === 0) {
      closeList(ui)
      ui.popupOverride = ['轨迹', '  这个会话还没有轮次记录']
      notifyNote(ctx, 'Esc 关闭', { level: 'info' })
      redraw(); return true
    }
    const recent = outline.slice(-20).reverse()
    ui.popupOverride = null
    openList(ui, {
      title: '轨迹 · ' + (stats.turns ?? outline.length) + ' 轮 · ' + (stats.steps ?? '?') + ' 步 · LLM '
        + seconds(stats.llmMs) + ' · 工具 ' + seconds(stats.toolMs),
      hint: '↑↓ 选 · Enter 跳转 · Esc 关闭',
      rows: recent.map(item => ({
        label: '#' + String(item.turn).padStart(3) + '  ' + clipFlat(item.prompt ?? '', 48),
        onEnter: () => {
          const moved = jumpToSeq ? jumpToSeq(item.seq) : false
          closeList(ui)
          notifyNote(
            ctx,
            moved ? '已跳到第 ' + item.turn + ' 轮' : '这一轮不在已加载的历史里（往上翻会拉更早）',
            { level: moved ? 'info' : 'warn' },
          )
          redraw()
        },
      })),
    })
    if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    redraw(); return true
  }

  if (text === '/sessions' || text.startsWith('/sessions ')) {
    const query = cleanInline(text.slice(9))
    try {
      const result = await rpc('session/list', { _request: {} })
      const needle = query.toLowerCase()
      const all = result?.items ?? []
      const visible = all.filter(item => !registry?.isArchived(item.sessionId))
      const hidden = all.length - visible.length
      const items = visible
        .filter(item => !needle || titleOf(item).toLowerCase().includes(needle))
        .sort((left, right) => String(left.cwd ?? '').localeCompare(String(right.cwd ?? ''))
          || (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
        .slice(0, 40)
      if (items.length === 0) {
        closeList(ui)
        notifyNote(ctx, '没有匹配的会话', { level: 'info' })
        redraw(); return true
      }
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: '会话 ' + items.length + ' 个' + (hidden > 0 ? '（隐藏 ' + hidden + ' 条归档）' : ''),
        hint: typeof ctx.openSplit === 'function'
          ? '↑↓ 选 · Enter 切换 · s 分屏打开 · Esc 关闭'
          : '↑↓ 选 · Enter 切换 · Esc 关闭',
        rows: items.map(item => ({
          label: clipWithEllipsis(titleOf(item), 28) + '  ·  ' + shortCwd(item.cwd) + '  ·  ' + shortAge(item.updatedAt),
          onEnter: () => {
            closeList(ui)
            openInPane(item.sessionId)
            notifyNote(ctx, '已切换：' + clipWithEllipsis(titleOf(item), 24), { level: 'info' })
            redraw()
          },
          ...(typeof ctx.openSplit === 'function'
            ? {
              keystrokes: {
                s: () => {
                  closeList(ui)
                  ctx.openSplit(item.sessionId)
                  notifyNote(ctx, '已分屏打开：' + clipWithEllipsis(titleOf(item), 24), { level: 'success' })
                  redraw()
                },
              },
            }
            : {}),
        })),
      })
      if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    } catch (error) {
      notifyNote(ctx, formatNoteError('搜索失败：', error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/split' || text.startsWith('/split ')) {
    const arg = cleanInline(text.slice(6))
    if (!arg) {
      if (typeof ctx.openSplitPicker === 'function') await ctx.openSplitPicker(null)
      else notifyNote(ctx, '当前视图不支持分屏选择器', { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'vertical' || arg === 'v') {
      if (typeof ctx.openSplitPicker === 'function') await ctx.openSplitPicker('vertical')
      else notifyNote(ctx, '当前视图不支持分屏选择器', { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'horizontal' || arg === 'h') {
      if (typeof ctx.openSplitPicker === 'function') await ctx.openSplitPicker('horizontal')
      else notifyNote(ctx, '当前视图不支持分屏选择器', { level: 'warn' })
      redraw(); return true
    }
    if (arg === 'new') {
      if (typeof ctx.openSplitNew === 'function') {
        await ctx.openSplitNew()
      } else if (typeof ctx.openSplit === 'function') {
        try {
          const targetCwd = state.header?.cwd || ctx.cwd || process.cwd()
          const created = await rpc('session/create', { request: { cwd: targetCwd } })
          if (!created?.sessionId) throw new Error('Host 没有返回会话 id')
          ctx.openSplit(created.sessionId)
          notifyNote(ctx, '已新建分屏会话：' + cleanInline(created.sessionId).replace('session-', '').slice(0, 8), { level: 'success' })
        } catch (error) {
          notifyNote(ctx, formatNoteError('分屏新建失败：', error, 50), { level: 'error' })
        }
      } else {
        notifyNote(ctx, '当前视图不支持分屏', { level: 'warn' })
      }
      redraw(); return true
    }
    try {
      const result = await rpc('session/list', { _request: {} })
      const needle = arg.toLowerCase()
      const visible = (result?.items ?? []).filter(item => item?.origin !== 'subagent' && !registry?.isArchived(item.sessionId))
      const exact = visible.find(item => String(item.sessionId).toLowerCase() === needle)
      const matches = exact
        ? [exact]
        : visible.filter(item =>
          String(item.sessionId ?? '').toLowerCase().startsWith(needle)
          || titleOf(item).toLowerCase().includes(needle),
        )
      if (matches.length === 0) {
        notifyNote(ctx, '没有匹配 "' + clipFlat(arg, 24) + '" 的会话', { level: 'warn' })
      } else if (matches.length === 1 && typeof ctx.openSplit === 'function') {
        ctx.openSplit(matches[0].sessionId)
        notifyNote(ctx, '已分屏打开：' + clipWithEllipsis(titleOf(matches[0]), 24), { level: 'success' })
      } else if (typeof ctx.openSplit === 'function') {
        ui.completions = []
        ui.popupOverride = null
        openList(ui, {
          title: '分屏匹配 "' + clipFlat(arg, 16) + '" (' + matches.length + ')',
          hint: '↑↓ 选 · Enter 分屏打开 · Esc 关闭',
          rows: matches.slice(0, 40).map(item => ({
            label: clipWithEllipsis(titleOf(item), 28) + '  ·  ' + shortCwd(item.cwd) + '  ·  ' + shortAge(item.updatedAt),
            onEnter: () => {
              closeList(ui)
              ctx.openSplit(item.sessionId)
              notifyNote(ctx, '已分屏打开：' + clipWithEllipsis(titleOf(item), 24), { level: 'success' })
              redraw()
            },
          })),
        })
      }
    } catch (error) {
      notifyNote(ctx, formatNoteError('分屏拉取失败：', error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/find' || text.startsWith('/find ')) {
    const query = cleanInline(text.slice(5))
    if (!query) {
      notifyNote(ctx, '用法：/find <关键词>', { level: 'warn' })
      redraw(); return true
    }
    const needle = query.toLowerCase()
    const matches = []
    const events = state.events ?? []
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (!ev || typeof ev.seq !== 'number') continue
      let raw = eventText(ev)
      if (!raw && (ev.type === 'tool/call' || ev.type === 'tool/ptc-dispatch')) {
        raw = String(ev.data?.name ?? ev.data?.toolName ?? '') + ' ' + JSON.stringify(ev.data?.arguments ?? ev.data?.input ?? '')
      }
      const clean = cleanInline(raw)
      if (!clean) continue
      const idx = clean.toLowerCase().indexOf(needle)
      if (idx === -1) continue
      const start = Math.max(0, idx - 12)
      const snippet = (start > 0 ? '…' : '') + clean.slice(start)
      matches.push({ seq: ev.seq, snippet: clipWithEllipsis(snippet, 56) })
      if (matches.length >= 40) break
    }
    if (matches.length === 0) {
      closeList(ui)
      notifyNote(ctx, '已加载记录里没找到 "' + clipFlat(query, 24) + '"', { level: 'info' })
      redraw(); return true
    }
    ui.completions = []
    ui.popupOverride = null
    openList(ui, {
      title: '搜索 "' + clipFlat(query, 18) + '" · ' + matches.length + ' 条命中',
      hint: '↑↓ 选 · Enter 跳转 · Esc 关闭',
      rows: matches.map(hit => ({
        label: '#' + String(hit.seq).padStart(4) + '  ' + hit.snippet,
        onEnter: () => {
          closeList(ui)
          ui.anchor = 'e' + hit.seq
          const moved = jumpToSeq ? jumpToSeq(hit.seq) : false
          notifyNote(
            ctx,
            moved ? '已定位到 #' + hit.seq : '这一条不在当前可见历史中',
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
    const includeTools = tokens.includes('--tools')
    const rawTarget = tokens.find(t => !t.startsWith('--')) ?? ''
    const cleanTarget = rawTarget ? stripTerminalControls(rawTarget, { preserveNewlines: false }).trim() : ''
    const shortId = cleanInline(sessionId).replace(/^session-/, '').slice(0, 8) || 'session'
    const baseDir = state.header?.cwd || ctx.cwd || process.cwd()
    const outPath = cleanTarget
      ? (path.isAbsolute(cleanTarget) ? cleanTarget : path.resolve(baseDir, cleanTarget))
      : path.join(baseDir, 'dsh-session-' + shortId + '.md')
    try {
      const md = formatSessionMarkdown(state, { sessionId, includeTools })
      const writer = typeof ctx.writeFile === 'function'
        ? ctx.writeFile
        : (p, content) => {
            fs.mkdirSync(path.dirname(p), { recursive: true })
            fs.writeFileSync(p, content, 'utf8')
          }
      await writer(outPath, md)
      const bytes = Buffer.byteLength(md, 'utf8')
      notifyNote(ctx, '已导出：' + clipFlat(path.basename(outPath), 26) + ' (' + bytes + 'B)', { level: 'success' })
    } catch (error) {
      notifyNote(ctx, formatNoteError('导出失败：', error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  return false
}

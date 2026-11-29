// /workspace: the registry panel, and the three verbs that change it.
// Split out of commands-run when that file passed 500 lines.
import { shortCwd } from '../render/text.mjs'
import { openList, closeList } from './list-layer.mjs'
import { clipFlat, clipWithEllipsis, visibleWidth } from './width.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { buildSessionIndex } from './session-index.mjs'

const cleanInline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

const localFormatNoteError = (prefix, error, maxCols = 60) => {
  const raw = error instanceof Error ? error.message : (error?.message ?? error ?? '')
  const cleanPrefix = stripTerminalControls(String(prefix ?? ''), { preserveNewlines: false })
    .replace(/\s+/gu, ' ')
    .trimStart()
  const cleanMsg = cleanInline(raw)
  if (!Number.isFinite(maxCols) || maxCols <= 0) return cleanPrefix + cleanMsg
  const budget = maxCols - visibleWidth(cleanPrefix)
  if (budget <= 0) return clipWithEllipsis(cleanPrefix + cleanMsg, maxCols)
  return cleanPrefix + (cleanMsg ? clipWithEllipsis(cleanMsg, budget) : '')
}

const localNotifyNote = (ctx, message, { level = 'info', durationMs } = {}) => {
  const clean = cleanInline(message)
  if (typeof ctx?.toast?.show === 'function') {
    const opts = { level, paneIndex: ctx.paneIndex ?? null }
    if (durationMs !== undefined) opts.durationMs = durationMs
    ctx.toast.show(clean, opts)
    return clean
  }
  if (ctx?.extra) ctx.extra.note = clean
  ctx?.noteTimer?.()
  return clean
}

export async function runWorkspace(text, ctx) {
  const { rpc, ui, noteTimer, redraw, openInPane, workspaces } = ctx
  const fmtError = ctx.formatNoteError ?? localFormatNoteError
  const notify = ctx.notifyNote ?? localNotifyNote
  const registry = workspaces?.state

    if (text === '/workspace' || text.startsWith('/workspace ')) {
      const args = text.slice(10).trim()
      const items = registry?.items ?? []
      const pick = value => {
        const index = Number(value) - 1
        return Number.isInteger(index) ? items[index] : null
      }
      // Opening a workspace: its newest Session, or a new one inside it when there
      // is none left (archived Sessions do not count as "there is one").
      const switchTo = async item => {
        closeList(ui)
        try {
          const listed = await rpc('session/list', { _request: {} })
          // The same index the picker builds: archived out, and the subagent
          // Sessions out -- one of those is never "the newest Session here".
          const archivedIds = new Set()
          for (const entry of listed?.items ?? []) {
            if (entry?.sessionId && registry?.isArchived(entry.sessionId)) archivedIds.add(entry.sessionId)
          }
          const targetPath = cleanInline(item.path)
          const inWorkspace = buildSessionIndex(listed?.items ?? [], { archived: archivedIds }).entries
            .filter(entry => entry.cwd === targetPath)
            .sort((left, right) => right.updatedAt - left.updatedAt)
          if (inWorkspace.length > 0) {
            openInPane(inWorkspace[0].id)
            notify(ctx, '已切到 ' + clipFlat(item.title ?? '', 40) + ' · ' + shortCwd(item.path), { level: 'info' })
          } else {
            const created = await rpc('session/create', { request: { workspaceId: item.workspaceId } })
            if (!created?.sessionId) throw new Error('Host 没有返回会话 id')
            openInPane(created.sessionId)
            notify(ctx, '在 ' + clipFlat(item.title ?? '', 40) + ' 里新建了会话', { level: 'success' })
          }
        } catch (error) {
          notify(ctx, fmtError('打开工作区失败：', error, 60), { level: 'error' })
        }
        redraw()
      }
      const showWorkspaceList = (index = 0) => {
        ui.popupOverride = null
        const rows = (registry?.items ?? []).map(item => {
          // Counted the way the reader counts: an archived Session is not one you can
          // open, so it must not inflate the number in front of the workspace name.
          const total = item.sessionIds?.length ?? 0
          const archived = (item.sessionIds ?? []).filter(id => registry.isArchived(id)).length
          return {
            label: cleanInline(item.title) + '  ' + shortCwd(item.path) + '  ' +
              (total - archived) + ' 个会话' + (archived ? ' · ' + archived + ' 归档' : ''),
            onEnter: () => switchTo(item),
          }
        })
        const list = openList(ui, {
          title: '工作区 ' + rows.length + ' 个',
          hint: '↑↓ 选 · Enter 打开 · Esc 收起 · 增删改用 /workspace new|rename|delete',
          rows,
        })
        list.index = Math.min(index, Math.max(0, rows.length - 1))
      }

      // new / rename / delete work on the registry itself, so they run before the
      // "nothing here yet" guard: creating the first workspace has to be possible.
      if (args === 'new' || args.startsWith('new ')) {
        const targetPath = args.slice(3).trim()
        if (!targetPath) {
          notify(ctx, '用法：/workspace new <目录>', { level: 'warn' })
        } else {
          try {
            const value = await rpc('workspace/create', { request: { path: targetPath } })
            const workspace = value?.workspace
            const titleText = workspace?.title ? clipFlat(workspace.title, 40) : shortCwd(targetPath)
            notify(ctx, (value?.created ? '已建工作区：' : '这个目录已经在册：') + titleText, { level: 'success' })
          } catch (error) {
            notify(ctx, fmtError('建工作区失败：', error, 60), { level: 'error' })
          }
        }
        // A panel that is already open must show the change, not the old rows.
        if (ui.list) showWorkspaceList(ui.list.index)
        redraw(); return true
      }

      if (args === 'rename' || args.startsWith('rename ')) {
        const match = /^rename\s+(\d+)\s+(.+)$/u.exec(args)
        const chosen = match ? pick(match[1]) : null
        if (!chosen) {
          notify(ctx, '用法：/workspace rename <序号> <新标题>', { level: 'warn' })
        } else {
          const newTitle = cleanInline(match[2])
          try {
            await rpc('workspace/rename', { request: { workspaceId: chosen.workspaceId, title: newTitle } })
            notify(ctx, '已改名：' + clipFlat(newTitle, 40), { level: 'success' })
          } catch (error) {
            notify(ctx, fmtError('改名失败：', error, 60), { level: 'error' })
          }
        }
        // A panel that is already open must show the change, not the old rows.
        if (ui.list) showWorkspaceList(ui.list.index)
        redraw(); return true
      }

      if (args === 'delete' || args.startsWith('delete ')) {
        const match = /^delete\s+(\d+)(\s+yes)?$/u.exec(args)
        const chosen = match ? pick(match[1]) : null
        if (!chosen) {
          notify(ctx, '用法：/workspace delete <序号> yes', { level: 'warn' })
        } else if (!match[2]) {
          // Deleting a workspace is not undoable from here, so the first ask only
          // names what is at stake and does nothing.
          // The Host keeps files and Sessions and drops only the registration, so
          // say that here: "delete a workspace" sounds like it takes Sessions with it.
          notify(
            ctx,
            '「' + clipFlat(chosen.title ?? '', 30) + '」（' + cleanInline(chosen.path) + ' · ' +
              (chosen.sessionIds?.length ?? 0) + ' 个会话）只是取消分组，会话和文件都留着。确认请再敲：/workspace delete ' + match[1] + ' yes',
            { level: 'warn' },
          )
        } else {
          try {
            await rpc('workspace/delete', { request: { workspaceId: chosen.workspaceId } })
            notify(
              ctx,
              '已取消分组：' + clipFlat(chosen.title ?? '', 30) + '（' + (chosen.sessionIds?.length ?? 0) + ' 个会话仍在，只是不再分组）',
              { level: 'info' },
            )
          } catch (error) {
            notify(ctx, fmtError('删除失败：', error, 60), { level: 'error' })
          }
        }
        // A panel that is already open must show the change, not the old rows.
        if (ui.list) showWorkspaceList(ui.list.index)
        redraw(); return true
      }

      if (args === 'up' || args === 'down' || args.startsWith('up ') || args.startsWith('down ')) {
        const [verb, indexText] = args.split(/\s+/u)
        const here = pick(indexText)
        const anchor = verb === 'up' ? items[Number(indexText) - 2] : items[Number(indexText)]
        if (!here) {
          notify(ctx, '用法：/workspace up|down <序号>', { level: 'warn' })
        } else if (!anchor) {
          notify(ctx, verb === 'up' ? '它已经在最上面了' : '它已经在最下面了', { level: 'info' })
        } else {
          try {
            // insertBefore(a, b) puts a in front of b. Moving up means putting this
            // one in front of its neighbour; moving down means the neighbour in front.
            await rpc('workspace/insertBefore', { request: verb === 'up'
              ? { workspaceId: here.workspaceId, beforeWorkspaceId: anchor.workspaceId }
              : { workspaceId: anchor.workspaceId, beforeWorkspaceId: here.workspaceId } })
            notify(ctx, '已' + (verb === 'up' ? '上移' : '下移') + '：' + clipFlat(here.title ?? '', 40), { level: 'info' })
          } catch (error) {
            notify(ctx, fmtError('排序失败：', error, 60), { level: 'error' })
          }
        }
        if (ui.list) showWorkspaceList(ui.list.index)
        redraw(); return true
      }

      if (items.length === 0) {
        notify(ctx, '还没有工作区：/workspace new <目录> 建一个，或者用 /new <目录> 直接开会话', { level: 'info' })
        redraw(); return true
      }
      if (!args) {
        showWorkspaceList()
        if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
        redraw(); return true
      }
      const chosen = pick(args)
      if (!chosen) {
        notify(ctx, '没有第 ' + clipFlat(args, 20) + ' 个工作区', { level: 'warn' })
        redraw(); return true
      }
      await switchTo(chosen)
      return true
    }

  return false
}

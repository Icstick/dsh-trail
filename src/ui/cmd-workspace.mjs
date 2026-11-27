// /workspace: the registry panel, and the three verbs that change it.
// Split out of commands-run when that file passed 500 lines.
import { shortCwd } from '../render/text.mjs'
import { openList, closeList } from './list-layer.mjs'

export async function runWorkspace(text, ctx) {
  const { rpc, ui, extra, noteTimer, redraw, openInPane, workspaces } = ctx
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
          const inWorkspace = (listed?.items ?? [])
            .filter(entry => entry.cwd === item.path && !registry.isArchived(entry.sessionId))
            .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
          if (inWorkspace.length > 0) {
            openInPane(inWorkspace[0].sessionId)
            extra.note = '已切到 ' + item.title + ' · ' + shortCwd(item.path)
          } else {
            const created = await rpc('session/create', { request: { workspaceId: item.workspaceId } })
            if (!created?.sessionId) throw new Error('Host 没有返回会话 id')
            openInPane(created.sessionId)
            extra.note = '在 ' + item.title + ' 里新建了会话'
          }
        } catch (error) {
          extra.note = '打开工作区失败：' + String(error?.message ?? error).slice(0, 60)
        }
        noteTimer(); redraw()
      }
      const showWorkspaceList = (index = 0) => {
        ui.popupOverride = null
        const rows = (registry?.items ?? []).map(item => {
          // Counted the way the reader counts: an archived Session is not one you can
          // open, so it must not inflate the number in front of the workspace name.
          const total = item.sessionIds?.length ?? 0
          const archived = (item.sessionIds ?? []).filter(id => registry.isArchived(id)).length
          return {
            label: item.title + '  ' + shortCwd(item.path) + '  ' +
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
        const path = args.slice(3).trim()
        if (!path) {
          extra.note = '用法：/workspace new <目录>'
        } else {
          try {
            const value = await rpc('workspace/create', { request: { path } })
            const workspace = value?.workspace
            extra.note = (value?.created ? '已建工作区：' : '这个目录已经在册：') + (workspace?.title ?? shortCwd(path))
          } catch (error) {
            extra.note = '建工作区失败：' + String(error?.message ?? error).slice(0, 60)
          }
        }
        // A panel that is already open must show the change, not the old rows.
        if (ui.list) showWorkspaceList(ui.list.index)
        noteTimer(); redraw(); return true
      }

      if (args === 'rename' || args.startsWith('rename ')) {
        const match = /^rename\s+(\d+)\s+(.+)$/u.exec(args)
        const chosen = match ? pick(match[1]) : null
        if (!chosen) {
          extra.note = '用法：/workspace rename <序号> <新标题>'
        } else {
          try {
            await rpc('workspace/rename', { request: { workspaceId: chosen.workspaceId, title: match[2].trim() } })
            extra.note = '已改名：' + match[2].trim()
          } catch (error) {
            extra.note = '改名失败：' + String(error?.message ?? error).slice(0, 60)
          }
        }
        // A panel that is already open must show the change, not the old rows.
        if (ui.list) showWorkspaceList(ui.list.index)
        noteTimer(); redraw(); return true
      }

      if (args === 'delete' || args.startsWith('delete ')) {
        const match = /^delete\s+(\d+)(\s+yes)?$/u.exec(args)
        const chosen = match ? pick(match[1]) : null
        if (!chosen) {
          extra.note = '用法：/workspace delete <序号> yes'
        } else if (!match[2]) {
          // Deleting a workspace is not undoable from here, so the first ask only
          // names what is at stake and does nothing.
          // The Host keeps files and Sessions and drops only the registration, so
          // say that here: "delete a workspace" sounds like it takes Sessions with it.
          extra.note = '「' + chosen.title + '」（' + chosen.path + ' · ' +
            (chosen.sessionIds?.length ?? 0) + ' 个会话）只是取消分组，会话和文件都留着。确认请再敲：/workspace delete ' + match[1] + ' yes'
        } else {
          try {
            await rpc('workspace/delete', { request: { workspaceId: chosen.workspaceId } })
            extra.note = '已取消分组：' + chosen.title + '（' + (chosen.sessionIds?.length ?? 0) + ' 个会话仍在，只是不再分组）'
          } catch (error) {
            extra.note = '删除失败：' + String(error?.message ?? error).slice(0, 60)
          }
        }
        // A panel that is already open must show the change, not the old rows.
        if (ui.list) showWorkspaceList(ui.list.index)
        noteTimer(); redraw(); return true
      }

      if (args === 'up' || args === 'down' || args.startsWith('up ') || args.startsWith('down ')) {
        const [verb, indexText] = args.split(/\s+/u)
        const here = pick(indexText)
        const anchor = verb === 'up' ? items[Number(indexText) - 2] : items[Number(indexText)]
        if (!here) {
          extra.note = '用法：/workspace up|down <序号>'
        } else if (!anchor) {
          extra.note = verb === 'up' ? '它已经在最上面了' : '它已经在最下面了'
        } else {
          try {
            // insertBefore(a, b) puts a in front of b. Moving up means putting this
            // one in front of its neighbour; moving down means the neighbour in front.
            await rpc('workspace/insertBefore', { request: verb === 'up'
              ? { workspaceId: here.workspaceId, beforeWorkspaceId: anchor.workspaceId }
              : { workspaceId: anchor.workspaceId, beforeWorkspaceId: here.workspaceId } })
            extra.note = '已' + (verb === 'up' ? '上移' : '下移') + '：' + here.title
          } catch (error) {
            extra.note = '排序失败：' + String(error?.message ?? error).slice(0, 60)
          }
        }
        if (ui.list) showWorkspaceList(ui.list.index)
        noteTimer(); redraw(); return true
      }

      if (items.length === 0) {
        extra.note = '还没有工作区：/workspace new <目录> 建一个，或者用 /new <目录> 直接开会话'
        noteTimer(); redraw(); return true
      }
      if (!args) {
        showWorkspaceList()
        noteTimer(); redraw(); return true
      }
      const chosen = pick(args)
      if (!chosen) {
        extra.note = '没有第 ' + args + ' 个工作区'
        noteTimer(); redraw(); return true
      }
      await switchTo(chosen)
      return true
    }

  return false
}

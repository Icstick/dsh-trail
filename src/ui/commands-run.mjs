// Slash commands that need the Session, the RPC or the screen. The composer hands
// the text here; anything this returns false for is a plain prompt.

import { CATEGORIES, LEVELS } from './detail.mjs'
import { titleOf, shortCwd } from '../render/text.mjs'

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { state, details, rpc, ui, extra, noteTimer, redraw, openInPane, exit, quit, sessionId, workspaces } = ctx
  const registry = workspaces?.state

  if (text === '/quit' || text === '/exit') { exit(); return true }

  if (text === '/help') {
    extra.note = 'Enter 发送 · /steer 插话 · /details 三档 · Ctrl+C 取消 · Ctrl+D 退出'
    noteTimer(); redraw(); return true
  }

  if (text === '/model' || text.startsWith('/model ')) {
    const args = text.slice(6).trim()
    try {
      const catalog = await rpc('session/modelCatalog', {})
      const flat = []
      for (const group of catalog?.groups ?? []) {
        for (const model of group.models ?? []) {
          flat.push({ provider: group.id, model: model.id, name: model.name ?? model.id })
        }
      }
      // Numbering is kept on the ui so /model 2 can refer to what /model listed.
      ui.modelChoices = flat
      const selection = state.projections?.modelSelection
      const current = selection?.next ?? selection?.lastUsed
      if (!args) {
        const panel = ['模型（/model <序号> 切换 · /model global <序号> 改全局默认）']
        flat.forEach((entry, index) => panel.push(
          '  ' + (index + 1) + '. ' + (entry.model === current?.model ? '● ' : '○ ') + entry.provider + '/' + entry.model + '  ' + entry.name,
        ))
        if (flat.length === 0) panel.push('  这个 Host 没有可选的模型')
        const usage = state.projections?.tokenUsage
        if (usage?.outputTokens !== undefined) panel.push('', '本次输出 ' + usage.outputTokens + ' tokens')
        ui.popupOverride = panel
        extra.note = 'Esc 关闭'
        noteTimer(); redraw(); return true
      }
      // /model global <n> writes the Host-wide default new Sessions inherit,
      // which is a different thing from the Session's own selection.
      if (args === 'global' || args.startsWith('global ')) {
        const rest = args.slice(6).trim()
        const choice = /^\d+$/u.test(rest) ? flat[Number(rest) - 1] : null
        if (!choice) throw new Error('用法：/model global <序号>')
        await rpc('settings/mutate', {
          ns: 'agent-default-model',
          ops: [
            { op: 'set', path: ['provider'], value: choice.provider },
            { op: 'set', path: ['model'], value: choice.model },
          ],
        })
        ui.popupOverride = null
        extra.note = '全局默认：' + choice.provider + '/' + choice.model
        noteTimer(); redraw(); return true
      }
      let pick = null
      if (/^\d+$/u.test(args)) {
        pick = flat[Number(args) - 1]
        if (!pick) throw new Error('没有第 ' + args + ' 个模型')
      } else {
        const [provider, model, effort] = args.split(/\s+/u)
        pick = { provider, model, effort }
      }
      const request = { sessionId, provider: pick.provider, model: pick.model }
      if (pick.effort) request.reasoningEffort = pick.effort
      const value = await rpc('session/selectModel', { request })
      const selected = value?.selected ?? {}
      ui.popupOverride = null
      extra.note = '模型：' + (selected.provider ?? pick.provider) + '/' + (selected.model ?? pick.model)
    } catch (error) {
      extra.note = '模型操作失败：' + String(error?.message ?? error).slice(0, 60)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/rename' || text.startsWith('/rename ')) {
    const title = text.slice(7).trim()
    if (!title) {
      extra.note = '用法：/rename 新标题'
    } else {
      try {
        const value = await rpc('session/rename', { request: { sessionId, title } })
        extra.note = '已改名：' + (value?.title ?? title)
      } catch (error) {
        extra.note = '改名失败：' + String(error?.message ?? error).slice(0, 60)
      }
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/workspace' || text.startsWith('/workspace ')) {
    const args = text.slice(10).trim()
    const items = registry?.items ?? []
    const pick = value => {
      const index = Number(value) - 1
      return Number.isInteger(index) ? items[index] : null
    }
    const buildPanel = () => {
      const panel = ['工作区（/workspace <序号> 打开 · new / rename / delete）']
      for (const [index, item] of (registry?.items ?? []).entries()) {
        const archived = (item.sessionIds ?? []).filter(id => registry.isArchived(id)).length
        panel.push('  ' + (index + 1) + '. ' + item.title + '  ' + shortCwd(item.path))
        panel.push('     ' + (item.sessionIds?.length ?? 0) + ' 个会话' + (archived ? ' · ' + archived + ' 归档' : ''))
      }
      return panel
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
      if (ui.popupOverride) ui.popupOverride = buildPanel()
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
      if (ui.popupOverride) ui.popupOverride = buildPanel()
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
      if (ui.popupOverride) ui.popupOverride = buildPanel()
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
      if (ui.popupOverride) ui.popupOverride = buildPanel()
      noteTimer(); redraw(); return true
    }

    if (items.length === 0) {
      extra.note = '还没有工作区：/workspace new <目录> 建一个，或者用 /new <目录> 直接开会话'
      noteTimer(); redraw(); return true
    }
    if (!args) {
      ui.popupOverride = buildPanel()
      extra.note = 'Esc 关闭'
      noteTimer(); redraw(); return true
    }
    const chosen = pick(args)
    if (!chosen) {
      extra.note = '没有第 ' + args + ' 个工作区'
      noteTimer(); redraw(); return true
    }
    try {
      const listed = await rpc('session/list', { _request: {} })
      const inWorkspace = (listed?.items ?? [])
        .filter(item => item.cwd === chosen.path && !registry.isArchived(item.sessionId))
        .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
      if (inWorkspace.length > 0) {
        openInPane(inWorkspace[0].sessionId)
        extra.note = '已切到 ' + chosen.title + ' · ' + shortCwd(chosen.path)
      } else {
        const created = await rpc('session/create', { request: { workspaceId: chosen.workspaceId } })
        if (!created?.sessionId) throw new Error('Host 没有返回会话 id')
        openInPane(created.sessionId)
        extra.note = '在 ' + chosen.title + ' 里新建了会话'
      }
    } catch (error) {
      extra.note = '打开工作区失败：' + String(error?.message ?? error).slice(0, 60)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/new' || text.startsWith('/new ')) {
    // A new Session in a chosen directory: the closest a terminal client gets to
    // the workspace picker, without the workspace registry in the way.
    const target = text.slice(4).trim() || state.header?.cwd
    if (!target) {
      extra.note = '用法：/new <目录>（不带参数就用当前会话的目录）'
    } else {
      try {
        const value = await rpc('session/create', { request: { cwd: target } })
        if (!value?.sessionId) throw new Error('Host 没有返回会话 id')
        openInPane(value.sessionId)
        extra.note = '已新建：' + String(value.sessionId).replace('session-', '').slice(0, 8) + ' · ' + shortCwd(target)
      } catch (error) {
        extra.note = '新建失败：' + String(error?.message ?? error).slice(0, 60)
      }
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/queue' || text.startsWith('/queue ')) {
    const args = text.slice(6).trim()
    const readQueue = async () => (await rpc('session/state', { request: { sessionId } }))?.queue ?? []
    const oneLine = item => String((item.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join(' '))
      .replace(/\s+/gu, ' ').slice(0, 60)
    const buildPanel = items => {
      const panel = ['队列 ' + items.length + ' 条（rm / steer / edit <序号>）']
      items.forEach((item, index) => {
        panel.push('  ' + (index + 1) + '. ' + (item.placement === 'steer' ? '插话' : '排队') + '  ' + oneLine(item))
      })
      if (items.length === 0) panel.push('  没有排队的内容')
      return panel
    }
    try {
      const items = await readQueue()
      if (!args) {
        ui.popupOverride = buildPanel(items)
        extra.note = 'Esc 关闭'
        noteTimer(); redraw(); return true
      }
      const match = /^(rm|steer|edit)\s+(\d+)(?:\s+([\s\S]+))?$/u.exec(args)
      if (!match) throw new Error('用法：/queue rm|steer|edit <序号> [新文字]')
      const [, verb, indexText, rest] = match
      const item = items[Number(indexText) - 1]
      if (!item) throw new Error('没有第 ' + indexText + ' 条')
      // The queue returns each item as {id, placement, rpcId, content}; updateQueue
      // addresses it as itemId.
      const request = { sessionId, itemId: item.id, action: { kind: verb === 'rm' ? 'remove' : verb } }
      if (verb === 'edit') {
        const body = String(rest ?? '').trim()
        if (!body) throw new Error('用法：/queue edit <序号> <新文字>')
        request.action.content = [{ type: 'text', text: body }]
      }
      await rpc('session/updateQueue', { request })
      const after = await readQueue()
      ui.popupOverride = buildPanel(after)
      extra.note = (verb === 'rm' ? '已删除排队项' : verb === 'steer' ? '已转成插话' : '已改写排队项') + '（剩 ' + after.length + ' 条）'
    } catch (error) {
      extra.note = '队列操作失败：' + String(error?.message ?? error).slice(0, 60)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/archive' || text === '/unarchive') {
    const archive = text === '/archive'
    try {
      const value = await rpc(archive ? 'workspace/archiveSession' : 'workspace/unarchiveSession', { request: { sessionId } })
      const ids = value?.archivedSessionIds ?? []
      extra.note = archive
        ? (ids.includes(sessionId) ? '已归档（GUI 的列表里不再出现）' : '归档没有生效')
        : '已取消归档'
    } catch (error) {
      const message = String(error?.message ?? error)
      // An active Session cannot be archived without stopping its work; say that
      // instead of relaying the machine code.
      extra.note = /session-active/.test(message)
        ? '这个会话还在跑：先 Ctrl+C 停下再归档'
        : (archive ? '归档失败：' : '取消归档失败：') + message.slice(0, 50)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/fork' || text.startsWith('/fork ')) {
    const atSeq = Number(text.slice(5).trim())
    try {
      const request = { sessionId }
      if (Number.isFinite(atSeq) && atSeq > 0) request.atSeq = atSeq
      const value = await rpc('session/fork', { request })
      if (!value?.sessionId) throw new Error('Host 没有返回新会话 id')
      // The fork is a new Session: open it in the same pane, where you forked from.
      openInPane(value.sessionId)
      extra.note = '已 fork 到 ' + String(value.sessionId).replace('session-', '').slice(0, 8)
    } catch (error) {
      extra.note = 'fork 失败：' + String(error?.message ?? error).slice(0, 60)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/trajectory' || text === '/traj') {
    const outline = state.projections?.turnOutline ?? []
    const stats = state.projections?.sessionStats ?? {}
    const panel = ['轨迹 · ' + (stats.turns ?? outline.length) + ' 轮 · ' + (stats.steps ?? '?') + ' 步 · LLM '
      + seconds(stats.llmMs) + ' · 工具 ' + seconds(stats.toolMs)]
    for (const item of outline.slice(-6)) {
      const prompt = String(item.prompt ?? '').replace(/\s+/gu, ' ').trim().slice(0, 56)
      panel.push('  #' + item.turn + '  ' + prompt)
    }
    if (outline.length === 0) panel.push('  这个会话还没有轮次记录')
    ui.popupOverride = panel
    extra.note = 'Esc 关闭'
    noteTimer(); redraw(); return true
  }

  if (text === '/sessions' || text.startsWith('/sessions ')) {
    const query = text.slice(9).trim()
    try {
      // Host-side session search is disabled in this deployment, so filter here.
      const result = await rpc('session/list', { _request: {} })
      const needle = query.toLowerCase()
      const all = result?.items ?? []
      // Archived Sessions are still in the list -- the Host keeps them and hands
      // over the archived set separately -- so the filter happens here.
      const visible = all.filter(item => !registry?.isArchived(item.sessionId))
      const hidden = all.length - visible.length
      const items = visible
        .filter(item => !needle || titleOf(item).toLowerCase().includes(needle))
        // Group by directory: two Sessions with the same title are told apart by
        // which workspace they belong to, not by their ids.
        .sort((left, right) => String(left.cwd ?? '').localeCompare(String(right.cwd ?? ''))
          || (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
        .slice(0, 8)
      ui.completions = items.map(item => ({
        text: titleOf(item).slice(0, 34),
        description: shortCwd(item.cwd) + ' · ' + String(item.sessionId).replace('session-', '').slice(0, 8),
        replace: '',
        sessionId: item.sessionId,
      }))
      ui.completionsKind = 'session'
      ui.completionIndex = 0
      extra.note = items.length > 0
        ? 'Enter 打开选中的会话' + (hidden > 0 ? '（已隐藏 ' + hidden + ' 条归档）' : '')
        : '没有匹配的会话'
    } catch (error) {
      extra.note = '搜索失败：' + String(error?.message ?? error).slice(0, 50)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/details' || text.startsWith('/details ')) {
    const parts = text.split(/\s+/u).slice(1)
    // The six-category answer is far longer than the status bar can hold; it goes
    // in the popup area, where rows wrap, instead of being cut to fit.
    if (parts.length === 0) {
      ui.popupOverride = ['详细程度', ...CATEGORIES.map(category =>
        '  ' + category.padEnd(11) + details.get(category) + '   (' + LEVELS[category].join(' / ') + ')',
      )]
      extra.note = 'Esc 关闭'
    } else if (parts.length === 1) {
      const category = parts[0]
      ui.popupOverride = CATEGORIES.includes(category)
        ? [
          category,
          '  当前 ' + details.get(category),
          '  可选 ' + LEVELS[category].join(' / '),
        ]
        : ['未知类别：' + category, '  可选 ' + CATEGORIES.join(' ')],
      extra.note = 'Esc 关闭'
    } else {
      const failure = details.set(parts[0], parts[1])
      extra.note = failure ?? (parts[0] + '=' + parts[1])
    }
    noteTimer(); redraw(); return true
  }

  return false
}

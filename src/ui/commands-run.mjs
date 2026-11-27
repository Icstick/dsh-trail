// Slash commands that need the Session, the RPC or the screen. The composer hands
// the text here; anything this returns false for is a plain prompt.

import { CATEGORIES, LEVELS } from './detail.mjs'
import { titleOf, shortCwd, shortAge, eventText } from '../render/text.mjs'
import { copyText } from './clipboard.mjs'
import { openList, closeList } from './list-layer.mjs'
import { lastVisibleUnitId } from './view.mjs'
import { COMMANDS } from './commands.mjs'
import { DEFAULT_BINDINGS } from './keymap.mjs'

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { state, details, rpc, ui, extra, noteTimer, redraw, openInPane, exit, quit, sessionId, workspaces, keymap, jumpToSeq } = ctx
  const registry = workspaces?.state

  if (text === '/quit' || text === '/exit') { exit(); return true }

  if (text === '/help') {
    // Read the labels off the keymap instead of repeating them here: a rebound
    // key (or a platform with different modifier glyphs) then documents itself.
    const keys = Object.entries(DEFAULT_BINDINGS).map(([action, binding]) => ({
      label: (keymap?.label(action) || binding.keys[0]).padEnd(12) + action,
    }))
    const commands = COMMANDS.map(command => ({ label: command.name.padEnd(12) + command.description }))
    openList(ui, {
      title: '帮助',
      hint: '↑↓ 翻 · Esc 收起',
      rows: [...keys, { label: '' }, ...commands],
    })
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
      const selectForSession = async (provider, model, effort) => {
        const request = { sessionId, provider, model }
        if (effort) request.reasoningEffort = effort
        const value = await rpc('session/selectModel', { request })
        const selected = value?.selected ?? {}
        // The projection in the snapshot is what the status bar reads, and a
        // model change does not arrive as a Session event. Fold the Host's own
        // normalized answer back in so the bar is not stale until a reconnect.
        const projection = state.projections?.modelSelection
        if (projection && selected.provider && selected.model) projection.next = selected
        closeList(ui)
        ui.popupOverride = null
        extra.note = '模型：' + (selected.provider ?? provider) + '/' + (selected.model ?? model)
        noteTimer(); redraw()
      }
      const setGlobal = async (provider, model) => {
        await rpc('settings/mutate', {
          ns: 'agent-default-model',
          ops: [
            { op: 'set', path: ['provider'], value: provider },
            { op: 'set', path: ['model'], value: model },
          ],
        })
        closeList(ui)
        ui.popupOverride = null
        extra.note = '全局默认：' + provider + '/' + model
        noteTimer(); redraw()
      }
      if (!args) {
        if (flat.length === 0) {
          ui.popupOverride = ['模型', '  这个 Host 没有可选的模型']
          extra.note = 'Esc 关闭'
          noteTimer(); redraw(); return true
        }
        openList(ui, {
          title: '模型 ' + flat.length + ' 个',
          hint: 'Enter 切当前会话 · g 设全局默认 · Esc 收起',
          rows: flat.map(entry => ({
            label: (entry.model === current?.model ? '● ' : '○ ') + entry.provider + '/' + entry.model + '  ' + entry.name,
            onEnter: () => selectForSession(entry.provider, entry.model),
            keystrokes: { g: () => setGlobal(entry.provider, entry.model) },
          })),
        })
        noteTimer(); redraw(); return true
      }
      // /model global <n> writes the Host-wide default new Sessions inherit,
      // which is a different thing from the Session's own selection.
      if (args === 'global' || args.startsWith('global ')) {
        const rest = args.slice(6).trim()
        const choice = /^\d+$/u.test(rest) ? flat[Number(rest) - 1] : null
        if (!choice) throw new Error('用法：/model global <序号>')
        await setGlobal(choice.provider, choice.model)
        return true
      }
      let pick = null
      if (/^\d+$/u.test(args)) {
        pick = flat[Number(args) - 1]
        if (!pick) throw new Error('没有第 ' + args + ' 个模型')
      } else {
        const [provider, model, effort] = args.split(/\s+/u)
        pick = { provider, model, effort }
      }
      await selectForSession(pick.provider, pick.model, pick.effort)
      return true
    } catch (error) {
      extra.note = '模型操作失败：' + String(error?.message ?? error).slice(0, 60)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/fold' || text === '/unfold') {
    if (!ui.folded) ui.folded = new Set()
    if (text === '/unfold') {
      ui.folded.clear()
      extra.note = '已展开全部'
      noteTimer(); redraw(); return true
    }
    // The selected unit if there is one; otherwise the newest message that
    // actually drew lines (the last event is often turn/end, which draws nothing).
    const id = ui.anchor ?? lastVisibleUnitId(state, { details: details.values })
    if (!id) {
      extra.note = '这段会话还没有可折叠的内容'
    } else {
      const turned = ui.folded.has(id)
      if (turned) ui.folded.delete(id); else ui.folded.add(id)
      extra.note = (turned ? '已展开' : '已折叠') + (ui.anchor ? '选中的那条' : '最后一条') + '（' + id + '）'
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/copy') {
    // The anchored unit if the reader picked one, otherwise the newest message
    // that has prose in it. Copying the *text*, not the drawing.
    const id = ui.anchor
    const anchored = id && id.startsWith('e') ? state.events.find(event => 'e' + event?.seq === id) : null
    const event = anchored ?? [...(state.events ?? [])].reverse().find(entry => eventText(entry).trim() !== '')
    const value = eventText(event)
    if (!value.trim()) {
      extra.note = '没有可复制的文字' + (id ? '（选中的那条是空的）' : '')
    } else {
      const result = copyText(value)
      extra.note = result.ok
        ? '已复制 ' + result.bytes + ' 字节（走 OSC52，终端支持才落进剪贴板）'
        : result.reason === 'too-long'
          ? '这条太长（' + result.bytes + ' 字节），超过终端能接受的上限'
          : '没有可复制的文字'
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
        const archived = (item.sessionIds ?? []).filter(id => registry.isArchived(id)).length
        return {
          label: item.title + '  ' + shortCwd(item.path) + '  ' +
            (item.sessionIds?.length ?? 0) + ' 个会话' + (archived ? ' · ' + archived + ' 归档' : ''),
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
    // The panel is the UI: ↑↓ walks the queue, d removes, s turns one into a
    // steer. After each action the queue is re-read, so the rows are never stale.
    const showQueue = (items, index = 0) => {
      if (items.length === 0) {
        closeList(ui)
        ui.popupOverride = ['队列 0 条', '  没有排队的内容']
        return
      }
      ui.popupOverride = null
      const list = openList(ui, {
        title: '队列 ' + items.length + ' 条',
        hint: '↑↓ 选 · d 删 · s 转插话 · e 改写 · Esc 收起',
        rows: items.map(item => ({
          label: (item.placement === 'steer' ? '插话' : '排队') + '  ' + oneLine(item),
          keystrokes: {
            d: async () => {
              await rpc('session/updateQueue', { request: { sessionId, itemId: item.id, action: { kind: 'remove' } } })
              const left = await readQueue()
              showQueue(left, Math.min(index, Math.max(0, left.length - 1)))
              extra.note = '已删除排队项（剩 ' + left.length + ' 条）'
              noteTimer(); redraw()
            },
            s: async () => {
              await rpc('session/updateQueue', { request: { sessionId, itemId: item.id, action: { kind: 'steer' } } })
              const left = await readQueue()
              showQueue(left, Math.min(index, Math.max(0, left.length - 1)))
              extra.note = '已转成插话'
              noteTimer(); redraw()
            },
            e: () => {
              // Borrow the composer: the text goes back where it can be edited
              // and Esc puts everything back.
              const body = (item.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
              closeList(ui)
              ui.editing = { itemId: item.id }
              ui.input = body
              extra.note = '编辑排队项：回车保存 · Esc 放弃'
              noteTimer(); redraw()
            },
          },
        })),
      })
      list.index = Math.min(index, items.length - 1)
    }
    try {
      const items = await readQueue()
      if (!args) {
        showQueue(items)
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
      showQueue(after, Math.min(Number(indexText) - 1, Math.max(0, after.length - 1)))
      extra.note = (verb === 'rm' ? '已删除排队项' : verb === 'steer' ? '已转成插话' : '已改写排队项') + '（剩 ' + after.length + ' 条）'
    } catch (error) {
      const message = String(error?.message ?? error)
      extra.note = /queue-item-not-found/.test(message)
        ? '这条已经不在队列里了（大概已经开始跑了）'
        : '队列操作失败：' + message.slice(0, 60)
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
    if (outline.length === 0) {
      closeList(ui)
      ui.popupOverride = ['轨迹', '  这个会话还没有轮次记录']
      extra.note = 'Esc 关闭'
      noteTimer(); redraw(); return true
    }
    const recent = outline.slice(-20).reverse()
    ui.popupOverride = null
    openList(ui, {
      title: '轨迹 · ' + (stats.turns ?? outline.length) + ' 轮 · ' + (stats.steps ?? '?') + ' 步 · LLM '
        + seconds(stats.llmMs) + ' · 工具 ' + seconds(stats.toolMs),
      hint: '↑↓ 选 · Enter 跳到那一轮 · Esc 收起',
      rows: recent.map(item => ({
        label: '#' + String(item.turn).padStart(3) + '  ' + String(item.prompt ?? '').replace(/\s+/gu, ' ').trim().slice(0, 48),
        onEnter: () => {
          // The outline carries the seq the turn starts at; the unit layer turns
          // that into a scroll position.
          const moved = jumpToSeq ? jumpToSeq(item.seq) : false
          closeList(ui)
          extra.note = moved ? '已跳到第 ' + item.turn + ' 轮' : '这一轮不在已加载的历史里（往上翻会拉更早）'
          noteTimer(); redraw()
        },
      })),
    })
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
        .slice(0, 40)
      if (items.length === 0) {
        closeList(ui)
        extra.note = '没有匹配的会话'
        noteTimer(); redraw(); return true
      }
      // A panel, not a completion list: "switch to that Session" is an action on
      // a row, not the meaning of whatever happens to be typed in the composer.
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: '会话 ' + items.length + ' 个' + (hidden > 0 ? '（隐藏 ' + hidden + ' 条归档）' : ''),
        hint: '↑↓ 选 · Enter 切换 · Esc 收起',
        rows: items.map(item => ({
          // No column padding: a padded row is wide enough to wrap on a normal
          // terminal, and a wrapped row costs two lines for one Session.
          label: titleOf(item).slice(0, 28) + '  ·  ' + shortCwd(item.cwd) + '  ·  ' + shortAge(item.updatedAt),
          onEnter: () => {
            closeList(ui)
            openInPane(item.sessionId)
            extra.note = '已切换：' + titleOf(item).slice(0, 24)
            noteTimer(); redraw()
          },
        })),
      })
    } catch (error) {
      extra.note = '搜索失败：' + String(error?.message ?? error).slice(0, 50)
    }
    noteTimer(); redraw(); return true
  }

  if (text === '/details' || text.startsWith('/details ')) {
    const parts = text.split(/\s+/u).slice(1)
    // The six categories are a panel you can cycle, not a table you read: Enter
    // walks one category through its levels and the transcript redraws at once.
    const showDetails = (index = 0) => {
      ui.popupOverride = null
      const list = openList(ui, {
        title: '详细程度',
        hint: '↑↓ 选 · Enter 切到下一档 · Esc 收起',
        rows: CATEGORIES.map(category => ({
          label: category.padEnd(11) + details.get(category).padEnd(10) + '(' + LEVELS[category].join(' / ') + ')',
          onEnter: () => {
            const levels = LEVELS[category]
            const next = levels[(levels.indexOf(details.get(category)) + 1) % levels.length]
            details.set(category, next)
            extra.note = category + ' = ' + next
            showDetails(ui.list?.index ?? 0)
            noteTimer(); redraw()
          },
        })),
      })
      list.index = Math.min(index, CATEGORIES.length - 1)
    }
    if (parts.length === 0) {
      showDetails()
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

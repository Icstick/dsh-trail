// Slash commands that need the Session, the RPC or the screen. The composer hands
// the text here; anything this returns false for is a plain prompt.

import { CATEGORIES, LEVELS } from './detail.mjs'
import { titleOf, shortCwd, shortAge, eventText } from '../render/text.mjs'
import { copyText } from './clipboard.mjs'
import { openList, closeList } from './list-layer.mjs'
import { lastVisibleUnitId } from './view.mjs'
import { runWorkspace } from './cmd-workspace.mjs'
import { runQueue } from './cmd-queue.mjs'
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

  if (await runWorkspace(text, ctx)) return true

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

  if (await runQueue(text, ctx)) return true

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

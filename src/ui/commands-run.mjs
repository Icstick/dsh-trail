// Slash commands that need the Session, the RPC or the screen. The composer hands
// the text here; anything this returns false for is a plain prompt.

import { CATEGORIES, LEVELS } from './detail.mjs'
import { shortCwd, shortAge, eventText } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { padTo, clipFlat, clipWithEllipsis, visibleWidth } from './width.mjs'
import { copyText } from './clipboard.mjs'
import { openList, closeList } from './list-layer.mjs'
import { lastVisibleUnitId } from './view.mjs'
import { runWorkspace } from './cmd-workspace.mjs'
import { runQueue } from './cmd-queue.mjs'
import { COMMANDS } from './commands.mjs'
import { buildSessionIndex, filterSessions, groupByWorkspace } from './session-index.mjs'
import { DEFAULT_BINDINGS } from './keymap.mjs'

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

const cleanInline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

const FENCE_OPEN_RE = /^\s*(\u0060{3,}|~{3,})(.*)$/

export function formatNoteError(prefix, error, maxCols = 60) {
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

export function notifyNote(ctx, message, { level = 'info', durationMs } = {}) {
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

export function extractCodeBlocks(rawText) {
  const clean = stripTerminalControls(String(rawText ?? ''), { preserveNewlines: true })
  if (!clean) return []
  const lines = clean.split('\n')
  const blocks = []
  let fenced = false
  let fenceChar = ''
  let fenceLen = 0
  let buf = []

  for (const line of lines) {
    if (fenced) {
      const closeRe = new RegExp('^\\s*' + fenceChar + '{' + fenceLen + ',}\\s*$')
      if (closeRe.test(line)) {
        blocks.push(buf.join('\n'))
        fenced = false
        fenceChar = ''
        fenceLen = 0
        buf = []
        continue
      }
      buf.push(line)
      continue
    }
    const open = line.match(FENCE_OPEN_RE)
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fenced = true
      fenceChar = open[1][0]
      fenceLen = open[1].length
      buf = []
    }
  }
  if (fenced) blocks.push(buf.join('\n'))
  return blocks
}

const streamingTextOf = state => {
  const parts = []
  for (const [, entry] of state?.streaming ?? []) {
    if (entry?.done || !entry?.text) continue
    const clean = stripTerminalControls(entry.text, { preserveNewlines: true })
    if (clean.trim()) parts.push(clean)
  }
  return parts.join('\n')
}

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { state, details, rpc, ui, noteTimer, redraw, openInPane, exit, sessionId, workspaces, keymap, jumpToSeq } = ctx
  const registry = workspaces?.state
  const subCtx = { ...ctx, formatNoteError, notifyNote }

  if (text === '/quit' || text === '/exit') { exit(); return true }

  if (text === '/help') {
    // Read the labels off the keymap instead of repeating them here: a rebound
    // key (or a platform with different modifier glyphs) then documents itself.
    const keys = Object.entries(DEFAULT_BINDINGS).map(([action, binding]) => ({
      label: padTo(cleanInline(keymap?.label(action) || binding.keys[0]), 14) + action,
    }))
    const commands = COMMANDS.map(command => ({ label: padTo(command.name, 14) + command.description }))
    const atHint = { label: padTo('@路径 / @"路径"', 14) + '引用工作区文件或目录（支持自动补全，目录以 / 结尾）' }
    openList(ui, {
      title: '帮助',
      hint: '↑↓ 翻 · Esc 收起',
      rows: [...keys, { label: '' }, atHint, ...commands],
    })
    if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    redraw(); return true
  }

  if (text === '/model' || text.startsWith('/model ')) {
    const args = text.slice(6).trim()
    try {
      const catalog = await rpc('session/modelCatalog', {})
      const flat = []
      for (const group of catalog?.groups ?? []) {
        for (const model of group.models ?? []) {
          flat.push({
            provider: cleanInline(group.id),
            model: cleanInline(model.id),
            name: cleanInline(model.name ?? model.id),
          })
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
        notifyNote(
          ctx,
          '模型：' + cleanInline(selected.provider ?? provider) + '/' + cleanInline(selected.model ?? model),
          { level: 'success' },
        )
        redraw()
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
        notifyNote(ctx, '全局默认：' + cleanInline(provider) + '/' + cleanInline(model), { level: 'success' })
        redraw()
      }
      if (!args) {
        if (flat.length === 0) {
          ui.popupOverride = ['模型', '  这个 Host 没有可选的模型']
          notifyNote(ctx, 'Esc 关闭', { level: 'info' })
          redraw(); return true
        }
        openList(ui, {
          title: '模型 ' + flat.length + ' 个',
          hint: 'Enter 切当前会话 · g 设全局默认 · Esc 收起',
          rows: flat.map(entry => ({
            label: (entry.model === current?.model ? '● ' : '○ ') + entry.provider + '/' + entry.model + '  ' + entry.name,
            onEnter: async () => {
              try {
                await selectForSession(entry.provider, entry.model)
              } catch (error) {
                notifyNote(ctx, formatNoteError('模型操作失败：', error, 60), { level: 'error' })
                redraw()
              }
            },
            keystrokes: {
              g: async () => {
                try {
                  await setGlobal(entry.provider, entry.model)
                } catch (error) {
                  notifyNote(ctx, formatNoteError('模型操作失败：', error, 60), { level: 'error' })
                  redraw()
                }
              },
            },
          })),
        })
        if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
        redraw(); return true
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
        pick = {
          provider: cleanInline(provider),
          model: cleanInline(model),
          effort: effort ? cleanInline(effort) : undefined,
        }
      }
      await selectForSession(pick.provider, pick.model, pick.effort)
      return true
    } catch (error) {
      notifyNote(ctx, formatNoteError('模型操作失败：', error, 60), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/fold' || text === '/unfold') {
    if (!ui.folded) ui.folded = new Set()
    if (text === '/unfold') {
      ui.folded.clear()
      notifyNote(ctx, '已展开全部', { level: 'info' })
      redraw(); return true
    }
    // The selected unit if there is one; otherwise the newest message that
    // actually drew lines (the last event is often turn/end, which draws nothing).
    const id = ui.anchor ?? lastVisibleUnitId(state, { details: details.values })
    if (!id) {
      notifyNote(ctx, '这段会话还没有可折叠的内容', { level: 'info' })
    } else {
      const turned = ui.folded.has(id)
      if (turned) ui.folded.delete(id); else ui.folded.add(id)
      notifyNote(
        ctx,
        (turned ? '已展开' : '已折叠') + (ui.anchor ? '选中的那条' : '最后一条') + '（' + cleanInline(id) + '）',
        { level: 'info' },
      )
    }
    redraw(); return true
  }

  if (text === '/copy' || text === '/copy code' || text.startsWith('/copy code ')) {
    // The anchored unit if the reader picked one, otherwise the newest message
    // that has prose in it. Copying the *text*, not the drawing.
    const id = ui.anchor
    const events = state.events ?? []
    const isCodeCmd = text === '/copy code' || text.startsWith('/copy code ')
    const isSelectedBlock = !isCodeCmd && Boolean(id && ui.selectedCodeBlock && ui.selectedCodeBlock.unitId === id)

    if (isCodeCmd || isSelectedBlock) {
      const arg = isCodeCmd ? text.slice(10).trim() : ''
      if (arg && (!/^\d+$/u.test(arg) || Number(arg) < 1)) {
        notifyNote(ctx, '用法：/copy code [序号]', { level: 'warn' })
        redraw(); return true
      }
      const wantedIdx = isCodeCmd
        ? (arg ? Number(arg) : 1)
        : (ui.selectedCodeBlock?.blockIndex ?? ui.selectedCodeBlock?.index ?? 1)
      let blocks = []
      if (id === 'stream') {
        blocks = extractCodeBlocks(streamingTextOf(state))
      } else if (id && id.startsWith('e')) {
        const anchored = events.find(event => 'e' + event?.seq === id)
        blocks = extractCodeBlocks(eventText(anchored))
      } else {
        const streamRaw = streamingTextOf(state)
        const streamBlocks = extractCodeBlocks(streamRaw)
        if (streamBlocks.length > 0) {
          blocks = streamBlocks
        } else {
          for (let i = events.length - 1; i >= 0; i -= 1) {
            const found = extractCodeBlocks(eventText(events[i]))
            if (found.length > 0) { blocks = found; break }
          }
        }
      }
      if (blocks.length === 0) {
        notifyNote(ctx, '没有可复制的代码块', { level: 'warn' })
        redraw(); return true
      }
      if (wantedIdx < 1 || wantedIdx > blocks.length) {
        notifyNote(ctx, '没有第 ' + wantedIdx + ' 个代码块（共 ' + blocks.length + ' 个）', { level: 'warn' })
        redraw(); return true
      }
      const result = copyText(blocks[wantedIdx - 1])
      notifyNote(
        ctx,
        result.ok
          ? '已复制代码块 ' + result.bytes + ' 字节（走 OSC52，终端支持才落进剪贴板）'
          : result.reason === 'too-long'
            ? '代码块太长（' + result.bytes + ' 字节），超过终端能接受的上限'
            : '没有可复制的代码块',
        { level: result.ok ? 'success' : 'warn' },
      )
      redraw(); return true
    }

    let value = ''
    if (id === 'stream') {
      value = streamingTextOf(state)
    } else {
      const anchored = id && id.startsWith('e') ? events.find(event => 'e' + event?.seq === id) : null
      const event = anchored ?? [...events].reverse().find(entry => eventText(entry).trim() !== '')
      value = eventText(event)
    }
    if (!value.trim()) {
      notifyNote(ctx, '没有可复制的文字' + (id ? '（选中的那条是空的）' : ''), { level: 'warn' })
    } else {
      const result = copyText(value)
      notifyNote(
        ctx,
        result.ok
          ? '已复制 ' + result.bytes + ' 字节（走 OSC52，终端支持才落进剪贴板）'
          : result.reason === 'too-long'
            ? '这条太长（' + result.bytes + ' 字节），超过终端能接受的上限'
            : '没有可复制的文字',
        { level: result.ok ? 'success' : 'warn' },
      )
    }
    redraw(); return true
  }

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

  if (await runWorkspace(text, subCtx)) return true

  if (text === '/new' || text.startsWith('/new ')) {
    const rawArg = text.slice(4).trim()
    const wsItems = registry?.items ?? []
    const normPath = p => String(p ?? '').replace(/[\\/]+$/u, '').toLowerCase()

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
        title: '选择工作区新建会话（' + wsItems.length + ' 个工作区）',
        hint: '↑↓ 选 · Enter 新建并切入 · Esc 收起 · 也可 /new <序号|目录>',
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
      notifyNote(ctx, '用法：/new [工作区序号|目录]（无参数时若已注册工作区会弹出选择面板）', { level: 'warn' })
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

  if (await runQueue(text, subCtx)) return true

  if (text === '/archive' || text === '/unarchive') {
    const archive = text === '/archive'
    try {
      const value = await rpc(archive ? 'workspace/archiveSession' : 'workspace/unarchiveSession', { request: { sessionId } })
      const ids = value?.archivedSessionIds ?? []
      notifyNote(
        ctx,
        archive
          ? (ids.includes(sessionId) ? '已归档（GUI 的列表里不再出现）' : '归档没有生效')
          : '已取消归档',
        { level: 'info' },
      )
    } catch (error) {
      const message = String(error?.message ?? error)
      // An active Session cannot be archived without stopping its work; say that
      // instead of relaying the machine code.
      if (/session-active/.test(message)) {
        notifyNote(ctx, '这个会话还在跑：先 Ctrl+C 停下再归档', { level: 'warn' })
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
      // The fork is a new Session: open it in the same pane, where you forked from.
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
      hint: '↑↓ 选 · Enter 跳到那一轮 · Esc 收起',
      rows: recent.map(item => ({
        label: '#' + String(item.turn).padStart(3) + '  ' + clipFlat(item.prompt ?? '', 48),
        onEnter: () => {
          // The outline carries the seq the turn starts at; the unit layer turns
          // that into a scroll position.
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
    // The --all switch also lists the subagent Sessions the default view hides.
    const args = cleanInline(text.slice(9)).split(' ').filter(Boolean)
    const includeSubagents = args.includes('--all') || args.includes('-a')
    const query = args.filter(arg => arg !== '--all' && arg !== '-a').join(' ')
    try {
      // Host-side session search is disabled in this deployment, so filter here.
      const result = await rpc('session/list', { _request: {} })
      const all = Array.isArray(result?.items) ? result.items : []
      // Archived Sessions are still in the list -- the Host keeps them and hands
      // over the archived set separately -- so the filter happens here.
      const archivedIds = new Set()
      for (const item of all) {
        if (item?.sessionId && registry?.isArchived(item.sessionId)) archivedIds.add(item.sessionId)
      }
      const index = buildSessionIndex(all, { archived: archivedIds, includeSubagents })
      const { hidden, hiddenSubagents } = index
      // Title first, then the workspace path, then the id -- typed text is more
      // likely to be part of the name than part of the id. The hits map says
      // which of the three each row matched on; only the title gets painted.
      const { matched, hits } = filterSessions(index.entries, query)
      const needle = String(query ?? '').trim()
      if (matched.length === 0) {
        closeList(ui)
        notifyNote(ctx, '没有匹配的会话', { level: 'info' })
        redraw(); return true
      }
      // Grouped by directory: two Sessions with the same title are told apart by
      // which workspace they belong to, not by their ids.
      const groups = groupByWorkspace(matched)
      const notes = []
      if (includeSubagents) notes.push('含子代理')
      // The registry is a live stream; before its baseline lands the archived
      // set is unknown, not empty. Saying so beats listing archived Sessions as
      // if they were live.
      if (!registry?.loaded) notes.push('归档未知')
      // One "隐藏" for the group, so it reads 隐藏 1 条归档 · 1 条子代理.
      const hiddenNotes = []
      if (hidden > 0) hiddenNotes.push(hidden + ' 条归档')
      if (hiddenSubagents > 0) hiddenNotes.push(hiddenSubagents + ' 条子代理')
      if (hiddenNotes.length > 0) notes.push('隐藏 ' + hiddenNotes.join(' · '))
      const title = '会话 ' + matched.length + ' 个' + (notes.length > 0 ? '（' + notes.join(' · ') + '）' : '')
      // Fold state rides on the pane, not on this call: a toggle rebuilds the
      // panel, and the reader's folds have to survive that rebuild.
      if (!(ui.sessionGroupsCollapsed instanceof Set)) ui.sessionGroupsCollapsed = new Set()
      const foldedGroups = ui.sessionGroupsCollapsed
      // A panel, not a completion list: "switch to that Session" is an action on
      // a row, not the meaning of whatever happens to be typed in the composer.
      ui.completions = []
      ui.popupOverride = null
      const showPanel = focusCwd => {
        const previousIndex = ui.list?.index ?? 0
        const previousOffset = ui.list?.scrollOffset ?? 0
        const rows = []
        for (const group of groups) {
          const isFolded = foldedGroups.has(group.cwd)
          rows.push({
            groupCwd: group.cwd,
            label: (isFolded ? '\u25b8 ' : '\u25be ') + group.label + '  ' + group.entries.length,
            onEnter: () => {
              if (isFolded) foldedGroups.delete(group.cwd)
              else foldedGroups.add(group.cwd)
              // Re-aim at this header: the rows under it just went away.
              showPanel(group.cwd)
              redraw()
            },
          })
          if (isFolded) continue
          group.entries.forEach((entry, position) => {
            // No column padding: a padded row is wide enough to wrap on a normal
            // terminal, and a wrapped row costs two lines for one Session. The
            // tree glyph is the indent -- the layer trims leading spaces -- and
            // the dot is the same running marker the resume picker draws.
            const branch = position === group.entries.length - 1 ? '\u2514 ' : '\u251c '
            const head = branch + (entry.running ? '\u25cf ' : '  ')
            const titleText = clipWithEllipsis(entry.title, 28)
            const tail = '  ·  ' + shortCwd(entry.cwd) + '  ·  ' + shortAge(entry.updatedAt)
            const row = {
              label: head + titleText + tail,
              onEnter: () => {
                closeList(ui)
                openInPane(entry.id)
                notifyNote(ctx, '已切换：' + clipWithEllipsis(entry.title, 24), { level: 'info' })
                redraw()
              },
            }
            // A title hit travels as parts, so the panel clips the row first and
            // paints the match after it. Painting first and clipping after cuts the
            // reset off the end and the accent runs into the next row. The label
            // stays plain text either way -- rows are sanitized down to plain text,
            // and the colour is the panel's to add.
            if (needle !== '' && hits.get(entry.id) === 'title') {
              row.parts = [{ text: head }, { text: titleText, match: needle }, { text: tail }]
            }
            rows.push(row)
          })
        }
        const list = openList(ui, {
          title,
          hint: '↑↓ 选 · Enter 切换会话 · 组头 Enter 折叠 · Esc 收起',
          rows,
        })
        const target = focusCwd === undefined
          ? previousIndex
          : rows.findIndex(row => row.groupCwd === focusCwd)
        list.index = target >= 0 ? Math.min(target, Math.max(0, rows.length - 1)) : 0
        list.scrollOffset = Math.max(0, Math.min(previousOffset, Math.max(0, rows.length - 1)))
      }
      showPanel()
      if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    } catch (error) {
      notifyNote(ctx, formatNoteError('搜索失败：', error, 50), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/details' || text.startsWith('/details ')) {
    const parts = text.trim().split(/\s+/u).slice(1).filter(Boolean)
    // All 9 categories are a panel you can cycle: Enter walks one category
    // through its levels and the transcript redraws at once.
    const showDetails = (index = 0) => {
      const prevOffset = ui.list?.scrollOffset ?? 0
      ui.popupOverride = null
      const list = openList(ui, {
        title: '详细程度',
        hint: '↑↓ 选 · Enter 切到下一档 · Esc 收起',
        rows: CATEGORIES.map(category => ({
          label: padTo(category, 12) + padTo(details.get(category), 11) + '(' + LEVELS[category].join(' / ') + ')',
          onEnter: () => {
            const levels = LEVELS[category]
            const next = levels[(levels.indexOf(details.get(category)) + 1) % levels.length]
            details.set(category, next)
            notifyNote(ctx, category + ' = ' + next, { level: 'info' })
            showDetails(ui.list?.index ?? 0)
            redraw()
          },
        })),
      })
      list.index = Math.min(index, CATEGORIES.length - 1)
      list.scrollOffset = Math.min(prevOffset, Math.max(0, CATEGORIES.length - 1))
    }
    if (parts.length === 0) {
      showDetails()
      if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
    } else if (parts.length === 1) {
      const category = cleanInline(parts[0])
      ui.popupOverride = CATEGORIES.includes(category)
        ? [
          category,
          '  当前 ' + details.get(category),
          '  可选 ' + LEVELS[category].join(' / '),
        ]
        : ['未知类别：' + clipFlat(category, 32), '  可选 ' + CATEGORIES.join(' ')]
      notifyNote(ctx, 'Esc 关闭', { level: 'info' })
    } else {
      const category = cleanInline(parts[0])
      const level = cleanInline(parts[1])
      const failure = details.set(category, level)
      notifyNote(
        ctx,
        failure ? formatNoteError('', failure, 60) : (category + '=' + level),
        { level: failure ? 'warn' : 'success' },
      )
    }
    redraw(); return true
  }

  return false
}

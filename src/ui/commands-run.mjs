// Slash commands that need the Session, the RPC or the screen. The composer hands
// the text here; anything this returns false for is a plain prompt.

import { CATEGORIES, LEVELS } from './detail.mjs'
import { titleOf, shortCwd } from '../render/text.mjs'

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { state, details, rpc, ui, extra, noteTimer, redraw, openInPane, exit, quit, sessionId } = ctx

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
        const panel = ['模型（/model <序号> 切换）']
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
      const items = (result?.items ?? [])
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
      extra.note = items.length > 0 ? 'Enter 打开选中的会话' : '没有匹配的会话'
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

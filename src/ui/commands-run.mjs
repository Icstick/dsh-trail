// Slash commands that need the Session, the RPC or the screen. The composer hands
// the text here; anything this returns false for is a plain prompt.

import { CATEGORIES, LEVELS } from './detail.mjs'
import { titleOf } from '../render/text.mjs'

const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'

/**
 * @returns {Promise<boolean>} true when the text was a command this module handled
 */
export async function runCommand(text, ctx) {
  const { state, details, rpc, ui, extra, noteTimer, redraw, openInPane, exit, quit } = ctx

  if (text === '/quit' || text === '/exit') { exit(); return true }

  if (text === '/help') {
    extra.note = 'Enter 发送 · /steer 插话 · /details 三档 · Ctrl+C 取消 · Ctrl+D 退出'
    noteTimer(); redraw(); return true
  }

  if (text === '/model') {
    const selection = state.projections?.modelSelection
    const current = selection?.next ?? selection?.lastUsed
    const usage = state.projections?.tokenUsage
    const pressure = state.projections?.contextPressure
    // A panel rather than a status note: the status bar has room for a few
    // words on the right, and a long note there pushes the identity off the left.
    const panel = current
      ? [
        '模型',
        '  ' + current.provider + '/' + current.model,
        '  effort   ' + (current.reasoningEffort ?? '(未设)'),
        '  输出     ' + (usage?.outputTokens ?? '?') + ' tokens',
        '  上下文   ' + (pressure?.projectedTokens ?? '?') + ' / ' + (pressure?.contextWindow ?? '?'),
      ]
      : ['模型', '  这个会话还没有选过模型']
    ui.popupOverride = panel
    extra.note = 'Esc 关闭'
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
        .slice(0, 8)
      ui.completions = items.map(item => ({
        text: titleOf(item).slice(0, 40),
        description: String(item.sessionId).replace('session-', '').slice(0, 8),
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

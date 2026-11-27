// Sending and cancelling a turn. Both need the focused pane, the composer state
// and the status note; those arrive through a context whose focus/state/extra
// are getters so they always reflect the current pane.
import { randomUUID } from 'node:crypto'
import { runCommand } from './commands-run.mjs'
import { applyCompletion } from './commands.mjs'

export function createActions(ctx) {
  const { rpc, ui, panes, details, noteTimer, redraw, restore, openInPane, workspaces, keymap } = ctx

  const submit = async () => {
    if (ui.completionsKind === 'session' && ui.completions.length > 0) {
      const picked = ui.completions[ui.completionIndex]
      ui.completions = []
      ui.input = ''
      openInPane(panes[ctx.focus])(picked.sessionId)
      ctx.extra.note = '已切换到 ' + picked.description
      noteTimer(); redraw(); return
    }
    // Enter on an open command list picks what the cursor is on and runs it,
    // rather than submitting whatever half-typed text is in the box.
    if (ui.completions.length > 0) {
      const picked = ui.completions[ui.completionIndex]
      const completed = picked ? applyCompletion(ui.input, picked) : null
      ui.input = completed ?? ui.input
      ui.completions = []
      ui.completionIndex = 0
    }
    const raw = ui.input.trim()
    if (!raw) return
    ui.input = ''
    ui.completions = []
    let text = raw
    let mode = ui.steer ? 'steer' : 'queue'
    if (raw === '/steer') {
      ui.steer = true
      ctx.extra.note = '插话模式：回车插入当前轮，Esc 退出'
      noteTimer(); redraw(); return
    }
    if (raw.startsWith('/steer ')) { mode = 'steer'; text = raw.slice(7).trim() }
    if (await runCommand(text, {
      state: ctx.state, details, rpc, ui, extra: ctx.extra, noteTimer, redraw,
      sessionId: panes[ctx.focus].sessionId,
      workspaces, keymap,
      // Commands that produce a Session (fork) open it in the pane they came from.
      openInPane: nextId => openInPane(panes[ctx.focus])(nextId),
      // /quit has to end the process. Restoring the terminal alone left a live
      // process holding the Host connection with nowhere to type.
      exit: () => { restore(); process.exit(0) },
    })) return
    if (mode === 'steer') ui.steer = false
    redraw()
    try {
      const receipt = await rpc('session/prompt', { request: {
        sessionId: panes[ctx.focus].sessionId, requestId: randomUUID(), mode, content: [{ type: 'text', text }],
      } })
      ctx.extra.note = mode === 'steer' ? '已插话' : (ctx.extra.running ? '已排队' : '已发送')
      void panes[ctx.focus].refreshQueue()
      if (receipt && receipt.accepted === false) ctx.extra.note = 'Host 未接受'
    } catch (error) {
      // Put the draft back so a failed send does not cost the text. Anything the
      // user typed since is kept: only an empty composer is restored into.
      if (!ui.input) ui.input = raw
      ctx.extra.note = '发送失败：' + String(error.message).slice(0, 60)
    }
    noteTimer()
    redraw()
  }

  const cancel = async () => {
    if (!ctx.extra.running) { ctx.extra.note = '当前没有在跑的回合'; noteTimer(); redraw(); return }
    try {
      await rpc('session/cancel', { request: { sessionId: panes[ctx.focus].sessionId } })
      ctx.extra.note = '已请求取消'
    } catch (error) {
      ctx.extra.note = '取消失败：' + String(error.message).slice(0, 50)
    }
    noteTimer(); redraw()
  }

  return { submit, cancel }
}

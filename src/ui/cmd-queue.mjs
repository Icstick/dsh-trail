// /queue: what is waiting, and the three things you can do to a row.
// Split out of commands-run when that file passed 500 lines.
import { openList, closeList } from './list-layer.mjs'
import { clipFlat, clipWithEllipsis, visibleWidth } from './width.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { cleanInline } from '../render/text-utils.mjs'

// Wording for the queued-turn manager.
const LABELS = Object.freeze({
  emptyTitle: '队列 0 条',
  emptyHint: '  没有排队的内容',
  titlePrefix: '队列 ',
  titleSuffix: ' 条',
  hint: '↑↓ 选 · d 删 · s 插话 · e 编辑 · Esc 关闭',
  steering: '插话',
  queued: '排队',
  gap: '  ',
  deletedPrefix: '已删除排队项（剩 ',
  countSuffix: ' 条）',
  gone: '这条已经不在队列里了（大概已经开始跑了）',
  opFailed: '队列操作失败：',
  steeredToTail: '已转插话（排到队尾）',
  edited: '已修改排队项',
  deleted: '已删除排队项',
  editHint: '编辑排队项：Enter 保存 · Esc 取消',
  usageQueue: '用法：/queue rm|steer|edit <序号> [新文字]',
  noSuchIndexPrefix: '没有第 ',
  noSuchIndexSuffix: ' 条',
  usageQueueEdit: '用法：/queue edit <序号> <新文字>',
  doneOpen: '（剩 ',
  doneClose: ' 条）',
})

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

export async function runQueue(text, ctx) {
  const { rpc, ui, noteTimer, redraw, sessionId } = ctx
  const fmtError = ctx.formatNoteError ?? localFormatNoteError
  const notify = ctx.notifyNote ?? localNotifyNote

    if (text === '/queue' || text.startsWith('/queue ')) {
      const args = text.slice(6).trim()
      const readQueue = async () => (await rpc('session/state', { request: { sessionId } }))?.queue ?? []
      const oneLine = item => {
        const raw = (item.content ?? [])
          .filter(block => block?.type === 'text')
          .map(block => block.text ?? '')
          .join(' ')
        return clipFlat(raw, 60)
      }
      // The panel is the UI: ↑↓ walks the queue, d removes, s turns one into a
      // steer. After each action the queue is re-read, so the rows are never stale.
      const showQueue = (items, index = 0) => {
        if (items.length === 0) {
          closeList(ui)
          ui.popupOverride = [LABELS.emptyTitle, LABELS.emptyHint]
          return
        }
        ui.popupOverride = null
        const list = openList(ui, {
          title: LABELS.titlePrefix + items.length + LABELS.titleSuffix,
          hint: LABELS.hint,
          rows: items.map((item, rowIdx) => ({
            // The Host calls a steered item "steering", not "steer": comparing against
            // the wrong word made every steered row read as an ordinary queued one.
            label: (item.placement === 'steering' ? LABELS.steering : LABELS.queued) + LABELS.gap + oneLine(item),
            keystrokes: {
              d: async () => {
                try {
                  await rpc('session/updateQueue', { request: { sessionId, itemId: item.id, action: { kind: 'remove' } } })
                  const left = await readQueue()
                  const cursor = ui.list?.index ?? rowIdx
                  showQueue(left, Math.min(cursor, Math.max(0, left.length - 1)))
                  notify(ctx, LABELS.deletedPrefix + left.length + LABELS.countSuffix, { level: 'success' })
                } catch (error) {
                  const message = String(error?.message ?? error)
                  if (/queue-item-not-found/.test(message)) {
                    notify(ctx, LABELS.gone, { level: 'warn' })
                  } else {
                    notify(ctx, fmtError(LABELS.opFailed, error, 60), { level: 'error' })
                  }
                }
                redraw()
              },
              s: async () => {
                try {
                  await rpc('session/updateQueue', { request: { sessionId, itemId: item.id, action: { kind: 'steer' } } })
                  const left = await readQueue()
                  const cursor = ui.list?.index ?? rowIdx
                  showQueue(left, Math.min(cursor, Math.max(0, left.length - 1)))
                  notify(ctx, LABELS.steeredToTail, { level: 'success' })
                } catch (error) {
                  const message = String(error?.message ?? error)
                  if (/queue-item-not-found/.test(message)) {
                    notify(ctx, LABELS.gone, { level: 'warn' })
                  } else {
                    notify(ctx, fmtError(LABELS.opFailed, error, 60), { level: 'error' })
                  }
                }
                redraw()
              },
              e: () => {
                // Borrow the composer: the text goes back where it can be edited
                // and Esc puts everything back.
                const rawBody = (item.content ?? [])
                  .filter(block => block?.type === 'text')
                  .map(block => block.text ?? '')
                  .join('\n')
                const body = stripTerminalControls(rawBody, { preserveNewlines: true })
                closeList(ui)
                // The queue belongs to the session this command ran in, not to
                // whatever pane happens to be focused when Enter is pressed later.
                ui.editing = { itemId: item.id, sessionId }
                ui.input = body
                notify(ctx, LABELS.editHint, { level: 'info' })
                redraw()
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
          if (typeof ctx?.toast?.show !== 'function') noteTimer?.()
          redraw(); return true
        }
        const match = /^(rm|steer|edit)\s+(\d+)(?:\s+([\s\S]+))?$/u.exec(args)
        if (!match) throw new Error(LABELS.usageQueue)
        const [, verb, indexText, rest] = match
        const item = items[Number(indexText) - 1]
        if (!item) throw new Error(LABELS.noSuchIndexPrefix + indexText + LABELS.noSuchIndexSuffix)
        // The queue returns each item as {id, placement, rpcId, content}; updateQueue
        // addresses it as itemId.
        const request = { sessionId, itemId: item.id, action: { kind: verb === 'rm' ? 'remove' : verb } }
        if (verb === 'edit') {
          const body = String(rest ?? '').trim()
          if (!body) throw new Error(LABELS.usageQueueEdit)
          request.action.content = [{ type: 'text', text: body }]
        }
        await rpc('session/updateQueue', { request })
        const after = await readQueue()
        showQueue(after, Math.min(Number(indexText) - 1, Math.max(0, after.length - 1)))
        const done = verb === 'rm'
          ? LABELS.deleted
          : verb === 'steer' ? LABELS.steeredToTail : LABELS.edited
        notify(ctx, done + LABELS.doneOpen + after.length + LABELS.doneClose, { level: 'success' })
      } catch (error) {
        const message = String(error?.message ?? error)
        if (/queue-item-not-found/.test(message)) {
          notify(ctx, LABELS.gone, { level: 'warn' })
        } else {
          notify(ctx, fmtError(LABELS.opFailed, error, 60), { level: 'error' })
        }
      }
      redraw(); return true
    }

  return false
}

// /queue: what is waiting, and the three things you can do to a row.
// Split out of commands-run when that file passed 500 lines.
import { openList, closeList } from './list-layer.mjs'

export async function runQueue(text, ctx) {
  const { rpc, ui, extra, noteTimer, redraw, sessionId } = ctx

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
            // The Host calls a steered item "steering", not "steer": comparing against
            // the wrong word made every steered row read as an ordinary queued one.
            label: (item.placement === 'steering' ? '插话' : '排队') + '  ' + oneLine(item),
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
                extra.note = '已转成插话（排到队尾，这一轮结束后才注入）'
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
        const done = verb === 'rm'
          ? '已删除排队项'
          : verb === 'steer' ? '已转成插话（排到队尾，这一轮结束后才注入）' : '已改写排队项'
        extra.note = done + '（剩 ' + after.length + ' 条）'
      } catch (error) {
        const message = String(error?.message ?? error)
        extra.note = /queue-item-not-found/.test(message)
          ? '这条已经不在队列里了（大概已经开始跑了）'
          : '队列操作失败：' + message.slice(0, 60)
      }
      noteTimer(); redraw(); return true
    }

  return false
}

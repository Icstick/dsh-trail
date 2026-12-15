import { defineLabels } from '../i18n.mjs'
import { cleanInline, buildSessionIndex } from './session-index.mjs'
import { COMMANDS, NO_ARG_COMMANDS } from './commands.mjs'
import { formatFileMention, listLocalFileCandidates } from './file-reference.mjs'
import { openList, closeList, handleListKey } from './list-layer.mjs'
import { searchHistory } from './history-search.mjs'
import { clipWithEllipsis } from './width.mjs'

const LABELS = defineLabels('commandPalette', {
  title: '命令面板',
  loading: '  正在查找文件…',
  hint: '/ 命令 · # 会话 · @ 文件 · ? 全文 · ↑↓ 选 · Enter 确认 · Esc 关',
  historyPrompt: '  输入关键词搜索已加载和本地缓存的对话',
  searching: '  正在搜索本地对话…',
  historyTitle: (n, total) => '全文搜索 · 已搜 ' + n + '/' + total + ' 个会话',
  partial: ' · 部分数据不可读',
  limited: ' · 仅显示 100 条',
  noHistory: '  本地没有可搜索的消息',
  noHits: '  已搜索的消息中没有匹配项',
  historyFailed: '  无法读取本地对话',
  user: '用户',
  assistant: '助手',
  command: '命令',
  fill: '填入',
  session: '会话',
  file: '引用',
  draft: '请先处理当前草稿，再切换会话或填入命令',
  failed: '无法打开所选命令',
})

// Only navigation commands run immediately. Anything with side effects or
// required arguments goes through the normal composer and a second Enter.
const navigation = new Set([
  '/help', '/inbox', '/monitor', '/tasks', '/usage', '/pins', '/code', '/changes', '/files',
  '/git', '/trajectory', '/sessions', '/recent', '/details', '/queue', '/workspace',
])

function score(text, query) {
  if (!query) return 0
  const full = text.indexOf(query)
  if (full >= 0) return full === 0 ? 0 : 1 + full / text.length
  let end = -1
  for (const ch of query) {
    end = text.indexOf(ch, end + 1)
    if (end < 0) return Infinity
  }
  return 2 + end
}

export function createCommandPalette({ ui, panes, rpc, monitorStore, workspaces, pinStore, cacheRoot, jumpToMessage,
  executeCommand, insertMention, isLocal, redraw, toast, invalidateCompletions }) {
  let list = null
  let timer
  let controller
  const isOpen = () => list !== null && ui.list === list
  const cancelLookup = () => {
    clearTimeout(timer)
    controller?.abort()
    controller = null
  }
  const close = () => {
    cancelLookup()
    if (isOpen()) closeList(ui)
    list = null
    redraw()
  }

  const open = () => {
    if (isOpen()) return close()
    const pane = panes.activeSessionPane()
    if (!pane || ui.list || ui.editing) return
    const agentId = pane.sessionId
    invalidateCompletions()
    ui.completions = []
    ui.drawer?.unfocus()
    list = openList(ui, { title: LABELS.title, rows: [], filterable: true })
    list.filtering = true
    list.filterPrompt = '> '
    list.highlightQuery = text => text.replace(/^[/#@?]\s*/u, '')
    list.filteringHint = LABELS.hint

    const row = (kind, text, search, action) => ({
      label: kind + '  ' + text,
      search: cleanInline(search).toLowerCase(),
      onEnter: async () => {
        if (!isOpen() || panes.activeSessionPane()?.sessionId !== agentId) return close()
        close()
        try { await action() } catch { toast.show(LABELS.failed, { level: 'warn' }) }
        redraw()
      },
    })
    const needsEmptyInput = () => {
      if (!ui.input) return false
      toast.show(LABELS.draft, { level: 'warn' })
      return true
    }
    const commands = COMMANDS.map(({ name, description }) => {
      const direct = navigation.has(name)
      return row(direct ? LABELS.command : LABELS.fill, name + '  ' + description,
        name.slice(1) + ' ' + description, () => {
          if (direct) return executeCommand(name)
          if (needsEmptyInput()) return
          ui.input = name + (NO_ARG_COMMANDS.has(name) ? '' : ' ')
          ui.cursor = ui.input.length
        })
    })
    let sessions = []
    let files = []
    let history = []
    let indexed = []
    const rank = needle => {
      const prefix = needle[0]
      if (prefix === '?') return history
      const query = list.highlightQuery(needle)
      const pool = prefix === '/' ? commands : prefix === '#' ? sessions
        : prefix === '@' ? files : [...commands, ...sessions, ...files]
      return pool.map(item => ({ item, value: score(item.search, query) }))
        .filter(hit => Number.isFinite(hit.value))
        .sort((a, b) => a.value - b.value).map(hit => hit.item)
    }
    const refresh = () => {
      const prev = list.index > 0 ? list.rows[list.index] : null
      list.rows = rank(cleanInline(list.filter).toLowerCase())
      list.index = prev ? Math.max(0, list.rows.findIndex(item => item.label === prev.label)) : 0
      redraw()
    }
    const switchTo = id => {
      if (id !== agentId && needsEmptyInput()) return false
      const index = panes.panes.findIndex(p => p.sessionId === id)
      panes.closePanel()
      if (index >= 0) panes.setFocus(index, { preserveInput: id === agentId })
      else {
        panes.setFocus(panes.panes.indexOf(pane))
        panes.retargetPane(pane, id)
      }
      return true
    }
    const updateSessions = () => {
      const raw = monitorStore.sessions
      const archived = new Set(raw.filter(s => workspaces?.state?.isArchived(s?.sessionId)).map(s => s.sessionId))
      const { entries } = buildSessionIndex(raw, { archived })
      indexed = entries
      sessions = entries.filter(s => s.id !== agentId)
        .sort((a, b) => Number(pinStore.has(b.id)) - Number(pinStore.has(a.id)))
        .map(s => row(LABELS.session, s.title + '  ·  ' + s.id, s.title + ' ' + s.id + ' ' + s.cwd, () => {
          switchTo(s.id)
        }))
    }
    updateSessions()
    const current = list
    const ready = monitorStore.refreshNow().then(() => {
      if (list !== current || !isOpen()) return
      updateSessions()
      refresh()
    })
    list.filterRows = needle => {
      cancelLookup()
      files = []
      history = []
      list.title = LABELS.title
      list.emptyText = undefined
      const query = list.highlightQuery(cleanInline(list.filter))
      if (needle.startsWith('?')) {
        list.emptyText = query ? LABELS.searching : LABELS.historyPrompt
        if (!query) return []
        controller = new AbortController()
        const { signal } = controller
        timer = setTimeout(async () => {
          try {
            if (!indexed.length) await ready
            if (signal.aborted || list !== current || !isOpen()) return
            const result = await searchHistory({ cacheRoot, entries: indexed, panes: panes.panes, query, signal })
            if (signal.aborted || list !== current || !isOpen()) return
            list.title = LABELS.historyTitle(result.scanned, result.total)
              + (result.partial || monitorStore.error ? LABELS.partial : '')
              + (result.limited ? LABELS.limited : '')
            list.emptyText = result.scanned ? LABELS.noHits : LABELS.noHistory
            history = result.hits.map(hit => row(hit.user ? LABELS.user : LABELS.assistant,
              clipWithEllipsis(hit.title, 18) + ' #' + hit.seq + '  ' + hit.snippet, '', () => {
                if (switchTo(hit.id)) jumpToMessage(hit, query)
              }))
          } catch {
            if (signal.aborted || list !== current || !isOpen()) return
            list.emptyText = LABELS.historyFailed
          }
          refresh()
        }, 180)
      } else if (needle && !/^[/#]/u.test(needle)) {
        list.emptyText = LABELS.loading
        timer = setTimeout(async () => {
          if (list !== current || !isOpen()) return
          controller = new AbortController()
          const { signal } = controller
          let items
          try {
            const result = await rpc('fileReferences/list', { agentId, query }, signal)
            items = Array.isArray(result) ? result : result?.items
          } catch { /* A local Host may not support fileReferences/list. */ }
          if (signal.aborted || list !== current || !isOpen()) return
          list.emptyText = undefined
          if (!Array.isArray(items)) {
            items = isLocal && pane.state?.header?.cwd && !/^(?:[~\\/]|[a-z]:)/iu.test(query)
              ? listLocalFileCandidates(query, pane.state.header.cwd) : []
          }
          files = items.slice(0, 50).flatMap(item => {
            if (typeof item?.path !== 'string') return []
            const mention = formatFileMention(item.path, item.kind === 'directory' ? 'directory-self' : 'file')
            return mention ? [row(LABELS.file, mention, item.path, () => insertMention(mention))] : []
          })
          refresh()
        }, 120)
      }
      return rank(needle)
    }
    list.allRows = [...commands, ...sessions]
    list.rows = list.allRows
    redraw()
  }
  const handleKey = key => {
    if (key === '\x1b' || key === '\x0b' || key === '\x03') return close()
    if (key.length + list.filter.length > 512 && key.codePointAt(0) >= 32 && key !== '\x7f') return
    handleListKey(ui, key)
    redraw()
  }
  return { open, isOpen, handleKey, close }
}

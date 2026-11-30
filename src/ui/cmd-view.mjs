// View/UI/appearance slash commands: /help, /model, /fold, /unfold, /copy, /details, /theme, /border.
import { CATEGORIES, LEVELS } from './detail.mjs'
import { eventText } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { padTo, clipFlat } from './width.mjs'
import { copyText } from './clipboard.mjs'
import { openList, closeList } from './list-layer.mjs'
import { lastVisibleUnitId } from './view.mjs'
import { COMMANDS } from './commands.mjs'
import { DEFAULT_BINDINGS } from './keymap.mjs'
import { PRESETS } from './theme.mjs'

const FENCE_OPEN_RE = /^\s*(\u0060{3,}|~{3,})(.*)$/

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

const ACTION_LABELS = {
  'app:quit': '退出',
  'app:prefix': '分屏前缀',
  'app:cancel': '清空输入 / 取消当前轮',
  'tools:cycle-level': '切换工具显示档位',
  'input:submit': '发送',
  'input:newline': '换行',
  'input:clear': '清空输入',
  'input:undo': '撤销',
  'input:backspace': '退格',
  'unit:prev': '选中上一条',
  'unit:next': '选中下一条',
  'scroll:up': '向上滚动',
  'scroll:down': '向下滚动',
  'scroll:top': '滚到顶部',
  'scroll:bottom': '滚到底部',
}

export async function runViewCommand(text, ctx) {
  const { state, details, rpc, ui, noteTimer, redraw, sessionId, keymap, formatNoteError, notifyNote } = ctx

  if (text === '/help') {
    const keys = Object.entries(DEFAULT_BINDINGS).map(([action, binding]) => ({
      label: padTo(cleanInline(keymap?.label(action) || binding.keys[0]), 16) + (ACTION_LABELS[action] ?? action),
    }))
    const commands = COMMANDS.map(command => ({ label: padTo(command.name, 16) + command.description }))
    const extraHints = [
      { label: padTo('Tab / Shift+Tab', 16) + '补全命令、参数或 @路径' },
      { label: padTo('Alt+P / Alt+N', 16) + '翻阅输入历史（或 Ctrl+↑/↓）' },
      { label: padTo('Ctrl+B 子键', 16) + 'o 分屏 · w 焦点 · |/- 方向 · s 换位 · n 新格 · h 主页 · x 关格' },
      { label: padTo('@路径', 16) + '引用文件或目录' },
    ]
    openList(ui, {
      title: '帮助',
      hint: '↑↓ 翻 · Esc 关闭',
      rows: [...keys, { label: '' }, ...extraHints, { label: '' }, ...commands],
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
      ui.modelChoices = flat
      const selection = state.projections?.modelSelection
      const current = selection?.next ?? selection?.lastUsed
      const selectForSession = async (provider, model, effort) => {
        const request = { sessionId, provider, model }
        if (effort) request.reasoningEffort = effort
        const value = await rpc('session/selectModel', { request })
        const selected = value?.selected ?? {}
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
          ui.popupOverride = ['模型', '  无可选模型']
          notifyNote(ctx, 'Esc 关闭', { level: 'info' })
          redraw(); return true
        }
        openList(ui, {
          title: '模型 ' + flat.length + ' 个',
          hint: 'Enter 切当前会话 · g 设全局默认 · Esc 关闭',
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
        const streamBlocks = extractCodeBlocks(streamingTextOf(state))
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
          ? '已复制代码块 ' + result.bytes + 'B (OSC52)'
          : result.reason === 'too-long'
            ? '代码块过长（' + result.bytes + 'B），超出剪贴板上限'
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
      notifyNote(ctx, '没有可复制的文字' + (id ? '（选中项为空）' : ''), { level: 'warn' })
    } else {
      const result = copyText(value)
      notifyNote(
        ctx,
        result.ok
          ? '已复制 ' + result.bytes + 'B (OSC52)'
          : result.reason === 'too-long'
            ? '内容过长（' + result.bytes + 'B），超出剪贴板上限'
            : '没有可复制的文字',
        { level: result.ok ? 'success' : 'warn' },
      )
    }
    redraw(); return true
  }

  if (text === '/details' || text.startsWith('/details ')) {
    const parts = text.trim().split(/\s+/u).slice(1).filter(Boolean)
    const showDetails = (index = 0) => {
      const prevOffset = ui.list?.scrollOffset ?? 0
      ui.popupOverride = null
      const list = openList(ui, {
        title: '详细程度',
        hint: '↑↓ 选 · Enter 切下一档 · Esc 关闭',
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
        ? [category, '  当前 ' + details.get(category), '  可选 ' + LEVELS[category].join(' / ')]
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

  if (text === '/theme' || text.startsWith('/theme ')) {
    const arg = cleanInline(text.slice(6)).toLowerCase()
    const presetNames = ['midnight', 'nord-mist', 'catppuccin-mocha', 'paper-light', 'violet-frost', 'mono']
    if (!arg) {
      const currentName = typeof ctx.getThemeName === 'function' ? ctx.getThemeName() : ''
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: '主题 (' + presetNames.length + ')',
        hint: '↑↓ 选 · Enter 切换 · Esc 关闭',
        rows: presetNames.map(name => ({
          label: (name === currentName ? '● ' : '○ ') + name,
          onEnter: () => {
            closeList(ui)
            if (typeof ctx.setTheme === 'function') {
              ctx.setTheme(name)
              notifyNote(ctx, '已切换主题：' + name, { level: 'success' })
            } else {
              notifyNote(ctx, '当前模式不支持切换主题', { level: 'warn' })
            }
            redraw()
          },
        })),
      })
      redraw(); return true
    }
    if (!Object.hasOwn(PRESETS, arg)) {
      notifyNote(ctx, '未知主题：' + clipFlat(arg, 24) + '（可选 ' + presetNames.join('/') + '）', { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.setTheme === 'function') {
      ctx.setTheme(arg)
      notifyNote(ctx, '已切换主题：' + arg, { level: 'success' })
    } else {
      notifyNote(ctx, '当前模式不支持切换主题', { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/border' || text.startsWith('/border ')) {
    const arg = cleanInline(text.slice(7)).toLowerCase()
    let nextVal = null
    if (!arg || arg === 'toggle') nextVal = null
    else if (arg === 'on' || arg === 'true' || arg === '1') nextVal = true
    else if (arg === 'off' || arg === 'false' || arg === '0') nextVal = false
    else {
      notifyNote(ctx, '用法：/border [on|off]', { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.setOuterBorder === 'function') {
      const applied = ctx.setOuterBorder(nextVal)
      notifyNote(ctx, '外边框：' + (applied ? '开' : '关'), { level: 'info' })
    } else {
      notifyNote(ctx, '当前模式不支持切换外边框', { level: 'warn' })
    }
    redraw(); return true
  }

  return false
}

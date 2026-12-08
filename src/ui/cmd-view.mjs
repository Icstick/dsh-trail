// View/UI/appearance slash commands: /help, /model, /fold, /unfold, /copy, /details, /theme, /artpack, /contrast, /border, /layout, /style, /events.
import { CATEGORIES, LEVELS } from './detail.mjs'
import { eventText } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { parseFenceOpen, isFenceClose } from '../render/fence.mjs'
import { padTo, clipFlat } from './width.mjs'
import { copyWithFallback } from './clipboard.mjs'
import { openList, closeList } from './list-layer.mjs'
import { buildUnits, lastVisibleUnitId, toggleUnitFold } from './view.mjs'
import { COMMANDS } from './commands.mjs'
import { DEFAULT_BINDINGS } from './keymap.mjs'
import { PRESETS, normalizeContrast } from './theme.mjs'
import { ART_PACK_OPTIONS, ART_PACKS, isValidArtPack, normalizeArtPack } from './art-pack.mjs'
import { MASCOT_MODES, MASCOT_POSES, resolveMascotPose, renderMascotPreview } from './ascii-art.mjs'

// Notes, titles and hints for the slash commands handled in this module.
// The key-label map and the style/mascot option tables stay above as they are:
// they are already tables, and one more indirection would only hide them.
const LABELS = Object.freeze({
  helpComplete: '补全命令、参数或 @路径',
  helpHistory: '翻阅输入历史（或 Ctrl+↑/↓）',
  helpPrefix: 'o 分屏 · r 最近 · w 焦点 · |/- 方向 · </>|= 比例 · s 换位 · n 新格 · h 主页 · x 关格',
  helpSearch: '跳转上/下一处搜索命中（或 Ctrl+G / Alt+G）',
  helpBlock: '切换选中代码块（配合 /copy 复制）',
  helpAt: '引用文件或目录',
  helpTitle: '帮助',
  helpHint: '↑↓ 翻 · Esc 关闭',
  modelPrefix: '模型：',
  globalDefaultPrefix: '全局默认：',
  modelPopupTitle: '模型',
  noModels: '  无可选模型',
  escClose: 'Esc 关闭',
  modelCountPrefix: '模型 ',
  modelCountSuffix: ' 个',
  modelHint: 'Enter 切当前会话 · g 设全局默认 · Esc 关闭',
  modelOpFailed: '模型操作失败：',
  usageModelGlobal: '用法：/model global <序号>',
  noSuchModelPrefix: '没有第 ',
  noSuchModelSuffix: ' 个模型',
  expandedAll: '已展开全部',
  nothingToFold: '这段会话还没有可折叠的内容',
  folded: '已折叠',
  expandedState: '已展开',
  selectedOne: '选中的那条',
  lastOne: '最后一条',
  wrapOpen: '（',
  wrapClose: '）',
  usageCopyCode: '用法：/copy code [序号]',
  noCodeBlocks: '没有可复制的代码块',
  noSuchBlockPrefix: '没有第 ',
  noSuchBlockMid: ' 个代码块（共 ',
  noSuchBlockSuffix: ' 个）',
  sysClipboard: '系统剪贴板',
  copiedBlockPrefix: '已复制代码块 ',
  blockTooLongPrefix: '代码块过长（',
  tooLongMid: 'B），超出剪贴板上限',
  copyFailed: '复制失败：OSC52 与系统剪贴板均不可用',
  noCopyableText: '没有可复制的文字',
  selectedEmpty: '（选中项为空）',
  copiedPrefix: '已复制 ',
  textTooLongPrefix: '内容过长（',
  detailsTitle: '详细程度',
  detailsHint: '↑↓ 选 · Enter 切下一档 · Esc 关闭',
  currentPrefix: '  当前 ',
  optionsPrefix: '  可选 ',
  unknownCategoryPrefix: '未知类别：',
  themeTitlePrefix: '主题 (',
  countSuffix: ')',
  pickHint: '↑↓ 选 · Enter 切换 · Esc 关闭',
  themeSwitchedPrefix: '已切换主题：',
  themeUnsupported: '当前模式不支持切换主题',
  unknownThemePrefix: '未知主题：',
  optionalOpen: '（可选 ',
  optionalClose: '）',
  artTitlePrefix: '视觉风格 (',
  artSwitchedPrefix: '已切换视觉风格：',
  artUnsupported: '当前模式不支持切换视觉风格',
  unknownArtPrefix: '未知视觉风格：',
  usageBorder: '用法：/border [on|off]',
  borderPrefix: '外边框：',
  onWord: '开',
  offWord: '关',
  borderUnsupported: '当前模式不支持切换外边框',
  layoutTitle: '顶栏布局与附加项',
  layoutCHint: '上身份 + 下分割线瞬态（默认）',
  layoutBHint: '双行状态、任务计数与配额条',
  currentOn: '当前：开',
  currentOff: '当前：关',
  layoutSwitchedPrefix: '已切换顶栏布局：',
  layoutUnsupported: '当前模式不支持切换顶栏布局',
  topIdPrefix: '顶栏短 ID：',
  topBranchPrefix: '顶栏目录/分支：',
  sparkPrefix: '速率微图：',
  topOptionUnsupported: '当前模式不支持切换顶栏选项',
  usageLayoutId: '用法：/layout id [on|off]',
  usageLayoutBranch: '用法：/layout branch [on|off]',
  usageLayoutSpark: '用法：/layout spark [on|off]',
  usageLayout: '用法：/layout [B|C|id|branch|spark]',
  styleTitlePrefix: '过程事件风格 (',
  styleSwitchedPrefix: '已切换过程风格：',
  styleUnsupported: '当前模式不支持切换过程风格',
  usageStyle: '用法：/style [1|2|3]',
  autoLabel: 'auto (自动联动)',
  optLayoutC: 'C · 单行静态顶栏',
  optLayoutB: 'B · 双层工作台顶栏',
  optTopId: 'id · 会话短 #ID',
  optTopBranch: 'branch · 目录/分支',
  optTopSpark: 'spark · 速率微图',
  mascotTitlePrefix: '看板娘姿态 (当前: ',
  mascotHint: '↑↓ 选 · Enter 切换 · p 预览 · Esc 关闭',
  mascotPrefix: '看板娘：',
  mascotUnsupported: '当前模式不支持切换看板娘',
  unknownMascotPrefix: '未知看板娘姿态：',
  usageMascot: '用法：/mascot [auto|idle|slacking|working|duo|list|preview]',
  copyUnavailable: '复制失败：剪贴板不可用，可改用 dsh-trail copy ',
  contrastTitlePrefix: '对比度 (',
  contrastSwitched: '已切换对比度：',
  contrastUnsupported: '当前模式不支持切换对比度',
  contrastInvalid: '无效对比度：',
  contrastOptions: '（可选 0.9 / 1.0 / 1.15）',
  noFileBrowser: '当前视图不支持文件浏览器',
  usageGit: '用法：/git（只读面板，不接受参数）',
  noGitPanel: '当前视图不支持 Git 面板',
})

const FENCE_OPEN_RE = /^\s*(\u0060{3,}|~{3,})(.*)$/

export function extractCodeBlocks(rawText) {
  // A copied code block is `archive`, not `display`: the fence has to be found in
  // the same text the user will paste, and a tab turned into two spaces changes
  // what runs (make) or what compiles (Go, Python).
  const clean = stripTerminalControls(String(rawText ?? ''), { tier: 'archive' })
  if (!clean) return []
  const lines = clean.split('\n')
  const blocks = []
  let fenced = false
  let fenceChar = ''
  let fenceLen = 0
  let buf = []

  for (const line of lines) {
    if (fenced) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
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
    const open = parseFenceOpen(line)
    if (open) {
      fenced = true
      fenceChar = open.char
      fenceLen = open.len
      buf = []
    }
  }
  if (fenced) blocks.push(buf.join('\n'))
  return blocks
}

export function extractEventCodeBlocks(event) {
  if (event?.type === 'assistant/message' && Array.isArray(event?.data?.message?.content)) {
    const blocks = []
    for (const block of event.data.message.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        blocks.push(...extractCodeBlocks(block.text))
      }
    }
    return blocks
  }
  return extractCodeBlocks(eventText(event))
}

export function extractStreamingCodeBlocks(state) {
  const blocks = []
  for (const entry of state?.streaming?.values?.() ?? []) {
    if (!entry || entry.done || typeof entry.text !== 'string' || !entry.text) continue
    blocks.push(...extractCodeBlocks(entry.text))
  }
  return blocks
}

const streamingTextOf = state => {
  const parts = []
  for (const [, entry] of state?.streaming ?? []) {
    if (entry?.done || !entry?.text) continue
    const clean = stripTerminalControls(entry.text, { tier: 'archive' })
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
  'search:next': '下一处搜索命中',
  'search:prev': '上一处搜索命中',
  'scroll:up': '向上滚动',
  'scroll:down': '向下滚动',
  'scroll:top': '滚到顶部',
  'scroll:bottom': '滚到底部',
}

const shortCopyId = (state, sessionId) => {
  const raw = cleanInline(String(state?.header?.id ?? sessionId ?? '')).replace(/^session-/, '')
  return raw ? raw.slice(0, 8) : '<id>'
}

const runCopyAndNotify = (ctx, value, { isCode, state, sessionId }) => {
  const copyFn = typeof ctx.copy === 'function' ? ctx.copy : copyWithFallback
  const result = copyFn(value, {
    osc52Available: ctx.osc52Available,
    write: ctx.clipboardWrite,
    exec: ctx.clipboardExec,
    stream: ctx.stream,
  })
  const channelLabel = result.channel === 'system' ? LABELS.sysClipboard : 'OSC52'
  let message
  if (result.ok) {
    message = (isCode ? LABELS.copiedBlockPrefix : LABELS.copiedPrefix) + result.bytes + 'B (' + channelLabel + ')'
  } else if (result.reason === 'too-long') {
    message = (isCode ? LABELS.blockTooLongPrefix : LABELS.textTooLongPrefix) + result.bytes + 'B），超出剪贴板上限'
  } else if (result.reason === 'unavailable' || result.reason === 'write-failed') {
    message = LABELS.copyUnavailable + shortCopyId(state, sessionId)
  } else {
    message = isCode ? LABELS.noCodeBlocks : LABELS.noCopyableText
  }
  const level = result.ok
    ? 'success'
    : (result.reason === 'unavailable' || result.reason === 'write-failed') ? 'error' : 'warn'
  ctx.notifyNote(ctx, message, { level })
}

export async function runViewCommand(text, ctx) {
  const { state, details, rpc, ui, noteTimer, redraw, sessionId, keymap, formatNoteError, notifyNote } = ctx

  if (text === '/help') {
    const keys = Object.entries(DEFAULT_BINDINGS).map(([action, binding]) => ({
      label: padTo(cleanInline(keymap?.label(action) || binding.keys[0]), 16) + (ACTION_LABELS[action] ?? action),
    }))
    const commands = COMMANDS.map(command => ({ label: padTo(command.name, 16) + command.description }))
    const extraHints = [
      { label: padTo('Tab / Shift+Tab', 16) + LABELS.helpComplete },
      { label: padTo('Alt+P / Alt+N', 16) + LABELS.helpHistory },
      { label: padTo('Ctrl+B 子键', 16) + LABELS.helpPrefix },
      { label: padTo('F3 / Shift+F3', 16) + LABELS.helpSearch },
      { label: padTo('Alt+C', 16) + LABELS.helpBlock },
      { label: padTo('@路径', 16) + LABELS.helpAt },
    ]
    openList(ui, {
      title: LABELS.helpTitle,
      hint: LABELS.helpHint,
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
          LABELS.modelPrefix + cleanInline(selected.provider ?? provider) + '/' + cleanInline(selected.model ?? model),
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
        notifyNote(ctx, LABELS.globalDefaultPrefix + cleanInline(provider) + '/' + cleanInline(model), { level: 'success' })
        redraw()
      }
      if (!args) {
        if (flat.length === 0) {
          ui.popupOverride = [LABELS.modelPopupTitle, LABELS.noModels]
          notifyNote(ctx, LABELS.escClose, { level: 'info' })
          redraw(); return true
        }
        openList(ui, {
          title: LABELS.modelCountPrefix + flat.length + LABELS.modelCountSuffix,
          hint: LABELS.modelHint,
          rows: flat.map(entry => ({
            label: (entry.model === current?.model ? '● ' : '○ ') + entry.provider + '/' + entry.model + '  ' + entry.name,
            onEnter: async () => {
              try {
                await selectForSession(entry.provider, entry.model)
              } catch (error) {
                notifyNote(ctx, formatNoteError(LABELS.modelOpFailed, error, 60), { level: 'error' })
                redraw()
              }
            },
            keystrokes: {
              g: async () => {
                try {
                  await setGlobal(entry.provider, entry.model)
                } catch (error) {
                  notifyNote(ctx, formatNoteError(LABELS.modelOpFailed, error, 60), { level: 'error' })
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
        if (!choice) throw new Error(LABELS.usageModelGlobal)
        await setGlobal(choice.provider, choice.model)
        return true
      }
      let pick = null
      if (/^\d+$/u.test(args)) {
        pick = flat[Number(args) - 1]
        if (!pick) throw new Error(LABELS.noSuchModelPrefix + args + LABELS.noSuchModelSuffix)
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
      notifyNote(ctx, formatNoteError(LABELS.modelOpFailed, error, 60), { level: 'error' })
    }
    redraw(); return true
  }

  if (text === '/fold' || text === '/unfold') {
    if (!ui.folded) ui.folded = new Set()
    if (text === '/unfold') {
      ui.folded.clear()
      notifyNote(ctx, LABELS.expandedAll, { level: 'info' })
      redraw(); return true
    }
    const processStyle = typeof ctx.getProcessStyle === 'function' ? ctx.getProcessStyle() : undefined
    const targetId = ui.anchor ?? lastVisibleUnitId(state, { details: details.values, processStyle, folded: ui.folded })
    if (!targetId) {
      notifyNote(ctx, LABELS.nothingToFold, { level: 'info' })
    } else {
      const res = toggleUnitFold(ui.folded, state, targetId, { details: details.values, processStyle })
      const postUnits = buildUnits(state, {
        width: 120,
        details: details.values,
        theme: null,
        processStyle,
        folded: ui.folded,
      })
      const postUnit = postUnits.find(u => u.id === res.id)
      const visuallyFolded = postUnit
        ? (postUnit.kind === 'process' ? Boolean(postUnit.collapsed) : Boolean(postUnit.folded))
        : Boolean(res.folded)
      notifyNote(
        ctx,
        (visuallyFolded ? LABELS.folded : LABELS.expandedState) + (ui.anchor ? LABELS.selectedOne : LABELS.lastOne) + LABELS.wrapOpen + cleanInline(res.id) + LABELS.wrapClose,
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
        notifyNote(ctx, LABELS.usageCopyCode, { level: 'warn' })
        redraw(); return true
      }
      const wantedIdx = isCodeCmd
        ? (arg ? Number(arg) : 1)
        : (ui.selectedCodeBlock?.blockIndex ?? ui.selectedCodeBlock?.index ?? 1)
      let blocks = []
      if (id === 'stream') {
        blocks = extractStreamingCodeBlocks(state)
      } else if (id && id.startsWith('e')) {
        const anchored = events.find((event, index) => 'e' + (event?.seq ?? index) === id)
        blocks = extractEventCodeBlocks(anchored)
      } else {
        const streamBlocks = extractStreamingCodeBlocks(state)
        if (streamBlocks.length > 0) {
          blocks = streamBlocks
        } else {
          for (let i = events.length - 1; i >= 0; i -= 1) {
            const found = extractEventCodeBlocks(events[i])
            if (found.length > 0) { blocks = found; break }
          }
        }
      }
      if (blocks.length === 0) {
        notifyNote(ctx, LABELS.noCodeBlocks, { level: 'warn' })
        redraw(); return true
      }
      if (wantedIdx < 1 || wantedIdx > blocks.length) {
        notifyNote(ctx, LABELS.noSuchBlockPrefix + wantedIdx + LABELS.noSuchBlockMid + blocks.length + LABELS.noSuchBlockSuffix, { level: 'warn' })
        redraw(); return true
      }
      runCopyAndNotify(ctx, blocks[wantedIdx - 1], { isCode: true, state, sessionId })
      redraw(); return true
    }

    let value = ''
    if (id === 'stream') {
      value = streamingTextOf(state)
    } else {
      const anchored = id && id.startsWith('e')
        ? events.find((event, index) => 'e' + (event?.seq ?? index) === id)
        : null
      const event = anchored ?? [...events].reverse().find(entry => eventText(entry).trim() !== '')
      // What `/copy` puts on the clipboard is `archive`: it is about to leave the
      // terminal, so it keeps the tabs the transcript had.
      value = eventText(event, { tier: 'archive' })
    }
    if (!value.trim()) {
      notifyNote(ctx, LABELS.noCopyableText + (id ? LABELS.selectedEmpty : ''), { level: 'warn' })
    } else {
      runCopyAndNotify(ctx, value, { isCode: false, state, sessionId })
    }
    redraw(); return true
  }

  if (text === '/details' || text.startsWith('/details ')) {
    const parts = text.trim().split(/\s+/u).slice(1).filter(Boolean)
    const showDetails = (index = 0) => {
      const prevOffset = ui.list?.scrollOffset ?? 0
      ui.popupOverride = null
      const list = openList(ui, {
        title: LABELS.detailsTitle,
        hint: LABELS.detailsHint,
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
        ? [category, LABELS.currentPrefix + details.get(category), LABELS.optionsPrefix + LEVELS[category].join(' / ')]
        : [LABELS.unknownCategoryPrefix + clipFlat(category, 32), LABELS.optionsPrefix + CATEGORIES.join(' ')]
      notifyNote(ctx, LABELS.escClose, { level: 'info' })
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
        title: LABELS.themeTitlePrefix + presetNames.length + LABELS.countSuffix,
        hint: LABELS.pickHint,
        rows: presetNames.map(name => ({
          label: (name === currentName ? '● ' : '○ ') + name,
          onEnter: () => {
            closeList(ui)
            if (typeof ctx.setTheme === 'function') {
              ctx.setTheme(name)
              notifyNote(ctx, LABELS.themeSwitchedPrefix + name, { level: 'success' })
            } else {
              notifyNote(ctx, LABELS.themeUnsupported, { level: 'warn' })
            }
            redraw()
          },
        })),
      })
      redraw(); return true
    }
    if (!Object.hasOwn(PRESETS, arg)) {
      notifyNote(ctx, LABELS.unknownThemePrefix + clipFlat(arg, 24) + LABELS.optionalOpen + presetNames.join('/') + LABELS.optionalClose, { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.setTheme === 'function') {
      ctx.setTheme(arg)
      notifyNote(ctx, LABELS.themeSwitchedPrefix + arg, { level: 'success' })
    } else {
      notifyNote(ctx, LABELS.themeUnsupported, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/artpack' || text.startsWith('/artpack ')) {
    const arg = cleanInline(text.slice(8)).toLowerCase()
    if (!arg) {
      const curPack = typeof ctx.getArtPack === 'function' ? ctx.getArtPack() : 'default'
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.artTitlePrefix + ART_PACK_OPTIONS.length + LABELS.countSuffix,
        hint: LABELS.pickHint,
        rows: ART_PACK_OPTIONS.map(opt => ({
          label: (opt.id === curPack ? '● ' : '○ ') + padTo(opt.label, 14) + opt.desc,
          onEnter: () => {
            closeList(ui)
            if (typeof ctx.setArtPack === 'function') {
              ctx.setArtPack(opt.id)
              notifyNote(ctx, LABELS.artSwitchedPrefix + opt.id, { level: 'success' })
            } else {
              notifyNote(ctx, LABELS.artUnsupported, { level: 'warn' })
            }
            redraw()
          },
        })),
      })
      redraw(); return true
    }
    const normalized = isValidArtPack(arg)
      ? arg
      : (arg === '1' || arg === '2' || arg === 'engineering-order' || arg === 'whale-cat-atelier' ? normalizeArtPack(arg) : null)
    if (!normalized || !ART_PACKS.includes(normalized)) {
      notifyNote(ctx, LABELS.unknownArtPrefix + clipFlat(arg, 24) + LABELS.optionalOpen + ART_PACKS.join('/') + LABELS.optionalClose, { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.setArtPack === 'function') {
      ctx.setArtPack(normalized)
      notifyNote(ctx, LABELS.artSwitchedPrefix + normalized, { level: 'success' })
    } else {
      notifyNote(ctx, LABELS.artUnsupported, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/contrast' || text.startsWith('/contrast ')) {
    const arg = cleanInline(text.slice(9)).trim()
    const contrastOptions = [
      { value: 0.9, label: '0.9', desc: '柔和 · 降低前景色差' },
      { value: 1.0, label: '1.0', desc: '标准（默认）· 原始主题配色' },
      { value: 1.15, label: '1.15', desc: '高对比 · 增强前景色差' },
    ]
    if (!arg) {
      const curContrast = typeof ctx.getContrast === 'function' ? normalizeContrast(ctx.getContrast()) : 1.0
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.contrastTitlePrefix + contrastOptions.length + LABELS.countSuffix,
        hint: '↑↓ 选 · Enter 切换 · Esc 关闭',
        rows: contrastOptions.map(opt => ({
          label: (opt.value === curContrast ? '● ' : '○ ') + padTo(opt.label, 8) + opt.desc,
          onEnter: () => {
            closeList(ui)
            if (typeof ctx.setContrast === 'function') {
              const applied = ctx.setContrast(opt.value)
              const displayVal = applied === 1 ? '1.0' : String(applied)
              notifyNote(ctx, LABELS.contrastSwitched + displayVal, { level: 'success' })
            } else {
              notifyNote(ctx, LABELS.contrastUnsupported, { level: 'warn' })
            }
            redraw()
          },
        })),
      })
      redraw(); return true
    }
    const validArg = arg === '0.9' || arg === '1' || arg === '1.0' || arg === '1.15'
    if (!validArg) {
      notifyNote(ctx, LABELS.contrastInvalid + clipFlat(arg, 24) + LABELS.contrastOptions, { level: 'warn' })
      redraw(); return true
    }
    const parsed = normalizeContrast(arg)
    if (typeof ctx.setContrast === 'function') {
      const applied = ctx.setContrast(parsed)
      const displayVal = applied === 1 ? '1.0' : String(applied)
      notifyNote(ctx, LABELS.contrastSwitched + displayVal, { level: 'success' })
    } else {
      notifyNote(ctx, LABELS.contrastUnsupported, { level: 'warn' })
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
      notifyNote(ctx, LABELS.usageBorder, { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.setOuterBorder === 'function') {
      const applied = ctx.setOuterBorder(nextVal)
      notifyNote(ctx, LABELS.borderPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
    } else {
      notifyNote(ctx, LABELS.borderUnsupported, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/layout' || text.startsWith('/layout ')) {
    const args = cleanInline(text.slice(7)).toLowerCase()
    if (!args) {
      const curLayout = typeof ctx.getStatusBarLayout === 'function' ? ctx.getStatusBarLayout() : 'C'
      const curId = typeof ctx.getShowSessionId === 'function' ? ctx.getShowSessionId() !== false : true
      const curBranch = typeof ctx.getShowBranch === 'function' ? ctx.getShowBranch() !== false : true
      const curSpark = typeof ctx.getShowSparkline === 'function' ? ctx.getShowSparkline() !== false : true
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.layoutTitle,
        hint: LABELS.pickHint,
        rows: [
          {
            label: (curLayout === 'C' ? '● ' : '○ ') + padTo(LABELS.optLayoutC, 20) + LABELS.layoutCHint,
            onEnter: () => {
              closeList(ui)
              if (typeof ctx.setStatusBarLayout === 'function') {
                const applied = ctx.setStatusBarLayout('C')
                notifyNote(ctx, LABELS.layoutSwitchedPrefix + applied, { level: 'success' })
              } else {
                notifyNote(ctx, LABELS.layoutUnsupported, { level: 'warn' })
              }
              redraw()
            },
          },
          {
            label: (curLayout === 'B' ? '● ' : '○ ') + padTo(LABELS.optLayoutB, 20) + LABELS.layoutBHint,
            onEnter: () => {
              closeList(ui)
              if (typeof ctx.setStatusBarLayout === 'function') {
                const applied = ctx.setStatusBarLayout('B')
                notifyNote(ctx, LABELS.layoutSwitchedPrefix + applied, { level: 'success' })
              } else {
                notifyNote(ctx, LABELS.layoutUnsupported, { level: 'warn' })
              }
              redraw()
            },
          },
          {
            label: (curId ? '\u2611\uFE0E ' : '☐ ') + padTo(LABELS.optTopId, 20) + (curId ? LABELS.currentOn : LABELS.currentOff),
            onEnter: () => {
              closeList(ui)
              if (typeof ctx.setShowSessionId === 'function') {
                const applied = ctx.setShowSessionId()
                notifyNote(ctx, LABELS.topIdPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
              } else {
                notifyNote(ctx, LABELS.topOptionUnsupported, { level: 'warn' })
              }
              redraw()
            },
          },
          {
            label: (curBranch ? '\u2611\uFE0E ' : '☐ ') + padTo(LABELS.optTopBranch, 20) + (curBranch ? LABELS.currentOn : LABELS.currentOff),
            onEnter: () => {
              closeList(ui)
              if (typeof ctx.setShowBranch === 'function') {
                const applied = ctx.setShowBranch()
                notifyNote(ctx, LABELS.topBranchPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
              } else {
                notifyNote(ctx, LABELS.topOptionUnsupported, { level: 'warn' })
              }
              redraw()
            },
          },
          {
            label: (curSpark ? '\u2611\uFE0E ' : '☐ ') + padTo(LABELS.optTopSpark, 20) + (curSpark ? LABELS.currentOn : LABELS.currentOff),
            onEnter: () => {
              closeList(ui)
              if (typeof ctx.setShowSparkline === 'function') {
                const applied = ctx.setShowSparkline()
                notifyNote(ctx, LABELS.sparkPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
              } else {
                notifyNote(ctx, LABELS.topOptionUnsupported, { level: 'warn' })
              }
              redraw()
            },
          },
        ],
      })
      redraw(); return true
    }

    const toks = args.split(/\s+/u)
    const sub = toks[0]
    if (toks.length === 1 && (sub === 'b' || sub === 'top-double' || sub === 'double')) {
      if (typeof ctx.setStatusBarLayout === 'function') {
        const applied = ctx.setStatusBarLayout('B')
        notifyNote(ctx, LABELS.layoutSwitchedPrefix + applied, { level: 'success' })
      } else {
        notifyNote(ctx, LABELS.layoutUnsupported, { level: 'warn' })
      }
      redraw(); return true
    }
    if (toks.length === 1 && (sub === 'c' || sub === 'split-anchor' || sub === 'split')) {
      if (typeof ctx.setStatusBarLayout === 'function') {
        const applied = ctx.setStatusBarLayout('C')
        notifyNote(ctx, LABELS.layoutSwitchedPrefix + applied, { level: 'success' })
      } else {
        notifyNote(ctx, LABELS.layoutUnsupported, { level: 'warn' })
      }
      redraw(); return true
    }

    const parseToggle = rawFlag => {
      if (rawFlag === undefined || rawFlag === 'toggle') return null
      if (rawFlag === 'on' || rawFlag === 'true' || rawFlag === '1') return true
      if (rawFlag === 'off' || rawFlag === 'false' || rawFlag === '0') return false
      return undefined
    }

    if (toks.length <= 2 && (sub === 'id' || sub === 'sessionid')) {
      const nextVal = parseToggle(toks[1])
      if (nextVal === undefined) {
        notifyNote(ctx, LABELS.usageLayoutId, { level: 'warn' })
        redraw(); return true
      }
      if (typeof ctx.setShowSessionId === 'function') {
        const applied = ctx.setShowSessionId(nextVal)
        notifyNote(ctx, LABELS.topIdPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
      } else {
        notifyNote(ctx, LABELS.topOptionUnsupported, { level: 'warn' })
      }
      redraw(); return true
    }
    if (toks.length <= 2 && sub === 'branch') {
      const nextVal = parseToggle(toks[1])
      if (nextVal === undefined) {
        notifyNote(ctx, LABELS.usageLayoutBranch, { level: 'warn' })
        redraw(); return true
      }
      if (typeof ctx.setShowBranch === 'function') {
        const applied = ctx.setShowBranch(nextVal)
        notifyNote(ctx, LABELS.topBranchPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
      } else {
        notifyNote(ctx, LABELS.topOptionUnsupported, { level: 'warn' })
      }
      redraw(); return true
    }
    if (toks.length <= 2 && (sub === 'spark' || sub === 'sparkline')) {
      const nextVal = parseToggle(toks[1])
      if (nextVal === undefined) {
        notifyNote(ctx, LABELS.usageLayoutSpark, { level: 'warn' })
        redraw(); return true
      }
      if (typeof ctx.setShowSparkline === 'function') {
        const applied = ctx.setShowSparkline(nextVal)
        notifyNote(ctx, LABELS.sparkPrefix + (applied ? LABELS.onWord : LABELS.offWord), { level: 'info' })
      } else {
        notifyNote(ctx, LABELS.topOptionUnsupported, { level: 'warn' })
      }
      redraw(); return true
    }

    notifyNote(ctx, LABELS.usageLayout, { level: 'warn' })
    redraw(); return true
  }

  if (text === '/style' || text.startsWith('/style ') || text === '/events' || text.startsWith('/events ')) {
    const rawArg = text.startsWith('/events')
      ? cleanInline(text.slice(7)).toLowerCase()
      : cleanInline(text.slice(6)).toLowerCase()
    const styleOptions = [
      { id: 1, label: '1 · 统一左轨状态槽', desc: '2 列状态槽 + 连续左轨' },
      { id: 2, label: '2 · 聚合步骤树（默认）', desc: '可折叠分组 + 树形分支 + 内联 Diff' },
      { id: 3, label: '3 · 语义微胶囊列', desc: '着色锚点（THINK/READ/EDIT/JOB/AGENT）' },
    ]
    if (!rawArg) {
      const curStyle = typeof ctx.getProcessStyle === 'function' ? ctx.getProcessStyle() : 2
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.styleTitlePrefix + styleOptions.length + LABELS.countSuffix,
        hint: LABELS.pickHint,
        rows: styleOptions.map(opt => ({
          label: (opt.id === curStyle ? '● ' : '○ ') + padTo(opt.label, 22) + opt.desc,
          onEnter: () => {
            closeList(ui)
            if (typeof ctx.setProcessStyle === 'function') {
              const applied = ctx.setProcessStyle(opt.id)
              notifyNote(ctx, LABELS.styleSwitchedPrefix + applied, { level: 'success' })
            } else {
              notifyNote(ctx, LABELS.styleUnsupported, { level: 'warn' })
            }
            redraw()
          },
        })),
      })
      redraw(); return true
    }

    let styleNum = null
    if (rawArg === '1' || rawArg === 'rail') styleNum = 1
    else if (rawArg === '2' || rawArg === 'tree') styleNum = 2
    else if (rawArg === '3' || rawArg === 'pill') styleNum = 3
    if (styleNum === null) {
      notifyNote(ctx, LABELS.usageStyle, { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.setProcessStyle === 'function') {
      const applied = ctx.setProcessStyle(styleNum)
      notifyNote(ctx, LABELS.styleSwitchedPrefix + applied, { level: 'success' })
    } else {
      notifyNote(ctx, LABELS.styleUnsupported, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/mascot' || text.startsWith('/mascot ')) {
    const raw = cleanInline(text.slice(7)).toLowerCase()
    const currentMode = typeof ctx.getMascotMode === 'function' ? ctx.getMascotMode() : 'idle'
    const running = Boolean(ctx.extra?.running)
    const previewPose = target => {
      const resolved = resolveMascotPose({ mode: target || currentMode, running })
      const previewWidth = typeof ctx.getWidth === 'function' ? ctx.getWidth() : (ctx.width ?? 60)
      const previewPalette = typeof ctx.getPalette === 'function' ? ctx.getPalette() : (ctx.palette ?? null)
      const previewCapability = typeof ctx.getCapability === 'function' ? ctx.getCapability() : (ctx.capability ?? null)
      ui.completions = []
      closeList(ui)
      ui.popupOverride = renderMascotPreview(resolved, previewWidth, previewPalette, { capability: previewCapability })
      notifyNote(ctx, LABELS.escClose, { level: 'info' })
    }

    if (!raw || raw === 'list') {
      const items = [
        { id: 'auto', label: LABELS.autoLabel, description: '运行时认真干活，深夜/午休摸鱼，傍晚双人贴贴' },
        ...Object.values(MASCOT_POSES).map(p => ({ id: p.id, label: p.id + ' · ' + p.label, description: p.description })),
      ]
      ui.completions = []
      ui.popupOverride = null
      openList(ui, {
        title: LABELS.mascotTitlePrefix + currentMode + LABELS.countSuffix,
        hint: LABELS.mascotHint,
        rows: items.map(item => ({
          label: (item.id === currentMode ? '● ' : '○ ') + padTo(item.label, 22) + ' ' + item.description,
          onEnter: () => {
            closeList(ui)
            if (typeof ctx.setMascotMode === 'function') {
              ctx.setMascotMode(item.id)
              notifyNote(ctx, LABELS.mascotPrefix + item.label, { level: 'success' })
            } else {
              notifyNote(ctx, LABELS.mascotUnsupported, { level: 'warn' })
            }
            redraw()
          },
          keystrokes: {
            p: () => {
              previewPose(item.id)
              redraw()
            },
          },
        })),
      })
      redraw(); return true
    }

    if (raw === 'preview' || raw.startsWith('preview ')) {
      const arg = raw.slice(7).trim()
      if (arg && !MASCOT_MODES.includes(arg)) {
        notifyNote(ctx, LABELS.unknownMascotPrefix + clipFlat(arg, 20) + LABELS.optionalOpen + MASCOT_MODES.join('/') + LABELS.optionalClose, { level: 'warn' })
        redraw(); return true
      }
      previewPose(arg || currentMode)
      redraw(); return true
    }

    if (!MASCOT_MODES.includes(raw)) {
      notifyNote(ctx, LABELS.usageMascot, { level: 'warn' })
      redraw(); return true
    }

    if (typeof ctx.setMascotMode === 'function') {
      ctx.setMascotMode(raw)
      const label = raw === 'auto' ? LABELS.autoLabel : MASCOT_POSES[raw].label
      notifyNote(ctx, LABELS.mascotPrefix + label, { level: 'success' })
    } else {
      notifyNote(ctx, LABELS.mascotUnsupported, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/files' || text.startsWith('/files ')) {
    const subpath = text.slice(6).trim()
    if (typeof ctx.openFilesView === 'function') {
      ctx.openFilesView(subpath)
    } else {
      notifyNote(ctx, LABELS.noFileBrowser, { level: 'warn' })
    }
    redraw(); return true
  }

  if (text === '/git' || text.startsWith('/git ')) {
    const arg = text.slice(4).trim()
    if (arg) {
      notifyNote(ctx, LABELS.usageGit, { level: 'warn' })
      redraw(); return true
    }
    if (typeof ctx.openGitView === 'function') {
      ctx.openGitView()
    } else {
      notifyNote(ctx, LABELS.noGitPanel, { level: 'warn' })
    }
    redraw(); return true
  }

  return false
}

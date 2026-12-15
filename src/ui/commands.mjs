// Slash commands and their argument completion. Pure functions so the input
// line only has to ask "what should I show above me now".
import { CATEGORIES, LEVELS } from './detail.mjs'
import { ART_PACK_OPTIONS } from './art-pack.mjs'
import { THEME_OPTIONS, CONTRAST_OPTIONS, LOCALE_OPTIONS } from '../config.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('commands', {
  cmdDetails: '九类消息详细度 [类别] [档位]',
  cmdSteer: '插话 [消息]',
  cmdSessions: '切换会话 [关键词]',
  cmdSplit: '分屏 [monitor|files|git|new|vertical|horizontal|recent|关键词]',
  cmdRecent: '最近会话快捷切换',
  cmdInbox: '跨会话待答收件箱',
  cmdMonitor: '只读并行监控雷达',
  cmdTasks: '并行任务中心，优先查看待答和报错',
  cmdUsage: '查看会话 Token 用量、上下文和最近使用的模型',
  cmdFiles: '只读文件浏览 [子路径]',
  cmdGit: '只读 Git 状态与提交面板',
  cmdCode: '本会话代码块索引 [关键词]',
  cmdChanges: '本会话文件改动索引 [关键词]',
  cmdPin: '置顶/轮切核心会话 [list|next|prev|clear]',
  cmdPins: '查看已置顶会话列表',
  cmdSidebar: '侧边栏抽屉 [status|monitor|files|git|next|focus|close]（/drawer）',
  cmdFind: '搜索消息 <关键词>（无参清除高亮）',
  cmdTheme: '切换主题 [名称]',
  cmdArtpack: '视觉风格 [default|engineering|atelier]',
  cmdContrast: '对比度 [0.9|1.0|1.15]',
  cmdBorder: '外边框 [on|off]',
  cmdLayout: '顶栏布局 [B|C|id|branch|spark]',
  cmdStyle: '过程事件风格 [1|2|3]（/events）',
  cmdLang: '界面语言 [zh-CN|en]（/locale）',
  cmdModel: '切换模型 [序号 | global <序号>]',
  cmdRename: '重命名 <标题>',
  cmdNew: '新建会话 [工作区序号|目录]',
  cmdArchive: '归档会话（/unarchive 恢复）',
  cmdWorkspace: '工作区 [<序号>|new|rename|delete|up|down]',
  cmdQueue: '排队管理 [rm|steer|edit <序号>]',
  cmdFork: '分叉会话 [atSeq]',
  cmdFold: '折叠消息（/unfold 展开）',
  cmdCopy: '复制消息或代码块 [code [序号]]（无 OSC52 可改用 dsh-trail copy）',
  cmdExport: '导出会话 [文件] [--format md|html|json] [--tools]',
  cmdTrajectory: '本轮轨迹',
  cmdMascot: '看板娘姿态 [auto|idle|slacking|working|duo|preview]',
  cmdHelp: '快捷键与命令',
  cmdHome: '返回主菜单',
  cmdQuit: '退出',
  wsNew: '注册工作区 <目录>',
  wsRename: '重命名 <序号> <新名>',
  wsDelete: '取消分组（保留会话）<序号> yes',
  wsUp: '上移 <序号>',
  wsDown: '下移 <序号>',
  qRm: '删除 <序号>',
  qSteer: '转插话 <序号>',
  qEdit: '编辑 <序号> <新内容>',
  splitMonitor: '分屏打开只读并行监控面板',
  splitFiles: '分屏打开只读文件浏览 [子路径]',
  splitGit: '分屏打开只读 Git 面板',
  splitNew: '新建会话并分屏',
  splitVertical: '左右分屏',
  splitHorizontal: '上下分屏',
  sbStatus: '切到进展/看板娘页',
  sbMonitor: '切到并行监控页并聚焦',
  sbFiles: '切到只读文件浏览页并聚焦',
  sbGit: '切到只读 Git 面板页并聚焦',
  sbNext: '切换到下一页并聚焦',
  sbFocus: '聚焦侧边栏抽屉',
  sbClose: '关闭抽屉回到默认侧栏',
  pinList: '打开已置顶会话列表',
  pinNext: '切到下一个置顶会话',
  pinPrev: '切到上一个置顶会话',
  pinClear: '清空全部置顶会话',
  catReasoning: '推理 · hidden / summary / full',
  catToolCall: '工具调用 · hidden / line / full',
  catToolResult: '工具结果 · collapsed / summary / full',
  catError: '错误 · line / full',
  catAttachment: '附件 · line / full',
  catSubagent: '子代理 · collapsed / inline',
  catSystem: '后台消息 · hidden / collapsed / full',
  catJob: '后台任务 · hidden / line / full',
  catApproval: '审批 · hidden / line / full',
  detailsSetTo: (category, level) => category + ' 设为 ' + level,
  borderOn: '开启外边框',
  borderOff: '关闭外边框',
  layoutC: '上身份 + 下瞬态分流（默认）',
  layoutB: '双层工作台顶栏',
  layoutId: '显示会话短 #ID [on|off]',
  layoutBranch: '显示目录与 Git 分支 [on|off]',
  layoutSpark: '显示盲文速率微图 [on|off]',
  optOn: '开启',
  optOff: '关闭',
  style2: '聚合步骤树（默认 · 折叠分组 + 内联 Diff）',
  style1: '统一左轨状态槽（2 列图标 + 连续左轨）',
  style3: '语义微胶囊列（THINK/READ/EDIT/JOB/AGENT）',
  copyCode: '复制代码块 [序号]',
  modelGlobal: '设全局默认 <序号>',
  fmtMd: 'Markdown 文档（默认）',
  fmtHtml: '独立 HTML 单文件',
  fmtJson: '结构化 JSON 数据',
  exportMd: '导出 Markdown 到当前目录',
  exportHtml: '导出 HTML 到当前目录',
  exportJson: '导出 JSON 到当前目录',
  exportFormatFlag: '指定导出格式 (md|html|json)',
  exportToolsFlag: '包含工具调用',
  mascotAuto: '按运行状态与时段自动联动',
  mascotIdle: '日常待机（默认）',
  mascotSlacking: '摸鱼打盹 · Zzz',
  mascotWorking: '认真干活 · 星星能量',
  mascotDuo: '鲸鱼娘 \u2665\uFE0E 哈基米贴贴互动',
  mascotList: '打开姿态选择列表',
  mascotPreview: '弹窗预览当前/指定姿态',
  findNext: '跳到下一处搜索命中',
  findPrev: '跳到上一处搜索命中',
})

export const COMMANDS = [
  { name: '/details', get description() { return LABELS.cmdDetails } },
  { name: '/steer', get description() { return LABELS.cmdSteer } },
  { name: '/sessions', get description() { return LABELS.cmdSessions } },
  { name: '/split', get description() { return LABELS.cmdSplit } },
  { name: '/recent', get description() { return LABELS.cmdRecent } },
  { name: '/inbox', get description() { return LABELS.cmdInbox } },
  { name: '/monitor', get description() { return LABELS.cmdMonitor } },
  { name: '/tasks', get description() { return LABELS.cmdTasks } },
  { name: '/usage', get description() { return LABELS.cmdUsage } },
  { name: '/files', get description() { return LABELS.cmdFiles } },
  { name: '/git', get description() { return LABELS.cmdGit } },
  { name: '/code', get description() { return LABELS.cmdCode } },
  { name: '/changes', get description() { return LABELS.cmdChanges } },
  { name: '/pin', get description() { return LABELS.cmdPin } },
  { name: '/pins', get description() { return LABELS.cmdPins } },
  { name: '/sidebar', get description() { return LABELS.cmdSidebar } },
  { name: '/find', get description() { return LABELS.cmdFind } },
  { name: '/theme', get description() { return LABELS.cmdTheme } },
  { name: '/artpack', get description() { return LABELS.cmdArtpack } },
  { name: '/contrast', get description() { return LABELS.cmdContrast } },
  { name: '/border', get description() { return LABELS.cmdBorder } },
  { name: '/layout', get description() { return LABELS.cmdLayout } },
  { name: '/style', get description() { return LABELS.cmdStyle } },
  { name: '/lang', get description() { return LABELS.cmdLang } },
  { name: '/model', get description() { return LABELS.cmdModel } },
  { name: '/rename', get description() { return LABELS.cmdRename } },
  { name: '/new', get description() { return LABELS.cmdNew } },
  { name: '/archive', get description() { return LABELS.cmdArchive } },
  { name: '/workspace', get description() { return LABELS.cmdWorkspace } },
  { name: '/queue', get description() { return LABELS.cmdQueue } },
  { name: '/fork', get description() { return LABELS.cmdFork } },
  { name: '/fold', get description() { return LABELS.cmdFold } },
  { name: '/copy', get description() { return LABELS.cmdCopy } },
  { name: '/export', get description() { return LABELS.cmdExport } },
  { name: '/trajectory', get description() { return LABELS.cmdTrajectory } },
  { name: '/mascot', get description() { return LABELS.cmdMascot } },
  { name: '/help', get description() { return LABELS.cmdHelp } },
  { name: '/home', get description() { return LABELS.cmdHome } },
  { name: '/quit', get description() { return LABELS.cmdQuit } },
]

export const NO_ARG_COMMANDS = new Set([
  '/home',
  '/quit',
  '/help',
  '/fold',
  '/unfold',
  '/archive',
  '/unarchive',
  '/trajectory',
  '/recent',
  '/inbox',
  '/monitor',
  '/tasks',
  '/usage',
  '/pins',
  '/git',
])

const WORKSPACE_SUBS = [
  ['new', 'wsNew'],
  ['rename', 'wsRename'],
  ['delete', 'wsDelete'],
  ['up', 'wsUp'],
  ['down', 'wsDown'],
]

const QUEUE_SUBS = [
  ['rm', 'qRm'],
  ['steer', 'qSteer'],
  ['edit', 'qEdit'],
]

const SPLIT_SUBS = [
  ['monitor', 'splitMonitor'],
  ['files', 'splitFiles'],
  ['git', 'splitGit'],
  ['new', 'splitNew'],
  ['vertical', 'splitVertical'],
  ['horizontal', 'splitHorizontal'],
]

const SIDEBAR_SUBS = [
  ['status', 'sbStatus'],
  ['monitor', 'sbMonitor'],
  ['files', 'sbFiles'],
  ['git', 'sbGit'],
  ['next', 'sbNext'],
  ['focus', 'sbFocus'],
  ['close', 'sbClose'],
]

const PIN_SUBS = [
  ['list', 'pinList'],
  ['next', 'pinNext'],
  ['prev', 'pinPrev'],
  ['clear', 'pinClear'],
]

const CATEGORY_HINTS = {
  reasoning: 'catReasoning',
  toolCall: 'catToolCall',
  toolResult: 'catToolResult',
  error: 'catError',
  attachment: 'catAttachment',
  subagent: 'catSubagent',
  system: 'catSystem',
  job: 'catJob',
  approval: 'catApproval',
}

/** Longest common prefix across non-empty strings (case-sensitive). */
export function longestCommonPrefix(strings = []) {
  if (!Array.isArray(strings) || strings.length === 0) return ''
  let prefix = String(strings[0] ?? '')
  for (let i = 1; i < strings.length; i += 1) {
    const s = String(strings[i] ?? '')
    let k = 0
    const limit = Math.min(prefix.length, s.length)
    while (k < limit && prefix[k] === s[k]) k += 1
    prefix = prefix.slice(0, k)
    if (!prefix) break
  }
  return prefix
}

/** @returns {{text: string, description: string, replace: string}[]} */
export function completionFor(input, opts = {}) {
  if (typeof input !== 'string' || !input.startsWith('/')) return []
  const parts = input.split(/\s+/u)
  const head = parts[0]

  if (parts.length === 1) {
    return COMMANDS
      .filter(command => command.name.startsWith(head))
      .map(command => ({
        text: command.name,
        description: command.description,
        replace: NO_ARG_COMMANDS.has(command.name) ? command.name : command.name + ' ',
      }))
  }

  if (head === '/details') {
    if (parts.length === 2) {
      const prefix = parts[1]
      return CATEGORIES
        .filter(category => category.startsWith(prefix))
        .map(category => ({ text: category, description: LABELS[CATEGORY_HINTS[category]] ?? '', replace: '/details ' + category + ' ' }))
    }
    if (parts.length === 3) {
      const levels = Object.hasOwn(LEVELS, parts[1]) ? LEVELS[parts[1]] : []
      return levels
        .filter(level => level.startsWith(parts[2]))
        .map(level => ({ text: level, description: LABELS.detailsSetTo(parts[1], level), replace: '/details ' + parts[1] + ' ' + level }))
    }
    return []
  }

  if ((head === '/lang' || head === '/locale') && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return LOCALE_OPTIONS
      .filter(opt => opt.id.toLowerCase().startsWith(q) || opt.label.toLowerCase().startsWith(q))
      .map(opt => ({ text: opt.id, description: opt.desc, replace: head + ' ' + opt.id }))
  }

  if (head === '/theme' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return THEME_OPTIONS
      .filter(opt => opt.id.startsWith(q))
      .map(opt => ({ text: opt.id, description: opt.desc, replace: '/theme ' + opt.id }))
  }

  if (head === '/artpack' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return ART_PACK_OPTIONS
      .filter(opt => opt.id.startsWith(q))
      .map(opt => ({ text: opt.id, description: opt.desc, replace: '/artpack ' + opt.id }))
  }

  if (head === '/contrast' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return CONTRAST_OPTIONS
      .map(opt => ({ val: opt.id === 1 ? '1.0' : String(opt.id), desc: opt.desc }))
      .filter(opt => opt.val.startsWith(q))
      .map(opt => ({ text: opt.val, description: opt.desc, replace: '/contrast ' + opt.val }))
  }

  if (head === '/border' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return [
      ['on', LABELS.borderOn],
      ['off', LABELS.borderOff],
    ]
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({ text: name, description, replace: '/border ' + name }))
  }

  if (head === '/layout') {
    if (parts.length === 2) {
      const q = parts[1].toLowerCase()
      return [
        ['C', LABELS.layoutC, '/layout C'],
        ['B', LABELS.layoutB, '/layout B'],
        ['id', LABELS.layoutId, '/layout id '],
        ['branch', LABELS.layoutBranch, '/layout branch '],
        ['spark', LABELS.layoutSpark, '/layout spark '],
      ]
        .filter(([name]) => name.toLowerCase().startsWith(q))
        .map(([name, description, replace]) => ({ text: name, description, replace }))
    }
    if (parts.length === 3 && ['id', 'sessionid', 'branch', 'spark', 'sparkline'].includes(parts[1].toLowerCase())) {
      const sub = parts[1].toLowerCase()
      const q = parts[2].toLowerCase()
      return [
        ['on', LABELS.optOn],
        ['off', LABELS.optOff],
      ]
        .filter(([name]) => name.startsWith(q))
        .map(([name, description]) => ({ text: name, description, replace: '/layout ' + sub + ' ' + name }))
    }
    return []
  }

  if ((head === '/style' || head === '/events') && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return [
      ['2', LABELS.style2, 'tree'],
      ['1', LABELS.style1, 'rail'],
      ['3', LABELS.style3, 'pill'],
    ]
      .filter(([name, , alias]) => name.startsWith(q) || alias.startsWith(q))
      .map(([name, description]) => ({ text: name, description, replace: head + ' ' + name }))
  }

  if (head === '/split' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return SPLIT_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, key]) => ({
        text: name,
        description: LABELS[key],
        replace: name === 'files' ? '/split files ' : '/split ' + name,
      }))
  }

  if ((head === '/sidebar' || head === '/drawer') && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return SIDEBAR_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, key]) => ({
        text: name,
        description: LABELS[key],
        replace: head + ' ' + name,
      }))
  }

  if (head === '/pin' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return PIN_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, key]) => ({
        text: name,
        description: LABELS[key],
        replace: '/pin ' + name,
      }))
  }

  if (head === '/workspace' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const subItems = WORKSPACE_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, key]) => ({
        text: name,
        description: LABELS[key],
        replace: name === 'up' || name === 'down' ? '/workspace ' + name : '/workspace ' + name + ' ',
      }))
    const wsList = Array.isArray(opts?.workspaces) ? opts.workspaces : []
    const wsItems = wsList
      .map((ws, idx) => ({ ws, num: String(idx + 1) }))
      .filter(({ ws, num }) => !q || num.startsWith(q) || String(ws.title ?? '').toLowerCase().includes(q))
      .map(({ ws, num }) => ({
        text: num + '. ' + String(ws.title ?? ws.path ?? ''),
        description: String(ws.path ?? ''),
        replace: '/workspace ' + num,
      }))
    return [...subItems, ...wsItems]
  }

  if (head === '/queue' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return QUEUE_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, key]) => ({ text: name, description: LABELS[key], replace: '/queue ' + name + ' ' }))
  }

  if (head === '/copy' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return 'code'.startsWith(q)
      ? [{ text: 'code', description: LABELS.copyCode, replace: '/copy code ' }]
      : []
  }

  if (head === '/model' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const out = []
    if ('global'.startsWith(q)) {
      out.push({ text: 'global', description: LABELS.modelGlobal, replace: '/model global ' })
    }
    const choices = Array.isArray(opts?.modelChoices) ? opts.modelChoices : []
    choices.forEach((choice, idx) => {
      const num = String(idx + 1)
      const label = choice.provider + '/' + choice.model
      if (!q || num.startsWith(q) || label.toLowerCase().includes(q)) {
        out.push({
          text: num + '. ' + label,
          description: choice.name ?? label,
          replace: '/model ' + num,
        })
      }
    })
    return out
  }

  if (head === '/export' && parts.length <= 6) {
    const last = parts[parts.length - 1].toLowerCase()
    const prev = parts.length >= 2 ? parts[parts.length - 2].toLowerCase() : ''
    const shortId = String(opts?.sessionId ?? '').replace(/^session-/, '').slice(0, 8) || 'session'
    const basePrefix = parts.slice(0, -1).join(' ')
    const candidates = []

    if (prev === '--format') {
      const formats = [
        ['md', LABELS.fmtMd],
        ['html', LABELS.fmtHtml],
        ['json', LABELS.fmtJson],
      ]
      for (const [fmt, description] of formats) {
        if (!last || fmt.startsWith(last)) {
          candidates.push({ text: fmt, description, replace: basePrefix + ' ' + fmt })
        }
      }
      return candidates
    }

    const hasTarget = parts.slice(1, -1).some((tok, idx) => !tok.startsWith('--') && parts[idx]?.toLowerCase() !== '--format')
    if (!hasTarget) {
      const fileSuggestions = [
        ['dsh-session-' + shortId + '.md', LABELS.exportMd],
        ['dsh-session-' + shortId + '.html', LABELS.exportHtml],
        ['dsh-session-' + shortId + '.json', LABELS.exportJson],
      ]
      for (const [name, description] of fileSuggestions) {
        if (!last || name.startsWith(last)) {
          candidates.push({ text: name, description, replace: basePrefix + ' ' + name })
        }
      }
    }
    if (!parts.includes('--format') && !parts.some(p => p.startsWith('--format=')) && '--format'.startsWith(last)) {
      candidates.push({
        text: '--format',
        description: LABELS.exportFormatFlag,
        replace: basePrefix + ' --format ',
      })
    }
    if (!parts.includes('--tools') && '--tools'.startsWith(last)) {
      candidates.push({
        text: '--tools',
        description: LABELS.exportToolsFlag,
        replace: basePrefix + ' --tools',
      })
    }
    return candidates
  }

  if (head === '/mascot' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const subs = [
      ['auto', LABELS.mascotAuto],
      ['idle', LABELS.mascotIdle],
      ['slacking', LABELS.mascotSlacking],
      ['working', LABELS.mascotWorking],
      ['duo', LABELS.mascotDuo],
      ['list', LABELS.mascotList],
      ['preview', LABELS.mascotPreview],
    ]
    return subs
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({
        text: name,
        description,
        replace: name === 'preview' ? '/mascot preview ' : '/mascot ' + name,
      }))
  }

  if (head === '/find' && parts.length === 2 && parts[1].startsWith('-')) {
    const q = parts[1].toLowerCase()
    return [
      ['--next', LABELS.findNext],
      ['--prev', LABELS.findPrev],
    ]
      .filter(([flag]) => flag.startsWith(q))
      .map(([flag, description]) => ({ text: flag, description, replace: '/find ' + flag }))
  }

  if (head === '/new' && parts.length === 2 && Array.isArray(opts?.workspaces) && opts.workspaces.length > 0) {
    const q = parts[1].toLowerCase()
    return opts.workspaces
      .map((ws, idx) => ({ ws, num: String(idx + 1) }))
      .filter(({ ws, num }) => !q || num.startsWith(q) || String(ws.title ?? '').toLowerCase().includes(q))
      .map(({ ws, num }) => ({
        text: num + '. ' + String(ws.title ?? ws.path ?? ''),
        description: String(ws.path ?? ''),
        replace: '/new ' + num,
      }))
  }
  return []
}

/** Apply one completion to the current input line. */
export function applyCompletion(input, completion) {
  return completion.replace
}

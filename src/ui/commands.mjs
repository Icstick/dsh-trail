// Slash commands and their argument completion. Pure functions so the input
// line only has to ask "what should I show above me now".
import { CATEGORIES, LEVELS } from './detail.mjs'

export const COMMANDS = [
  { name: '/details', description: '按类别调整详细程度（无参时列出九类当前档）' },
  { name: '/steer', description: '进入插话模式：回车把内容插入当前轮，Esc 退出' },
  { name: '/sessions', description: '列出本机会话，便于挑选分屏对象' },
  { name: '/split', description: '分屏打开会话：/split [new|vertical|horizontal|关键词]' },
  { name: '/find', description: '在当前会话已加载消息中搜索关键词：/find <关键词>' },
  { name: '/theme', description: '实时切换配色主题：/theme [预设名]' },
  { name: '/border', description: '开关 TUI 外边框显示：/border [on|off]' },
  { name: '/model', description: '查看可选模型；/model <序号> 切换' },
  { name: '/rename', description: '改当前会话的标题：/rename 新标题' },
  { name: '/new', description: '选择工作区或指定目录新建会话：/new [工作区序号|目录]' },
  { name: '/archive', description: '把当前会话归档（/unarchive 撤销）' },
  { name: '/workspace', description: '工作区：<序号> 切 · new / rename / delete / up / down' },
  { name: '/queue', description: '看排队；/queue rm|steer|edit <序号>' },
  { name: '/fork', description: '从当前会话分叉出一个新会话（可带 atSeq）' },
  { name: '/fold', description: '折叠选中的那条消息；/unfold 全部展开' },
  { name: '/copy', description: '把选中的（或最后一条）消息复制到剪贴板（OSC52）' },
  { name: '/export', description: '把当前会话导出为 Markdown 文件：/export [文件名] [--tools]' },
  { name: '/trajectory', description: '查看本轮的执行轨迹（turn / step 摘要）' },
  { name: '/help', description: '列出快捷键与命令' },
  { name: '/home', description: '返回主菜单工作台' },
  { name: '/quit', description: '退出 dsh-trail' },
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
])

const THEME_HINTS = [
  ['midnight', '深蓝夜幕与青色强调（默认）'],
  ['nord-mist', '北欧冷雾低对比柔和配色'],
  ['catppuccin-mocha', '暖调莫卡深色配色'],
  ['paper-light', '日光浅底深墨护眼配色'],
  ['violet-frost', '冷白紫韵高对比浅色主题'],
  ['mono', '无色阶纯字重与反色高对比'],
]

const WORKSPACE_SUBS = [
  ['new', '注册新工作区：/workspace new <目录>'],
  ['rename', '重命名当前工作区：/workspace rename <新名>'],
  ['delete', '取消工作区分组（保留会话）：/workspace delete yes'],
  ['up', '把当前工作区上移一位'],
  ['down', '把当前工作区下移一位'],
]

const QUEUE_SUBS = [
  ['rm', '移除排队项：/queue rm <序号>'],
  ['steer', '转成插话：/queue steer <序号>'],
  ['edit', '借输入框改写排队项：/queue edit <序号>'],
]

const SPLIT_SUBS = [
  ['new', '新建会话并在另一格分屏打开'],
  ['vertical', '左右并排打开分屏选择器'],
  ['horizontal', '上下堆叠打开分屏选择器'],
]

const CATEGORY_HINTS = {
  reasoning: '推理：hidden / summary / full',
  toolCall: '工具调用：hidden / line / full',
  toolResult: '工具结果：collapsed / summary / full',
  error: '错误：line / full',
  attachment: '附件：line / full',
  subagent: '子代理：collapsed / inline',
  system: '后台系统：hidden / collapsed / full',
  job: '后台作业：hidden / line / full',
  approval: '授权审批：hidden / line / full',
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
        .map(category => ({ text: category, description: CATEGORY_HINTS[category] ?? '', replace: '/details ' + category + ' ' }))
    }
    if (parts.length === 3) {
      const levels = Object.hasOwn(LEVELS, parts[1]) ? LEVELS[parts[1]] : []
      return levels
        .filter(level => level.startsWith(parts[2]))
        .map(level => ({ text: level, description: parts[1] + ' 设为 ' + level, replace: '/details ' + parts[1] + ' ' + level }))
    }
    return []
  }

  if (head === '/theme' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return THEME_HINTS
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({ text: name, description, replace: '/theme ' + name }))
  }

  if (head === '/border' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return [
      ['on', '开启全屏 TUI 外边框'],
      ['off', '关闭全屏 TUI 外边框'],
    ]
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({ text: name, description, replace: '/border ' + name }))
  }

  if (head === '/split' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return SPLIT_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({
        text: name,
        description,
        replace: '/split ' + name,
      }))
  }

  if (head === '/workspace' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const subItems = WORKSPACE_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({
        text: name,
        description,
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
      .map(([name, description]) => ({ text: name, description, replace: '/queue ' + name + ' ' }))
  }

  if (head === '/copy' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return 'code'.startsWith(q)
      ? [{ text: 'code', description: '复制代码块：/copy code [序号]', replace: '/copy code ' }]
      : []
  }

  if (head === '/model' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const out = []
    if ('global'.startsWith(q)) {
      out.push({ text: 'global', description: '设全局默认：/model global <序号>', replace: '/model global ' })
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

  if (head === '/export' && parts.length <= 3) {
    const last = parts[parts.length - 1].toLowerCase()
    const shortId = String(opts?.sessionId ?? '').replace(/^session-/, '').slice(0, 8) || 'session'
    const defaultName = 'dsh-session-' + shortId + '.md'
    const basePrefix = parts.slice(0, -1).join(' ')
    const candidates = []
    if (parts.length === 2 && (!last || defaultName.startsWith(last))) {
      candidates.push({
        text: defaultName,
        description: '导出到当前工作目录 Markdown 文件',
        replace: '/export ' + defaultName,
      })
    }
    if (!parts.includes('--tools') && '--tools'.startsWith(last)) {
      candidates.push({
        text: '--tools',
        description: '导出时附带工具调用摘要',
        replace: basePrefix + ' --tools',
      })
    }
    return candidates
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

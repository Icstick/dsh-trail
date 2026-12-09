// Slash commands and their argument completion. Pure functions so the input
// line only has to ask "what should I show above me now".
import { CATEGORIES, LEVELS } from './detail.mjs'
import { ART_PACK_OPTIONS } from './art-pack.mjs'
import { THEME_OPTIONS, CONTRAST_OPTIONS } from '../config.mjs'

export const COMMANDS = [
  { name: '/details', description: '九类消息详细度 [类别] [档位]' },
  { name: '/steer', description: '插话 [消息]' },
  { name: '/sessions', description: '切换会话 [关键词]' },
  { name: '/split', description: '分屏 [files|git|new|vertical|horizontal|recent|关键词]' },
  { name: '/recent', description: '最近会话快捷切换' },
  { name: '/files', description: '只读文件浏览 [子路径]' },
  { name: '/git', description: '只读 Git 状态与提交面板' },
  { name: '/sidebar', description: '侧边栏抽屉 [status|files|git|next|focus|close]（/drawer）' },
  { name: '/find', description: '搜索消息 <关键词>（无参清除高亮）' },
  { name: '/theme', description: '切换主题 [名称]' },
  { name: '/artpack', description: '视觉风格 [default|engineering|atelier]' },
  { name: '/contrast', description: '对比度 [0.9|1.0|1.15]' },
  { name: '/border', description: '外边框 [on|off]' },
  { name: '/layout', description: '顶栏布局 [B|C|id|branch|spark]' },
  { name: '/style', description: '过程事件风格 [1|2|3]（/events）' },
  { name: '/model', description: '切换模型 [序号 | global <序号>]' },
  { name: '/rename', description: '重命名 <标题>' },
  { name: '/new', description: '新建会话 [工作区序号|目录]' },
  { name: '/archive', description: '归档会话（/unarchive 恢复）' },
  { name: '/workspace', description: '工作区 [<序号>|new|rename|delete|up|down]' },
  { name: '/queue', description: '排队管理 [rm|steer|edit <序号>]' },
  { name: '/fork', description: '分叉会话 [atSeq]' },
  { name: '/fold', description: '折叠消息（/unfold 展开）' },
  { name: '/copy', description: '复制消息或代码块 [code [序号]]（无 OSC52 可改用 dsh-trail copy）' },
  { name: '/export', description: '导出会话 [文件] [--format md|html|json] [--tools]' },
  { name: '/trajectory', description: '本轮轨迹' },
  { name: '/mascot', description: '看板娘姿态 [auto|idle|slacking|working|duo|preview]' },
  { name: '/help', description: '快捷键与命令' },
  { name: '/home', description: '返回主菜单' },
  { name: '/quit', description: '退出' },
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
  '/git',
])

const WORKSPACE_SUBS = [
  ['new', '注册工作区 <目录>'],
  ['rename', '重命名 <序号> <新名>'],
  ['delete', '取消分组（保留会话）<序号> yes'],
  ['up', '上移 <序号>'],
  ['down', '下移 <序号>'],
]

const QUEUE_SUBS = [
  ['rm', '删除 <序号>'],
  ['steer', '转插话 <序号>'],
  ['edit', '编辑 <序号> <新内容>'],
]

const SPLIT_SUBS = [
  ['files', '分屏打开只读文件浏览 [子路径]'],
  ['git', '分屏打开只读 Git 面板'],
  ['new', '新建会话并分屏'],
  ['vertical', '左右分屏'],
  ['horizontal', '上下分屏'],
]

const SIDEBAR_SUBS = [
  ['status', '切到进展/看板娘页'],
  ['files', '切到只读文件浏览页并聚焦'],
  ['git', '切到只读 Git 面板页并聚焦'],
  ['next', '切换到下一页并聚焦'],
  ['focus', '聚焦侧边栏抽屉'],
  ['close', '关闭抽屉回到默认侧栏'],
]

const CATEGORY_HINTS = {
  reasoning: '推理 · hidden / summary / full',
  toolCall: '工具调用 · hidden / line / full',
  toolResult: '工具结果 · collapsed / summary / full',
  error: '错误 · line / full',
  attachment: '附件 · line / full',
  subagent: '子代理 · collapsed / inline',
  system: '后台消息 · hidden / collapsed / full',
  job: '后台任务 · hidden / line / full',
  approval: '审批 · hidden / line / full',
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
      ['on', '开启外边框'],
      ['off', '关闭外边框'],
    ]
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({ text: name, description, replace: '/border ' + name }))
  }

  if (head === '/layout') {
    if (parts.length === 2) {
      const q = parts[1].toLowerCase()
      return [
        ['C', '上身份 + 下瞬态分流（默认）', '/layout C'],
        ['B', '双层工作台顶栏', '/layout B'],
        ['id', '显示会话短 #ID [on|off]', '/layout id '],
        ['branch', '显示目录与 Git 分支 [on|off]', '/layout branch '],
        ['spark', '显示盲文速率微图 [on|off]', '/layout spark '],
      ]
        .filter(([name]) => name.toLowerCase().startsWith(q))
        .map(([name, description, replace]) => ({ text: name, description, replace }))
    }
    if (parts.length === 3 && ['id', 'sessionid', 'branch', 'spark', 'sparkline'].includes(parts[1].toLowerCase())) {
      const sub = parts[1].toLowerCase()
      const q = parts[2].toLowerCase()
      return [
        ['on', '开启'],
        ['off', '关闭'],
      ]
        .filter(([name]) => name.startsWith(q))
        .map(([name, description]) => ({ text: name, description, replace: '/layout ' + sub + ' ' + name }))
    }
    return []
  }

  if ((head === '/style' || head === '/events') && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return [
      ['2', '聚合步骤树（默认 · 折叠分组 + 内联 Diff）', 'tree'],
      ['1', '统一左轨状态槽（2 列图标 + 连续左轨）', 'rail'],
      ['3', '语义微胶囊列（THINK/READ/EDIT/JOB/AGENT）', 'pill'],
    ]
      .filter(([name, , alias]) => name.startsWith(q) || alias.startsWith(q))
      .map(([name, description]) => ({ text: name, description, replace: head + ' ' + name }))
  }

  if (head === '/split' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return SPLIT_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({
        text: name,
        description,
        replace: name === 'files' ? '/split files ' : '/split ' + name,
      }))
  }

  if ((head === '/sidebar' || head === '/drawer') && parts.length === 2) {
    const q = parts[1].toLowerCase()
    return SIDEBAR_SUBS
      .filter(([name]) => name.startsWith(q))
      .map(([name, description]) => ({
        text: name,
        description,
        replace: head + ' ' + name,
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
      ? [{ text: 'code', description: '复制代码块 [序号]', replace: '/copy code ' }]
      : []
  }

  if (head === '/model' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const out = []
    if ('global'.startsWith(q)) {
      out.push({ text: 'global', description: '设全局默认 <序号>', replace: '/model global ' })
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
        ['md', 'Markdown 文档（默认）'],
        ['html', '独立 HTML 单文件'],
        ['json', '结构化 JSON 数据'],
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
        ['dsh-session-' + shortId + '.md', '导出 Markdown 到当前目录'],
        ['dsh-session-' + shortId + '.html', '导出 HTML 到当前目录'],
        ['dsh-session-' + shortId + '.json', '导出 JSON 到当前目录'],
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
        description: '指定导出格式 (md|html|json)',
        replace: basePrefix + ' --format ',
      })
    }
    if (!parts.includes('--tools') && '--tools'.startsWith(last)) {
      candidates.push({
        text: '--tools',
        description: '包含工具调用',
        replace: basePrefix + ' --tools',
      })
    }
    return candidates
  }

  if (head === '/mascot' && parts.length === 2) {
    const q = parts[1].toLowerCase()
    const subs = [
      ['auto', '按运行状态与时段自动联动'],
      ['idle', '日常待机（默认）'],
      ['slacking', '摸鱼打盹 · Zzz'],
      ['working', '认真干活 · 星星能量'],
      ['duo', '鲸鱼娘 \u2665\uFE0E 哈基米贴贴互动'],
      ['list', '打开姿态选择列表'],
      ['preview', '弹窗预览当前/指定姿态'],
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
      ['--next', '跳到下一处搜索命中'],
      ['--prev', '跳到上一处搜索命中'],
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

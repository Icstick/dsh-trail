// Slash commands and their argument completion. Pure functions so the input
// line only has to ask "what should I show above me now".
import { CATEGORIES, LEVELS } from './detail.mjs'

export const COMMANDS = [
  { name: '/details', description: '按类别调整详细程度（无参时列出六类当前档）' },
  { name: '/steer', description: '进入插话模式：回车把内容插入当前轮，Esc 退出' },
  { name: '/sessions', description: '列出本机会话，便于挑选分屏对象' },
  { name: '/model', description: '查看可选模型；/model <序号> 切换' },
  { name: '/rename', description: '改当前会话的标题：/rename 新标题' },
  { name: '/new', description: '在指定目录新建会话并开在当前格：/new <目录>' },
  { name: '/archive', description: '把当前会话归档（/unarchive 撤销）' },
  { name: '/workspace', description: '工作区：<序号> 切 · new / rename / delete / up / down' },
  { name: '/queue', description: '看排队；/queue rm|steer|edit <序号>' },
  { name: '/fork', description: '从当前会话分叉出一个新会话（可带 atSeq）' },
  { name: '/fold', description: '折叠选中的那条消息；/unfold 全部展开' },
  { name: '/copy', description: '把选中的（或最后一条）消息复制到剪贴板（OSC52）' },
  { name: '/trajectory', description: '查看本轮的执行轨迹（turn / step 摘要）' },
  { name: '/help', description: '列出快捷键与命令' },
  { name: '/quit', description: '退出 dsh-trail' },
]

const CATEGORY_HINTS = {
  reasoning: '推理：hidden / summary / full',
  toolCall: '工具调用：hidden / line / full',
  toolResult: '工具结果：collapsed / summary / full',
  error: '错误：line / full',
  attachment: '附件：line / full',
  subagent: '子代理：collapsed / inline',
}

/** @returns {{text: string, description: string, replace: string}[]} */
export function completionFor(input) {
  if (!input.startsWith('/')) return []
  const parts = input.split(/\s+/u)
  const head = parts[0]

  if (parts.length === 1) {
    return COMMANDS
      .filter(command => command.name.startsWith(head))
      .map(command => ({ text: command.name, description: command.description, replace: command.name + ' ' }))
  }

  if (head === '/details') {
    if (parts.length === 2) {
      const prefix = parts[1]
      return CATEGORIES
        .filter(category => category.startsWith(prefix))
        .map(category => ({ text: category, description: CATEGORY_HINTS[category] ?? '', replace: '/details ' + category + ' ' }))
    }
    if (parts.length === 3) {
      const levels = LEVELS[parts[1]] ?? []
      return levels
        .filter(level => level.startsWith(parts[2]))
        .map(level => ({ text: level, description: parts[1] + ' 设为 ' + level, replace: '/details ' + parts[1] + ' ' + level }))
    }
  }
  return []
}

/** Apply one completion to the current input line. */
export function applyCompletion(input, completion) {
  return completion.replace
}

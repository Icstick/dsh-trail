// CLI argument parser and usage text for dsh-trail.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { defineLabels } from '../i18n.mjs'

// Wording for the CLI error messages and the `--help` usage text.
const LABELS = defineLabels('args', {
  missingValue: name => '参数 ' + name + ' 缺少值',
  missingValueWithNext: (name, next) => '参数 ' + name + ' 缺少值（收到 ' + next + '）',
  boolNoValue: name => '布尔参数 ' + name + ' 不接受赋值',
  unknownArg: name => '未知参数：' + name,
  usageHeader: version => 'dsh-trail ' + version + ' — DSH 终端客户端',
  currentHostPrefix: '当前 Host：',
  usageBody: [
    'Commands:',
    '  dsh-trail                                       打开主菜单',
    '  dsh-trail resume                                选择并打开会话',
    '  dsh-trail open <id> [id2]                       打开会话（传两 id 自动分屏）',
    '  dsh-trail list [--all] [--json]                 列出会话（--all 含子代理）',
    '  dsh-trail tail <id> [n] [--json]                持续输出会话流',
    '  dsh-trail copy <id> [seq]                       输出单条消息',
    '  dsh-trail export <id> [--out <file>] [--format md|html|json] [--tools]',
    '                                                  导出会话（默认按文件扩展名）',
    '  dsh-trail send <id> <msg> [--steer] [--json]    发送消息',
    '  dsh-trail serve --session <id>...               后台缓存（支持 --recent <n>）',
    '  dsh-trail serve --detach|--status|--stop        管理后台缓存',
    '  dsh-trail cache [id]                            查看本地缓存',
    '  dsh-trail doctor [--host <name>] [--json]       检查环境与连接',
    '  dsh-trail mcp [--host <name>]                   启动 stdio MCP Server',
    '  dsh-trail where                                 显示当前配置与路径',
    '  dsh-trail init [--force]                        生成默认 config.toml',
    '',
    'Options:',
    '  --config <path>          指定 config.toml 路径',
    '  --host <name>            使用 config.toml 中的 [[hosts]]',
    '  --probe                  扫描本机 Host 端口',
    '  --boot <profile>         无 Host 时先启动 dsh --profile <name>',
    '  --boot-port <port>       --boot 指定端口（附带 --no-open）',
    '  --boot-command <path>    指定 dsh 可执行文件路径',
    '  --boot-timeout <sec>     --boot 等待超时秒数（默认 30）',
    '  --cookie-file <path>     指定 cookie 文件',
    '  --cache-dir <path>       指定缓存目录（默认 ~/.dsh-trail/cache）',
    '  --max-messages <n>       serve 初始窗口消息数（默认 50）',
    '  --recent <n>             serve 跟随最近 n 个会话',
    '  --format <md|html|json>  export 输出格式（默认按 --out 扩展名）',
    '  -v, --version            版本号',
    '  -h, --help               帮助',

  ],
})

export const VALUE_FLAGS = new Set([
  '--config',
  '--host',
  '--boot',
  '--boot-port',
  '--boot-command',
  '--boot-timeout',
  '--cookie-file',
  '--cache-dir',
  '--max-messages',
  '--recent',
  '--session',
  '--out',
  '--format',
])

export const BOOLEAN_FLAGS = new Set([
  '--help',
  '-h',
  '--version',
  '-v',
  '--probe',
  '--force',
  '--status',
  '--stop',
  '--detach',
  '--json',
  '--verbose',
  '--all-hosts',
  '--all',
  '--steer',
  '--tools',
])

export const KNOWN_COMMANDS = new Set([
  'list',
  'tail',
  'copy',
  'export',
  'send',
  'open',
  'resume',
  'serve',
  'cache',
  'where',
  'init',
  'doctor',
  'mcp',
])

export function parseArgs(rawArgv) {
  const singleValues = new Map()
  const multiValues = new Map()
  const bools = new Set()
  const positional = []
  let afterDoubleDash = false

  for (let i = 0; i < rawArgv.length; i += 1) {
    const arg = rawArgv[i]
    if (afterDoubleDash) {
      positional.push(arg)
      continue
    }
    if (arg === '--') {
      afterDoubleDash = true
      continue
    }
    if (arg.startsWith('--') && arg.includes('=')) {
      const eq = arg.indexOf('=')
      const name = arg.slice(0, eq)
      const val = arg.slice(eq + 1)
      if (VALUE_FLAGS.has(name)) {
        if (val.length === 0) throw new Error(LABELS.missingValue(name))
        singleValues.set(name, val)
        if (!multiValues.has(name)) multiValues.set(name, [])
        multiValues.get(name).push(val)
        continue
      }
      if (BOOLEAN_FLAGS.has(name)) {
        throw new Error(LABELS.boolNoValue(name))
      }
      throw new Error(LABELS.unknownArg(name))
    }
    if (VALUE_FLAGS.has(arg)) {
      if (i + 1 >= rawArgv.length) {
        throw new Error(LABELS.missingValue(arg))
      }
      const next = rawArgv[i + 1]
      if (next === '--' || VALUE_FLAGS.has(next) || BOOLEAN_FLAGS.has(next)) {
        throw new Error(LABELS.missingValueWithNext(arg, next))
      }
      singleValues.set(arg, next)
      if (!multiValues.has(arg)) multiValues.set(arg, [])
      multiValues.get(arg).push(next)
      i += 1
      continue
    }
    if (BOOLEAN_FLAGS.has(arg)) {
      bools.add(arg)
      continue
    }
    if (arg.startsWith('-')) {
      throw new Error(LABELS.unknownArg(arg))
    }
    positional.push(arg)
  }

  return {
    positional,
    flag: name => singleValues.get(name),
    flags: name => multiValues.get(name) ?? [],
    hasFlag: name => bools.has(name),
  }
}

export function formatUsage(version, baseDisplay) {
  return [
    LABELS.usageHeader(version),
    '',
    ...LABELS.usageBody,
    '',
    LABELS.currentHostPrefix + stripTerminalControls(String(baseDisplay ?? ''), { preserveNewlines: false }),
  ]
}

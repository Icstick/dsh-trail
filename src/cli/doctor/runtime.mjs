// Doctor Domain 1: Node.js runtime version and terminal/TTY/locale checks.
import { detectColorCapability } from '../../ui/theme.mjs'

export function checkNodeVersion(nodeVersion) {
  const parts = String(nodeVersion ?? '').replace(/^v/, '').split('.')
  const major = Number(parts[0] ?? 0)
  const minor = Number(parts[1] ?? 0)
  return major > 22 || (major === 22 && minor >= 19)
}

export function checkRuntimeDomain({
  nodeVersion,
  runtimeInfo,
  env,
  stdout,
  platform,
  config,
  addCheck,
}) {
  if (checkNodeVersion(nodeVersion)) {
    addCheck('runtime', 'runtime.node', 'ok', `${runtimeInfo.node} (${runtimeInfo.mode})`)
  } else {
    addCheck(
      'runtime',
      'runtime.node',
      'fail',
      `${runtimeInfo.node} < 22.19.0`,
      '升级 Node.js >=22.19.0 或改用预构建二进制。',
    )
  }

  const colorCap = detectColorCapability(env, stdout, config.colorMode)
  const isTTY = Boolean(stdout?.isTTY)
  const cols = Number(stdout?.columns ?? 0)
  const rows = Number(stdout?.rows ?? 0)
  const localeRaw = env.LC_ALL || env.LC_CTYPE || env.LANG || ''
  const badLocale = platform !== 'win32' && localeRaw.length > 0 && !/utf-?8/i.test(localeRaw)

  if (!isTTY) {
    addCheck(
      'runtime',
      'runtime.terminal',
      'warn',
      `非 TTY · ${colorCap}`,
      '仅可用管道命令（list / tail / copy / doctor --json）。',
      `TERM=${env.TERM ?? ''} COLORTERM=${env.COLORTERM ?? ''}`,
    )
  } else if (cols > 0 && cols < 60) {
    addCheck(
      'runtime',
      'runtime.terminal',
      'warn',
      `终端较窄 ${cols}x${rows || '?'} (<60 列) · ${colorCap}`,
      '建议宽度 >=60 列（>=120 列展开右侧栏）。',
      `TERM=${env.TERM ?? ''} COLORTERM=${env.COLORTERM ?? ''}`,
    )
  } else if (badLocale) {
    addCheck(
      'runtime',
      'runtime.terminal',
      'warn',
      `TTY ${cols || '?'}x${rows || '?'} · 非 UTF-8 locale (${localeRaw})`,
      '建议设置 LANG=C.UTF-8 或 zh_CN.UTF-8。',
    )
  } else {
    addCheck(
      'runtime',
      'runtime.terminal',
      'ok',
      `TTY ${cols || '?'}x${rows || '?'} · ${colorCap}`,
      null,
      `TERM=${env.TERM ?? ''} COLORTERM=${env.COLORTERM ?? ''}`,
    )
  }
}

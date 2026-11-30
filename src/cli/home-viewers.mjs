// Pure/async viewer payload builders for Home Menu's scrollable detail screens.
import { cleanInline } from '../render/text-utils.mjs'

export function buildWhereViewer({ whereInfo, version, connStatus }) {
  const info = typeof whereInfo === 'function'
    ? whereInfo()
    : {
        version,
        host: connStatus?.base,
        authority: connStatus?.authority,
        sourceLabel: connStatus?.sourceLabel,
      }
  return {
    kind: 'where',
    crumb: 'where',
    title: '路径与配置 (where)',
    lines: [
      `version     : ${info.version ?? version}`,
      `runtime     : ${info.runtime ?? 'unknown'}`,
      `host        : ${info.host ?? connStatus?.base ?? ''}`,
      `authority   : ${info.authority ?? connStatus?.authority ?? ''}`,
      `source      : ${info.sourceLabel ?? connStatus?.sourceLabel ?? ''}`,
      `status      : ${connStatus?.status ?? 'unknown'}`,
      `configFile  : ${info.configFile ?? '(未提供)'}`,
      `credentials : ${info.credentials ?? '(未提供)'}`,
      `cacheDir    : ${info.cacheDir ?? '(未提供)'}`,
      `hosts       : ${(info.hosts?.length ? info.hosts.join(', ') : '(无)')}`,
      `home        : ${info.home ?? ''}`,
    ],
    hint: '↑↓ 滚动 · r 刷新 · Esc 返回',
  }
}

export async function buildDoctorViewer({ runDoctorInline, verbose = false }) {
  if (typeof runDoctorInline !== 'function') {
    return {
      kind: 'doctor',
      crumb: 'doctor',
      title: 'dsh-trail doctor',
      lines: ['当前不可用'],
      hint: 'Esc 返回',
      verbose,
    }
  }
  const res = await runDoctorInline({ verbose })
  const rawLines = String(res?.text ?? '').split(/\r?\n/u).map(l => cleanInline(l))
  return {
    kind: 'doctor',
    crumb: 'doctor',
    title: `dsh-trail doctor (exit=${res?.exitCode ?? 0}${verbose ? ' · verbose' : ''})`,
    lines: rawLines,
    hint: '↑↓ 滚动 · r 重跑 · v 详细 · Esc 返回',
    verbose,
  }
}

export function buildCacheViewer({ daemon }) {
  const lines = typeof daemon?.cacheLines === 'function'
    ? daemon.cacheLines().map(l => cleanInline(l))
    : ['无法读取缓存']
  return {
    kind: 'cache',
    crumb: 'cache',
    title: '本地缓存 (~/.dsh-trail/cache)',
    lines: lines.length ? lines : ['缓存为空'],
    hint: '↑↓ 滚动 · r 刷新 · Esc 返回',
  }
}

export async function buildServeStatusViewer({ daemon, daemonStatus }) {
  const lines = typeof daemon?.statusLines === 'function'
    ? await daemon.statusLines()
    : [daemonStatus?.running ? `serve 运行中 pid=${daemonStatus.pid}` : 'serve 未运行']
  return {
    kind: 'serve-status',
    crumb: 'serve',
    title: 'serve 状态',
    lines: lines.map(l => cleanInline(l)),
    hint: '↑↓ 滚动 · r 刷新 · Esc 返回',
  }
}

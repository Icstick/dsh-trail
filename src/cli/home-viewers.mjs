// Pure/async viewer payload builders for Home Menu's scrollable detail screens.
import { cleanInline } from '../render/text-utils.mjs'
import { defineLabels } from '../i18n.mjs'

// Titles and hints for the read-only viewer overlays.
const LABELS = defineLabels('homeViewers', {
  whereTitle: '路径与配置 (where)',
  notProvided: '(未提供)',
  none: '(无)',
  scrollRefreshBack: '↑↓ 滚动 · r 刷新 · Esc 返回',
  unavailable: '当前不可用',
  backOnly: 'Esc 返回',
  scrollRerunBack: '↑↓ 滚动 · r 重跑 · v 详细 · Esc 返回',
  cacheUnreadable: '无法读取缓存',
  cacheTitle: '本地缓存 (~/.dsh-trail/cache)',
  cacheEmpty: '缓存为空',
  serveRunningPrefix: 'serve 运行中 pid=',
  serveNotRunning: 'serve 未运行',
  serveTitle: 'serve 状态',
})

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
    title: LABELS.whereTitle,
    lines: [
      `version     : ${info.version ?? version}`,
      `runtime     : ${info.runtime ?? 'unknown'}`,
      `host        : ${info.host ?? connStatus?.base ?? ''}`,
      `authority   : ${info.authority ?? connStatus?.authority ?? ''}`,
      `source      : ${info.sourceLabel ?? connStatus?.sourceLabel ?? ''}`,
      `status      : ${connStatus?.status ?? 'unknown'}`,
      `configFile  : ${info.configFile ?? LABELS.notProvided}`,
      `credentials : ${info.credentials ?? LABELS.notProvided}`,
      `cacheDir    : ${info.cacheDir ?? LABELS.notProvided}`,
      `hosts       : ${(info.hosts?.length ? info.hosts.join(', ') : LABELS.none)}`,
      `home        : ${info.home ?? ''}`,
    ],
    hint: LABELS.scrollRefreshBack,
  }
}

export async function buildDoctorViewer({ runDoctorInline, verbose = false }) {
  if (typeof runDoctorInline !== 'function') {
    return {
      kind: 'doctor',
      crumb: 'doctor',
      title: 'dsh-trail doctor',
      lines: [LABELS.unavailable],
      hint: LABELS.backOnly,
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
    hint: LABELS.scrollRerunBack,
    verbose,
  }
}

export function buildCacheViewer({ daemon }) {
  const lines = typeof daemon?.cacheLines === 'function'
    ? daemon.cacheLines().map(l => cleanInline(l))
    : [LABELS.cacheUnreadable]
  return {
    kind: 'cache',
    crumb: 'cache',
    title: LABELS.cacheTitle,
    lines: lines.length ? lines : [LABELS.cacheEmpty],
    hint: LABELS.scrollRefreshBack,
  }
}

export async function buildServeStatusViewer({ daemon, daemonStatus }) {
  const lines = typeof daemon?.statusLines === 'function'
    ? await daemon.statusLines()
    : [daemonStatus?.running ? LABELS.serveRunningPrefix + daemonStatus.pid : LABELS.serveNotRunning]
  return {
    kind: 'serve-status',
    crumb: 'serve',
    title: LABELS.serveTitle,
    lines: lines.map(l => cleanInline(l)),
    hint: LABELS.scrollRefreshBack,
  }
}

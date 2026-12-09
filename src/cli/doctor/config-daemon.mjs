// Doctor Domain 2: config.toml validation, cache directory checks, and daemon PID/control checks.
import fs from 'node:fs'
import path from 'node:path'
import { controlEndpointFor } from '../../daemon/ipc.mjs'
import { pidFile } from '../../daemon/pid.mjs'
import { defineLabels } from '../../i18n.mjs'

const LABELS = defineLabels('doctorConfig', {
  missingConfig: p => `未创建（使用默认）：${p}`,
  initHint: '运行 dsh-trail init 生成默认配置',
  parseError: (p, err) => `配置解析失败：${p} — ${err}`,
  fixSyntaxHint: '修复配置语法，或用 DSH_TRAIL_CONFIG 指定其他文件',
  loadedOk: (p, n) => `${p} (${n} 个 [[hosts]])`,
  cacheNotDir: p => `缓存路径不是目录：${p}`,
  cacheNotWritable: p => `缓存目录不可写：${p}`,
  cachePermWide: (modeStr, p) => `缓存目录权限过宽 (${modeStr})：${p}`,
  cacheChmodHint: p => `建议收紧为 0700：chmod 700 "${p}"`,
  cacheWritable: p => `可写：${p}`,
  cacheParentUnwritable: p => `缓存目录尚不存在且父目录不可写：${p}`,
  cacheWillCreate: p => `尚不存在（父目录可写）：${p}`,
  pidNotRunning: '未运行（无残留 serve.pid）',
  pidRunning: (pid, count) => `serve 运行中（pid ${pid}，${count} 个会话）`,
  pidStaleNoIpc: pid => `serve.pid 已失效（pid ${pid} 控制通道无响应）`,
  pidStopHint: '运行 dsh-trail serve --stop 清理',
  pidRunningLegacy: pid => `serve 运行中（pid ${pid}，旧版记录）`,
  pidStaleNoNonce: pid => `serve.pid 已失效（pid ${pid}，无 nonce）`,
})

function readPidSafe(file, fsImpl) {
  let raw
  try { raw = fsImpl.readFileSync(file, 'utf8') } catch { return null }
  try {
    const parsed = JSON.parse(raw)
    if (Number.isInteger(parsed)) return parsed > 0 ? { pid: parsed, sessions: [] } : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed : null
  } catch {
    return null
  }
}

function nearestExistingDir(targetPath, fsImpl) {
  let probe = path.resolve(targetPath)
  while (true) {
    if (fsImpl.existsSync(probe)) return probe
    const parent = path.dirname(probe)
    if (parent === probe) return null
    probe = parent
  }
}

export async function checkConfigDaemonDomain({
  env,
  configExists,
  configError,
  configFile,
  config,
  cacheDir,
  platform,
  fsImpl,
  secretBag,
  queryControlImpl,
  looksLikeServeImpl,
  run,
  addCheck,
}) {
  const configSource = env.DSH_TRAIL_CONFIG ? 'DSH_TRAIL_CONFIG' : (env.DSH_TUI_CONFIG ? 'DSH_TUI_CONFIG' : 'default')
  if (!configExists) {
    addCheck(
      'config',
      'config.file',
      'ok',
      LABELS.missingConfig(configFile),
      LABELS.initHint,
      `source=${configSource}`,
    )
  } else if (configError) {
    addCheck(
      'config',
      'config.file',
      'fail',
      LABELS.parseError(configFile, configError),
      LABELS.fixSyntaxHint,
      `source=${configSource}`,
    )
  } else {
    addCheck(
      'config',
      'config.file',
      'ok',
      LABELS.loadedOk(configFile, config.hosts.length),
      null,
      `source=${configSource}`,
    )
  }

  if (fsImpl.existsSync(cacheDir)) {
    let cacheStat = null
    try { cacheStat = fsImpl.statSync(cacheDir) } catch {}
    if (!cacheStat || !cacheStat.isDirectory()) {
      addCheck('config', 'config.cacheDir', 'fail', LABELS.cacheNotDir(cacheDir))
    } else {
      let writable = true
      try { fsImpl.accessSync(cacheDir, fs.constants.W_OK) } catch { writable = false }
      if (!writable) {
        addCheck('config', 'config.cacheDir', 'fail', LABELS.cacheNotWritable(cacheDir))
      } else if (platform !== 'win32' && typeof cacheStat.mode === 'number' && (cacheStat.mode & 0o077) !== 0) {
        const modeStr = (cacheStat.mode & 0o777).toString(8).padStart(3, '0')
        addCheck(
          'config',
          'config.cacheDir',
          'warn',
          LABELS.cachePermWide(modeStr, cacheDir),
          LABELS.cacheChmodHint(cacheDir),
        )
      } else {
        addCheck('config', 'config.cacheDir', 'ok', LABELS.cacheWritable(cacheDir))
      }
    }
  } else {
    const ancestor = nearestExistingDir(cacheDir, fsImpl)
    let writable = false
    if (ancestor) {
      try { fsImpl.accessSync(ancestor, fs.constants.W_OK); writable = true } catch { writable = false }
    }
    if (!writable) {
      addCheck('config', 'config.cacheDir', 'fail', LABELS.cacheParentUnwritable(cacheDir))
    } else {
      addCheck('config', 'config.cacheDir', 'ok', LABELS.cacheWillCreate(cacheDir))
    }
  }

  const pFile = pidFile(cacheDir)
  const pidRecord = readPidSafe(pFile, fsImpl)
  if (!pidRecord) {
    addCheck('config', 'daemon.pid', 'ok', LABELS.pidNotRunning)
  } else {
    if (pidRecord.nonce) secretBag.add(pidRecord.nonce)
    if (pidRecord.nonce) {
      const endpoint = pidRecord.endpoint ?? controlEndpointFor(cacheDir, { platform })
      let res = null
      try {
        res = await queryControlImpl({ endpoint, nonce: pidRecord.nonce, action: 'status', timeoutMs: 800 })
      } catch {}
      if (res?.ok) {
        const sessionCount = res.status?.sessions?.length ?? pidRecord.sessions?.length ?? 0
        addCheck('config', 'daemon.pid', 'ok', LABELS.pidRunning(pidRecord.pid, sessionCount))
      } else {
        addCheck(
          'config',
          'daemon.pid',
          'warn',
          LABELS.pidStaleNoIpc(pidRecord.pid),
          LABELS.pidStopHint,
        )
      }
    } else if (platform !== 'win32' && looksLikeServeImpl(pidRecord.pid, { platform, run })) {
      addCheck('config', 'daemon.pid', 'ok', LABELS.pidRunningLegacy(pidRecord.pid))
    } else {
      addCheck(
        'config',
        'daemon.pid',
        'warn',
        LABELS.pidStaleNoNonce(pidRecord.pid),
        LABELS.pidStopHint,
      )
    }
  }
}

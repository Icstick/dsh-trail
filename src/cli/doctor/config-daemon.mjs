// Doctor Domain 2: config.toml validation, cache directory checks, and daemon PID/control checks.
import fs from 'node:fs'
import path from 'node:path'
import { controlEndpointFor } from '../../daemon/ipc.mjs'
import { pidFile } from '../../daemon/pid.mjs'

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
      `未创建（使用默认）：${configFile}`,
      '运行 dsh-trail init 生成默认配置',
      `source=${configSource}`,
    )
  } else if (configError) {
    addCheck(
      'config',
      'config.file',
      'fail',
      `配置解析失败：${configFile} — ${configError}`,
      '修复配置语法，或用 DSH_TRAIL_CONFIG 指定其他文件',
      `source=${configSource}`,
    )
  } else {
    addCheck(
      'config',
      'config.file',
      'ok',
      `${configFile} (${config.hosts.length} 个 [[hosts]])`,
      null,
      `source=${configSource}`,
    )
  }

  if (fsImpl.existsSync(cacheDir)) {
    let cacheStat = null
    try { cacheStat = fsImpl.statSync(cacheDir) } catch {}
    if (!cacheStat || !cacheStat.isDirectory()) {
      addCheck('config', 'config.cacheDir', 'fail', `缓存路径不是目录：${cacheDir}`)
    } else {
      let writable = true
      try { fsImpl.accessSync(cacheDir, fs.constants.W_OK) } catch { writable = false }
      if (!writable) {
        addCheck('config', 'config.cacheDir', 'fail', `缓存目录不可写：${cacheDir}`)
      } else if (platform !== 'win32' && typeof cacheStat.mode === 'number' && (cacheStat.mode & 0o077) !== 0) {
        const modeStr = (cacheStat.mode & 0o777).toString(8).padStart(3, '0')
        addCheck(
          'config',
          'config.cacheDir',
          'warn',
          `缓存目录权限过宽 (${modeStr})：${cacheDir}`,
          `建议收紧为 0700：chmod 700 "${cacheDir}"`,
        )
      } else {
        addCheck('config', 'config.cacheDir', 'ok', `可写：${cacheDir}`)
      }
    }
  } else {
    const ancestor = nearestExistingDir(cacheDir, fsImpl)
    let writable = false
    if (ancestor) {
      try { fsImpl.accessSync(ancestor, fs.constants.W_OK); writable = true } catch { writable = false }
    }
    if (!writable) {
      addCheck('config', 'config.cacheDir', 'fail', `缓存目录尚不存在且父目录不可写：${cacheDir}`)
    } else {
      addCheck('config', 'config.cacheDir', 'ok', `尚不存在（父目录可写）：${cacheDir}`)
    }
  }

  const pFile = pidFile(cacheDir)
  const pidRecord = readPidSafe(pFile, fsImpl)
  if (!pidRecord) {
    addCheck('config', 'daemon.pid', 'ok', '未运行（无残留 serve.pid）')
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
        addCheck('config', 'daemon.pid', 'ok', `serve 运行中（pid ${pidRecord.pid}，${sessionCount} 个会话）`)
      } else {
        addCheck(
          'config',
          'daemon.pid',
          'warn',
          `serve.pid 已失效（pid ${pidRecord.pid} 控制通道无响应）`,
          '运行 dsh-trail serve --stop 清理',
        )
      }
    } else if (platform !== 'win32' && looksLikeServeImpl(pidRecord.pid, { platform, run })) {
      addCheck('config', 'daemon.pid', 'ok', `serve 运行中（pid ${pidRecord.pid}，旧版记录）`)
    } else {
      addCheck(
        'config',
        'daemon.pid',
        'warn',
        `serve.pid 已失效（pid ${pidRecord.pid}，无 nonce）`,
        '运行 dsh-trail serve --stop 清理',
      )
    }
  }
}

// Opaque-box CLI, TUI, and isolated art-pack workspace runner for dsh-trail E2E tests.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripAnsi, parseOsc52, assertFrameBounds } from './assertions.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const DEFAULT_ENTRY = path.join(REPO_ROOT, 'src', 'main.mjs')
const TTY_PRELOAD_URL = pathToFileURL(path.join(HERE, 'tty-preload.mjs')).href

/**
 * Build an isolated environment in `baseDir` (stripping inherited DSH_TRAIL_* / DSH_TUI_* / DSH_HOME)
 * and optionally writing config.toml, cookie file, or .credentials.yaml.
 */
export function buildIsolatedEnv(baseDir, options = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase()
    if (
      key.startsWith('DSH_TRAIL_')
      || key.startsWith('DSH_TUI_')
      || key === 'DSH_HOME'
      || upper === 'NO_COLOR'
      || upper === 'FORCE_COLOR'
    ) {
      delete env[key]
    }
  }

  const dshHome = path.join(baseDir, '.dsh')
  const configPath = options.configPath ?? path.join(baseDir, 'config.toml')
  const cacheDir = options.cacheDir ?? path.join(baseDir, 'cache')

  env.HOME = baseDir
  env.USERPROFILE = baseDir
  env.DSH_HOME = dshHome
  env.DSH_TRAIL_CONFIG = configPath
  env.DSH_TRAIL_CACHE = cacheDir
  env.DSH_TRAIL_AUTO_PROBE = options.autoProbe ? '1' : '0'

  if (options.base) {
    env.DSH_TRAIL_BASE = String(options.base)
  }

  if (options.configToml !== undefined) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, String(options.configToml), 'utf8')
  }

  if (options.cookieFile) {
    env.DSH_TRAIL_COOKIE_FILE = options.cookieFile
  } else if (options.cookie !== undefined && options.cookie !== null) {
    const cookiePath = path.join(baseDir, 'cookie.txt')
    fs.mkdirSync(path.dirname(cookiePath), { recursive: true })
    fs.writeFileSync(cookiePath, String(options.cookie), { encoding: 'utf8', mode: 0o600 })
    env.DSH_TRAIL_COOKIE_FILE = cookiePath
  }

  if (options.secret) {
    fs.mkdirSync(dshHome, { recursive: true })
    const credPath = path.join(dshHome, '.credentials.yaml')
    fs.writeFileSync(
      credPath,
      `client-connection/browser-session:\n  secret: "${String(options.secret)}"\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
  }

  if (options.env && typeof options.env === 'object') {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined || v === null) delete env[k]
      else env[k] = String(v)
    }
  }

  return { env, configPath, dshHome, cacheDir }
}

/**
 * Run `node <entry> ...args` in an isolated temp directory and capture exit code/output.
 */
export async function runCli(args = [], options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-cli-'))
  const entry = options.entry ? path.resolve(REPO_ROOT, options.entry) : DEFAULT_ENTRY
  const timeoutMs = options.timeoutMs ?? 15_000
  const { env, configPath } = buildIsolatedEnv(tmpDir, options)

  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry, ...args], {
        cwd: options.cwd ?? REPO_ROOT,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      child.stdin?.on('error', () => {})

      const outChunks = []
      const errChunks = []
      let settled = false

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill('SIGKILL') } catch {}
        reject(new Error(`runCli(${args.join(' ')}) timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()

      child.stdout.on('data', chunk => outChunks.push(chunk))
      child.stderr.on('data', chunk => errChunks.push(chunk))
      child.on('error', err => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(err)
        }
      })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          resolve({
            code,
            signal,
            stdout: Buffer.concat(outChunks).toString('utf8'),
            stderr: Buffer.concat(errChunks).toString('utf8'),
            configPath,
          })
        }
      })

      try {
        if (options.stdin !== undefined && options.stdin !== null && child.stdin.writable && !child.stdin.destroyed) {
          child.stdin.write(String(options.stdin))
        }
        if (child.stdin.writable && !child.stdin.destroyed) {
          child.stdin.end()
        }
      } catch {}
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

/**
 * Spawn `node --import tty-preload.mjs <entry> ...args` as an opaque-box TUI subprocess
 * with controlled terminal dimensions, IPC resize, ANSI/OSC52 inspection, and clean teardown.
 */
export async function spawnTui(args = [], options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-tui-'))
  const entry = options.entry ? path.resolve(REPO_ROOT, options.entry) : DEFAULT_ENTRY
  let cols = options.columns ?? 100
  let rows = options.rows ?? 30

  const { env, configPath } = buildIsolatedEnv(tmpDir, {
    ...options,
    env: {
      DSH_E2E_TTY_COLS: String(cols),
      DSH_E2E_TTY_ROWS: String(rows),
      TERM: options.term ?? 'xterm-256color',
      COLORTERM: options.colorterm ?? 'truecolor',
      ...(options.env ?? {}),
    },
  })

  const child = spawn(process.execPath, ['--import', TTY_PRELOAD_URL, entry, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  })
  child.stdin?.on('error', () => {})

  let rawStdout = ''
  let rawStderr = ''
  let exited = false
  let exitInfo = null
  const waiters = new Set()
  const exitWaiters = new Set()

  const notifyWaiters = () => {
    for (const w of [...waiters]) w()
  }

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')

  child.stdout.on('data', chunk => {
    rawStdout += chunk
    notifyWaiters()
  })
  child.stderr.on('data', chunk => {
    rawStderr += chunk
  })
  child.on('error', () => {})
  child.on('close', (code, signal) => {
    exited = true
    exitInfo = { code, signal }
    notifyWaiters()
    for (const resolve of exitWaiters) resolve(exitInfo)
    exitWaiters.clear()
  })

  async function waitForText(pattern, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8000
    const strip = opts.stripAnsi !== false
    const fromOffset = opts.fromOffset ?? 0
    const matches = () => {
      const slice = rawStdout.slice(fromOffset)
      const haystack = strip ? stripAnsi(slice) : slice
      if (pattern instanceof RegExp) return pattern.test(haystack)
      return haystack.includes(String(pattern))
    }

    if (matches()) return true
    if (exited) {
      throw new Error(
        `TUI exited (code=${exitInfo?.code}) before matching ${String(pattern)}.\nPlain output:\n${stripAnsi(rawStdout)}\nStderr:\n${rawStderr}`,
      )
    }

    return new Promise((resolve, reject) => {
      let timer = null
      const check = () => {
        if (matches()) {
          cleanupWaiter()
          resolve(true)
        } else if (exited) {
          cleanupWaiter()
          reject(new Error(
            `TUI exited (code=${exitInfo?.code}) before matching ${String(pattern)}.\nPlain output:\n${stripAnsi(rawStdout)}\nStderr:\n${rawStderr}`,
          ))
        }
      }
      const cleanupWaiter = () => {
        waiters.delete(check)
        if (timer) clearTimeout(timer)
      }
      timer = setTimeout(() => {
        cleanupWaiter()
        reject(new Error(
          `Timed out after ${timeoutMs}ms waiting for ${String(pattern)}.\nPlain output:\n${stripAnsi(rawStdout)}\nStderr:\n${rawStderr}`,
        ))
      }, timeoutMs)
      timer.unref?.()
      waiters.add(check)
    })
  }

  function sendKeys(seq) {
    if (exited || !child.stdin.writable || child.stdin.destroyed) return false
    try {
      child.stdin.write(String(seq))
      return true
    } catch {
      return false
    }
  }

  function resize(nextCols, nextRows) {
    cols = nextCols
    rows = nextRows
    if (!exited && child.connected) {
      try {
        child.send({ type: 'resize', columns: nextCols, rows: nextRows })
      } catch {}
    }
  }

  function getOutput() {
    return rawStdout
  }

  function getPlainOutput() {
    return stripAnsi(rawStdout)
  }

  function getStderr() {
    return rawStderr
  }

  function getOsc52() {
    return parseOsc52(rawStdout)
  }

  function extractCompleteFrameSlice(fromOffset = 0) {
    const slice = rawStdout.slice(fromOffset)
    const endMatch = [...slice.matchAll(/\x1b\[\d+;\d+H\x1b\[\?25h/g)]
    if (endMatch.length > 0) {
      const lastEnd = endMatch[endMatch.length - 1]
      const endPos = lastEnd.index + lastEnd[0].length
      const startPos = slice.lastIndexOf('\x1b[H', endPos)
      if (startPos !== -1) return slice.slice(startPos, endPos)
    }
    const homeIdx = rawStdout.lastIndexOf('\x1b[H')
    return homeIdx !== -1 ? rawStdout.slice(homeIdx) : rawStdout
  }

  function getLatestFrame(opts = {}) {
    const c = opts.columns ?? cols
    const r = opts.rows ?? rows
    const raw = extractCompleteFrameSlice(opts.fromOffset ?? 0)
    const { frameRows, plainRows } = assertFrameBounds(raw, c, r, opts.label ?? 'tui-frame')
    const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(raw)
    return {
      raw,
      rows: frameRows,
      plainRows,
      cursor: cursorMatch ? { row: Number(cursorMatch[1]), col: Number(cursorMatch[2]) } : null,
    }
  }

  async function waitForFrame(predicate, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8000
    const fromOffset = opts.fromOffset ?? 0
    const tryMatch = () => {
      const slice = rawStdout.slice(fromOffset)
      const endMatches = [...slice.matchAll(/\x1b\[\d+;\d+H\x1b\[\?25h/g)]
      if (endMatches.length === 0) return null
      const lastEnd = endMatches[endMatches.length - 1]
      const endPos = lastEnd.index + lastEnd[0].length
      const startPos = slice.lastIndexOf('\x1b[H', endPos)
      if (startPos === -1) return null
      const raw = slice.slice(startPos, endPos)
      const withoutCursor = raw.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '').replace(/^\x1b\[H/u, '')
      const frameRows = withoutCursor.split('\r\n')
      const plainRows = frameRows.map(stripAnsi)
      const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(raw)
      const frame = {
        raw,
        rows: frameRows,
        plainRows,
        cursor: cursorMatch ? { row: Number(cursorMatch[1]), col: Number(cursorMatch[2]) } : null,
      }
      return predicate(frame) ? frame : null
    }

    const immediate = tryMatch()
    if (immediate) return immediate
    if (exited) {
      throw new Error(`TUI exited (code=${exitInfo?.code}) before matching waitForFrame.\nPlain output:\n${stripAnsi(rawStdout)}`)
    }

    return new Promise((resolve, reject) => {
      let timer = null
      const check = () => {
        const hit = tryMatch()
        if (hit) {
          cleanupWaiter()
          resolve(hit)
        } else if (exited) {
          cleanupWaiter()
          reject(new Error(`TUI exited (code=${exitInfo?.code}) before matching waitForFrame.\nPlain output:\n${stripAnsi(rawStdout)}`))
        }
      }
      const cleanupWaiter = () => {
        waiters.delete(check)
        if (timer) clearTimeout(timer)
      }
      timer = setTimeout(() => {
        cleanupWaiter()
        reject(new Error(`Timed out after ${timeoutMs}ms in waitForFrame.\nPlain output:\n${stripAnsi(rawStdout)}`))
      }, timeoutMs)
      timer.unref?.()
      waiters.add(check)
    })
  }

  async function waitForExit(timeoutMs = 5000) {
    if (exited) return exitInfo
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        exitWaiters.delete(onExit)
        reject(new Error(`TUI did not exit within ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      const onExit = info => {
        clearTimeout(timer)
        resolve(info)
      }
      exitWaiters.add(onExit)
    })
  }

  let closed = false
  async function close() {
    if (closed) return exitInfo
    closed = true
    try {
      if (!exited && child.stdin.writable && !child.stdin.destroyed) {
        child.stdin.write('\u0004')
        child.stdin.end()
      }
    } catch {}
    if (!exited) {
      try {
        await waitForExit(1500)
      } catch {
        try { child.kill('SIGKILL') } catch {}
        await waitForExit(2000).catch(() => {})
      }
    }
    try {
      if (child.connected) child.disconnect()
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true })
    return exitInfo
  }

  return {
    pid: child.pid,
    tmpDir,
    configPath,
    sendKeys,
    resize,
    waitForText,
    waitForFrame,
    getLatestFrame,
    getOutput,
    getPlainOutput,
    getOsc52,
    getStderr,
    waitForExit,
    close,
  }
}

/**
 * Create an isolated temporary copy of the project in `os.tmpdir()` with an
 * initialized git repo and junctioned/symlinked `node_modules` for safely
 * testing `art-pack` patches without modifying the repo working tree.
 */
export function createTempArtPackWorkspace(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-artpack-'))
  const includePaths = options.include ?? [
    'src',
    'test',
    'deploy',
    'scripts',
    'art-packs',
    'types',
    'package.json',
    'sea-config.json',
    'README.md',
    'LICENSE',
    '.gitignore',
  ]

  try {
    for (const rel of includePaths) {
      const src = path.join(REPO_ROOT, rel)
      if (!fs.existsSync(src)) continue
      const dst = path.join(dir, rel)
      fs.cpSync(src, dst, {
        recursive: true,
        filter: p => {
          const base = path.basename(p)
          if (base === '.git' || base === 'node_modules' || base === 'dist' || base === '.agents') return false
          const relPath = path.relative(REPO_ROOT, p).replace(/\\/g, '/')
          if (relPath.startsWith('deploy/local') || relPath.startsWith('test/e2e')) return false
          return true
        },
      })
    }

    const git = (gitArgs, extra = {}) => execFileSync('git', gitArgs, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...extra,
    })

    git(['init', '-q'])
    git(['config', 'user.email', 'e2e@local.invalid'])
    git(['config', 'user.name', 'E2E Runner'])

    const excludePath = path.join(dir, '.git', 'info', 'exclude')
    fs.mkdirSync(path.dirname(excludePath), { recursive: true })
    fs.appendFileSync(excludePath, '\nnode_modules/\n.e2e-home/\n', 'utf8')

    git(['add', '-A'])
    git(['commit', '-q', '-m', 'baseline'])

    const srcModules = path.join(REPO_ROOT, 'node_modules')
    const dstModules = path.join(dir, 'node_modules')
    if (fs.existsSync(srcModules)) {
      fs.symlinkSync(srcModules, dstModules, process.platform === 'win32' ? 'junction' : 'dir')
    }

    const resolvePatch = p => (path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p))

    const checkPatch = patchPath => {
      try {
        const stdout = git(['apply', '--check', resolvePatch(patchPath)])
        return { ok: true, code: 0, stdout, stderr: '' }
      } catch (err) {
        return {
          ok: false,
          code: err.status ?? 1,
          stdout: err.stdout ?? '',
          stderr: err.stderr ?? err.message ?? '',
        }
      }
    }

    const applyPatch = patchPath => {
      git(['apply', resolvePatch(patchPath)])
      return { ok: true }
    }

    const revertPatch = patchPath => {
      git(['apply', '-R', resolvePatch(patchPath)])
      return { ok: true }
    }

    const reset = () => {
      git(['checkout', '--', '.'])
      git(['clean', '-fd', '-e', 'node_modules'])
      return { ok: true }
    }

    const runTests = (testFiles = ['test/symbols.test.mjs'], testOpts = {}) => {
      const files = Array.isArray(testFiles) ? testFiles : [testFiles]
      const { env } = buildIsolatedEnv(path.join(dir, '.e2e-home'), testOpts)
      try {
        const stdout = execFileSync(process.execPath, ['--test', ...files], {
          cwd: dir,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { code: 0, stdout, stderr: '' }
      } catch (err) {
        return {
          code: err.status ?? 1,
          stdout: err.stdout ?? '',
          stderr: err.stderr ?? err.message ?? '',
        }
      }
    }

    const cleanup = () => {
      fs.rmSync(dir, { recursive: true, force: true })
    }

    return {
      dir,
      checkPatch,
      applyPatch,
      revertPatch,
      reset,
      runTests,
      cleanup,
    }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildBundles } from './build-bundle.mjs'

const __filename = fileURLToPath(import.meta.url)
const REPO_ROOT = path.dirname(path.dirname(__filename))

export const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

export function binaryNameFor(platform = process.platform, target = '') {
  if (target) {
    const isWin = target.startsWith('win32') || (platform === 'win32' && !target.includes('linux') && !target.includes('darwin'))
    return `dsh-trail-${target}${isWin ? '.exe' : ''}`
  }
  return platform === 'win32' ? 'dsh-trail.exe' : 'dsh-trail'
}

export function postjectArgsFor({ outPath, blobPath = 'dist/sea-prep.blob', platform = process.platform }) {
  const args = [
    outPath,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    SEA_FUSE,
    '--overwrite',
  ]
  if (platform === 'darwin') {
    args.push('--macho-segment-name', 'NODE_SEA')
  }
  return args
}

export function parseSeaCliArgs(argv = []) {
  let out = ''
  let rebuild = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --out')
      }
      out = next
      i += 1
    } else if (arg.startsWith('--out=')) {
      out = arg.slice('--out='.length)
      if (!out) throw new Error('Missing value for --out=')
    } else if (arg === '--rebuild') {
      rebuild = true
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { out, rebuild }
}

export function resolvePostjectCli(root = REPO_ROOT) {
  try {
    const req = createRequire(path.join(root, 'package.json'))
    const pkgPath = req.resolve('postject/package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.postject
    if (!binRel) {
      throw new Error('postject/package.json does not define a bin entry')
    }
    const cliPath = path.resolve(path.dirname(pkgPath), binRel)
    if (!fs.existsSync(cliPath)) {
      throw new Error(`Resolved postject CLI does not exist: ${cliPath}`)
    }
    return cliPath
  } catch (error) {
    const err = new Error('Missing devDependency "postject". Run: npm install')
    err.cause = error
    throw err
  }
}

export function findWindowsSigntool(
  kitsRoot = 'C:\\Program Files (x86)\\Windows Kits',
  hostArch = process.arch,
  { skipWhere = false } = {},
) {
  if (!skipWhere) {
    try {
      const out = execFileSync('where.exe', ['signtool.exe'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      const first = out.split(/\r?\n/).map(s => s.trim()).find(Boolean)
      if (first && fs.existsSync(first)) return first
    } catch {
      // not on PATH
    }
  }
  if (!fs.existsSync(kitsRoot)) return null

  const normalizedArch = String(hostArch || process.arch).toLowerCase()
  const archRank = filePath => {
    if (/[\\/]arm[\\/]signtool\.exe$/i.test(filePath)) return 0
    if (normalizedArch === 'arm64') {
      if (/[\\/]arm64[\\/]signtool\.exe$/i.test(filePath)) return 3
      if (/[\\/]x64[\\/]signtool\.exe$/i.test(filePath)) return 2
      if (/[\\/]x86[\\/]signtool\.exe$/i.test(filePath)) return 1
      return 0
    }
    if (/[\\/]x64[\\/]signtool\.exe$/i.test(filePath)) return 2
    if (/[\\/]x86[\\/]signtool\.exe$/i.test(filePath)) return 1
    return 0
  }

  const candidates = []
  const queue = [kitsRoot]
  while (queue.length > 0) {
    const dir = queue.shift()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isFile() && entry.name.toLowerCase() === 'signtool.exe') {
        const rank = archRank(full)
        if (rank > 0) candidates.push({ path: full, rank })
      } else if (entry.isDirectory()) {
        queue.push(full)
      }
    }
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => (b.rank - a.rank) || b.path.localeCompare(a.path))
  return candidates[0].path
}

export async function buildSea(opts = {}) {
  const root = path.resolve(opts.root ?? REPO_ROOT)
  const seaConfigPath = path.resolve(root, opts.seaConfig ?? 'sea-config.json')
  const seaConfig = JSON.parse(fs.readFileSync(seaConfigPath, 'utf8'))

  const mainBundlePath = path.resolve(root, seaConfig.main)
  const blobPath = path.resolve(root, seaConfig.output)
  const configExamplePath = path.resolve(root, seaConfig.assets?.['config.example.toml'] ?? 'deploy/config.example.toml')

  if (!fs.existsSync(configExamplePath)) {
    throw new Error(`Missing SEA asset source: ${configExamplePath}`)
  }

  if (opts.rebuild || !fs.existsSync(mainBundlePath)) {
    await buildBundles({ root, outdir: path.dirname(mainBundlePath), quiet: Boolean(opts.quiet) })
  }

  const postjectCli = resolvePostjectCli(root)
  const outPath = path.resolve(root, opts.out || path.join('dist', binaryNameFor(process.platform)))
  fs.mkdirSync(path.dirname(outPath), { recursive: true })

  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
    cwd: root,
    stdio: opts.quiet ? 'pipe' : 'inherit',
  })

  fs.copyFileSync(process.execPath, outPath)
  if (process.platform !== 'win32') {
    fs.chmodSync(outPath, 0o755)
  }

  if (process.platform === 'darwin') {
    try {
      execFileSync('codesign', ['--remove-signature', outPath], { stdio: opts.quiet ? 'pipe' : 'inherit' })
    } catch {
      // Binary may already be unsigned
    }
  } else if (process.platform === 'win32') {
    const signtool = findWindowsSigntool()
    if (signtool) {
      try {
        execFileSync(signtool, ['remove', '/s', outPath], { stdio: opts.quiet ? 'pipe' : 'inherit' })
      } catch (err) {
        if (!opts.quiet) console.log('info: signtool remove skipped (' + (err?.message ?? err) + ')')
      }
    } else if (!opts.quiet) {
      console.log('info: signtool.exe not found; postject will overwrite PE resource with a harmless signature warning.')
    }
  }

  const injectArgs = postjectArgsFor({ outPath, blobPath, platform: process.platform })
  execFileSync(process.execPath, [postjectCli, ...injectArgs], {
    cwd: root,
    stdio: opts.quiet ? 'pipe' : 'inherit',
  })

  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--force', '--sign', '-', outPath], { stdio: opts.quiet ? 'pipe' : 'inherit' })
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(outPath, 0o755)
  }

  const size = fs.statSync(outPath).size
  if (!opts.quiet) {
    console.log(`Built SEA binary ${path.relative(root, outPath)} (${size} bytes)`)
  }
  return { outPath, blobPath, size }
}

function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename)
  }
}

if (isMainModule()) {
  Promise.resolve()
    .then(() => parseSeaCliArgs(process.argv.slice(2)))
    .then(args => buildSea(args))
    .catch(error => {
      console.error(error?.message ?? error)
      process.exitCode = 1
    })
}

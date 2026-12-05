#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const REPO_ROOT = path.dirname(path.dirname(__filename))

function readWsLicenseFooter(root) {
  const fallback = [
    '/*!',
    ' * ws — MIT License',
    ' * Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>',
    ' * Copyright (c) 2013 Arnout Kazemier and contributors',
    ' * Copyright (c) 2016 Luigi Pinca and contributors',
    ' */',
  ].join('\n')
  const licensePath = path.join(root, 'node_modules', 'ws', 'LICENSE')
  try {
    const raw = fs.readFileSync(licensePath, 'utf8').trim()
    if (!raw) return fallback
    const body = raw
      .split(/\r?\n/)
      .map(line => (line ? ` * ${line}` : ' *'))
      .join('\n')
    return `/*!\n * Third-Party Notice: ws (MIT License)\n *\n${body}\n */`
  } catch {
    return fallback
  }
}

function resolveGitCommit(root) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || 'unknown'
  } catch {
    return 'unknown'
  }
}

function createWsOptionalStubPlugin() {
  return {
    name: 'ws-optional-peer-stub',
    setup(build) {
      build.onResolve({ filter: /^(?:bufferutil|utf-8-validate)$/ }, args => ({
        path: args.path,
        namespace: 'ws-optional-stub',
      }))
      build.onLoad({ filter: /.*/, namespace: 'ws-optional-stub' }, args => ({
        contents: `throw new Error('Optional peer dependency "${args.path}" is disabled in bundle');`,
        loader: 'js',
      }))
    },
  }
}

async function loadEsbuild(root) {
  try {
    const req = createRequire(path.join(root, 'package.json'))
    const esbuildEntry = req.resolve('esbuild')
    return await import(new URL(`file:///${esbuildEntry.replace(/\\/g, '/')}`).href)
  } catch {
    try {
      return await import('esbuild')
    } catch (error) {
      const err = new Error('Missing devDependency "esbuild". Run: npm install')
      err.cause = error
      throw err
    }
  }
}

export async function buildBundles(opts = {}) {
  const root = path.resolve(opts.root ?? REPO_ROOT)
  const outdir = path.resolve(opts.outdir ?? path.join(root, 'dist'))
  const quiet = Boolean(opts.quiet)

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const version = String(pkg.version || '0.0.0')
  const commit = resolveGitCommit(root)
  const buildTime = new Date().toISOString()

  const esbuild = await loadEsbuild(root)
  fs.mkdirSync(outdir, { recursive: true })

  const wsLicenseFooter = readWsLicenseFooter(root)
  const entry = path.join(root, 'src', 'main.mjs')
  const apiEntry = path.join(root, 'src', 'api.mjs')
  const coreEntry = path.join(root, 'src', 'core', 'client.mjs')
  const esmPath = path.join(outdir, 'dsh-trail.mjs')
  const cjsPath = path.join(outdir, 'dsh-trail.cjs')
  const apiPath = path.join(outdir, 'api.mjs')
  const corePath = path.join(outdir, 'core.mjs')

  const sharedConfig = {
    bundle: true,
    platform: 'node',
    target: 'node22.19',
    minifySyntax: true,
    legalComments: 'eof',
    plugins: [createWsOptionalStubPlugin()],
    define: {
      __DSH_TRAIL_VERSION__: JSON.stringify(version),
      __DSH_TRAIL_COMMIT__: JSON.stringify(commit),
      __DSH_TRAIL_BUILD_TIME__: JSON.stringify(buildTime),
      __DSH_TRAIL_BUNDLE__: 'true',
    },
    footer: { js: wsLicenseFooter },
  }

  const esmBanner = {
    js: "import { createRequire as __dshCreateRequire } from 'node:module'; const require = __dshCreateRequire(import.meta.url);",
  }

  await esbuild.build({
    ...sharedConfig,
    entryPoints: [entry],
    outfile: esmPath,
    format: 'esm',
    banner: esmBanner,
  })

  const esmText = fs.readFileSync(esmPath, 'utf8')
  const [line1 = '', line2 = ''] = esmText.split(/\r?\n/, 2)
  if (!line1.startsWith('#!/usr/bin/env node')) {
    throw new Error(`Bundle sanity check failed: ${esmPath} line 1 does not start with #!/usr/bin/env node`)
  }
  if (line2.startsWith('#!')) {
    throw new Error(`Bundle sanity check failed: ${esmPath} contains duplicate shebang on line 2`)
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(esmPath, 0o755)
  }

  await esbuild.build({
    ...sharedConfig,
    entryPoints: [entry],
    outfile: cjsPath,
    format: 'cjs',
    logOverride: { 'empty-import-meta': 'silent' },
  })

  await esbuild.build({
    ...sharedConfig,
    entryPoints: [apiEntry],
    outfile: apiPath,
    format: 'esm',
    banner: esmBanner,
  })

  const apiText = fs.readFileSync(apiPath, 'utf8')
  if (apiText.startsWith('#!')) {
    throw new Error(`Bundle sanity check failed: ${apiPath} must not contain a shebang`)
  }

  await esbuild.build({
    ...sharedConfig,
    entryPoints: [coreEntry],
    outfile: corePath,
    format: 'esm',
    banner: esmBanner,
  })

  const coreText = fs.readFileSync(corePath, 'utf8')
  if (coreText.startsWith('#!')) {
    throw new Error(`Bundle sanity check failed: ${corePath} must not contain a shebang`)
  }

  const esmBytes = fs.statSync(esmPath).size
  const cjsBytes = fs.statSync(cjsPath).size
  const apiBytes = fs.statSync(apiPath).size
  const coreBytes = fs.statSync(corePath).size
  if (!quiet) {
    console.log(`Built ${path.relative(root, esmPath)} (${esmBytes} bytes)`)
    console.log(`Built ${path.relative(root, cjsPath)} (${cjsBytes} bytes)`)
    console.log(`Built ${path.relative(root, apiPath)} (${apiBytes} bytes)`)
    console.log(`Built ${path.relative(root, corePath)} (${coreBytes} bytes)`)
  }

  return { esmPath, cjsPath, apiPath, corePath, esmBytes, cjsBytes, apiBytes, coreBytes, version, commit, buildTime }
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
  buildBundles().catch(error => {
    console.error(error?.message ?? error)
    process.exitCode = 1
  })
}

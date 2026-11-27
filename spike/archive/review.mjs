import fs from 'node:fs'
import path from 'node:path'

const root = 'D:/codex_workspace/dsh-attach-tui/src'
const files = []
const walk = dir => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name.endsWith('.mjs')) files.push(full)
  }
}
walk(root)

let totalUnused = 0
const emptyCatches = []
const longFuncs = []
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8')
  const rel = path.relative(root, file).replace(/\\/g, '/')
  // unused named imports
  const importRe = /import\s*\{([^}]+)\}\s*from\s*'[^']+'/g
  let m
  while ((m = importRe.exec(text))) {
    const names = m[1].split(',').map(s => s.trim().split(/\s+as\s+/).pop()).filter(Boolean)
    const rest = text.slice(0, m.index) + text.slice(m.index + m[0].length)
    for (const name of names) {
      const uses = (rest.match(new RegExp('\\b' + name.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&') + '\\b', 'g')) ?? []).length
      if (uses === 0) { console.log('UNUSED IMPORT ' + rel + ': ' + name); totalUnused += 1 }
    }
  }
  // empty catches
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    if (/catch\s*\{\s*\}|catch\s*\(\w*\)\s*\{\s*\}/.test(line)) emptyCatches.push(rel + ':' + (i + 1) + '  ' + line.trim())
  })
}
console.log('--- unused imports:', totalUnused)
console.log('--- empty catches:', emptyCatches.length)
for (const hit of emptyCatches.slice(0, 10)) console.log('   ', hit)

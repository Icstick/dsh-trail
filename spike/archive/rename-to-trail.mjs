import fs from 'node:fs'
import path from 'node:path'
const root = "D:\\DSH_workspace\\project\\dsh-trail"
const targets = [
  'package.json',
  'src/main.mjs',
  'src/config.mjs',
  'src/ui/commands.mjs',
  'README.md',
  'deploy/cloud-server.toml',
]
for (const rel of targets) {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) { console.log('missing', rel); continue }
  const before = fs.readFileSync(file, 'utf8')
  const after = before
    .replaceAll('dsh-attach-tui', 'dsh-trail')
    .replaceAll('dsh-tui', 'dsh-trail')
  if (before === after) { console.log('unchanged', rel); continue }
  fs.writeFileSync(file, after)
  console.log('rewrote', rel, (before.match(/dsh-(attach-)?tui/g) ?? []).length, 'refs')
}

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { ensurePrivateDir } from '../private-fs.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'

// One local snapshot per config, launch directory and Host. Never persist
// connection details, queued edits, approvals or replayable actions.
export function workspaceState({ cacheRoot, configPath, cwd, base, host, profile }) {
  const key = createHash('sha256').update(JSON.stringify([
    path.resolve(configPath), cwd, base, host?.name, host?.ssh, host?.ssh_remote_port, profile,
  ])).digest('hex')
  const dir = path.join(cacheRoot, 'workspaces')
  const file = path.join(dir, key + '.json')
  const limit = 1024 * 1024

  function read() {
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > limit) return null
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (data?.version !== 1 || !Array.isArray(data.ids) || ![1, 2].includes(data.ids.length)
        || !data.ids.every(id => typeof id === 'string' && id.length > 0)
        || !data.ids.includes(data.active)) return null
      return data
    } catch {
      return null
    }
  }

  function save(snapshot) {
    const json = JSON.stringify({ ...snapshot, version: 1 })
    if (Buffer.byteLength(json) > limit) throw new Error('Workspace snapshot exceeds 1 MiB')
    ensurePrivateDir(dir)
    const tmp = file + '.' + randomUUID()
    try {
      fs.writeFileSync(tmp, json, { flag: 'wx', mode: 0o600 })
      fs.renameSync(tmp, file)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }
  return { read, save }
}

export function restoreLayout(saved, known) {
  const ids = saved.ids.filter(id => known.has(id))
  if (!ids.length) return null
  const focus = ids.indexOf(saved.active)
  const draft = focus >= 0 && typeof saved.draft === 'string'
    ? stripTerminalControls(saved.draft, { tier: 'archive' }) : ''
  return {
    ids, draft, focus: Math.max(0, focus),
    split: ids.length === 2 && saved.split !== false,
    orientation: saved.orientation === 'horizontal' ? 'horizontal' : 'vertical',
    ratio: Number.isFinite(saved.ratio) && saved.ratio > 0 && saved.ratio < 1 ? saved.ratio : 0.5,
    tab: ['status', 'monitor', 'files', 'git'].includes(saved.tab) ? saved.tab : null,
  }
}

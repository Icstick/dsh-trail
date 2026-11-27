// Finding the Host: either one of the documented ports, or whatever is listening
// on loopback and answers the way a DSH Host does.
//
// Safety boundary (written down in docs/state.md): the probe never carries a
// cookie, only ever issues GET, and never leaves loopback. What it cannot avoid is
// that walking every listening port looks like a scan to security software, and
// that a stranger service answering 401 with the body "unauthorized" would be
// mistaken for a Host. Both are noted rather than solved: solving the second needs
// the Host's cooperation, which this client does not control.
import { execFileSync } from 'node:child_process'

export const DOCUMENTED_PORTS = [2830, 19387, 38080]

const LOOPBACK = new Set(['127.0.0.1', '::1', '0.0.0.0', '::'])

/**
 * Only ports owned by a process that could be a Host. Without this filter the
 * probe hits every stranger on loopback — measured on this machine: 65 listening
 * ports, and one of them (the Antigravity language server) answers 401 with the
 * body "unauthorized", which made it look exactly like a DSH Host.
 */
const HOST_PROCESS = /^(node(\.exe)?|dsh|DeepSeek Harness(\.exe)?)/i

/** Ports listening on loopback owned by a Host-like process, lowest first. */
export function listenerPorts({ platform = process.platform, run = execFileSync } = {}) {
  const ports = new Set()
  try {
    if (platform === 'win32') {
      const owners = new Map()
      for (const line of String(run('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' })).split('\n')) {
        if (!/LISTENING/i.test(line)) continue
        const cols = line.trim().split(/\s+/)
        const match = /([0-9.]+|\[[0-9a-f:]+\]):(\d+)$/i.exec(cols[1] ?? '')
        if (match && LOOPBACK.has(match[1].replace(/^\[|\]$/g, ''))) owners.set(Number(match[2]), Number(cols[4]))
      }
      const names = new Map()
      for (const line of String(run('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' })).split('\n')) {
        const match = /^"([^"]+)","(\d+)"/.exec(line.trim())
        if (match) names.set(Number(match[2]), match[1])
      }
      for (const [port, pid] of owners) {
        if (port > 1024 && HOST_PROCESS.test(names.get(pid) ?? '')) ports.add(port)
      }
    } else {
      for (const line of String(run('ss', ['-ltnpH'], { encoding: 'utf8' })).split('\n')) {
        const cols = line.trim().split(/\s+/)
        const match = /([0-9.]+|\[[0-9a-f:]+\]):(\d+)$/i.exec(cols[3] ?? '')
        const owner = /users:\(\("([^"]+)"/.exec(line)
        if (!match || !LOOPBACK.has(match[1].replace(/^\[|\]$/g, ''))) continue
        if (Number(match[2]) > 1024 && HOST_PROCESS.test(owner?.[1] ?? '')) ports.add(Number(match[2]))
      }
    }
  } catch {
    return []
  }
  return [...ports].sort((left, right) => left - right)
}

/**
 * Whether this base answers like a DSH Host. Every unauthenticated path answers
 * 401 with the body "unauthorized", so this is the least revealing request that
 * still tells a Host from a stranger.
 */
export async function looksLikeHost(base, { fetchImpl = fetch, timeoutMs = 800 } = {}) {
  try {
    const response = await fetchImpl(new URL('/api/session/list', base), {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status !== 401) return false
    const body = String(await response.text()).trim()
    return body === 'unauthorized'
  } catch {
    return false
  }
}

/** Probe in small waves: seventy ports should not mean seventy sockets at once. */
export async function probeCandidates(bases, { concurrency = 8, ...options } = {}) {
  for (let index = 0; index < bases.length; index += concurrency) {
    const wave = bases.slice(index, index + concurrency)
    const answers = await Promise.all(wave.map(base => looksLikeHost(base, options)))
    const hit = answers.indexOf(true)
    if (hit >= 0) return wave[hit]
  }
  return null
}

// Host resolution: which base URL to talk to, and where its cookie lives.
//
// These three used to live in config.mjs. They have nothing to do with the
// config file's UI enums, but importing them from there dragged the renderer's
// theme / art-pack / detail / keymap modules into the core entry's closure —
// which is exactly what the ./core subpath exists to avoid. They depend on
// paths and the probe helpers only, so they live here now; config.mjs re-exports
// them for the callers that still ask there.
import os from 'node:os'
import path from 'node:path'
import { DOCUMENTED_PORTS, listenerPorts, probeCandidates } from './probe.mjs'
import { throwIfAborted } from './rpc.mjs'
import { configDir } from '../paths.mjs'

/**
 * Walk the documented ports, then — only when the caller did not name its own
 * candidates — whatever else is listening on loopback. The desktop app picks a
 * random port, so the second half is the only way to find it; a caller that asks
 * about one specific Host (`--boot` waiting for it) must not trigger a scan.
 */
export async function probeHost(candidates, options = {}) {
  throwIfAborted(options.signal)
  const bases = candidates ?? DOCUMENTED_PORTS.map(port => 'http://127.0.0.1:' + port)
  const scan = options.scan ?? candidates === undefined
  const found = await probeCandidates(bases, options)
  if (found || !scan) return found
  throwIfAborted(options.signal)
  const known = new Set(bases)
  const ports = await listenerPorts(options)
  throwIfAborted(options.signal)
  const rest = ports
    .map(port => 'http://127.0.0.1:' + port)
    .filter(base => !known.has(base))
  return probeCandidates(rest, options)
}

/** Resolve one Host entry by name (or the first entry when unnamed). */
export function resolveHost(config, name) {
  if (name === undefined) {
    if (config.hosts.length === 0) {
      return { name: 'default', base: config.base, allow_insecure: false }
    }
    const first = config.hosts[0]
    return { ...first, base: first.base ?? config.base, allow_insecure: Boolean(first.allow_insecure ?? false) }
  }
  const found = config.hosts.find(host => host.name === name)
  if (!found) {
    const known = config.hosts.map(host => host.name).join(', ') || '(none)'
    throw new Error('config: no host named "' + name + '" — known: ' + known)
  }
  return { ...found, base: found.base ?? config.base, allow_insecure: Boolean(found.allow_insecure ?? false) }
}

/** Expand ~ (only ~, ~/..., ~\\...) and resolve relative cookie paths against the config directory. */
export function cookiePathFor(host) {
  const raw = typeof host?.cookie_file === 'string' ? host.cookie_file.trim() : ''
  if (!raw) return undefined
  let expanded = raw
  if (raw === '~') expanded = os.homedir()
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) expanded = path.join(os.homedir(), raw.slice(2))
  return path.isAbsolute(expanded) ? expanded : path.join(configDir(), expanded)
}

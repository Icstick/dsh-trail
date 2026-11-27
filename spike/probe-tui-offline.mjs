// Probe: with the Host unreachable, does the cache alone put something on screen?
//
// The full-screen view is driven here directly (main.mjs would stop at
// session/list when the Host is down, which is the correct behaviour for the CLI
// but hides the question this probe asks).
//
// Usage: node spike/probe-tui-offline.mjs <session-id> <cache-dir> [dead-base]
import { openSession } from '../src/ui/session-view.mjs'
import { followSession } from '../src/connect/stream.mjs'
import { createRpc } from '../src/connect/rpc.mjs'
import { signCookie } from '../src/connect/credentials.mjs'
import { withReplay } from '../src/daemon/replay.mjs'

const [sessionId, cacheRoot, deadBase = 'http://127.0.0.1:9'] = process.argv.slice(2)
if (!sessionId || !cacheRoot) {
  console.error('usage: node spike/probe-tui-offline.mjs <session-id> <cache-dir> [dead-base]')
  process.exit(1)
}
const cookie = signCookie(new URL(deadBase).host)
const config = { details: {}, theme: {}, keybindings: {}, splitKeys: 'tmux', orientation: 'vertical' }
const follow = options => followSession({ base: deadBase, cookie, ...options })
await openSession({
  sessionId,
  BASE: deadBase,
  cookie,
  rpc: createRpc({ base: deadBase, cookie, timeoutMs: 2000 }),
  config,
  followSession: withReplay({ follow, cacheRoot }),
  openStream: undefined,
})

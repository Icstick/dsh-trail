// Preload shim for opaque-box TUI subprocess testing without node-pty.
// Loaded via `node --import <url>` by tui-runner.mjs.
const cols = Number(process.env.DSH_E2E_TTY_COLS || '100')
const rows = Number(process.env.DSH_E2E_TTY_ROWS || '30')

Object.defineProperty(process.stdout, 'isTTY', {
  value: true,
  configurable: true,
  writable: true,
})
Object.defineProperty(process.stdout, 'columns', {
  value: Number.isFinite(cols) && cols > 0 ? cols : 100,
  configurable: true,
  writable: true,
})
Object.defineProperty(process.stdout, 'rows', {
  value: Number.isFinite(rows) && rows > 0 ? rows : 30,
  configurable: true,
  writable: true,
})

Object.defineProperty(process.stdin, 'isTTY', {
  value: true,
  configurable: true,
  writable: true,
})
Object.defineProperty(process.stdin, 'isRaw', {
  value: false,
  configurable: true,
  writable: true,
})
Object.defineProperty(process.stdin, 'setRawMode', {
  value(flag) {
    process.stdin.isRaw = Boolean(flag)
    return process.stdin
  },
  configurable: true,
  writable: true,
})

if (typeof process.send === 'function') {
  process.channel?.unref?.()
  process.on('message', msg => {
    if (msg && msg.type === 'resize') {
      const nextCols = Number(msg.columns)
      const nextRows = Number(msg.rows)
      if (Number.isFinite(nextCols) && nextCols > 0) process.stdout.columns = nextCols
      if (Number.isFinite(nextRows) && nextRows > 0) process.stdout.rows = nextRows
      process.stdout.emit('resize')
    }
  })
  const disconnectIpc = () => {
    try {
      if (process.connected) process.disconnect()
    } catch {}
  }
  process.stdin.on('end', disconnectIpc)
  process.stdin.on('close', disconnectIpc)
  process.on('beforeExit', disconnectIpc)
}

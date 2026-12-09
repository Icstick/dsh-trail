// CLI `mcp` stdio command runner: stdout isolation, lazy client setup, and shutdown flush.
import process from 'node:process'
import { createClient } from '../api.mjs'
import { createConnectionManager } from '../connect/attach.mjs'
import { runMcpServer } from '../mcp/server.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('mcpCmd', {
  strayArgs: args => 'mcp 不接受额外位置参数：' + args,
})

export async function runMcp({
  rest,
  config,
  connectionOptions,
  doctorDeps,
  emitWarning,
  printError,
}) {
  if (rest.length > 0) {
    printError('dsh-trail: ' + LABELS.strayArgs(rest.join(' ')))
    process.exitCode = 1
    return
  }

  const mcpOutput = process.stdout
  const origConsoleLog = console.log
  const origConsoleInfo = console.info
  const origConsoleDebug = console.debug
  console.log = console.error
  console.info = console.error
  console.debug = console.error

  const mcpConn = createConnectionManager({
    ...connectionOptions,
    allowUnauthenticated: false,
    onWarning: emitWarning,
    onStdout: line => {
      const clean = stripTerminalControls(String(line ?? ''), { preserveNewlines: true })
      if (clean) process.stderr.write(clean + '\n')
    },
  })
  const client = createClient({ connectionManager: mcpConn })
  const onMcpExitCleanup = () => mcpConn.cleanup()
  process.on('exit', onMcpExitCleanup)

  let mcpFailed = false
  try {
    await runMcpServer({
      config,
      client,
      input: process.stdin,
      output: mcpOutput,
      log: emitWarning,
      doctorDeps,
    })
  } catch (error) {
    mcpFailed = true
    printError('dsh-trail: ' + (error?.message ?? error))
    process.exitCode = 1
  } finally {
    process.off('exit', onMcpExitCleanup)
    console.log = origConsoleLog
    console.info = origConsoleInfo
    console.debug = origConsoleDebug
    await client.close().catch(() => {})
  }

  if (process.stdout.writable && !process.stdout.destroyed && !process.stdout.writableEnded) {
    await new Promise(resolve => process.stdout.write('', () => resolve()))
  }
  if (process.stderr.writable && !process.stderr.destroyed && !process.stderr.writableEnded) {
    await new Promise(resolve => process.stderr.write('', () => resolve()))
  }
  process.exit(mcpFailed ? (process.exitCode || 1) : (process.exitCode ?? 0))
}

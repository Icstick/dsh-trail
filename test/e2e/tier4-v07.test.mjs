// Tier 4 E2E — dsh-trail v0.7.0 (Wave 1 Inbox & Focus Notify, Wave 2 Monitor Radar,
// Right Sidebar 4-Tab & Elastic Pruning, Wave 3 External Editor /code /changes /pin).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createClient } from 'dsh-trail'
import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnTui } from './harness/tui-runner.mjs'
import {
  visibleWidth,
  assertSymbolSafety,
  assertFrameBounds,
} from './harness/assertions.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function pollUntil(fn, { timeoutMs = 6000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await sleep(intervalMs)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`)
}

function makeTempGitRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const git = args => execFileSync('git', args, {
    cwd: dir,
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  git(['init', '-b', 'dev'])
  git(['config', 'user.email', 'e2e@local.invalid'])
  git(['config', 'user.name', 'E2E Runner'])
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'edited.mjs'), 'export const v = 1\n', 'utf8')
  git(['add', '.'])
  git(['commit', '-q', '-m', 'init'])
  fs.writeFileSync(path.join(dir, 'src', 'edited.mjs'), 'export const v = 2\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'untracked.txt'), 'scratch\n', 'utf8')
  return dir
}

// ---------------------------------------------------------------------------
// Scenario 1 — Wave 1: Global Pending Inbox + DECSET 1004 Unfocused Desktop Notify
// ---------------------------------------------------------------------------
test('v0.7 E2E Wave 1: background waterfall inbox, cancel clearing, /inbox in-place y settle, and DECSET 1004 notify', async t => {
  const host = await createLoopbackHost({ authMode: 'hmac' })
  const now = Date.now()
  host.seedSession({
    sessionId: 's-w1-main',
    title: 'Main Workspace',
    updatedAt: now,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Ready in main' }] } },
    ],
  })
  host.seedSession({
    sessionId: 's-w1-parent',
    title: 'Parent Orchestrator',
    updatedAt: now - 1000,
    running: true,
  })
  host.seedSession({
    sessionId: 's-w1-sub',
    title: 'Sub Worker',
    origin: 'subagent',
    updatedAt: now - 500,
    running: true,
  })

  host.setBehavior({
    onRpc: (method, _args, { state }) => {
      if (method === 'session/list') {
        const items = [...state.sessions.values()].map(s => ({
          sessionId: s.sessionId,
          running: s.running,
          cwd: s.cwd,
          origin: s.origin,
          ...(s.sessionId === 's-w1-sub' ? { parentSessionId: 's-w1-parent' } : {}),
          updatedAt: s.updatedAt,
          projections: { values: s.projections },
        }))
        return { items }
      }
      return undefined
    },
  })

  const tui = await spawnTui(['open', 's-w1-main'], {
    base: host.url,
    secret: host.secret,
    columns: 120,
    rows: 34,
    configToml: 'outerBorder = false\nnotifyOnBlur = true\nnotifyTurnThresholdMs = 50\nnotifyProtocol = "osc9"\n',
  })

  t.after(async () => {
    await tui.close().catch(() => {})
    await host.close().catch(() => {})
  })

  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Ready in main'),
    { timeoutMs: 8000, label: 'w1-init' },
  )

  // DECSET 1004 enabled on enter
  assert.ok(tui.getOutput().includes('\x1b[?1004h'), 'Screen.enter must enable DECSET 1004')

  // Background waterfall approval for subagent must NOT steal main focus, must show ⚖︎ 1
  host.queuePending({
    eventId: 'ev-sub-1',
    sessionId: 's-w1-sub',
    event: 'approval/request',
    request: { toolName: 'run_shell', reason: 'build target' },
  })
  const badgeFrame = await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('\u2696\uFE0E 1'),
    { timeoutMs: 6000, label: 'w1-badge-1' },
  )
  assert.equal(badgeFrame.plainRows.join('\n').includes('[授权]'), false, 'must NOT hijack main pane with pending card')
  assertSymbolSafety(badgeFrame.plainRows.join('\n'), { label: 'w1-badge-frame' })

  // Trigger a background prompt with pendingOnPrompt on s-w1-parent, verify ⚖︎ 2, then cancel it -> drops back to ⚖︎ 1
  const dshHome = path.join(tui.tmpDir, '.dsh')
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  const helperClient = createClient({ base: host.url })
  t.after(async () => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    await helperClient.close().catch(() => {})
  })
  await helperClient.connect()
  host.setBehavior({
    pendingOnPrompt: { event: 'approval/request', request: { toolName: 'write_file', reason: 'temp edit' } },
  })
  await helperClient.sendPrompt('s-w1-parent', 'Need approval then cancel')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('\u2696\uFE0E 2'),
    { timeoutMs: 6000, label: 'w1-badge-2' },
  )
  await helperClient.cancelSession('s-w1-parent')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('\u2696\uFE0E 1') && !frame.plainRows.join('\n').includes('\u2696\uFE0E 2'),
    { timeoutMs: 6000, label: 'w1-badge-cancel' },
  )

  // Open /inbox via Ctrl+B i, verify subagent/parent/tool/reason, press 'y' to settle in-place
  const inboxSeq = tui.getUpdateSeq()
  tui.sendKeys('\u0002i')
  const inboxFrame = await tui.waitForScreenFrame(
    frame => {
      const txt = frame.plainRows.join('\n')
      return txt.includes('跨会话待答收件箱')
        && txt.includes('Sub Worker')
        && txt.includes('Parent Orchestrator')
        && txt.includes('run_shell')
        && txt.includes('build target')
    },
    { fromSeq: inboxSeq, timeoutMs: 6000, label: 'w1-inbox-modal' },
  )
  assertSymbolSafety(inboxFrame.plainRows.join('\n'), { label: 'w1-inbox-modal' })

  const settleSeq = tui.getUpdateSeq()
  tui.sendKeys('y')
  await pollUntil(
    () => host.getRequests().some(r => r.rpcMethod === '$events/result' && r.args?.eventId === 'ev-sub-1'),
    { label: '$events/result for ev-sub-1' },
  )
  await tui.waitForScreenFrame(
    frame => !frame.plainRows.join('\n').includes('跨会话待答收件箱') && !frame.plainRows.join('\n').includes('\u2696\uFE0E 1'),
    { fromSeq: settleSeq, timeoutMs: 6000, label: 'w1-inbox-cleared' },
  )

  // Focus tracking & desktop notifications:
  // Blur (\x1b[O) -> pending approval emits OSC 9; long turn emits OSC 9; turn error emits OSC 9
  tui.sendKeys('\x1b[O')
  await sleep(60)
  const blurOutOffset = tui.getOutput().length

  const hasDesktopOsc9 = text => /\x1b\]9;(?!4;)/u.test(text)

  host.queuePending({
    eventId: 'ev-blur-1',
    sessionId: 's-w1-parent',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'blur notify check' },
  })
  await pollUntil(
    () => hasDesktopOsc9(tui.getOutput().slice(blurOutOffset)),
    { label: 'OSC 9 notification on unfocused pending' },
  )

  // Long turn completion (> 50ms) while blurred
  const longTurnOffset = tui.getOutput().length
  host.setBehavior({ pendingOnPrompt: null, turnError: null, turnDelayMs: 90, chunks: ['Long turn ok'] })
  tui.sendKeys('trigger long turn\r')
  await pollUntil(
    () => hasDesktopOsc9(tui.getOutput().slice(longTurnOffset)),
    { label: 'OSC 9 notification on unfocused long turn' },
  )

  // Error interruption while blurred
  const errTurnOffset = tui.getOutput().length
  host.setBehavior({ turnError: 'E2E failure interrupt', turnDelayMs: 5 })
  tui.sendKeys('trigger err turn\r')
  await pollUntil(
    () => hasDesktopOsc9(tui.getOutput().slice(errTurnOffset)),
    { label: 'OSC 9 notification on unfocused error interruption' },
  )

  // Refocus (\x1b[I) -> silent on new pending & long turn (only OSC 9;4; progress may appear)
  tui.sendKeys('\x1b[I')
  await sleep(60)
  const refocusedOffset = tui.getOutput().length
  host.queuePending({
    eventId: 'ev-focus-silent',
    sessionId: 's-w1-parent',
    event: 'approval/request',
    request: { toolName: 'read', reason: 'should be silent' },
  })
  host.setBehavior({ turnError: null, turnDelayMs: 80, chunks: ['Focused turn'] })
  tui.sendKeys('focused turn\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Focused turn'),
    { timeoutMs: 6000, label: 'w1-focused-turn-done' },
  )
  assert.equal(
    hasDesktopOsc9(tui.getOutput().slice(refocusedOffset)),
    false,
    'focused terminal must mute OSC 9 desktop notifications',
  )

  // Quit cleanly and verify ?1004l
  tui.sendKeys('\u0004')
  await tui.waitForExit(5000)
  assert.ok(tui.getOutput().includes('\x1b[?1004l'), 'Screen.exit must disable DECSET 1004')
})

// ---------------------------------------------------------------------------
// Scenario 2 — Wave 2: Parallel Monitor Radar (/monitor, /split monitor, cap <= 8)
// ---------------------------------------------------------------------------
test('v0.7 E2E Wave 2: /monitor, /split monitor Master-Detail switch/filter, and <= 8 watcher cap', async t => {
  const host = await createLoopbackHost({ authMode: 'hmac' })
  const now = Date.now()
  host.seedSession({ sessionId: 's-m-main', title: 'Monitor Main', updatedAt: now, running: false })
  host.seedSession({ sessionId: 's-m-parent', title: 'Alpha Parent', updatedAt: now - 500, running: true })
  host.seedSession({ sessionId: 's-m-child', title: 'Beta Child', origin: 'subagent', updatedAt: now - 400, running: true })
  for (let i = 0; i < 10; i += 1) {
    host.seedSession({ sessionId: `s-m-extra-${i}`, title: `Extra Run ${i}`, updatedAt: now - 1000 - i * 100, running: true })
  }

  host.setBehavior({
    onRpc: (method, _args, { state }) => {
      if (method === 'session/list') {
        const items = [...state.sessions.values()].map(s => ({
          sessionId: s.sessionId,
          running: s.running,
          cwd: s.cwd,
          origin: s.origin,
          ...(s.sessionId === 's-m-child' ? { parentSessionId: 's-m-parent' } : {}),
          updatedAt: s.updatedAt,
          projections: { values: s.projections },
        }))
        return { items }
      }
      return undefined
    },
  })

  const tui = await spawnTui(['open', 's-m-main'], {
    base: host.url,
    secret: host.secret,
    columns: 120,
    rows: 34,
    configToml: 'outerBorder = false\n',
  })

  t.after(async () => {
    await tui.close().catch(() => {})
    await host.close().catch(() => {})
  })

  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Monitor Main'),
    { timeoutMs: 8000, label: 'w2-init' },
  )

  // Open fullscreen /monitor -> verify parent-child subagent tree & <= 8 background mux watchers
  const monSeq = tui.getUpdateSeq()
  tui.sendKeys('/monitor\r')
  const monFrame = await tui.waitForScreenFrame(
    frame => {
      const txt = frame.plainRows.join('\n')
      return txt.includes('并行监控') && txt.includes('Alpha Parent') && txt.includes('Beta Child')
    },
    { fromSeq: monSeq, timeoutMs: 8000, label: 'w2-fullscreen-monitor' },
  )
  assert.ok(monFrame.plainRows.join('\n').includes('╰─'), 'subagent child renders tree branch under parent')
  assertSymbolSafety(monFrame.plainRows.join('\n'), { label: 'w2-monitor-frame' })

  await sleep(150)
  const followOpens = host.getRequests().filter(
    r => r.kind === 'ws-open' && r.endpoint === 'session/follow' && r.args?.request?.address?.sessionId !== 's-m-main',
  )
  assert.ok(followOpens.length <= 8, `background monitor watchers must stay <= 8, got ${followOpens.length}`)

  // Filter with '/' preserving parent Alpha Parent when child Beta Child matches
  const filtSeq = tui.getUpdateSeq()
  tui.sendKeys('/Beta Child')
  await tui.waitForScreenFrame(
    frame => {
      const txt = frame.plainRows.join('\n')
      return txt.includes('Alpha Parent') && txt.includes('Beta Child') && !txt.includes('Extra Run 0')
    },
    { fromSeq: filtSeq, timeoutMs: 6000, label: 'w2-filter-preserves-parent' },
  )
  tui.sendKeys('\x1b') // clear filter
  tui.sendKeys('q') // close fullscreen /monitor

  // Open /split monitor -> Master-Detail Enter switches paired session pane while keeping monitor open
  const splitMonSeq = tui.getUpdateSeq()
  tui.sendKeys('/split monitor\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('并行监控') && frame.plainRows.join('\n').includes('Monitor Main'),
    { fromSeq: splitMonSeq, timeoutMs: 6000, label: 'w2-split-monitor' },
  )

  // Filter to Alpha Parent, confirm filter input, then press Enter to retarget paired pane
  tui.sendKeys('/Alpha Parent\r')
  await sleep(60)
  const switchSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Alpha Parent') && frame.plainRows.join('\n').includes('并行监控'),
    { fromSeq: switchSeq, timeoutMs: 6000, label: 'w2-master-detail-switch' },
  )
})

// ---------------------------------------------------------------------------
// Scenario 3 — Right Sidebar: 4-tab bar, dynamic blocks, elastic maxRows & narrow resize
// ---------------------------------------------------------------------------
test('v0.7 E2E Sidebar: 4-tab header, pending/parallel/recent/git dirty, elastic maxRows pruning & narrow hide', async t => {
  const repoDir = makeTempGitRepo('dsh-e2e-v07-sb-')
  const host = await createLoopbackHost({ authMode: 'hmac' })
  const now = Date.now()
  host.seedSession({
    sessionId: 's-sb-main',
    title: 'Sidebar Main',
    cwd: repoDir,
    updatedAt: now,
    events: [
      {
        seq: 1,
        type: 'tool/call',
        data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'src/edited.mjs', old_string: 'v = 1', new_string: 'v = 2' } },
      },
      { seq: 2, type: 'tool/result', data: { callId: 'c1', isError: false } },
      {
        seq: 3,
        type: 'agent/inbox/spliced',
        data: { inserted: [{ content: [{ type: 'text', text: '[work-state]\ngoal: 完善侧边栏\nnext: 验收发布' }] }] },
      },
    ],
  })
  host.seedSession({
    sessionId: 's-sb-worker',
    title: 'BG Worker',
    cwd: repoDir,
    updatedAt: now - 500,
    running: true,
  })

  const tui = await spawnTui(['open', 's-sb-main'], {
    base: host.url,
    secret: host.secret,
    columns: 132,
    rows: 40,
    configToml: 'outerBorder = false\nartPack = "atelier"\nasciiArt = true\n',
  })

  t.after(async () => {
    await tui.close().catch(() => {})
    await host.close().catch(() => {})
    fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  host.queuePending({
    eventId: 'ev-sb-1',
    sessionId: 's-sb-worker',
    event: 'approval/request',
    request: { toolName: 'bash', reason: 'check status' },
  })

  const wideFrame = await tui.waitForScreenFrame(
    frame => {
      const txt = frame.plainRows.join('\n')
      return txt.includes('◎总览')
        && txt.includes('◉并行')
        && txt.includes('📁文件')
        && txt.includes('⎇Git')
        && txt.includes('待答')
        && txt.includes('近期改动')
        && txt.includes('edited.mjs')
        && txt.includes('dev (M1 ?1)')
    },
    { timeoutMs: 8000, label: 'w3-sidebar-wide' },
  )
  assertSymbolSafety(wideFrame.plainRows.join('\n'), { label: 'sidebar-wide' })

  // Resize shorter (132x16) -> high-priority blocks survive, frame fits within 16 rows
  const shortSeq = tui.getUpdateSeq()
  tui.resize(132, 16)
  const shortFrame = await tui.waitForScreenFrame(
    frame => frame.viewportRows === 16 && frame.plainRows.join('\n').includes('待答'),
    { fromSeq: shortSeq, columns: 132, rows: 16, timeoutMs: 6000, label: 'sidebar-short' },
  )
  assertFrameBounds(shortFrame.rows.join('\r\n'), 132, 16, 'sidebar-short')

  // Resize narrow (96x28) -> sidebar hides cleanly
  const narrowSeq = tui.getUpdateSeq()
  tui.resize(96, 28)
  const narrowFrame = await tui.waitForScreenFrame(
    frame => frame.viewportRows === 28 && !frame.plainRows.join('\n').includes('◎总览'),
    { fromSeq: narrowSeq, columns: 96, rows: 28, timeoutMs: 6000, label: 'sidebar-narrow' },
  )
  assert.ok(narrowFrame.plainRows.every(r => visibleWidth(r) <= 96))
})

// ---------------------------------------------------------------------------
// Scenario 4 — Wave 3: External Editor (Ctrl+X Ctrl+E), /code, /changes, /pin
// ---------------------------------------------------------------------------
test('v0.7 E2E Wave 3: Ctrl+X Ctrl+E external editor, /code OSC52 copy, /changes -> /git diff, and /pin cycling', async t => {
  const repoDir = makeTempGitRepo('dsh-e2e-v07-w3-')
  const editorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-v07-ed-'))
  const mockEditorScript = path.join(editorDir, 'mock-editor.mjs')
  fs.writeFileSync(
    mockEditorScript,
    `import fs from 'node:fs'\nconst file = process.argv[2]\nfs.writeFileSync(file, 'Prompt from external editor\\r\\n', 'utf8')\n`,
    'utf8',
  )

  const host = await createLoopbackHost({ authMode: 'hmac' })
  const now = Date.now()
  host.seedSession({
    sessionId: 's-w3-a',
    title: 'Wave3 Alpha',
    cwd: repoDir,
    updatedAt: now,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Write snippet' }] } },
      {
        seq: 2,
        type: 'assistant/message',
        data: { message: { role: 'assistant', content: [{ type: 'text', text: '```js\nconst w3Copy = 99;\n```' }] } },
      },
      {
        seq: 3,
        type: 'tool/call',
        data: { callId: 'c1', name: 'edit_file', arguments: { file_path: 'src/edited.mjs', old_string: 'v = 1', new_string: 'v = 2' } },
      },
      { seq: 4, type: 'tool/result', data: { callId: 'c1', isError: false } },
    ],
  })
  host.seedSession({
    sessionId: 's-w3-b',
    title: 'Wave3 Beta',
    cwd: repoDir,
    updatedAt: now - 1000,
    events: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'Beta session ready' }] } },
    ],
  })

  const tui = await spawnTui(['open', 's-w3-a'], {
    base: host.url,
    secret: host.secret,
    columns: 120,
    rows: 34,
    configToml: 'outerBorder = false\n',
    env: {
      VISUAL: `"${process.execPath}" "${mockEditorScript}"`,
      DSH_TRAIL_PINS: path.join(editorDir, 'pins.json'),
    },
  })

  t.after(async () => {
    await tui.close().catch(() => {})
    await host.close().catch(() => {})
    fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    fs.rmSync(editorDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('const w3Copy = 99;'),
    { timeoutMs: 8000, label: 'w3-init' },
  )

  // 1. Ctrl+X Ctrl+E invokes mock $VISUAL editor and refills composer
  const edSeq = tui.getUpdateSeq()
  tui.sendKeys('\u0018\u0005')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Prompt from external editor'),
    { fromSeq: edSeq, timeoutMs: 8000, label: 'w3-external-editor-refill' },
  )
  // Clear draft before running slash commands
  tui.sendKeys('\u0003')
  await sleep(50)

  // 2. /code opens list-layer and Enter copies via OSC52
  const codeSeq = tui.getUpdateSeq()
  tui.sendKeys('/code\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('代码块索引') && frame.plainRows.join('\n').includes('const w3Copy = 99;'),
    { fromSeq: codeSeq, timeoutMs: 6000, label: 'w3-code-list' },
  )
  const copyOffset = tui.getOutput().length
  tui.sendKeys('\r')
  await tui.waitForText('已复制代码块', { fromOffset: copyOffset })
  assert.ok(
    tui.getOsc52().some(item => item.text.includes('const w3Copy = 99;')),
    'OSC52 must carry copied code block from /code',
  )

  // 3. /changes opens edited files list and Enter opens /git diff for src/edited.mjs
  const chSeq = tui.getUpdateSeq()
  tui.sendKeys('/changes\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('文件改动索引') && frame.plainRows.join('\n').includes('src/edited.mjs'),
    { fromSeq: chSeq, timeoutMs: 6000, label: 'w3-changes-list' },
  )
  const diffSeq = tui.getUpdateSeq()
  tui.sendKeys('\r')
  await tui.waitForScreenFrame(
    frame => {
      const txt = frame.plainRows.join('\n')
      return txt.includes('Diff: src/edited.mjs') && txt.includes('export const v = 2')
    },
    { fromSeq: diffSeq, timeoutMs: 8000, label: 'w3-changes-git-diff' },
  )
  // Close diff -> back to git list -> close git panel
  tui.sendKeys('\x1b')
  await sleep(40)
  tui.sendKeys('q')
  await sleep(60)

  // 4. /pin s-w3-a, switch to s-w3-b, /pin s-w3-b, then Ctrl+B ] cycles back to s-w3-a
  const pinAOffset = tui.getOutput().length
  tui.sendKeys('/pin\r')
  await tui.waitForText('已置顶会话', { fromOffset: pinAOffset })

  const sessSeq = tui.getUpdateSeq()
  tui.sendKeys('/sessions\r')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('★ Wave3 Alpha') && frame.plainRows.join('\n').includes('Wave3 Beta'),
    { fromSeq: sessSeq, timeoutMs: 6000, label: 'w3-sessions-pin-badge' },
  )
  tui.sendKeys('/Wave3 Beta')
  await sleep(40)
  tui.sendKeys('\r') // exit filter? Wait: Enter on list-layer executes onEnter on filtered row!
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('Beta session ready'),
    { timeoutMs: 6000, label: 'w3-switched-to-beta' },
  )

  const pinBOffset = tui.getOutput().length
  tui.sendKeys('/pin\r')
  await tui.waitForText('已置顶会话', { fromOffset: pinBOffset })

  const cycleSeq = tui.getUpdateSeq()
  tui.sendKeys('\u0002]')
  await tui.waitForScreenFrame(
    frame => frame.plainRows.join('\n').includes('const w3Copy = 99;'),
    { fromSeq: cycleSeq, timeoutMs: 6000, label: 'w3-pin-cycle-next' },
  )
})

#!/usr/bin/env node
// dsh-trail: attach to a running DSH Host from any terminal.
import process from 'node:process'
import { createRpc } from './connect/rpc.mjs'
import { followSession, openStream } from './connect/stream.mjs'
import { signCookie, signCookieFromFile, homeDir } from './connect/credentials.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, resolveHost, cookiePathFor, probeHost, CONFIG_FILE, CONFIG_DIR, sampleConfig } from './config.mjs'
import { createTunnel } from './connect/tunnel.mjs'
import { randomUUID } from 'node:crypto'
import { createSessionState } from './session/store.mjs'
import { renderEvent, renderUserText } from './render/text.mjs'
import { Screen } from './ui/screen.mjs'
import { buildLines, statusBar, popupLines, completionLines } from './ui/view.mjs'
import { createLayers } from './ui/layers.mjs'
import { createKeymap } from './ui/keymap.mjs'
import { createBottom } from './ui/bottom.mjs'
import { completionFor, applyCompletion } from './ui/commands.mjs'
import { createTheme } from './ui/theme.mjs'
import { createPending, pendingLines, isApproval } from './session/pending.mjs'
import { createDetails, CATEGORIES, LEVELS } from './ui/detail.mjs'

const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const BOOLEAN_FLAGS = new Set(['--probe', '--force'])
const positional = argv.filter((value, index) =>
  !value.startsWith('--')
  && !(index > 0 && argv[index - 1]?.startsWith('--') && !BOOLEAN_FLAGS.has(argv[index - 1])))

let config = { hosts: [], base: 'http://127.0.0.1:2830', details: {} }
let configError = null
try { config = loadConfig() } catch (error) { configError = String(error.message) }

const hostName = flag('--host')
const hostEntry = hostName === undefined && config.hosts.length === 0
  ? { base: process.env.DSH_TUI_BASE ?? config.base }
  : resolveHost(config, hostName)

let tunnel = null
if (hostEntry.ssh) {
  tunnel = createTunnel({
    ssh: hostEntry.ssh,
    localPort: Number(hostEntry.ssh_local_port ?? new URL(hostEntry.base).port),
    remotePort: Number(hostEntry.ssh_remote_port ?? 3080),
  })
  try { await tunnel.ready } catch (error) { console.error('dsh-trail: ' + error.message); process.exit(1) }
  process.on('exit', () => tunnel?.stop())
}

let resolvedBase = process.env.DSH_TUI_BASE ?? hostEntry.base ?? config.base
if (argv.includes('--probe')) {
  const found = await probeHost()
  if (!found) {
    console.error('dsh-trail: 没有 Host 应答（试过 2830 / 19387 / 38080）')
    process.exit(1)
  }
  resolvedBase = found
}
const BASE = resolvedBase
const authority = hostEntry.authority ?? new URL(BASE).host
const cookieFile = flag('--cookie-file')
  ?? (process.env.DSH_TUI_COOKIE_FILE)
  ?? cookiePathFor(hostEntry)
const cookie = cookieFile ? signCookieFromFile(cookieFile) : signCookie(authority)
const rpc = createRpc({ base: BASE, cookie, authority })

const [command, ...rest] = positional
const titleOf = item => {
  const raw = item.projections?.values?.title
  const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
  return text || '(untitled)'
}
const shortAge = timestamp => {
  if (!timestamp) return ''
  const minutes = Math.floor((Date.now() - timestamp) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

function usage() {
  console.log('dsh-trail <command>')
  console.log('  list                     list sessions on ' + BASE)
  console.log('  tail <sessionId> [n]     print history, then follow live')
  console.log('  open <sessionId>         full-screen view (q quit, PgUp/PgDn scroll, G bottom)')
  console.log('  where                    show host, config, tunnel and credential source')
  console.log('  init [--force]           write a sample ~/.dsh-trail/config.toml')
  console.log('  --host <name>            pick a [[hosts]] entry from the config')
}

async function open(sessionId, secondId) {
  if (!sessionId) throw new Error('open needs a sessionId')
  if (!process.stdout.isTTY) throw new Error('open needs a real terminal; use tail when piping')
  const pending = createPending()
  const details = createDetails(config.details)
  const theme = createTheme(config.theme)
  const screen = new Screen()
  const makePane = id => ({
    sessionId: id,
    state: createSessionState(),
    extra: { connected: false, running: false, note: '', queueSize: 0 },
    controller: new AbortController(),
    scroll: 0,
  })
  const panes = [makePane(sessionId)]
  if (secondId) panes.push(makePane(secondId))
  let focus = 0
  let split = panes.length > 1
  let orientation = 'vertical'
  let prefix = false
  let state = panes[0].state
  let extra = panes[0].extra
  const ui = { input: '', steer: false, clientId: null, completions: [], completionIndex: 0, completionsKind: 'command', popupOverride: null }

  // One stack for everything that floats above the composer. Heights come from
  // the stack, not from subtracting each panel by hand.
  const keymap = createKeymap(config.keybindings ?? {})
  const layers = createLayers()
  layers.push({ id: 'trajectory', lines: () => ui.popupOverride ?? [] })
  layers.push({ id: 'pending', lines: () => pendingLines(pending) })
  layers.push({ id: 'completion', lines: () => completionLines(ui) })
  /** `@` paths: list the current directory (and its subdirectories) matching the tail. */
  const fileCompletions = raw => {
    const expanded = raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw
    const dir = expanded.endsWith('/') || expanded.endsWith('\\') || expanded === '' ? (expanded || '.') : path.dirname(expanded)
    const stem = expanded.endsWith('/') || expanded.endsWith('\\') || expanded === '' ? '' : path.basename(expanded)
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.name.toLowerCase().startsWith(stem.toLowerCase()))
        .slice(0, 12)
        .map(entry => {
          const joined = path.join(dir, entry.name)
          const shown = joined.startsWith(os.homedir()) ? '~' + joined.slice(os.homedir().length) : joined
          return {
            text: entry.name + (entry.isDirectory() ? '/' : ''),
            description: entry.isDirectory() ? '目录' : '文件',
            replace: '@' + shown + (entry.isDirectory() ? path.sep : ' '),
          }
        })
    } catch { return [] }
  }

  const refreshCompletions = () => {
    if (ui.input.startsWith('@')) {
      ui.completionsKind = 'file'
      ui.completions = fileCompletions(ui.input.slice(1))
      if (ui.completionIndex >= ui.completions.length) ui.completionIndex = 0
      return
    }
    ui.completionsKind = 'command'
    ui.completions = completionFor(ui.input)
    if (ui.completionIndex >= ui.completions.length) ui.completionIndex = 0
  }

  /** Swap what the focused pane is watching, keeping its slot in the layout. */
  const openInPane = pane => sessionId => {
    pane.controller.abort()
    pane.controller = new AbortController()
    pane.sessionId = sessionId
    pane.state = createSessionState()
    pane.extra = { connected: false, running: false, note: '', queueSize: 0 }
    pane.scroll = 0
    startPane(pane)
  }
  const noteTimer = () => { setTimeout(() => { extra.note = ''; redraw() }, 2500) }

  let redrawQueued = false
  const requestRedraw = () => {
    if (redrawQueued) return
    redrawQueued = true
    setImmediate(() => { redrawQueued = false; redraw() })
  }

  const setFocus = index => {
    focus = index
    state = panes[focus].state
    extra = panes[focus].extra
    ui.input = ''
    requestRedraw()
  }

  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => requestRedraw() })

  const redraw = () => {
    const width = screen.size().columns
    const visible = split ? panes : [panes[focus]]
    const each = Math.max(20, Math.floor((width - (visible.length - 1)) / visible.length))
    const rendered = visible.map(pane => ({
      lines: buildLines(pane.state, { width: each, details: details.values, theme }),
      status: statusBar(pane.state, pane.extra) + (pane === panes[focus] ? ' ◀' : ''),
      scroll: pane.scroll ?? 0,
    }))
    const prefixLabel = keymap.label('app:prefix')
    const hint = prefix
      ? '  [' + prefixLabel + ' … w 焦点 · o 分屏 · z 全屏 · | 左右 · - 上下 · x 关格 · Esc 取消]'
      : (panes.length > 1 ? '  [' + prefixLabel + ' 前缀]' : '')
    screen.drawPanes({
      panes: rendered,
      orientation,
      input: ui.input,
      prompt: ui.steer ? '⇢ ' : '❯ ',
      composing: ui.steer,
      layerLines: layers.lines(),
      status: statusBar(state, extra) + (panes.length > 1 ? ' ◀' : '') + hint,
    })
  }

  const settlePending = async (outcome) => {
    const item = pending.first
    if (!item) return
    if (!ui.clientId) { extra.note = '事件流还没就绪'; noteTimer(); requestRedraw(); return }
    try {
      await rpc('$events/result', { clientId: ui.clientId, eventId: item.eventId, outcome })
      pending.remove(item.eventId)
      extra.note = outcome.kind === 'result' ? '已提交' : '已交给别的客户端'
    } catch (error) {
      extra.note = '提交失败：' + String(error?.message ?? error).slice(0, 50)
    }
    noteTimer(); requestRedraw()
  }

  const answerApproval = async decision => {
    const item = pending.first
    if (!item) return
    await settlePending({ kind: 'result', value: decision })
  }

  const answerPending = async () => {
    const item = pending.first
    if (!item) return
    const question = item.questions[0] ?? {}
    const selected = [...item.selected]
    if (selected.length === 0) { extra.note = '先按数字选一项'; noteTimer(); requestRedraw(); return }
    await settlePending({ kind: 'result', value: { answers: [{ id: question.id, selected }] } })
  }

  const submit = async () => {
    if (ui.completionsKind === 'session' && ui.completions.length > 0) {
      const picked = ui.completions[ui.completionIndex]
      ui.completions = []
      ui.input = ''
      openInPane(panes[focus])(picked.sessionId)
      extra.note = '已切换到 ' + picked.description
      noteTimer(); redraw(); return
    }
    const raw = ui.input.trim()
    if (!raw) return
    ui.input = ''
    ui.completions = []
    let text = raw
    let mode = ui.steer ? 'steer' : 'queue'
    if (raw === '/steer') { ui.steer = true; extra.note = '插话模式：回车插入当前轮，Esc 退出'; noteTimer(); redraw(); return }
    if (raw.startsWith('/steer ')) { mode = 'steer'; text = raw.slice(7).trim() }
    if (text === '/quit' || text === '/exit') { restore(); process.exit(0) }
    if (text === '/trajectory' || text === '/traj') {
      const outline = state.projections?.turnOutline ?? []
      const stats = state.projections?.sessionStats ?? {}
      const seconds = ms => (Math.round((ms ?? 0) / 100) / 10).toFixed(1) + 's'
      const panel = ['轨迹 · ' + (stats.turns ?? outline.length) + ' 轮 · ' + (stats.steps ?? '?') + ' 步 · LLM '
        + seconds(stats.llmMs) + ' · 工具 ' + seconds(stats.toolMs)]
      for (const item of outline.slice(-6)) {
        const prompt = String(item.prompt ?? '').replace(/\s+/gu, ' ').trim().slice(0, 56)
        panel.push('  #' + item.turn + '  ' + prompt)
      }
      if (outline.length === 0) panel.push('  这个会话还没有轮次记录')
      ui.popupOverride = panel
      extra.note = 'Esc 关闭'
      noteTimer(); redraw(); return
    }
    if (text === '/model') {
      const selection = state.projections?.modelSelection
      const current = selection?.next ?? selection?.lastUsed
      const usage = state.projections?.tokenUsage
      extra.note = current
        ? current.provider + '/' + current.model + (current.reasoningEffort ? ' · ' + current.reasoningEffort : '')
          + (usage ? ' · out ' + usage.outputTokens : '')
        : '这个会话还没有选过模型'
      noteTimer(); redraw(); return
    }
    if (text === '/sessions' || text.startsWith('/sessions ')) {
      const query = text.slice(9).trim()
      try {
        // Host-side session search is disabled in this deployment, so filter here.
        const result = await rpc('session/list', { _request: {} })
        const titleOf = item => {
          const raw = item.projections?.values?.title
          const text2 = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
          return text2 || '(untitled)'
        }
        const needle = query.toLowerCase()
        const items = (result?.items ?? [])
          .filter(item => !needle || titleOf(item).toLowerCase().includes(needle))
          .slice(0, 8)
        ui.completions = items.map(item => ({
          text: titleOf(item).slice(0, 40),
          description: String(item.sessionId).replace('session-', '').slice(0, 8),
          replace: '',
          sessionId: item.sessionId,
        }))
        ui.completionsKind = 'session'
        ui.completionIndex = 0
        extra.note = items.length > 0 ? 'Enter 打开选中的会话' : '没有匹配的会话'
      } catch (error) {
        extra.note = '搜索失败：' + String(error?.message ?? error).slice(0, 50)
      }
      noteTimer(); redraw(); return
    }
    if (text === '/help') { extra.note = 'Enter 发送 · /steer 插话 · /details 三档 · Ctrl+C 取消 · Ctrl+D 退出'; noteTimer(); redraw(); return }
    if (text === '/details' || text.startsWith('/details ')) {
      const parts = text.split(/\s+/u).slice(1)
      if (parts.length === 0) {
        extra.note = details.describe()
      } else if (parts.length === 1) {
        const category = parts[0]
        extra.note = CATEGORIES.includes(category)
          ? category + ' 当前 ' + details.get(category) + '（可选：' + LEVELS[category].join(' / ') + '）'
          : '未知类别：' + category + '（' + CATEGORIES.join(' ') + '）'
      } else {
        const failure = details.set(parts[0], parts[1])
        extra.note = failure ?? (parts[0] + '=' + parts[1])
      }
      noteTimer(); redraw(); return
    }
    if (mode === 'steer') ui.steer = false
    redraw()
    try {
      const receipt = await rpc('session/prompt', { request: {
        sessionId: panes[focus].sessionId, requestId: randomUUID(), mode, content: [{ type: 'text', text }],
      } })
      extra.note = mode === 'steer' ? '已插话' : (extra.running ? '已排队' : '已发送')
      void refreshQueue(panes[focus])
      if (receipt && receipt.accepted === false) extra.note = 'Host 未接受'
    } catch (error) {
      extra.note = '发送失败：' + String(error.message).slice(0, 60)
    }
    noteTimer()
    redraw()
  }

  const cancel = async () => {
    if (!extra.running) { extra.note = '当前没有在跑的回合'; noteTimer(); redraw(); return }
    try { await rpc('session/cancel', { request: { sessionId: panes[focus].sessionId } }); extra.note = '已请求取消'; }
    catch (error) { extra.note = '取消失败：' + String(error.message).slice(0, 50) }
    noteTimer(); redraw()
  }

  let finished = false
  const restore = () => {
    if (finished) return
    finished = true
    try { process.stdin.setRawMode(false) } catch {}
    process.stdin.pause()
    screen.exit()
  }
  screen.enter()
  screen.onResize = redraw
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding('utf8')
  const loadOlder = async pane => {
    if (pane.loadingOlder || !pane.state.hasMore) return
    pane.loadingOlder = true
    try {
      const oldest = pane.state.events[0]?.seq
      const page = await rpc('session/page', { request: {
        address: { kind: 'session', sessionId: pane.sessionId },
        ...(oldest === undefined ? {} : { beforeSeq: oldest }),
        maxMessages: 60,
      } })
      const records = (page?.records ?? []).map(record => record.event ?? record)
      const added = pane.state.prepend(records)
      pane.state.setHasMore(page?.hasMore ?? false)
      pane.scroll += added
      pane.extra.note = added > 0 ? '载入 ' + added + ' 条更早' : '没有更早的记录了'
    } catch (error) {
      pane.extra.note = '载入失败：' + String(error?.message ?? error).slice(0, 40)
    } finally {
      pane.loadingOlder = false
      requestRedraw()
    }
  }

  // Positive lines = look further back (bigger distance from the bottom).
  const scrollBy = lines => {
    const pane = panes[focus]
    const visibleIndex = split ? focus : 0
    const paneRows = screen.paneTotals?.[visibleIndex] ?? screen.lastTotal ?? 0
    const max = Math.max(0, paneRows - (screen.lastBody ?? 1))
    pane.scroll = Math.min(max, Math.max(0, (pane.scroll ?? 0) + lines))
    if (pane.scroll >= max && pane.state.hasMore) void loadOlder(pane)
    redraw()
  }
  const toggleOption = index => {
    const item = pending.first
    const option = item?.questions?.[0]?.options?.[index - 1]
    if (!option) return
    if (item.selected.has(option.label)) item.selected.delete(option.label)
    else { item.selected.clear(); item.selected.add(option.label) }
    requestRedraw()
  }
  let pasting = false
  process.stdin.on('data', chunk => {
    for (const key of chunk.match(/\x1b\[200~|\x1b\[201~|\x1b\[<[0-9;]+[Mm]|\x1b\[[0-9;~]*[A-Za-z~]|[\s\S]/gu) ?? []) {
      if (key === '\u001b[200~') { pasting = true; continue }
      if (key === '\u001b[201~') { pasting = false; continue }
      if (pasting) {
        if (key === '\r' || key === '\n') ui.input += '\n'
        else if (key.charCodeAt(0) >= 0x20) ui.input += key
        refreshCompletions(); redraw(); continue
      }
      if (key === '\u0004') { restore(); process.exit(0) }
      if (pending.first) {
        if (isApproval(pending.first.event)) {
          if (key === 'y' || key === 'Y') { void answerApproval('allowed-once'); continue }
          if (key === 'n' || key === 'N') { void answerApproval('rejected'); continue }
        } else {
          if (/^[1-9]$/u.test(key)) { toggleOption(Number(key)); continue }
          if (key === '\r' || key === '\n') { void answerPending(); continue }
        }
        if (key === '\u001b' || key === '\u0003') { void settlePending({ kind: 'next' }); continue }
        continue
      }
      if (config.splitKeys === 'alt' && /\u001b\[1;3[ABCD]/.test(key)) {
        setFocus((focus + 1) % panes.length); continue
      }
      if (key === '\u0002') { prefix = !prefix; requestRedraw(); continue }
      if (prefix) {
        prefix = false
        if (key === 'w') setFocus((focus + 1) % panes.length)
        else if (key === 'o') { if (panes.length > 1) split = !split; else { extra.note = '没有第二个会话：open <会话1> <会话2>'; noteTimer() } }
        else if (key === 'z') { split = !split }
        else if (key === '-' || key === '"') { orientation = 'horizontal'; split = panes.length > 1 }
        else if (key === '|' || key === '\\' || key === '%') { orientation = 'vertical'; split = panes.length > 1 }
        else if (key === 'x') {
          if (panes.length <= 1) { extra.note = '只剩一格了'; noteTimer() }
          else {
            const [closed] = panes.splice(focus, 1)
            closed.controller.abort()
            focus = Math.min(focus, panes.length - 1)
            state = panes[focus].state
            extra = panes[focus].extra
            ui.input = ''
            if (panes.length === 1) split = false
          }
        }
        requestRedraw()
        continue
      }
      if (key === '\u000f') {
        const levels = LEVELS.toolCall
        const next = levels[(levels.indexOf(details.get('toolCall')) + 1) % levels.length]
        details.set('toolCall', next)
        extra.note = 'toolCall=' + next
        noteTimer(); requestRedraw(); continue
      }
      // Composer owns input, undo, paste and plain text from here on.
      if (bottom.handleKey(key, {
        onSubmit: () => void submit(),
        onLayerChange: () => { prefix = false },
      })) { refreshCompletions(); redraw(); continue }
      if (key === '\u0003') { void cancel(); continue }
      // Shift+Enter: kitty CSI-u, xterm modifyOtherKeys, and the legacy ESC-CR form.
      if (key === '\u001b[13;2u' || key === '\u001b[27;2;13~' || key === '\u001b\r') {
        ui.input += '\n'; refreshCompletions(); redraw(); continue
      }
      if (key === '\r' || key === '\n') { void submit(); continue }
      if (key === '\u007f' || key === '\b') { ui.input = ui.input.slice(0, -1); refreshCompletions(); redraw(); continue }
      if (key === '\u0015') { ui.input = ''; refreshCompletions(); redraw(); continue }
      if (key === '\t' && ui.completions.length > 0) {
        ui.input = applyCompletion(ui.input, ui.completions[ui.completionIndex])
        refreshCompletions()
        redraw(); continue
      }
      if ((key === '\u001b[A' || key === '\u001b[B') && ui.completions.length > 0) {
        const step = key === '\u001b[A' ? -1 : 1
        const size = ui.completions.length
        ui.completionIndex = (ui.completionIndex + step + size) % size
        redraw(); continue
      }
      if (key === '\u001b') {
        if (ui.popupOverride) { ui.popupOverride = null; redraw(); continue }
        if (ui.completions.length > 0) { ui.completions = []; redraw(); continue }
        if (ui.steer) { ui.steer = false; redraw() }
        continue
      }
      const mouse = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/u.exec(key)
      if (mouse) {
        const button = Number(mouse[1])
        if (button === 64) scrollBy(3)
        else if (button === 65) scrollBy(-3)
        continue
      }
      if (key === '\u001b[5~') { scrollBy(10); continue }
      if (key === '\u001b[6~') { scrollBy(-10); continue }
      if (key === '\u001b[A') { scrollBy(1); continue }
      if (key === '\u001b[B') { scrollBy(-1); continue }
      if (key === '\u001b[F' || key === '\u001b[4~') { panes[focus].scroll = 0; redraw(); continue }
      if (key === '\u001b[H' || key === '\u001b[1~') { scrollBy(1e9); continue }
      if (key.charCodeAt(0) < 0x20) continue
      // A slash command already starts with "/"; typing the slash again while the
      // command name is still being typed must not produce "//trajectory".
      if (key === '/' && ui.input.startsWith('/') && !ui.input.includes(' ')) continue
      ui.input += key
      refreshCompletions()
      redraw()
    }
  })
  const controller = new AbortController()
  const stop = () => { try { restore() } catch {} process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const refreshQueue = async pane => {
    try {
      const state2 = await rpc('session/state', { request: { sessionId: pane.sessionId } })
      pane.extra.queueSize = state2?.queue?.length ?? 0
      requestRedraw()
    } catch { /* status bar only; a failed probe must not disturb the view */ }
  }

  const startPane = pane => {
    void (async () => {
      try {
        for await (const frame of followSession({ base: BASE, cookie, sessionId: pane.sessionId, maxMessages: 200, signal: pane.controller.signal })) {
          const outcome = pane.state.ingest(frame)
          if (outcome.kind === 'snapshot') { pane.extra.connected = true; void refreshQueue(pane) }
          if (outcome.kind === 'event') {
            const type = outcome.event?.type
            if (type === 'turn/start' || type === 'turn/started') pane.extra.running = true
            if (type === 'turn/end' || type === 'turn/completed' || type === 'turn/error') pane.extra.running = false
          }
          requestRedraw()
        }
      } catch (error) {
        if (error?.name !== 'AbortError') pane.extra.note = '连接断开'
      }
    })()
  }
  for (const pane of panes.slice(1)) startPane(pane)
  const eventsAbort = new AbortController()
  void (async () => {
    try {
      for await (const frame of openStream({ base: BASE, cookie, endpoint: '$events', args: {}, signal: eventsAbort.signal })) {
        if (frame.type === 'ready') { ui.clientId = frame.clientId; requestRedraw() }
        else if (frame.type === 'waterfall') {
          // The stream is Host-wide; only this pane's Session may raise a card here.
          if (!panes.some(pane => pane.sessionId === String(frame.agentId))) continue
          pending.add(frame); extra.note = 'Host 在等你应答'; requestRedraw()
        }
        else if (frame.type === 'cancel') { pending.remove(frame.eventId); requestRedraw() }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') extra.note = '事件流断开'
    }
  })()
  startPane(panes[0])
  try {
    redraw()
    // Every pane owns its own stream; the viewport lives until a key or signal exits.
    await new Promise(() => {})
  } finally {
    eventsAbort.abort()
    for (const pane of panes) pane.controller.abort()
    restore()
  }
}

async function home() {
  if (!process.stdout.isTTY) { await list(); return }
  const loaded = await rpc('session/list', { _request: {} })
  const items = (loaded.items ?? [])
    .map(item => ({
      id: item.sessionId,
      title: titleOf(item),
      running: Boolean(item.running),
      updatedAt: item.updatedAt,
    }))
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  if (items.length === 0) { await list(); return }

  const screen = new Screen()
  let index = 0
  let chosen = null
  let quit = false
  const draw = () => {
    const { rows } = screen.size()
    const visible = Math.max(1, rows - 6)
    const start = Math.max(0, Math.min(index - Math.floor(visible / 2), Math.max(0, items.length - visible)))
    const lines = ['', '  dsh-trail  ·  ' + BASE + '  ·  ' + items.length + ' 个会话', '']
    for (let cursor = start; cursor < Math.min(items.length, start + visible); cursor += 1) {
      const item = items[cursor]
      const arrow = cursor === index ? '\u25b8 ' : '  '
      const dot = item.running ? '\u25cf ' : '  '
      const title = item.title.length > 42 ? item.title.slice(0, 41) + '\u2026' : item.title
      lines.push('  ' + arrow + dot + title.padEnd(44) + shortAge(item.updatedAt))
    }
    screen.draw(lines, { input: '', prompt: '', status: '\u2191\u2193 选择 · Enter 打开 · q 退出' })
  }

  screen.enter()
  screen.onResize = draw
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding('utf8')
  await new Promise(resolve => {
    process.stdin.on('data', chunk => {
      for (const key of chunk.match(/\x1b\[[0-9;~]*[A-Za-z~]|[\s\S]/gu) ?? []) {
        if (key === 'q' || key === '\u0003' || key === '\u0004' || key === '\u001b') { quit = true; resolve(); return }
        if (key === '\r' || key === '\n') { chosen = items[index]; resolve(); return }
        if (key === '\u001b[A' || key === 'k') { index = (index - 1 + items.length) % items.length; draw(); continue }
        if (key === '\u001b[B' || key === 'j') { index = (index + 1) % items.length; draw(); continue }
        if (key === '\u001b[5~') { index = Math.max(0, index - 10); draw(); continue }
        if (key === '\u001b[6~') { index = Math.min(items.length - 1, index + 10); draw(); continue }
      }
    })
    draw()
  })

  process.stdin.removeAllListeners('data')
  try { process.stdin.setRawMode(false) } catch {}
  process.stdin.pause()
  screen.exit()

  if (chosen) {
    console.log('打开 ' + chosen.id + '  ' + chosen.title)
    await open(chosen.id)
  } else if (quit) {
    process.exit(0)
  }
}

async function list() {
  const value = await rpc('session/list', { _request: {} })
  const items = value.items ?? []
  console.log(items.length + ' sessions on ' + BASE)
  for (const item of items.slice(0, 40)) {
    const raw = item.projections?.values?.title
    const title = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '(untitled)')
    console.log('  ' + String(item.sessionId).padEnd(46) + (item.running ? '● ' : '  ') + title)
  }
}

async function tail() {
  const sessionId = rest[0]
  if (!sessionId) throw new Error('tail needs a sessionId')
  const maxMessages = Number(rest[1] ?? 40)
  const state = createSessionState()
  console.log('attaching to ' + sessionId + ' on ' + BASE)
  const seconds = Number(process.env.DSH_TUI_SECONDS ?? 0)
  const controller = new AbortController()
  if (seconds > 0) setTimeout(() => controller.abort(), seconds * 1000)
  for await (const frame of followSession({ base: BASE, cookie, sessionId, maxMessages, signal: controller.signal })) {
    const outcome = state.ingest(frame)
    if (outcome.kind === 'snapshot') {
      console.log('— history: ' + outcome.added + ' events (cursor ' + state.cursor + ', more: ' + state.hasMore + ') —')
      for (const event of state.events) {
        const userText = renderUserText(event)
        if (userText) console.log('\n❯ ' + userText)
        for (const line of renderEvent(event, 'summary')) console.log(line)
      }
      console.log('— live —')
    } else if (outcome.kind === 'event') {
      const event = outcome.event
      if (event.type === 'assistant/message') {
        for (const line of renderEvent(event, 'summary')) console.log(line)
      } else if (event.type === 'agent/inbox/spliced') {
        const text = renderUserText(event)
        if (text) console.log('\n❯ ' + text)
      } else if (event.type === 'tool/call' || event.type === 'job/registered' || event.type === 'job/settled') {
        for (const line of renderEvent(event, 'summary')) console.log(line)
      } else if (event.type === 'user/message') {
        const text = renderUserText(event)
        if (text) console.log('\n❯ ' + text)
      }

    } else if (outcome.kind === 'assistant-stream') {
      const inner = outcome.inner
      if (inner.type === 'chunk' && inner.chunk?.type === 'text-delta') {
        process.stdout.write(inner.chunk.text ?? '')
      } else if (inner.type === 'end') {
        process.stdout.write('\n')
      }
    }
  }
}

try {
  if (command === 'list') await list()
  else if (command === 'tail') await tail()
  else if (command === 'open') await open(rest[0], rest[1])
  else if (command === undefined) await home()
  else if (command === 'where') console.log(JSON.stringify({
    host: BASE,
    authority,
    tunnel: tunnel ? tunnel.describe() : null,
    configFile: CONFIG_FILE,
    configError,
    hosts: config.hosts.map(host => host.name),
    home: homeDir(),
  }, null, 1))
  else if (command === 'init') {
    if (fs.existsSync(CONFIG_FILE) && !argv.includes('--force')) {
      console.error('config exists: ' + CONFIG_FILE + ' (use --force to overwrite)')
      process.exitCode = 1
    } else {
      fs.mkdirSync(CONFIG_DIR, { recursive: true })
      fs.writeFileSync(CONFIG_FILE, sampleConfig())
      console.log('wrote ' + CONFIG_FILE)
    }
  }
  else usage()
} catch (error) {
  console.error('dsh-trail: ' + (error?.message ?? error))
  process.exitCode = 1
}

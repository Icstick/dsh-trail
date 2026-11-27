// The full-screen session view: panes, composer, layers, keys and the two streams.
import process from 'node:process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Screen } from './screen.mjs'
import { createPending, pendingLines, isApproval } from '../session/pending.mjs'
import { createDetails, CATEGORIES, LEVELS } from './detail.mjs'
import { createTheme } from './theme.mjs'
import { createLayers } from './layers.mjs'
import { createKeymap } from './keymap.mjs'
import { createBottom } from './bottom.mjs'
import { createPane } from './pane.mjs'
import { createScrolling } from './scrolling.mjs'
import { createScreenView } from './session-screen.mjs'
import { startEvents } from './session-events.mjs'
import { attachKeys } from './session-keys.mjs'
import { createActions } from './session-actions.mjs'
import { runCommand } from './commands-run.mjs'
import { completionFor, applyCompletion } from './commands.mjs'
import { completionLines } from './view.mjs'
export async function openSession({ sessionId, secondId, initialPrompt, BASE, cookie, rpc, config, followSession, openStream }) {
  if (!sessionId) throw new Error('open needs a sessionId')
  if (!process.stdout.isTTY) throw new Error('open needs a real terminal; use tail when piping')
  const pending = createPending()
  const details = createDetails(config.details)
  const theme = createTheme(config.theme)
  const screen = new Screen()
  // Placeholder until requestRedraw exists; panes start before that and would
  // otherwise touch the view before it is ready.
  let notify = () => {}
  const createPaneFor = id => createPane({
    sessionId: id,
    follow: options => followSession({ base: BASE, cookie, ...options }),
    rpc,
    onUpdate: () => notify(),
  })
  const panes = [createPaneFor(sessionId)]
  if (secondId) panes.push(createPaneFor(secondId))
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
  const openInPane = pane => sessionId => pane.retarget(sessionId)
  const noteTimer = () => { setTimeout(() => { extra.note = ''; redraw() }, 2500) }

  let redrawQueued = false
  const requestRedraw = () => {
    if (redrawQueued) return
    redrawQueued = true
    setImmediate(() => { redrawQueued = false; redraw() })
  }
  // From here on the panes have somewhere to report to.
  notify = () => requestRedraw()

  const setFocus = index => {
    focus = index
    state = panes[focus].state
    extra = panes[focus].extra
    ui.input = ''
    requestRedraw()
  }

  // The six pieces of layout state the key handler reads and writes. They stay
  // in this closure; the accessors let the handler move to its own module later
  // without any of this code changing meaning.
  const layout = {
    panes,
    get prefix() { return prefix },
    set prefix(value) { prefix = value },
    get split() { return split },
    set split(value) { split = value },
    get orientation() { return orientation },
    set orientation(value) { orientation = value },
    get focus() { return focus },
    set focus(value) { focus = value },
    get state() { return state },
    set state(value) { state = value },
    get extra() { return extra },
    set extra(value) { extra = value },
    setFocus,
  }

  const bottom = createBottom({ layers, keymap, state: ui, onRedraw: () => requestRedraw() })

  const redraw = createScreenView({
    screen, keymap, details, theme, panes, layers, ui,
    focus: () => focus,
    split: () => split,
    orientation: () => orientation,
    prefix: () => prefix,
    state: () => state,
    extra: () => extra,
  })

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

  let finished = false
  const restore = () => {
    if (finished) return
    finished = true
    try { process.stdin.setRawMode(false) } catch {}
    process.stdin.pause()
    screen.exit()
  }
  const actions = createActions({
    rpc, ui, panes, details, noteTimer, redraw, restore,
    openInPane: pane => sessionId => openInPane(pane)(sessionId),
    get focus() { return focus },
    get state() { return state },
    get extra() { return extra },
  })
  const submit = actions.submit
  const cancel = actions.cancel

  // The home screen creates a Session and hands the typed line over, so the first
  // prompt is sent for the user rather than left sitting in the composer.
  if (initialPrompt) {
    ui.input = initialPrompt
    setTimeout(() => { void submit() }, 600)
  }
  screen.enter()
  screen.onResize = redraw
  // Entering the alternate screen clears it; draw once immediately or the first
  // frame stays blank until something else happens to request a redraw.
  redraw()
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding('utf8')
  const { loadOlder, scrollBy } = createScrolling({
    rpc, panes, screen,
    getFocus: () => focus,
    isSplit: () => split,
    redraw, requestRedraw,
  })

  const toggleOption = index => {
    const item = pending.first
    const option = item?.questions?.[0]?.options?.[index - 1]
    if (!option) return
    if (item.selected.has(option.label)) item.selected.delete(option.label)
    else { item.selected.clear(); item.selected.add(option.label) }
    requestRedraw()
  }
  // All key handling lives in its own module; it only needs the state below.
  attachKeys({
    layout, ui, pending, layers, details, bottom, config, isApproval,
    answerApproval, answerPending, settlePending, toggleOption,
    refreshCompletions, redraw, requestRedraw, noteTimer, restore,
    submit, cancel, scrollBy,
  })
  const controller = new AbortController()
  const stop = () => { try { restore() } catch {} process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  // Panes own their own follow streams and queue probes; main only starts them.
  for (const pane of panes) pane.start()
  // Approvals and questions arrive on the Host-wide stream; the module filters
  // them down to the Sessions this view is watching.
  startEvents({
    openStream, BASE, cookie, ui, panes, pending,
    onReady: () => requestRedraw(),
    onCard: note => { extra.note = note; requestRedraw() },
    onNote: note => { extra.note = note },
  })

  try {
    redraw()
    // Every pane owns its own stream; the viewport lives until a key or signal exits.
    await new Promise(() => {})
  } finally {
    eventsAbort.abort()
    for (const pane of panes) pane.stop()
    restore()
  }
}

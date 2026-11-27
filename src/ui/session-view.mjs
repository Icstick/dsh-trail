// The full-screen session view: panes, composer, layers, keys and the two streams.
import process from 'node:process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Screen } from './screen.mjs'
import { createPending, pendingLines, isApproval } from '../session/pending.mjs'
import { createDetails } from './detail.mjs'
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
import { createCompletions } from './session-completions.mjs'
import { startWorkspaces } from './workspaces.mjs'
import { createListLayer } from './list-layer.mjs'
import { completionLines } from './view.mjs'
export async function openSession({ sessionId, secondId, initialPrompt, BASE, cookie, rpc, config, followSession, openStream, digest = null }) {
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
  // What happened while nothing was watching, from the cache: shown once, and
  // replaced by the next note the reader's own actions raise.
  if (digest) extra.note = digest
  const ui = {
    input: '', steer: false, clientId: null, completions: [], completionIndex: 0,
    // editing: a queued item's id while the composer is borrowed to rewrite it.
    // folded: ids of the units the reader folded away, for this view only.
    popupOverride: null, editing: null, folded: new Set(),
    // anchor: the unit Ctrl+P/N is standing on; the transcript marks it.
    anchor: null,
  }

  // One stack for everything that floats above the composer. Heights come from
  // the stack, not from subtracting each panel by hand.
  const keymap = createKeymap(config.keybindings ?? {})
  const layers = createLayers()
  layers.push({ id: 'trajectory', lines: () => ui.popupOverride ?? [] })
  // Created before the other two: it sits at the bottom of the stack, so a
  // pending question or a completion list still gets the keys first.
  layers.push(createListLayer(ui))
  layers.push({ id: 'pending', lines: () => pendingLines(pending) })
  layers.push({ id: 'completion', lines: () => completionLines(ui) })
  const completions = createCompletions(ui)
  const refreshCompletions = completions.refresh

  /**
   * Swap what the focused pane is watching, keeping its slot in the layout.
   * retarget() installs a fresh state object, so the view has to re-point at it:
   * the old one would keep feeding the status bar the previous Session's numbers.
   */
  const openInPane = pane => sessionId => {
    pane.retarget(sessionId)
    if (panes[focus] === pane) {
      state = pane.state
      extra = pane.extra
    }
  }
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

  const screenView = createScreenView({
    screen, keymap, details, theme, panes, layers, ui,
    focus: () => focus,
    split: () => split,
    orientation: () => orientation,
    prefix: () => prefix,
    state: () => state,
    extra: () => extra,
  })
  const redraw = screenView.draw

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
  // The registry rides along for the life of the view: it answers /workspace and
  // tells /sessions which Sessions the user has archived.
  const workspaces = startWorkspaces({
    openStream, BASE, cookie,
    onChange: () => requestRedraw(),
  })
  const actions = createActions({
    rpc, ui, panes, details, noteTimer, redraw, restore, workspaces, keymap,
    jumpToSeq: screenView.jumpToSeq,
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
  const { scrollBy } = createScrolling({
    panes, screen,
    getFocus: () => focus,
    isSplit: () => split,
    redraw,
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
    layout, ui, pending, layers, details, bottom, config, isApproval, keymap,
    answerApproval, answerPending, settlePending, toggleOption,
    refreshCompletions, redraw, requestRedraw, noteTimer, restore,
    submit, cancel, scrollBy, moveAnchor: screenView.moveAnchor,
  })
  const controller = new AbortController()
  const stop = () => { try { restore() } catch {} process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  // Panes own their own follow streams and queue probes; main only starts them.
  for (const pane of panes) pane.start()
  // Approvals and questions arrive on the Host-wide stream; the module filters
  // them down to the Sessions this view is watching.
  const eventsAbort = startEvents({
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
    workspaces.stop()
    for (const pane of panes) pane.stop()
    restore()
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { createBottom, PASTE_TIMEOUT_MS, findPasteEscape, createPasteWatchdog } from '../src/ui/bottom.mjs'
import { createLayers } from '../src/ui/layers.mjs'
import { createKeymap } from '../src/ui/keymap.mjs'

const setup = (options = {}) => {
  const layers = createLayers()
  const keymap = createKeymap()
  const ui = { input: '', steer: false, completions: [], completionIndex: 0, popupOverride: null }
  const seen = { submits: 0, redraws: 0 }
  const bottom = createBottom({
    layers, keymap, state: ui,
    onRedraw: () => { seen.redraws += 1 },
  })
  const press = (key, ctx = {}) => bottom.handleKey(key, {
    onSubmit: () => { seen.submits += 1 },
    ...ctx,
  })
  return { layers, keymap, ui, bottom, seen, press }
}

test('printable keys land in the input', () => {
  const { ui, press } = setup()
  press('h'); press('i')
  assert.equal(ui.input, 'hi')
})

test('ctrl+z undoes a whole burst of typing, not one character', () => {
  const { ui, press } = setup()
  press('a'); press('b'); press('c')
  assert.equal(ui.input, 'abc')
  press('\u001a')
  assert.equal(ui.input, '')
})

test('ctrl+z with nothing to undo is a no-op', () => {
  const { ui, press } = setup()
  assert.equal(press('\u001a'), false)
  assert.equal(ui.input, '')
})

test('ctrl+u clears the line', () => {
  const { ui, press } = setup()
  press('a'); press('b')
  press('\u0015')
  assert.equal(ui.input, '')
})

test('backspace removes the last character and stops at empty', () => {
  const { ui, press } = setup()
  press('a'); press('b')
  press('\u007f')
  assert.equal(ui.input, 'a')
  press('\u007f')
  press('\u007f')
  assert.equal(ui.input, '')
})

test('enter submits through the callback', () => {
  const { seen, press } = setup()
  press('\r')
  assert.equal(seen.submits, 1)
})

test('a second slash at the start of a command is ignored', () => {
  const { ui, press } = setup()
  press('/')
  press('/')
  assert.equal(ui.input, '/')
})

test('a slash after a space is kept', () => {
  const { ui, press } = setup()
  press('/'); press('a'); press(' '); press('/')
  assert.equal(ui.input, '/a /')
})

test('a layer claims the key before the keymap does', () => {
  const { layers, ui, press } = setup()
  let claimed = 0
  layers.push({ id: 'x', lines: () => ['popup'], handleKey: () => { claimed += 1; return true } })
  press('a')
  assert.equal(claimed, 1)
  assert.equal(ui.input, '')
})

test('a layer that does not handle the key lets it through', () => {
  const { layers, ui, press } = setup()
  layers.push({ id: 'x', lines: () => ['popup'], handleKey: () => false })
  press('a')
  assert.equal(ui.input, 'a')
})

test('bracketed paste text goes into the input verbatim', () => {
  const { ui, press } = setup()
  press('\u001b[200~')
  press('a'); press('\r'); press('b')
  press('\u001b[201~')
  assert.equal(ui.input, 'a\nb')
})

test('grapheme-boundary cursor navigation and deletion on ZWJ emoji and CJK', () => {
  const { ui, bottom, press } = setup()
  const family = '👨\u200d👩\u200d👧'
  for (const ch of ['a', family, '中', 'b']) press(ch)
  assert.equal(ui.input, 'a' + family + '中b')

  // Move left past 'b' and '中', then delete the ZWJ cluster as one grapheme
  press('\u001b[D')
  press('\u001bOD') // SS3 Left
  press('\u007f')
  assert.equal(ui.input, 'a中b')
  assert.equal(bottom.cursor, 1)

  // Move right past '中' and forward-delete 'b'
  press('\u001b[C')
  press('\u001b[3~')
  assert.equal(ui.input, 'a中')
})

test('Home/End yield to view scroll when input is empty and move cursor when non-empty', () => {
  const { ui, bottom, press } = setup()
  assert.equal(press('\u001b[H'), false)
  assert.equal(press('\u001b[F'), false)
  assert.equal(press('\u001bOH'), false)
  assert.equal(press('\u001bOF'), false)

  press('a'); press('b'); press('c')
  assert.equal(press('\u001b[H'), true)
  assert.equal(bottom.cursor, 0)
  assert.equal(press('\u001b[F'), true)
  assert.equal(bottom.cursor, 3)
})

test('Ctrl+A/E/K/W/U perform readline editing across lines', () => {
  const { ui, bottom, press } = setup()
  bottom.input = 'hello world\nsecond line'
  press('\u0001') // Ctrl+A -> start of line 2
  assert.equal(bottom.cursor, 12)
  press('\u0005') // Ctrl+E -> end of line 2
  assert.equal(bottom.cursor, 23)
  press('\u0017') // Ctrl+W -> delete 'line'
  assert.equal(ui.input, 'hello world\nsecond ')
  press('\u0015') // Ctrl+U -> kill to start of line 2
  assert.equal(ui.input, 'hello world\n')
  press('\u0001') // at start of line 2, already col 0 on line 2
  press('\u001b[D') // move to end of line 1
  press('\u001b[D'); press('\u001b[D'); press('\u001b[D'); press('\u001b[D'); press('\u001b[D') // before 'world'
  press('\u000b') // Ctrl+K -> kill 'world'
  assert.equal(ui.input, 'hello \n')
})

test('undo and redo restore both text and cursor position', () => {
  const { ui, bottom, press } = setup()
  press('a'); press('b'); press('c')
  press('\u001b[D') // cursor = 2
  press('\u007f') // 'ac', cursor = 1
  assert.equal(ui.input, 'ac')
  assert.equal(bottom.cursor, 1)

  assert.equal(bottom.undo(), true)
  assert.equal(ui.input, 'abc')
  assert.equal(bottom.cursor, 2)

  assert.equal(bottom.redo(), true)
  assert.equal(ui.input, 'ac')
  assert.equal(bottom.cursor, 1)

  assert.equal(bottom.undo(), true)
  assert.equal(bottom.undo(), true)
  assert.equal(ui.input, '')
  assert.equal(bottom.cursor, 0)
})

test('bracketed paste sanitizes control sequences and undoes as a single step', () => {
  const { ui, bottom, press } = setup()
  press('x')
  bottom.breakTypingGroup()
  press('\u001b[200~')
  assert.equal(ui.pasting, true)
  press('pasted\x1b]0;evil\x07\rline2')
  press('\u001b[201~')
  assert.equal(ui.pasting, false)
  assert.equal(ui.input, 'xpasted\nline2')

  assert.equal(press('\u001a'), true)
  assert.equal(ui.input, 'x')
  assert.equal(bottom.cursor, 1)
})

test('pastingBurst activates on rapid burst and auto-resets after 40ms', async () => {
  const { ui, press } = setup()
  for (const ch of 'abcdef') press(ch)
  assert.equal(ui.pastingBurst, true)
  await new Promise(resolve => setTimeout(resolve, 65))
  assert.equal(ui.pastingBurst, false)
})

test('direct ui.input assignment synchronizes cursor automatically', () => {
  const { ui, bottom, press } = setup()
  ui.input = '你好世界'
  assert.equal(bottom.cursor, 4)
  press('\u007f')
  assert.equal(ui.input, '你好世')
  assert.equal(bottom.cursor, 3)
})

test('external ui.input mutation breaks active typing group so undo restores external value', () => {
  const { ui, bottom, press } = setup()
  press('a')
  ui.input = 'xyz'
  press('b')
  assert.equal(ui.input, 'xyzb')
  assert.equal(bottom.undo(), true)
  assert.equal(ui.input, 'xyz')
  assert.equal(bottom.cursor, 3)
  assert.equal(bottom.undo(), true)
  assert.equal(ui.input, '')
})
test('Ctrl+C inside a stuck paste ends the paste and is left for the app', () => {
  const { ui, bottom, press } = setup()
  press('\u001b[200~')
  press('abc')
  assert.equal(ui.pasting, true)
  assert.equal(press('\u0003'), false, 'the break key belongs to the app, not the composer')
  assert.equal(ui.pasting, false, 'the paste lock is gone')
  assert.equal(ui.input, 'abc', 'text before the break still landed')
  press('x')
  assert.equal(ui.input, 'abcx', 'keys are editable text again')
})

test('a lone Esc inside a stuck paste ends the paste instead of being swallowed', () => {
  const { ui, press } = setup()
  press('\u001b[200~')
  press('half')
  assert.equal(press('\u001b'), false)
  assert.equal(ui.pasting, false)
  assert.equal(ui.input, 'half')
})

test('an escape sequence inside a paste body is text, not a way out', () => {
  const { ui, press } = setup()
  press('\u001b[200~')
  press('pa\u001b]0;title\u0007st')
  assert.equal(ui.pasting, true, 'OSC inside the body does not end the paste')
  press('\u001b[201~')
  assert.equal(ui.input, 'past')
})

test('the paste watchdog ends a paste the terminal never closes', async () => {
  const layers = createLayers()
  const keymap = createKeymap()
  const ui = { input: '', cursor: 0, steer: false, completions: [], completionIndex: 0 }
  const bottom = createBottom({ layers, keymap, state: ui, pasteTimeoutMs: 15 })
  bottom.handleKey('\u001b[200~', {})
  bottom.handleKey('stuck', {})
  assert.equal(ui.pasting, true)
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(ui.pasting, false, 'no closing marker, no eternal paste')
  assert.equal(ui.input, 'stuck')
  assert.equal(bottom.handleKey('y', {}), true)
  assert.equal(ui.input, 'stucky')
  assert.equal(typeof PASTE_TIMEOUT_MS, 'number')
  assert.equal(typeof findPasteEscape, 'function')
  assert.equal(typeof createPasteWatchdog, 'function')
})


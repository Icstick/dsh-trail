import test from 'node:test'
import assert from 'node:assert/strict'
import { stripTerminalControls, createControlStripper, SANITIZE_TIERS } from '../src/render/sanitize.mjs'
import { extractCodeBlocks } from '../src/ui/cmd-view.mjs'
import { formatSessionMarkdown } from '../src/ui/export-md.mjs'

// R7: text that leaves the terminal has to read back the way it was written.
// Three tiers, because a terminal wants a different whitespace contract than a
// file does: `display` turns a tab into two spaces to keep the column grid,
// `archive` keeps the byte so a Makefile still means what it meant.
const SAMPLE = 'a' + String.fromCharCode(9) + 'b' + String.fromCharCode(10) + 'c'

test('SANITIZE_TIERS names the three contracts', () => {
  assert.deepEqual([...SANITIZE_TIERS], ['transport', 'display', 'archive'])
})

test('stripTerminalControls: transport folds every break to a space', () => {
  assert.equal(stripTerminalControls(SAMPLE, { tier: 'transport' }), 'a b c')
})

test('stripTerminalControls: display keeps newlines and renders tabs as two spaces', () => {
  assert.equal(stripTerminalControls(SAMPLE, { tier: 'display' }), 'a  b\nc')
})

test('stripTerminalControls: archive keeps the tab and the newline verbatim', () => {
  assert.equal(stripTerminalControls(SAMPLE, { tier: 'archive' }), SAMPLE)
})

test('archive still strips control sequences and bidi overrides', () => {
  const hostile = 'x' + String.fromCharCode(0x1b) + '[31m' + String.fromCharCode(0x202e) + 'y'
  assert.equal(stripTerminalControls(hostile, { tier: 'archive' }), 'xy')
})

test('preserveNewlines is still honoured as the pre-tier spelling', () => {
  assert.equal(stripTerminalControls(SAMPLE, { preserveNewlines: false }), 'a b c')
  assert.equal(stripTerminalControls(SAMPLE, { preserveNewlines: true }), 'a  b\nc')
})

test('a tier wins over a stale preserveNewlines on the same call', () => {
  assert.equal(stripTerminalControls(SAMPLE, { tier: 'archive', preserveNewlines: true }), SAMPLE)
})

test('createControlStripper streams under each tier the same way', () => {
  for (const [tier, expected] of [['transport', 'a b c'], ['display', 'a  b\nc'], ['archive', SAMPLE]]) {
    const stripper = createControlStripper({ tier })
    assert.equal(stripper.push(SAMPLE) + stripper.flush(), expected, tier)
  }
})

test('a chunk boundary inside the tab does not change the archive output', () => {
  const stripper = createControlStripper({ tier: 'archive' })
  const out = stripper.push('a') + stripper.push(String.fromCharCode(9)) + stripper.push('b') + stripper.flush()
  assert.equal(out, 'a' + String.fromCharCode(9) + 'b')
})

const FENCE = String.fromCharCode(96)
const TAB = String.fromCharCode(9)
const NL = String.fromCharCode(10)

test('/copy code keeps the tabs a Makefile needs', () => {
  const src = 'build:' + NL + FENCE + FENCE + FENCE + 'make' + NL + 'all:' + NL + TAB + '@echo hi' + NL + FENCE + FENCE + FENCE + NL
  const blocks = extractCodeBlocks(src)
  assert.equal(blocks.length, 1)
  assert.ok(blocks[0].includes(TAB), 'the copied block must still contain a tab, not two spaces')
})

test('exported Markdown keeps the tabs the transcript had', () => {
  const src = 'run this:' + NL + FENCE + FENCE + FENCE + 'make' + NL + 'all:' + NL + TAB + '@echo hi' + NL + FENCE + FENCE + FENCE
  const state = {
    header: { id: 's1', title: 't', cwd: '/w' },
    events: [{ seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: src }] } } }],
  }
  const md = formatSessionMarkdown(state)
  assert.ok(md.includes(TAB + '@echo hi'), 'export must not rewrite the tab into spaces')
})

test('exported Markdown still redacts control sequences from tool text', () => {
  const hostile = 'ok' + String.fromCharCode(0x1b) + '[2J' + 'done'
  const state = {
    header: { id: 's2', title: 't', cwd: '/w' },
    events: [{ seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: hostile }] } } }],
  }
  const md = formatSessionMarkdown(state)
  assert.equal(md.includes(String.fromCharCode(0x1b)), false, 'an escape must not survive into a file')
})

test('stripTerminalControls ASCII fast path matches createControlStripper state machine across all three tiers', () => {
  const slowStrip = (input, tier) => {
    const stripper = createControlStripper({ tier })
    return stripper.push(input) + stripper.flush()
  }

  const corpus = [
    '',
    'plain printable ASCII 0123456789 !@#$%^&*()_+-=[]{}|;:\'",.<>/?`~',
    'line1\nline2\nline3',
    'col1\tcol2\tcol3',
    'line1\r\nline2\tindented',
    'esc\x1b[31mred\x1b[0m\t\n',
    'c1\x9b31m\x9d0;title\x9c\x90dcs\x9c',
    'bidi\u202e;\u202c\u2066\u2069\u061c\u200e\u200f\u2028\u2029',
    '中文 🚀 \u2699\uFE0E e\u0301 \t\n',
  ]

  // Include every single-byte char 0x00..0xff
  for (let code = 0; code <= 0xff; code += 1) {
    corpus.push('a' + String.fromCharCode(code) + 'b')
  }

  for (const tier of SANITIZE_TIERS) {
    for (const input of corpus) {
      assert.equal(stripTerminalControls(input, { tier }), slowStrip(input, tier), `mismatch for tier=${tier} input=${JSON.stringify(input)}`)
    }
  }
})
import test from 'node:test'
import assert from 'node:assert/strict'
import { highlightCodeLine, SUPPORTED_LANGUAGES } from '../src/ui/syntax.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi } from '../src/ui/width.mjs'

const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')

test('all 11 canonical languages and aliases are supported and preserve source characters', () => {
  const samples = [
    ['js', 'const count = 42 // hello "world"'],
    ['javascript', 'export async function run(x) { return `hi ${x}` }'],
    ['mjs', 'import { readFile } from "node:fs"'],
    ['cjs', 'const ok = true; /* note */'],
    ['ts', 'interface Foo { readonly id: number }'],
    ['typescript', 'const val: string | null = null'],
    ['py', 'def greet(name): # comment\n  return "ok"'],
    ['python', 'if True and not False: x = 3.14'],
    ['sh', 'if [ -f "a.txt" ]; then echo 1; fi # done'],
    ['bash', 'for i in 1 2; do echo "$i"; done'],
    ['shell', 'case "$x" in foo) echo "bar";; esac'],
    ['zsh', 'local count=10'],
    ['json', '{"ok": true, "count": 123, "err": null}'],
    ['toml', 'syntaxHighlight = true # enabled\nport = 8080'],
    ['sql', 'SELECT id, name FROM users WHERE active = 1 -- filter'],
    ['rust', "pub fn main() { let s = \"hi\"; let n = 0x10; let c = 'a'; }"],
    ['rs', 'let r: &\'a str = "lifetime";'],
    ['go', 'func main() { x := `raw\\n`; if true { return } }'],
    ['golang', 'package main // entry'],
  ]

  for (const [lang, raw] of samples) {
    assert.ok(SUPPORTED_LANGUAGES.has(lang), 'missing lang ' + lang)
    const res = highlightCodeLine(raw, lang, pal)
    assert.equal(stripAnsi(res.line), raw, 'char mutation for ' + lang)
    assert.notEqual(res.line, raw, 'expected highlight SGR for ' + lang)
  }
})

test('cross-line block comments and multiline strings maintain state and never mutate chars', () => {
  const jsLines = ['/* start comment', '   still comment */ const x = 7']
  let state = null
  for (const line of jsLines) {
    const res = highlightCodeLine(line, 'js', pal, { state })
    assert.equal(stripAnsi(res.line), line)
    state = res.state
  }
  assert.equal(state.inBlockComment, null)

  const pyLines = ['"""docstring start', 'docstring end"""', 'x = 1']
  state = null
  const outPy = []
  for (const line of pyLines) {
    const res = highlightCodeLine(line, 'py', pal, { state })
    assert.equal(stripAnsi(res.line), line)
    outPy.push(res)
    state = res.state
  }
  assert.equal(outPy[0].state.stringQuote, '"""')
  assert.equal(outPy[1].state.stringQuote, null)

  const tmplLines = ['const s = `line one', 'line two` + 1']
  state = null
  const outTmpl = []
  for (const line of tmplLines) {
    const res = highlightCodeLine(line, 'ts', pal, { state })
    assert.equal(stripAnsi(res.line), line)
    outTmpl.push(res)
    state = res.state
  }
  assert.equal(outTmpl[0].state.stringQuote, '`')
  assert.equal(outTmpl[1].state.stringQuote, null)
})

test('disabled, mono, none capability, and empty palettes pass through with zero SGR', () => {
  const line = 'const x = 42 // comment'
  const monoPal = paletteOf(createTheme('mono', { capability: 'truecolor' }), 'truecolor')
  const nonePal = paletteOf(createTheme('midnight', { env: { NO_COLOR: '1' }, stream: { isTTY: true } }))
  const emptyPal = { reset: '', dim: '', bold: '', accent: '' }

  assert.equal(highlightCodeLine(line, 'js', pal, { enabled: false }).line, line)
  assert.equal(highlightCodeLine(line, 'js', monoPal).line, line)
  assert.equal(highlightCodeLine(line, 'js', nonePal).line, line)
  assert.equal(highlightCodeLine(line, 'js', emptyPal).line, line)
  assert.equal(highlightCodeLine(line, 'js', null).line, line)
  assert.equal(highlightCodeLine(line, 'unknown-lang', pal).line, line)
})

test('highlightCodeLine preserves codeSurface background after every token reset', () => {
  const res = highlightCodeLine('const a = 1', 'js', pal)
  assert.equal(stripAnsi(res.line), 'const a = 1')
  const parts = res.line.split(pal.reset)
  // Every non-trailing reset (after 'const' and '1') must immediately restore codeSurface.
  assert.ok(parts.length >= 3)
  assert.ok(parts[1].startsWith(pal.codeSurface), 'expected codeSurface after const reset: ' + JSON.stringify(parts[1]))
  assert.ok(parts[2].startsWith(pal.codeSurface), 'expected codeSurface after number reset: ' + JSON.stringify(parts[2]))
})

test('sticky /y tokenizer preserves exact token boundaries, Rust char vs lifetime, SQL case-insensitivity, and long-line O(L) behavior', () => {
  const numCol = pal.warning || pal.job || pal.inlineCode || ''
  const kwCol = pal.accent || pal.codeHeader || pal.bold || ''
  const strCol = pal.success || pal.inlineCode || pal.tool || ''

  // Numbers vs adjacent identifiers: 1abc must not highlight '1' as number, foo1 must not highlight '1'
  const mixed = highlightCodeLine('let a = 0xFF_00 + 3.14e-2 + 1abc + foo1', 'js', pal)
  assert.equal(stripAnsi(mixed.line), 'let a = 0xFF_00 + 3.14e-2 + 1abc + foo1')
  assert.ok(mixed.line.includes(numCol + '0xFF_00' + pal.reset))
  assert.ok(mixed.line.includes(numCol + '3.14e-2' + pal.reset))
  assert.equal(mixed.line.includes(numCol + '1' + pal.reset), false)

  // SQL keywords match case-insensitively
  const sql = highlightCodeLine('select id from users where 1 = 1', 'sql', pal)
  assert.equal(stripAnsi(sql.line), 'select id from users where 1 = 1')
  assert.ok(sql.line.includes(kwCol + 'select' + pal.reset))
  assert.ok(sql.line.includes(kwCol + 'from' + pal.reset))
  assert.ok(sql.line.includes(kwCol + 'where' + pal.reset))

  // Rust char literal vs lifetime
  const rust = highlightCodeLine("fn f<'a>(c: char) { let x = '\\n'; let y = 'z'; }", 'rust', pal)
  assert.equal(stripAnsi(rust.line), "fn f<'a>(c: char) { let x = '\\n'; let y = 'z'; }")
  assert.ok(rust.line.includes(strCol + "'\\n'" + pal.reset))
  assert.ok(rust.line.includes(strCol + "'z'" + pal.reset))
  assert.equal(rust.line.includes(strCol + "'a"), false)

  // Long line scales cleanly without O(L^2) slicing overhead
  const longLine = 'const x = ' + Array.from({ length: 1000 }, (_, i) => `v${i} + ${i}`).join(' + ')
  const longRes = highlightCodeLine(longLine, 'js', pal)
  assert.equal(stripAnsi(longRes.line), longLine)
  assert.ok(longRes.line.includes(kwCol + 'const' + pal.reset))
  assert.ok(longRes.line.includes(numCol + '999' + pal.reset))
})

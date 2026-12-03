// Offline unit tests for src/ui/session-index.mjs: the one place that names,
// sanitizes, filters and sorts Session rows for the resume picker, /sessions and
// the Home split-screen chooser.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeSession, buildSessionIndex, filterSessions, sortSessions, groupByWorkspace,
  splitMatch, paintMatch,
} from '../src/ui/session-index.mjs'
import { visibleWidth, stripAnsi } from '../src/ui/width.mjs'

// The shape session/list hands over: id under sessionId, title under projections.
const hostRow = (sessionId, title, cwd, updatedAt, running = false) => ({
  sessionId, cwd, updatedAt, running, projections: { values: { title } },
})

test('normalizeSession accepts the Host row shape and the already-flat shape', () => {
  assert.deepEqual(
    normalizeSession(hostRow('session-a', '修复  宽度', 'D:\\work\\proj', 1234, true)),
    { id: 'session-a', title: '修复 宽度', cwd: 'D:\\work\\proj', updatedAt: 1234, running: true },
  )
  // attach.mjs already normalizes; feeding those rows back in changes nothing.
  assert.deepEqual(
    normalizeSession({ id: 'session-b', title: 'flat', cwd: 'D:/x', updatedAt: 99, running: false }),
    { id: 'session-b', title: 'flat', cwd: 'D:/x', updatedAt: 99, running: false },
  )
  // A title can also nest a { text } object under the projections.
  assert.equal(
    normalizeSession({ sessionId: 's-c', projections: { values: { title: { text: 'nested' } } } }).title,
    'nested',
  )
  // An id that only exists as `id` still normalizes.
  assert.equal(normalizeSession({ id: 'session-d' }).id, 'session-d')
  // Nothing at all is still a row, not a crash.
  assert.deepEqual(normalizeSession(undefined), {
    id: '', title: '(untitled)', cwd: '', updatedAt: 0, running: false,
  })
})

test('normalizeSession strips terminal controls and folds whitespace in title, cwd and id', () => {
  const row = hostRow(
    'session-\u001b[2J1',
    '任务\u001b]0;evil\u0007标题\t下\n一段',
    'D:/\u001b[31mproj',
    7,
  )
  const entry = normalizeSession(row)
  assert.equal(entry.id, 'session-1')
  assert.equal(entry.title, '任务标题 下 一段')
  assert.equal(entry.cwd, 'D:/proj')
  for (const value of [entry.id, entry.title, entry.cwd]) {
    assert.equal(value.includes('\u001b'), false)
    assert.equal(value.includes('\u0007'), false)
  }
  // A row with no title at all falls back to the same placeholder titleOf used.
  assert.equal(normalizeSession({ sessionId: 'x', cwd: 'D:/a' }).title, '(untitled)')
})

test('normalizeSession treats a missing or non-numeric updatedAt as 0 instead of throwing', () => {
  for (const updatedAt of [undefined, null, '', 'abc', true, {}, []]) {
    const entry = normalizeSession({ sessionId: 's', updatedAt })
    assert.equal(entry.updatedAt, 0, 'updatedAt=' + JSON.stringify(updatedAt))
  }
  // Epoch milliseconds survive as numbers, including a numeric string.
  assert.equal(normalizeSession({ sessionId: 's', updatedAt: 1712345678901 }).updatedAt, 1712345678901)
  assert.equal(normalizeSession({ sessionId: 's', updatedAt: '1712345678901' }).updatedAt, 1712345678901)
})

test('buildSessionIndex drops archived Sessions, counts them, and keeps input order', () => {
  const items = [
    hostRow('session-keep', 'keep', 'D:/a', 200),
    hostRow('session-gone', 'gone', 'D:/a', 100),
    hostRow('session-newest', 'newest', 'D:/b', 300),
  ]
  const index = buildSessionIndex(items, { archived: new Set(['session-gone']) })
  assert.deepEqual(index.entries.map(entry => entry.id), ['session-keep', 'session-newest'])
  assert.equal(index.total, 3)
  assert.equal(index.hidden, 1)
  // Nothing archived: nothing hidden.
  assert.equal(buildSessionIndex(items).hidden, 0)
  assert.equal(buildSessionIndex(items, { archived: new Set() }).total, 3)
  // An archived id that carries terminal escapes still matches its cleaned form.
  const escaped = buildSessionIndex([hostRow('session-\u001b[2Jgot', 'x', 'D:/a', 1)], {
    archived: new Set(['session-got']),
  })
  assert.equal(escaped.entries.length, 0)
  assert.equal(escaped.hidden, 1)
  // A missing or empty list is an empty index, not a crash.
  assert.deepEqual(buildSessionIndex(undefined), { entries: [], total: 0, hidden: 0, hiddenSubagents: 0 })
  assert.deepEqual(buildSessionIndex([]), { entries: [], total: 0, hidden: 0, hiddenSubagents: 0 })
})

const entry = (id, title, cwd, updatedAt) => ({ id, title, cwd, updatedAt, running: false })

test('filterSessions returns every row for an empty query, with no hits', () => {
  const entries = [
    entry('session-a', 'alpha', 'D:/one', 2),
    entry('session-b', 'beta', 'D:/two', 1),
  ]
  for (const query of ['', '   ', null, undefined]) {
    const { matched, hits } = filterSessions(entries, query)
    assert.deepEqual(matched.map(row => row.id), ['session-a', 'session-b'], 'query=' + JSON.stringify(query))
    assert.equal(hits.size, 0)
  }
  // The list itself is not mutated or aliased.
  const copy = filterSessions(entries, '')
  copy.matched.push(entry('session-c', 'gamma', 'D:/three', 0))
  assert.equal(entries.length, 2)
})

test('filterSessions ranks a title hit above a cwd hit above an id hit, then by recency', () => {
  const entries = [
    entry('session-trail-42', 'nothing here', 'D:/work/one', 900),    // id only
    entry('session-cwd-hit', 'nothing here', 'D:/trail/proj', 800),   // cwd only
    entry('session-title-old', 'trail notes', 'D:/work/one', 700),    // title, older
    entry('session-title-new', 'trail report', 'D:/work/one', 950),   // title, newest
  ]
  const { matched, hits } = filterSessions(entries, 'trail')
  assert.deepEqual(matched.map(row => row.id), [
    'session-title-new', 'session-title-old', 'session-cwd-hit', 'session-trail-42',
  ])
  assert.ok(hits instanceof Map)
  assert.equal(hits.get('session-title-new'), 'title')
  assert.equal(hits.get('session-cwd-hit'), 'cwd')
  assert.equal(hits.get('session-trail-42'), 'id')
  assert.equal(hits.size, 4)
})

test('filterSessions matches case-insensitively and trims the query', () => {
  const entries = [
    entry('session-lower', 'lowercase task', 'D:/a', 2),
    entry('session-upper', 'UPPERCASE TASK', 'D:/a', 1),
  ]
  assert.deepEqual(filterSessions(entries, 'TASK').matched.map(row => row.id), ['session-lower', 'session-upper'])
  assert.deepEqual(filterSessions(entries, '  Task  ').matched.map(row => row.id), ['session-lower', 'session-upper'])
  assert.deepEqual(filterSessions(entries, 'task').hits.size, 2)
  assert.deepEqual(filterSessions(entries, 'zzz').matched, [])
  assert.equal(filterSessions(entries, 'zzz').hits.size, 0)
})

test('filterSessions folds inner whitespace in the query, the way titles are folded', () => {
  // A doubled space used to be unfindable: the title is folded by cleanInline
  // but the query was only trimmed. Pasted multi-line text hits this every time.
  const entries = [entry('session-a', 'dsh trail notes', 'D:/a', 1)]
  for (const query of ['dsh  trail', 'dsh\ttrail', '  dsh   trail  ']) {
    assert.deepEqual(
      filterSessions(entries, query).matched.map(row => row.id),
      ['session-a'],
      'query=' + JSON.stringify(query),
    )
  }
})

test('filterSessions ties inside one rank keep the newest first, then the input order', () => {
  const entries = [
    entry('session-1', 'trail first', 'D:/a', 100),
    entry('session-2', 'trail second', 'D:/a', 300),
    entry('session-3', 'trail third', 'D:/a', 300),
  ]
  assert.deepEqual(filterSessions(entries, 'trail').matched.map(row => row.id), [
    'session-2', 'session-3', 'session-1',
  ])
})

test("sortSessions 'recent' is the default, sorts newest first, and is stable", () => {
  const entries = [
    entry('session-old', 'old', 'D:/a', 100),
    entry('session-tie-1', 'tie one', 'D:/a', 500),
    entry('session-new', 'new', 'D:/b', 900),
    entry('session-tie-2', 'tie two', 'D:/a', 500),
    entry('session-none', 'no stamp', 'D:/a', undefined),
  ]
  const expected = ['session-new', 'session-tie-1', 'session-tie-2', 'session-old', 'session-none']
  assert.deepEqual(sortSessions(entries).map(row => row.id), expected)
  assert.deepEqual(sortSessions(entries, 'recent').map(row => row.id), expected)
  // Sorting returns a new list and leaves the input alone.
  const sorted = sortSessions(entries)
  assert.notEqual(sorted, entries)
  assert.deepEqual(entries.map(row => row.id), [
    'session-old', 'session-tie-1', 'session-new', 'session-tie-2', 'session-none',
  ])
  assert.deepEqual(sortSessions(undefined), [])
})

test("sortSessions 'cwd' groups by workspace, newest first inside a group, and is stable", () => {
  const entries = [
    entry('session-beta-old', 'b-old', 'D:/beta', 100),
    entry('session-alpha-1', 'a1', 'D:/alpha', 200),
    entry('session-alpha-2', 'a2', 'D:/alpha', 800),
    entry('session-beta-new', 'b-new', 'D:/beta', 900),
    entry('session-alpha-tie', 'a-tie', 'D:/alpha', 800),
    entry('session-gamma', 'g', 'D:/gamma', 50),
  ]
  assert.deepEqual(sortSessions(entries, 'cwd').map(row => row.id), [
    'session-alpha-2', 'session-alpha-tie', 'session-alpha-1',
    'session-beta-new', 'session-beta-old',
    'session-gamma',
  ])
  // Rows without a workspace path still sort instead of throwing.
  const sparse = sortSessions([entry('session-z', 'z', undefined, 10), entry('session-a', 'a', 'D:/a', 20)], 'cwd')
  assert.deepEqual(sparse.map(row => row.id), ['session-z', 'session-a'])
})
// The Host stamps origin: 'subagent' (and a bare, non session- id) on the
// Sessions its own subagents spawned; on a busy Host those outnumber the real
// ones -- 174 of 284 rows.
const subagentRow = (sessionId, cwd, title, updatedAt, parentSessionId = 'session-parent') => ({
  sessionId, cwd, updatedAt, origin: 'subagent', parentSessionId, projections: { values: { title } },
})

test('normalizeSession carries origin and parentSessionId, and leaves both undefined when absent', () => {
  const child = normalizeSession(subagentRow('abc123', 'D:/a', 'child', 5))
  assert.equal(child.origin, 'subagent')
  assert.equal(child.parentSessionId, 'session-parent')
  // A row that never had them does not grow the keys: the old shape is intact.
  const plainRow = normalizeSession(hostRow('session-x', 'x', 'D:/a', 1))
  assert.equal(plainRow.origin, undefined)
  assert.equal(plainRow.parentSessionId, undefined)
  assert.deepEqual(Object.keys(plainRow), ['id', 'title', 'cwd', 'updatedAt', 'running'])
  // Field values go through the same sanitizer as everything else.
  assert.equal(normalizeSession({ sessionId: 's', origin: 'sub\u001b[2Jagent' }).origin, 'subagent')
})

test('buildSessionIndex hides subagent Sessions by default and counts them apart from archived ones', () => {
  const items = [
    hostRow('session-real', 'real', 'D:/a', 300),
    subagentRow('abc-1', 'D:/a', 'child one', 200),
    subagentRow('abc-2', 'D:/b', 'child two', 100),
    hostRow('session-archived', 'old', 'D:/a', 50),
  ]
  const index = buildSessionIndex(items, { archived: new Set(['session-archived']) })
  assert.deepEqual(index.entries.map(row => row.id), ['session-real'])
  assert.equal(index.total, 4)
  assert.equal(index.hidden, 1)
  assert.equal(index.hiddenSubagents, 2)
  // Every input row lands in exactly one bucket.
  assert.equal(index.entries.length + index.hidden + index.hiddenSubagents, index.total)
  // A row that is both archived and a subagent counts once, under archived.
  const both = buildSessionIndex([subagentRow('abc-3', 'D:/a', 'x', 1)], { archived: new Set(['abc-3']) })
  assert.equal(both.hidden, 1)
  assert.equal(both.hiddenSubagents, 0)
  // includeSubagents: true keeps them and counts nothing as hidden.
  const all = buildSessionIndex(items, { archived: new Set(['session-archived']), includeSubagents: true })
  assert.deepEqual(all.entries.map(row => row.id), ['session-real', 'abc-1', 'abc-2'])
  assert.equal(all.hiddenSubagents, 0)
  assert.equal(all.entries[1].origin, 'subagent')
  assert.equal(all.entries[1].parentSessionId, 'session-parent')
  // The switch defaults to false when the options are missing or empty.
  assert.equal(buildSessionIndex(items).hiddenSubagents, 2)
  assert.equal(buildSessionIndex(items, {}).hiddenSubagents, 2)
})

test('filterSessions matches the whole workspace path, in either separator spelling', () => {
  const entries = [
    entry('session-deep', 'task', 'D:\\projects\\dsh-trail\\src', 10),
    entry('session-shallow', 'other', 'D:/shallow', 20),
  ]
  // 'projects' only exists above the last two segments, which are all shortCwd keeps.
  assert.deepEqual(filterSessions(entries, 'projects').matched.map(row => row.id), ['session-deep'])
  assert.equal(filterSessions(entries, 'projects').hits.get('session-deep'), 'cwd')
  // The displayed form (shortCwd joins with '/') still finds a Windows path.
  assert.deepEqual(filterSessions(entries, 'dsh-trail/src').matched.map(row => row.id), ['session-deep'])
  assert.deepEqual(filterSessions(entries, 'D:\\projects').matched.map(row => row.id), ['session-deep'])
  assert.deepEqual(filterSessions(entries, 'D:/projects').matched.map(row => row.id), ['session-deep'])
})

test('buildSessionIndex accepts the archived set as an array, and hides those rows', () => {
  const raw = [
    { sessionId: 's-live', cwd: 'D:/a', projections: { values: { title: 'live' } } },
    { sessionId: 's-archived', cwd: 'D:/a', projections: { values: { title: 'archived' } } },
  ]
  const asArray = buildSessionIndex(raw, { archived: ['s-archived'] })
  assert.deepEqual(asArray.entries.map(entry => entry.id), ['s-live'])
  assert.equal(asArray.hidden, 1)
  // A Set and an array must mean the same thing.
  const asSet = buildSessionIndex(raw, { archived: new Set(['s-archived']) })
  assert.deepEqual(asSet.entries.map(entry => entry.id), ['s-live'])
})

test('groupByWorkspace groups by cwd, names each group, and keeps the order it was given', () => {
  const entries = [
    entry('s-a-old', 'a-old', 'D:/alpha', 100),
    entry('s-b-new', 'b-new', 'D:/beta', 900),
    entry('s-a-new', 'a-new', 'D:/alpha', 800),
    entry('s-none', 'none', '', 400),
    entry('s-none-old', 'none-old', '', 50),
    entry('s-c', 'c', 'D:/gamma', 200),
  ]
  const groups = groupByWorkspace(entries)
  // Groups sit where their first row sits; the caller already ranked the rows.
  assert.deepEqual(groups.map(group => group.cwd), ['D:/alpha', 'D:/beta', '(未知工作区)', 'D:/gamma'])
  // shortCwd keeps the drive letter: two segments of D:/beta are 'D:/beta'.
  assert.deepEqual(groups.map(group => group.label), ['D:/alpha', 'D:/beta', '(未知工作区)', 'D:/gamma'])
  // Inside one group the given order is kept too -- no re-sort by updatedAt.
  assert.deepEqual(groups[0].entries.map(row => row.id), ['s-a-old', 's-a-new'])
  assert.deepEqual(groups[2].entries.map(row => row.id), ['s-none', 's-none-old'])
  // The label is shortCwd of the full path, whatever the separator.
  const nested = groupByWorkspace([entry('s-n', 'n', 'D:\\work\\dsh-trail\\src', 1)])[0]
  assert.equal(nested.label, 'dsh-trail/src')
  assert.equal(nested.cwd, 'D:\\work\\dsh-trail\\src')
  // Grouping returns new arrays and leaves the input list alone.
  assert.equal(entries.length, 6)
  assert.deepEqual(groupByWorkspace(undefined), [])
})

test('groupByWorkspace keeps a title hit above a cwd hit in a newer workspace', () => {
  // /sessions used to re-sort inside grouping, so 'D:/trail/proj' (cwd hit,
  // newer) jumped above 'trail notes' (title hit, older).
  const entries = [
    entry('s-title-hit', 'trail notes', 'D:/old', 100),
    entry('s-cwd-hit', 'nothing here', 'D:/trail/proj', 900),
  ]
  const { matched } = filterSessions(entries, 'trail')
  assert.deepEqual(matched.map(row => row.id), ['s-title-hit', 's-cwd-hit'])
  const groups = groupByWorkspace(matched)
  assert.deepEqual(groups.map(group => group.cwd), ['D:/old', 'D:/trail/proj'])
})
// splitMatch / paintMatch: the needle filterSessions matches on, cut out so a
// renderer can colour it. Only colour may move -- the text and its cells stay.
const ACCENT = '\x1b[1;36m'
const RESET = '\x1b[0m'

// A slice that starts or ends between a high and a low surrogate is the bug this
// whole path exists to avoid: it renders as a replacement glyph.
const hasLoneSurrogate = text =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

const assertSplit = (text, needle) => {
  const [before, match, after] = splitMatch(text, needle)
  assert.equal(before + match + after, text, 'the three pieces rebuild ' + JSON.stringify(text))
  const painted = paintMatch(text, needle, ACCENT)
  assert.equal(stripAnsi(painted), text, 'stripAnsi gives the original back: ' + JSON.stringify(text))
  assert.equal(visibleWidth(painted), visibleWidth(text), 'visibleWidth must not move: ' + JSON.stringify(text))
  assert.equal(painted.includes('\x1b'), match !== '', 'SGR only where something matched')
  for (const piece of [before, match, after]) {
    assert.equal(hasLoneSurrogate(piece), false, 'a surrogate pair was cut: ' + JSON.stringify(piece))
  }
  return { before, match, after, painted }
}

test('splitMatch cuts the first case-insensitive hit and leaves the rest verbatim', () => {
  const ascii = assertSplit('trail notes', 'trail')
  assert.deepEqual([ascii.before, ascii.match, ascii.after], ['', 'trail', ' notes'])
  // The hit keeps the text's own casing, so the row is not rewritten under it.
  assert.equal(splitMatch('TRAIL Notes', 'trail')[1], 'TRAIL')
  assert.equal(splitMatch('trail Notes', 'TRAIL')[1], 'trail')
  // First hit only: the second occurrence stays plain.
  const twice = assertSplit('trail and trail', 'trail')
  assert.equal(twice.match, 'trail')
  assert.equal(twice.after, ' and trail')
  // A hit at the very end has nothing after it.
  assert.deepEqual(splitMatch('dsh-trail', 'trail'), ['dsh-', 'trail', ''])
  // No hit, blank needle, blank text: nothing to cut.
  assert.deepEqual(splitMatch('trail notes', 'zzz'), ['trail notes', '', ''])
  assert.deepEqual(splitMatch('trail notes', ''), ['trail notes', '', ''])
  assert.deepEqual(splitMatch('', 'trail'), ['', '', ''])
  assert.deepEqual(splitMatch(null, 'trail'), ['', '', ''])
  assert.deepEqual(splitMatch(undefined, undefined), ['', '', ''])
})

test('splitMatch is safe across CJK, emoji and the seam between them', () => {
  // Pure CJK.
  assert.deepEqual(splitMatch('修复 宽度与对齐', '宽度'), ['修复 ', '宽度', '与对齐'])
  // Hit at the end of a CJK title.
  assert.deepEqual(splitMatch('中文标题', '标题'), ['中文', '标题', ''])
  // CJK mixed with an emoji ZWJ sequence: the family glyph stays in one piece.
  const mixed = assertSplit('任务👨‍👩‍👧标题与宽度', '标题')
  assert.equal(mixed.before, '任务👨‍👩‍👧')
  assert.equal(mixed.match, '标题')
  assert.equal(mixed.after, '与宽度')
  // The needle itself is an emoji: a surrogate pair, matchable but never split.
  const emoji = assertSplit('a😀b', '😀')
  assert.deepEqual([emoji.before, emoji.match, emoji.after], ['a', '😀', 'b'])
  assert.equal(emoji.match.length, 2, 'the pair is two code units and comes out whole')
  // The hit straddles the CJK/ASCII seam in both directions.
  assert.deepEqual(splitMatch('a中b中c', '中b'), ['a', '中b', '中c'])
  assert.deepEqual(splitMatch('trail项目', 'l项'), ['trai', 'l项', '目'])
  assert.deepEqual(splitMatch('测试trail', '试tr'), ['测', '试tr', 'ail'])
})

test('splitMatch widens the span to whole grapheme clusters', () => {
  // A needle that matches bare "e" must take the combining mark with it, or the
  // accent would be left outside the colour on a cluster that draws as one cell.
  assert.equal(splitMatch('e\u0301tude', 'e')[1], 'e\u0301')
  assert.equal(splitMatch('cafe\u0301 au lait', 'e\u0301')[1], 'e\u0301')
  // Case folding that changes length ('İ' folds into two code units) moves every
  // index after it, so that path is not allowed to slice by code unit.
  const dotted = assertSplit('İstanbul 任务', '任务')
  assert.equal(dotted.before, 'İstanbul ')
  assert.equal(dotted.match, '任务')
  assert.equal(splitMatch('İstanbul', 'i')[1], 'İ')
  const narrow = assertSplit('İstanbul', 'i')
  assert.equal(narrow.before + narrow.after, 'stanbul')
})

test('paintMatch wraps only the match and hands the row its own style back', () => {
  assert.equal(paintMatch('trail notes', 'trail', ACCENT), ACCENT + 'trail' + RESET + ' notes')
  // A selected row is drawn on a background; a bare reset would drop it for the
  // rest of the row, so the caller passes its own style back instead.
  const selected = '\x1b[48;5;238m\x1b[38;5;255m'
  assert.equal(paintMatch('a trail', 'trail', ACCENT, selected), 'a ' + ACCENT + 'trail' + selected)
  // Nothing to paint: no colour, no hit, no text.
  assert.equal(paintMatch('trail', 'trail', ''), 'trail')
  assert.equal(paintMatch('trail', 'zzz', ACCENT), 'trail')
  assert.equal(paintMatch('trail', '', ACCENT), 'trail')
  assert.equal(paintMatch('', 'trail', ACCENT), '')
  // The painted string keeps every cell and every non-SGR byte.
  const painted = paintMatch('CJK 与 emoji 👨‍👩‍👧 混排', 'emoji', ACCENT)
  assert.equal(stripAnsi(painted), 'CJK 与 emoji 👨‍👩‍👧 混排')
  assert.equal(visibleWidth(painted), visibleWidth('CJK 与 emoji 👨‍👩‍👧 混排'))
})


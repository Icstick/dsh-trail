import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyInboxOrUserEvent, parseWorkState, renderBackgroundEvent } from '../src/ui/background.mjs'
import { createTheme } from '../src/ui/theme.mjs'
import { paletteOf } from '../src/ui/palette.mjs'
import { stripAnsi, visibleWidth } from '../src/ui/width.mjs'

const spliced = (text, meta = {}) => ({
  type: 'agent/inbox/spliced',
  seq: 1,
  data: {
    ...meta,
    inserted: [{ ...meta.entryMeta, content: [{ type: 'text', text }] }],
  },
})

test('classifies work-state, observation, and system injections by prefix and metadata', () => {
  assert.equal(classifyInboxOrUserEvent(spliced('[work-state]\ngoal: finish M-TUI-3\nnext: run tests')), 'work-state')
  assert.equal(classifyInboxOrUserEvent(spliced('运行状态（harness snapshot）\ngoal: ship')), 'work-state')
  assert.equal(classifyInboxOrUserEvent(spliced('goal: a\nnext: b\ndecided: c')), 'work-state')
  assert.equal(classifyInboxOrUserEvent(spliced('plain', { source: 'work-state' })), 'work-state')

  assert.equal(classifyInboxOrUserEvent(spliced('[acp:observation | id=obs_52d450 | domain=pref] 用户偏好：简洁')), 'observation')
  assert.equal(classifyInboxOrUserEvent(spliced('note', { entryMeta: { kind: 'acp:observation' } })), 'observation')

  assert.equal(classifyInboxOrUserEvent(spliced('[system] auto context refresh')), 'system')
  assert.equal(classifyInboxOrUserEvent(spliced('[harness | v=1] hook fired')), 'system')
  assert.equal(classifyInboxOrUserEvent(spliced('[hook] pre-turn')), 'system')
  assert.equal(classifyInboxOrUserEvent(spliced('[context] loaded 3 files')), 'system')
  assert.equal(classifyInboxOrUserEvent(spliced('[memory] recalled')), 'system')
  assert.equal(classifyInboxOrUserEvent(spliced('[auto-inject] rule')), 'system')
  assert.equal(classifyInboxOrUserEvent(spliced('plain', { origin: 'harness' })), 'system')
})

test('preserves ordinary user messages with Chinese or numeric brackets as user', () => {
  assert.equal(classifyInboxOrUserEvent(spliced('[问题] 这里报错了')), 'user')
  assert.equal(classifyInboxOrUserEvent(spliced('[1] 先看这个文件')), 'user')
  assert.equal(classifyInboxOrUserEvent(spliced('[需求] 帮我加个按钮')), 'user')
  assert.equal(classifyInboxOrUserEvent({
    type: 'user/message',
    seq: 2,
    data: { role: 'user', content: [{ type: 'text', text: '[说明] 普通用户输入' }] },
  }), 'user')
})

test('parseWorkState extracts structured multiline fields and returns null otherwise', () => {
  const parsed = parseWorkState('[work-state]\ngoal: harden TUI\n  with CJK support\nnext: run tests\ndecided: use width.mjs')
  assert.deepEqual(parsed, {
    goal: 'harden TUI with CJK support',
    next: 'run tests',
    decided: 'use width.mjs',
    open: '',
    handoff: '',
  })
  assert.equal(parseWorkState('just a normal user sentence'), null)
})

test('renderBackgroundEvent handles hidden, collapsed, and full modes without user gutter', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const wsEv = spliced('[work-state]\ngoal: 完成 M-TUI-3 改造\nnext: 运行离线测试')
  assert.deepEqual(renderBackgroundEvent(wsEv, { mode: 'hidden', width: 80, palette: pal }), [])

  const collapsedWs = renderBackgroundEvent(wsEv, { mode: 'collapsed', width: 90, palette: pal })
  assert.equal(collapsedWs.length, 1)
  const plainWs = stripAnsi(collapsedWs[0])
  assert.ok(plainWs.includes('└ 状态快照'))
  assert.ok(plainWs.includes('完成 M-TUI-3'))
  assert.equal(plainWs.includes('▎'), false)
  assert.equal(plainWs.includes('❯'), false)

  const fullWs = renderBackgroundEvent(wsEv, { mode: 'full', width: 80, palette: pal })
  assert.ok(fullWs.length >= 3)
  assert.ok(stripAnsi(fullWs[1]).includes('goal: 完成 M-TUI-3 改造'))
  assert.ok(fullWs.every(line => !stripAnsi(line).includes('▎') && !stripAnsi(line).includes('❯')))

  const obsEv = spliced('[acp:observation | id=obs_abc52d450 | domain=ui]\x1b]2;evil\x07 用户偏好：中文输出')
  const collapsedObs = renderBackgroundEvent(obsEv, { mode: 'collapsed', width: 80, palette: pal })
  assert.equal(collapsedObs.length, 1)
  const plainObs = stripAnsi(collapsedObs[0])
  assert.ok(plainObs.includes('└ 观测 · 用户偏好：中文输出'))
  assert.ok(plainObs.includes('#52d450'))
  assert.equal(collapsedObs[0].includes('\x1b]2;'), false)
})

test('renderBackgroundEvent strictly obeys visibleWidth <= width across narrow and standard widths in collapsed and full modes', () => {
  const pal = paletteOf(createTheme('midnight', { capability: 'truecolor' }), 'truecolor')
  const events = [
    spliced('[work-state]\ngoal: ' + '中文任务目标很长很长'.repeat(6) + '\nnext: 校验宽度'),
    spliced('[acp:observation | id=obs_999999abcdef | domain=ui] ' + '用户偏好设置非常长'.repeat(5)),
    spliced('[system] ' + 'a'.repeat(100)),
  ]
  for (const ev of events) {
    for (const mode of ['collapsed', 'full']) {
      for (const width of [1, 8, 15, 20, 40, 59, 60, 80, 120]) {
        const lines = renderBackgroundEvent(ev, { mode, width, palette: pal })
        assert.ok(lines.length >= 1)
        for (const line of lines) {
          assert.ok(
            visibleWidth(line) <= width,
            `overflow at mode=${mode} width=${width}: got ${visibleWidth(line)} (${stripAnsi(line)})`,
          )
        }
      }
    }
  }
})

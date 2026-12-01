// Tier 1 Opaque-Box E2E Tests for F12: Built-in Runtime artPack Visual Styles.
// Covers `artPack = "default" | "engineering" | "atelier"` via config.toml,
// Home `偏好设置 -> 视觉风格`, and live session `/artpack` switching.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

import { createLoopbackHost } from './harness/loopback-host.mjs'
import { spawnTui, REPO_ROOT } from './harness/tui-runner.mjs'
import { assertFrameBounds, assertSymbolSafety } from './harness/assertions.mjs'

const FIXED_UPDATED_AT = 1_700_000_000_000
const ENTRY = path.join(REPO_ROOT, 'src', 'main.mjs')

function seedArtPackSessions(host, suffix) {
  const emptyId = `s-empty-${suffix}`
  const activeId = `s-active-${suffix}`

  host.seedSession({
    sessionId: emptyId,
    title: `ArtPack Empty ${suffix}`,
    cwd: REPO_ROOT,
    updatedAt: FIXED_UPDATED_AT,
    events: [],
  })

  host.seedSession({
    sessionId: activeId,
    title: `ArtPack Active ${suffix}`,
    cwd: REPO_ROOT,
    updatedAt: FIXED_UPDATED_AT + 1000,
    projections: {
      contextPressure: { projectedTokens: 64000, contextWindow: 128000 },
    },
    events: [
      {
        seq: 1,
        type: 'user/message',
        data: { role: 'user', content: [{ type: 'text', text: 'Inspect src/main.mjs and verify rendering' }] },
      },
      {
        seq: 2,
        type: 'tool/call',
        data: { callId: `call-read-${suffix}`, name: 'read_file', arguments: '{"path":"src/main.mjs"}' },
      },
      {
        seq: 3,
        type: 'tool/result',
        data: {
          message: {
            toolCallId: `call-read-${suffix}`,
            isError: false,
            content: [{ type: 'text', text: 'read_file ok' }],
          },
        },
      },
      {
        seq: 4,
        type: 'assistant/message',
        data: {
          message: {
            role: 'assistant',
            content: [{
              type: 'text',
              text: 'Verification snippet:\n```js\nconst artPackProbe = 42\n```',
            }],
          },
        },
      },
      {
        seq: 5,
        type: 'approval/request',
        data: {
          toolName: 'run_shell',
          callId: `call-shell-${suffix}`,
          reason: 'Verify art-pack approval card rendering',
        },
      },
    ],
  })

  return { emptyId, activeId }
}

async function renderViewsForPack(host, { artPack, theme, emptyId, activeId, labelPrefix }) {
  const configToml = `theme = "${theme}"\nartPack = "${artPack}"\n`
  const hostAuthority = `127.0.0.1:${host.port}`

  const homeTui = await spawnTui([], {
    entry: ENTRY,
    cwd: REPO_ROOT,
    base: host.url,
    cookie: host.cookie,
    configToml,
    columns: 80,
    rows: 24,
  })
  let homeFrame
  try {
    homeFrame = await homeTui.waitForFrame(frame => {
      const plain = frame.plainRows.join('\n')
      return plain.includes(hostAuthority) && (plain.includes('主菜单') || plain.includes('dsh-trail'))
    })
    assertFrameBounds(homeFrame.raw, 80, 24, `${labelPrefix} /home (${theme})`)
    assertSymbolSafety(homeFrame.raw, {
      mode: 'rendered',
      forbidBareEmoji: true,
      label: `${labelPrefix} /home (${theme})`,
    })
    const homePlain = homeFrame.plainRows.join('\n')
    assert.match(homePlain, /dsh-trail/, `${labelPrefix} /home (${theme}): expected brand title`)
    assert.match(homePlain, /已连接/, `${labelPrefix} /home (${theme}): expected connected host status`)
  } finally {
    await homeTui.close()
  }

  const emptyTui = await spawnTui(['open', emptyId], {
    entry: ENTRY,
    cwd: REPO_ROOT,
    base: host.url,
    cookie: host.cookie,
    configToml,
    columns: 100,
    rows: 30,
  })
  let emptyFrame
  try {
    emptyFrame = await emptyTui.waitForFrame(frame => frame.plainRows.join('\n').includes('直接输入开始新会话'))
    assertFrameBounds(emptyFrame.raw, 100, 30, `${labelPrefix} empty (${theme})`)
    assertSymbolSafety(emptyFrame.raw, {
      mode: 'rendered',
      forbidBareEmoji: true,
      label: `${labelPrefix} empty (${theme})`,
    })
    assert.match(emptyFrame.plainRows.join('\n'), /[\u2580\u2584\u2588]/)
  } finally {
    await emptyTui.close()
  }

  const activeTui = await spawnTui(['open', activeId], {
    entry: ENTRY,
    cwd: REPO_ROOT,
    base: host.url,
    cookie: host.cookie,
    configToml,
    columns: 100,
    rows: 30,
  })
  let activeFrame
  try {
    activeFrame = await activeTui.waitForFrame(frame => {
      const plain = frame.plainRows.join('\n')
      return plain.includes('read_file') && plain.includes('const artPackProbe = 42') && plain.includes('50%')
    })
    assertFrameBounds(activeFrame.raw, 100, 30, `${labelPrefix} active (${theme})`)
    assertSymbolSafety(activeFrame.raw, {
      mode: 'rendered',
      forbidBareEmoji: true,
      label: `${labelPrefix} active (${theme})`,
    })
    assert.match(activeFrame.plainRows.join('\n'), /50%/)
  } finally {
    await activeTui.close()
  }

  return { home: homeFrame, empty: emptyFrame, active: activeFrame }
}

test('F12.1: built-in art-pack baseline passes symbols and golden-frames checks', () => {
  assert.doesNotThrow(() => {
    execFileSync(process.execPath, ['--test', 'test/symbols.test.mjs', 'test/golden-frames.test.mjs'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  })
})

test('F12.2: engineering artPack renders /home, empty, and active views across dark & light themes', async t => {
  const host = await createLoopbackHost()
  t.after(async () => { await host.close() })

  const { emptyId, activeId } = seedArtPackSessions(host, 'eng')
  for (const theme of ['midnight', 'paper-light']) {
    await renderViewsForPack(host, {
      artPack: 'engineering',
      theme,
      emptyId,
      activeId,
      labelPrefix: 'artpack(engineering)',
    })
  }
})

test('F12.3: atelier artPack renders safely across themes and differs visually from default and engineering', async t => {
  const host = await createLoopbackHost()
  t.after(async () => { await host.close() })

  const { emptyId, activeId } = seedArtPackSessions(host, 'atl')
  const defMidnight = await renderViewsForPack(host, {
    artPack: 'default',
    theme: 'midnight',
    emptyId,
    activeId,
    labelPrefix: 'artpack(default)',
  })
  const engMidnight = await renderViewsForPack(host, {
    artPack: 'engineering',
    theme: 'midnight',
    emptyId,
    activeId,
    labelPrefix: 'artpack(engineering)',
  })
  const atlMidnight = await renderViewsForPack(host, {
    artPack: 'atelier',
    theme: 'midnight',
    emptyId,
    activeId,
    labelPrefix: 'artpack(atelier)',
  })

  for (const theme of ['catppuccin-mocha', 'violet-frost']) {
    await renderViewsForPack(host, {
      artPack: 'atelier',
      theme,
      emptyId,
      activeId,
      labelPrefix: 'artpack(atelier)',
    })
  }

  assert.ok(['home', 'empty', 'active'].every(v => defMidnight[v].raw !== engMidnight[v].raw))
  assert.ok(['home', 'empty', 'active'].every(v => defMidnight[v].raw !== atlMidnight[v].raw))
  assert.ok(['home', 'empty', 'active'].every(v => engMidnight[v].raw !== atlMidnight[v].raw))
})

test('F12.4: Home Menu 偏好设置 -> 视觉风格 and session /artpack switch styles live cleanly', async t => {
  const host = await createLoopbackHost()
  t.after(async () => { await host.close() })
  const { activeId } = seedArtPackSessions(host, 'live')

  const homeTui = await spawnTui([], {
    entry: ENTRY,
    cwd: REPO_ROOT,
    base: host.url,
    cookie: host.cookie,
    configToml: 'theme = "midnight"\nartPack = "default"\n',
    columns: 90,
    rows: 26,
  })
  t.after(() => homeTui.close())

  await homeTui.waitForText('继续最近会话')
  const prefOff = homeTui.getOutput().length
  homeTui.sendKeys('6') // 偏好设置
  await homeTui.waitForText('视觉风格', { fromOffset: prefOff })

  const subOff = homeTui.getOutput().length
  homeTui.sendKeys('\u001b[B\r') // move to 视觉风格 and open submenu
  await homeTui.waitForText('基线风格（默认）', { fromOffset: subOff })

  const swOff = homeTui.getOutput().length
  homeTui.sendKeys('\u001b[B\r') // select engineering
  const engHomeFrame = await homeTui.waitForFrame(
    f => f.plainRows.join('\n').includes('已切换视觉风格：engineering'),
    { fromOffset: swOff },
  )
  assertFrameBounds(engHomeFrame.raw, 90, 26, 'home-live-switch-eng')
  await homeTui.close()

  const sessTui = await spawnTui(['open', activeId], {
    entry: ENTRY,
    cwd: REPO_ROOT,
    base: host.url,
    cookie: host.cookie,
    configToml: 'theme = "midnight"\nartPack = "default"\n',
    columns: 100,
    rows: 30,
  })
  t.after(() => sessTui.close())
  await sessTui.waitForText('const artPackProbe = 42')

  const off1 = sessTui.getOutput().length
  sessTui.sendKeys('/artpack atelier\r')
  const f1 = await sessTui.waitForFrame(
    f => f.plainRows.some(r => r.includes('已切换视觉风格：atelier')),
    { fromOffset: off1 },
  )
  assertFrameBounds(f1.raw, 100, 30, 'session-live-atelier')

  const off2 = sessTui.getOutput().length
  sessTui.sendKeys('/artpack default\r')
  const f2 = await sessTui.waitForFrame(
    f => f.plainRows.some(r => r.includes('已切换视觉风格：default')),
    { fromOffset: off2 },
  )
  assertFrameBounds(f2.raw, 100, 30, 'session-live-default')
})

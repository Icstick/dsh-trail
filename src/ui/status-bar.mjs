// Top status bar (Layouts B & C) and Layout C bottom input divider formatters.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { resolveContextPressure, resolveTimingStats } from './view.mjs'
import { spinGlyph } from './spin.mjs'
import { artPackOf } from './art-pack.mjs'
import { normalizeStatusBarLayout } from '../config.mjs'
import { S } from '../render/symbols.mjs'
import { formatDuration, cleanInline } from '../render/text-utils.mjs'
import { shortCwd, titleOf } from '../render/text.mjs'
import { visibleWidth, clipTo, clipFlat, padTo } from './width.mjs'

// User-facing strings for the top bar and the bottom divider, grouped by surface.
// Hoisted so wording can be read (and later translated) without chasing the code.
const LABELS = Object.freeze({
  // title row
  reconnecting: '重连中',
  sessionPrefix: '会话 ',
  // layout B telemetry row
  runningTools: '工具执行中',
  running: '运行中',
  idle: '空闲 ',
  idleAfterTurn: '空闲 \u00b7 上轮 ',
  idleWithDot: '空闲 \u00b7 ',
  queueAfter: ' \u00b7 队列 ',
  queuePrefix: '队列 ',
  ready: '就绪',
  // search indicator
  searchPrefix: '搜索 "',
  searchHint: ' \u00b7 F3/Alt+G 跳转 \u00b7 Esc 清除',
  // divider state labels
  editingQueued: '编辑排队项',
  steerMode: '插话模式',
  // shortcut hints
  hintNewline: ' 换行',
  hintFold: ' 折叠',
  hintSplit: ' 分屏',
})

export const SPARK_FRAMES = Object.freeze([
  '\u28c0\u28e4\u28f6\u28ff\u28f6\u28e4\u28c0\u28c0', // ⣀⣤⣶⣿⣶⣤⣀⣀
  '\u28e4\u28f6\u28ff\u28f6\u28e4\u28c0\u28c0\u28e4', // ⣤⣶⣿⣶⣤⣀⣀⣤
  '\u28f6\u28ff\u28f6\u28e4\u28c0\u28c0\u28e4\u28f6', // ⣶⣿⣶⣤⣀⣀⣤⣶
  '\u28ff\u28f6\u28e4\u28c0\u28c0\u28e4\u28f6\u28ff', // ⣿⣶⣤⣀⣀⣤⣶⣿
  '\u28f6\u28e4\u28c0\u28c0\u28e4\u28f6\u28ff\u28f6', // ⣶⣤⣀⣀⣤⣶⣿⣶
  '\u28e4\u28c0\u28c0\u28e4\u28f6\u28ff\u28f6\u28e4', // ⣤⣀⣀⣤⣶⣿⣶⣤
])

export function sparklineGlyph(spin, showSparkline = true) {
  if (!showSparkline) return ''
  const n = Number(spin)
  const idx = Number.isFinite(n)
    ? ((Math.trunc(n) % SPARK_FRAMES.length) + SPARK_FRAMES.length) % SPARK_FRAMES.length
    : 0
  return SPARK_FRAMES[idx]
}

const gitBranchCache = new Map()
const MAX_BRANCH_CACHE = 200

export function clearGitBranchCache() {
  gitBranchCache.clear()
}

const parseGitHead = content => {
  const head = String(content ?? '').trim()
  if (!head) return null
  if (head.startsWith('ref:')) {
    const ref = head.slice(4).trim()
    if (!ref) return null
    const branch = ref.startsWith('refs/heads/')
      ? ref.slice('refs/heads/'.length)
      : (ref.split('/').pop() || ref)
    return cleanInline(branch) || null
  }
  if (/^[0-9a-f]{7,64}$/i.test(head)) {
    return head.slice(0, 7)
  }
  return null
}

const lookupLocalGitBranch = resolvedCwd => {
  try {
    const rootStat = statSync(resolvedCwd)
    if (!rootStat.isDirectory()) return null
  } catch {
    return null
  }

  let dir = resolvedCwd
  while (true) {
    const gitPath = join(dir, '.git')
    let st = null
    try {
      st = statSync(gitPath)
    } catch {
      st = null
    }
    if (st) {
      try {
        let headPath = null
        if (st.isDirectory()) {
          headPath = join(gitPath, 'HEAD')
        } else if (st.isFile()) {
          const ptr = readFileSync(gitPath, 'utf8')
          const m = /^gitdir:\s*(.+)$/im.exec(ptr)
          if (m) {
            const rawDir = m[1].trim()
            const gitDir = isAbsolute(rawDir) ? rawDir : resolve(dir, rawDir)
            headPath = join(gitDir, 'HEAD')
          }
        }
        if (headPath) {
          const headText = readFileSync(headPath, 'utf8')
          return parseGitHead(headText)
        }
      } catch {
        return null
      }
      return null
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

export function resolveGitBranch(cwd, { isLocal = true, now = Date.now(), cacheTtlMs = 3000 } = {}) {
  if (!isLocal || typeof cwd !== 'string') return null
  const trimmed = cwd.trim()
  if (!trimmed) return null
  const resolvedCwd = resolve(trimmed)
  const hit = gitBranchCache.get(resolvedCwd)
  const clockNow = Number.isFinite(now) ? now : Date.now()
  if (hit && clockNow >= hit.at && clockNow - hit.at < cacheTtlMs) {
    return hit.branch
  }
  const branch = lookupLocalGitBranch(resolvedCwd)
  if (gitBranchCache.size >= MAX_BRANCH_CACHE) gitBranchCache.clear()
  gitBranchCache.set(resolvedCwd, { branch, at: clockNow })
  return branch
}

export function countActiveBackground(state) {
  const activeJobs = new Set()
  const activeAgents = new Set()
  let unkeyedJobs = 0
  let unkeyedAgents = 0

  for (const ev of state?.events ?? []) {
    const data = ev?.data ?? {}
    if (ev?.type === 'job/registered') {
      const id = data.jobId ?? data.id
      if (id !== undefined && id !== null && String(id) !== '') {
        activeJobs.add(String(id))
      } else {
        unkeyedJobs += 1
      }
    } else if (ev?.type === 'job/settled') {
      const id = data.jobId ?? data.id
      if (id !== undefined && id !== null && String(id) !== '') {
        activeJobs.delete(String(id))
      } else {
        unkeyedJobs = Math.max(0, unkeyedJobs - 1)
      }
    } else if (ev?.type === 'subagent/start') {
      const id = data.subagentId ?? data.id ?? data.agentId
      if (id !== undefined && id !== null && String(id) !== '') {
        activeAgents.add(String(id))
      } else {
        unkeyedAgents += 1
      }
    } else if (ev?.type === 'subagent/end') {
      const id = data.subagentId ?? data.id ?? data.agentId
      if (id !== undefined && id !== null && String(id) !== '') {
        activeAgents.delete(String(id))
      } else {
        unkeyedAgents = Math.max(0, unkeyedAgents - 1)
      }
    }
  }

  return {
    jobs: activeJobs.size + unkeyedJobs,
    agents: activeAgents.size + unkeyedAgents,
  }
}

const hasActiveToolCall = state => {
  const pendingTools = new Set()
  let unkeyed = 0
  for (const ev of state?.events ?? []) {
    const data = ev?.data ?? {}
    if (ev?.type === 'tool/call') {
      const cid = data.callId ?? data.id
      if (cid !== undefined && cid !== null && String(cid) !== '') pendingTools.add(String(cid))
      else unkeyed += 1
    } else if (ev?.type === 'tool/result') {
      const cid = data.message?.toolCallId ?? data.toolCallId ?? data.callId ?? data.id
      if (cid !== undefined && cid !== null && String(cid) !== '') pendingTools.delete(String(cid))
      else unkeyed = Math.max(0, unkeyed - 1)
    }
  }
  return pendingTools.size > 0 || unkeyed > 0
}

const abbreviateHomeCwd = rawCwd => {
  const clean = cleanInline(rawCwd)
  if (!clean) return ''
  try {
    const home = homedir()
    if (home) {
      const norm = clean.replace(/\\/g, '/')
      const normHome = home.replace(/\\/g, '/').replace(/\/+$/u, '')
      const isWin = process.platform === 'win32'
      const matches = isWin
        ? norm.toLowerCase().startsWith(normHome.toLowerCase())
        : norm.startsWith(normHome)
      if (matches) {
        const rest = norm.slice(normHome.length)
        if (!rest || rest.startsWith('/')) {
          const joined = '~' + rest
          const parts = joined.split('/').filter(Boolean)
          if (parts.length <= 3) return joined
          return '~/' + parts.slice(-2).join('/')
        }
      }
    }
  } catch {
    // fall back to shortCwd
  }
  return shortCwd(clean)
}

const leafDirName = rawCwd => {
  const clean = cleanInline(rawCwd)
  if (!clean) return ''
  const parts = clean.split(/[\\/]+/).map(s => s.trim()).filter(Boolean)
  return parts[parts.length - 1] || '?'
}

const renderGauge8 = (percent, pack = 'default') => {
  const cells = 8
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0))
  const filled = Math.max(0, Math.min(cells, Math.round((clamped / 100) * cells)))
  const bar = '\u2588'.repeat(filled) + '\u2591'.repeat(cells - filled)
  return pack === 'engineering' ? '[' + bar + ']' : bar
}

const paintSeg = (pal, fg, text, { bg = '', bold = false } = {}) => {
  if (!text) return ''
  const reset = pal?.reset || ''
  if (!reset) return text
  const boldSeq = bold && pal?.bold ? pal.bold : ''
  const prefix = boldSeq + bg + (fg || pal?.statusFg || '')
  return prefix ? prefix + text + reset : text
}

const paintGap = (pal, count, bg = '') => {
  if (!(count > 0)) return ''
  const spaces = ' '.repeat(count)
  const reset = pal?.reset || ''
  if (!reset || !bg) return spaces
  return bg + (pal?.statusFg || '') + spaces + reset
}

const buildContextInfo = (state, pal, narrow80, pack) => {
  const ctxInfo = resolveContextPressure(state)
  if (!ctxInfo) return { text: '', color: '' }
  const warn = ctxInfo.percent >= 85 ? '!' : ''
  const text = narrow80
    ? ctxInfo.percent + '%' + warn
    : 'ctx ' + ctxInfo.percent + '% ' + renderGauge8(ctxInfo.percent, pack) + warn
  const color = ctxInfo.percent >= 90
    ? (pal?.error || '')
    : (ctxInfo.percent >= 70 ? (pal?.warning || '') : (pal?.accent || pal?.info || ''))
  return { text, color }
}

const resolveSharedTokens = (state, extra = {}, width = 0, opts = {}) => {
  const pal = opts?.palette ?? null
  const pack = artPackOf(pal)
  const now = Number.isFinite(opts?.now) ? opts.now : Date.now()
  const showSessionId = opts?.showSessionId !== false
  const showBranch = opts?.showBranch !== false
  const showSparkline = opts?.showSparkline !== false
  const isLocalHost = opts?.isLocalHost !== false

  const narrow80 = width > 0 && width < 90
  const compact = width > 0 && width < 60

  const connected = Boolean(extra?.connected)
  const dot = connected ? '\u25cf' : '\u25cb ' + LABELS.reconnecting
  const dotColor = connected ? (pal?.success || pal?.accent || '') : (pal?.warning || '')

  const rawId = String(state?.header?.id ?? opts?.sessionId ?? '').replace(/^session-/, '')
  const shortId = cleanInline(rawId).slice(0, 8)
  const sidText = showSessionId && shortId ? '#' + shortId : ''

  const fromTitleOf = titleOf(state)
  const headerTitle = cleanInline(state?.header?.title ?? '')
  const title = fromTitleOf !== '(untitled)'
    ? fromTitleOf
    : (headerTitle || (shortId ? LABELS.sessionPrefix + shortId : 'dsh-trail'))

  const rawCwd = cleanInline(state?.header?.cwd ?? '')
  const branch = showBranch
    ? (opts?.branch !== undefined
      ? (opts.branch ? cleanInline(opts.branch) : null)
      : (cleanInline(state?.header?.gitBranch ?? state?.projections?.gitBranch ?? state?.projections?.values?.gitBranch ?? '')
        || resolveGitBranch(rawCwd, { isLocal: isLocalHost, now })))
    : null

  let dirPart = ''
  if (showBranch && rawCwd) {
    if (narrow80) {
      dirPart = leafDirName(rawCwd)
    } else {
      const dirText = abbreviateHomeCwd(rawCwd)
      dirPart = branch ? dirText + ' (git:' + branch + ')' : dirText
    }
  } else if (showBranch && branch && !narrow80) {
    dirPart = '(git:' + branch + ')'
  }

  const preset = cleanInline(state?.header?.agentPreset ?? '')
  const selection = state?.projections?.modelSelection
  const modelObj = selection?.next ?? selection?.lastUsed
  const model = cleanInline(modelObj?.model ?? '')
  const modelStr = narrow80
    ? (model || preset)
    : [preset, model].filter(Boolean).join(' \u00b7 ')

  const ctx = buildContextInfo(state, pal, narrow80, pack)
  const bgCounts = countActiveBackground(state)
  const timing = resolveTimingStats(state, extra, now)

  return {
    pal,
    pack,
    now,
    narrow80,
    compact,
    connected,
    dot,
    dotColor,
    sidText,
    title,
    dirPart,
    modelStr,
    ctx,
    bgCounts,
    timing,
    showSparkline,
  }
}

const finalizeSurfaceLine = (styledSegments, plainWidth, width, pal, bg) => {
  if (!(width > 0)) return styledSegments
  if (plainWidth >= width) {
    return clipTo(styledSegments, width)
  }
  return styledSegments + paintGap(pal, width - plainWidth, bg)
}

const renderTopBarLayoutB = (state, extra, width, opts) => {
  const tk = resolveSharedTokens(state, extra, width, opts)
  const { pal, narrow80, compact, dot, dotColor, sidText, title, dirPart, modelStr, ctx, bgCounts, timing, showSparkline } = tk
  const bg = pal?.statusBg || ''
  const pillBg = pal?.statusPillBg || ''
  const reset = pal?.reset || ''

  // Row 1: ● title [#id]    ~/dir ( branch)    ⚙︎ N job · M agent
  const rightR1Plain = (bgCounts.jobs > 0 || bgCounts.agents > 0)
    ? (compact
      ? S.tool + ' ' + bgCounts.jobs + 'j/' + bgCounts.agents + 'a'
      : S.tool + ' ' + bgCounts.jobs + ' job \u00b7 ' + bgCounts.agents + ' agent')
    : ''

  const sidPillText = sidText
    ? (reset && pillBg ? ' ' + sidText + ' ' : (reset ? sidText : '[' + sidText + ']'))
    : ''

  const dotW = visibleWidth(dot)
  const sidW = sidPillText ? visibleWidth(sidPillText) : 0
  const rightR1W = visibleWidth(rightR1Plain)

  let fittedTitle = title
  let fittedDir = dirPart
  let fittedSid = sidPillText
  let fittedRightR1 = rightR1Plain

  if (width > 0) {
    if (rightR1W > Math.floor(width * 0.45)) {
      fittedRightR1 = clipTo(rightR1Plain, Math.max(4, Math.floor(width * 0.4)), { ellipsis: '\u2026' })
    }
    const rW = visibleWidth(fittedRightR1)
    const minMidGap = rW > 0 ? 2 : 0
    const leftFixedNoTitle = dotW + 1 + (sidW > 0 ? 1 + sidW : 0)
    const availForTitleAndDir = Math.max(0, width - rW - minMidGap - leftFixedNoTitle)

    if (fittedDir) {
      const dirReserve = Math.min(visibleWidth(fittedDir), Math.max(0, availForTitleAndDir - 8))
      if (dirReserve >= 6) {
        fittedDir = clipTo(fittedDir, dirReserve, { ellipsis: '\u2026' })
      } else {
        fittedDir = ''
      }
    }
    const dirNeed = fittedDir ? visibleWidth(fittedDir) + 2 : 0
    const titleBudget = Math.max(0, availForTitleAndDir - dirNeed)
    if (titleBudget >= 2) {
      fittedTitle = clipTo(title, titleBudget, { ellipsis: '\u2026' })
    } else if (fittedSid && width - rW - minMidGap - dotW - 1 < sidW + 2) {
      fittedSid = ''
      fittedTitle = clipTo(title, Math.max(1, width - rW - minMidGap - dotW - 1), { ellipsis: '\u2026' })
    } else {
      fittedTitle = clipTo(title, Math.max(1, titleBudget), { ellipsis: '\u2026' })
    }
  }

  const r1LeftParts = [
    paintSeg(pal, dotColor, dot, { bg }),
    paintGap(pal, 1, bg),
    paintSeg(pal, pal?.assistantText || pal?.statusFg || pal?.bold, fittedTitle, { bg, bold: true }),
  ]
  if (fittedSid) {
    r1LeftParts.push(paintGap(pal, 1, bg))
    r1LeftParts.push(paintSeg(pal, pal?.info || pal?.accent, fittedSid, { bg: pillBg || bg }))
  }
  const r1LeftStyled = r1LeftParts.join('')
  const r1LeftW = visibleWidth(dot) + 1 + visibleWidth(fittedTitle) + (fittedSid ? 1 + visibleWidth(fittedSid) : 0)

  const r1DirStyled = fittedDir ? paintSeg(pal, pal?.systemMuted || pal?.dim, fittedDir, { bg }) : ''
  const r1DirW = visibleWidth(fittedDir)

  const r1RightStyled = fittedRightR1 ? paintSeg(pal, pal?.statusFg || pal?.dim, fittedRightR1, { bg }) : ''
  const r1RightActualW = visibleWidth(fittedRightR1)

  let row1Styled = ''
  let row1W = 0
  if (width > 0) {
    if (r1DirW > 0 && r1RightActualW > 0) {
      const rem = Math.max(0, width - r1LeftW - r1DirW - r1RightActualW)
      const g1 = Math.max(1, Math.floor(rem / 2))
      const g2 = Math.max(1, rem - g1)
      row1Styled = r1LeftStyled + paintGap(pal, g1, bg) + r1DirStyled + paintGap(pal, g2, bg) + r1RightStyled
      row1W = r1LeftW + g1 + r1DirW + g2 + r1RightActualW
    } else if (r1DirW > 0) {
      const g1 = Math.max(1, width - r1LeftW - r1DirW)
      row1Styled = r1LeftStyled + paintGap(pal, g1, bg) + r1DirStyled
      row1W = r1LeftW + g1 + r1DirW
    } else if (r1RightActualW > 0) {
      const g1 = Math.max(1, width - r1LeftW - r1RightActualW)
      row1Styled = r1LeftStyled + paintGap(pal, g1, bg) + r1RightStyled
      row1W = r1LeftW + g1 + r1RightActualW
    } else {
      row1Styled = r1LeftStyled
      row1W = r1LeftW
    }
  } else {
    row1Styled = [r1LeftStyled, r1DirStyled, r1RightStyled].filter(Boolean).join(paintGap(pal, 2, bg))
  }
  const row1 = finalizeSurfaceLine(row1Styled, row1W, width, pal, bg)

  // Row 2: [preset · model]    <spin> <state> · <elapsed> · <rate>c/s <spark>    ctx XX% ████░░░░
  let modelPillText = modelStr
    ? (reset && pillBg ? ' ' + modelStr + ' ' : '[' + modelStr + ']')
    : ''
  if (width > 0 && modelPillText) {
    const maxModelW = Math.max(6, Math.floor(width * 0.4))
    if (visibleWidth(modelPillText) > maxModelW) {
      const clippedModel = clipTo(modelStr, Math.max(2, maxModelW - 2), { ellipsis: '\u2026' })
      modelPillText = reset && pillBg ? ' ' + clippedModel + ' ' : '[' + clippedModel + ']'
    }
  }

  let ctxText = ctx.text
  if (width > 0 && ctxText && width < 40) {
    ctxText = ''
  }

  const runGlyph = extra?.spin === undefined || extra?.spin === null ? '\u27f3' : spinGlyph(extra.spin)
  const buildMidRunning = ({ withSpark = true, withRate = true, withElapsed = true } = {}) => {
    const toolActive = hasActiveToolCall(state) || bgCounts.jobs > 0 || bgCounts.agents > 0
    const stateLabel = toolActive ? LABELS.runningTools : LABELS.running
    const parts = [runGlyph + ' ' + stateLabel]
    if (withElapsed && timing.elapsedMs !== null) parts.push(formatDuration(timing.elapsedMs))
    if (withRate && timing.rateCps !== null) parts.push(timing.rateCps + 'c/s')
    const base = parts.join(' \u00b7 ')
    const spark = withSpark && timing.activelyStreaming ? sparklineGlyph(extra?.spin, showSparkline) : ''
    return spark ? base + ' ' + spark : base
  }
  const buildMidIdle = () => {
    if (timing.lastTurnDurationMs !== null) {
      const base = (narrow80 ? LABELS.idle : LABELS.idleAfterTurn) + formatDuration(timing.lastTurnDurationMs)
      return extra?.queueSize > 0 ? base + LABELS.queueAfter + extra.queueSize : base
    }
    return extra?.queueSize > 0 ? LABELS.queuePrefix + extra.queueSize : LABELS.ready
  }

  let midPlain = extra?.running ? buildMidRunning() : buildMidIdle()
  let midColor = extra?.running
    ? (pal?.warning || pal?.steerAccent || pal?.tool || '')
    : (pal?.systemMuted || pal?.dim || '')

  const mW = visibleWidth(modelPillText)
  const cW = visibleWidth(ctxText)
  if (width > 0) {
    const midBudget = Math.max(0, width - mW - cW - (mW > 0 ? 1 : 0) - (cW > 0 ? 1 : 0))
    if (midBudget <= 2) {
      midPlain = ''
    } else if (visibleWidth(midPlain) > midBudget) {
      if (extra?.running) {
        for (const attempt of [
          buildMidRunning({ withSpark: false, withRate: true, withElapsed: true }),
          buildMidRunning({ withSpark: false, withRate: false, withElapsed: true }),
          buildMidRunning({ withSpark: false, withRate: false, withElapsed: false }),
        ]) {
          midPlain = attempt
          if (visibleWidth(midPlain) <= midBudget) break
        }
      }
      if (visibleWidth(midPlain) > midBudget) {
        midPlain = clipTo(midPlain, midBudget, { ellipsis: '\u2026' })
      }
    }
  }

  const r2LeftStyled = modelPillText
    ? paintSeg(pal, pal?.job || pal?.accent, modelPillText, { bg: pillBg || bg })
    : ''
  const r2MidStyled = midPlain ? paintSeg(pal, midColor, midPlain, { bg }) : ''
  const r2RightStyled = ctxText ? paintSeg(pal, ctx.color, ctxText, { bg }) : ''
  const midW = visibleWidth(midPlain)

  let row2Styled = ''
  let row2W = 0
  if (width > 0) {
    if (mW > 0 && midW > 0 && cW > 0) {
      const rem = Math.max(0, width - mW - midW - cW)
      const g1 = Math.max(1, Math.floor(rem / 2))
      const g2 = Math.max(1, rem - g1)
      row2Styled = r2LeftStyled + paintGap(pal, g1, bg) + r2MidStyled + paintGap(pal, g2, bg) + r2RightStyled
      row2W = mW + g1 + midW + g2 + cW
    } else if (mW > 0 && cW > 0) {
      const g = Math.max(1, width - mW - cW)
      row2Styled = r2LeftStyled + paintGap(pal, g, bg) + r2RightStyled
      row2W = mW + g + cW
    } else if (midW > 0 && cW > 0) {
      const g = Math.max(1, width - midW - cW)
      row2Styled = r2MidStyled + paintGap(pal, g, bg) + r2RightStyled
      row2W = midW + g + cW
    } else if (mW > 0 && midW > 0) {
      const g = Math.max(1, width - mW - midW)
      row2Styled = r2LeftStyled + paintGap(pal, g, bg) + r2MidStyled
      row2W = mW + g + midW
    } else {
      row2Styled = r2LeftStyled || r2MidStyled || r2RightStyled
      row2W = mW || midW || cW
    }
  } else {
    row2Styled = [r2LeftStyled, r2MidStyled, r2RightStyled].filter(Boolean).join(paintGap(pal, 2, bg))
  }
  const row2 = finalizeSurfaceLine(row2Styled, row2W, width, pal, bg)

  return [row1, row2]
}

const renderTopBarLayoutC = (state, extra, width, opts) => {
  const tk = resolveSharedTokens(state, extra, width, opts)
  const { pal, dot, dotColor, sidText, title, dirPart, modelStr, ctx } = tk
  const bg = pal?.statusBg || ''

  // Strictly static top row: NO spin, NO elapsed, NO rateCps, NO sparkline
  let fittedModel = modelStr
  let fittedCtx = ctx.text
  if (width > 0) {
    if (width < 36) {
      fittedModel = ''
      fittedCtx = ''
    } else if (width < 46) {
      fittedModel = ''
    } else if (width < 60 && visibleWidth(fittedModel) > 14) {
      fittedModel = clipTo(fittedModel, 14, { ellipsis: '\u2026' })
    }
  }

  const rightJoinPlain = [fittedModel, fittedCtx].filter(Boolean).join(' \u2502 ')
  const rightW = visibleWidth(rightJoinPlain)

  let fittedSid = sidText
  let fittedDir = dirPart
  let fittedTitle = title

  if (width > 0) {
    const minGap = rightW > 0 ? 2 : 0
    const leftBudget = Math.max(1, width - rightW - minGap)
    const dotPartW = visibleWidth(dot) + 1
    let rem = Math.max(0, leftBudget - dotPartW)

    if (fittedSid && rem < visibleWidth(fittedSid) + 5) {
      fittedSid = ''
    }
    const sidAddW = fittedSid ? visibleWidth(fittedSid) + 1 : 0
    rem = Math.max(0, rem - sidAddW)

    if (fittedDir) {
      const dirWithSepW = 3 + visibleWidth(fittedDir)
      if (rem - dirWithSepW >= 6) {
        // fits nicely
      } else if (rem >= 16) {
        const dirCap = Math.max(4, rem - 9)
        fittedDir = clipTo(fittedDir, dirCap, { ellipsis: '\u2026' })
      } else {
        fittedDir = ''
      }
    }
    const dirAddW = fittedDir ? 3 + visibleWidth(fittedDir) : 0
    const titleBudget = Math.max(1, rem - dirAddW)
    fittedTitle = clipTo(title, titleBudget, { ellipsis: '\u2026' })
  }

  const leftSegs = [
    paintSeg(pal, dotColor, dot, { bg }),
    paintGap(pal, 1, bg),
    paintSeg(pal, pal?.assistantText || pal?.statusFg || pal?.bold, fittedTitle, { bg, bold: true }),
  ]
  let leftW = visibleWidth(dot) + 1 + visibleWidth(fittedTitle)
  if (fittedSid) {
    leftSegs.push(paintGap(pal, 1, bg))
    leftSegs.push(paintSeg(pal, pal?.info || pal?.accent, fittedSid, { bg }))
    leftW += 1 + visibleWidth(fittedSid)
  }
  if (fittedDir) {
    leftSegs.push(paintSeg(pal, pal?.systemMuted || pal?.dim, ' \u00b7 ' + fittedDir, { bg }))
    leftW += 3 + visibleWidth(fittedDir)
  }

  const rightSegs = []
  if (fittedModel) rightSegs.push(paintSeg(pal, pal?.statusFg || pal?.dim, fittedModel, { bg }))
  if (fittedModel && fittedCtx) rightSegs.push(paintSeg(pal, pal?.border || pal?.dim, ' \u2502 ', { bg }))
  if (fittedCtx) rightSegs.push(paintSeg(pal, ctx.color, fittedCtx, { bg }))

  const leftStyled = leftSegs.join('')
  const rightStyled = rightSegs.join('')

  let rowStyled = ''
  let rowW = leftW + rightW
  if (width > 0) {
    if (rightW > 0) {
      const gap = Math.max(1, width - leftW - rightW)
      rowStyled = leftStyled + paintGap(pal, gap, bg) + rightStyled
      rowW = leftW + gap + rightW
    } else {
      rowStyled = leftStyled
      rowW = leftW
    }
  } else {
    rowStyled = rightW > 0 ? leftStyled + paintGap(pal, 2, bg) + rightStyled : leftStyled
  }

  return [finalizeSurfaceLine(rowStyled, rowW, width, pal, bg)]
}

export function renderTopStatusBar(state, extra = {}, width = 0, opts = {}) {
  const layout = normalizeStatusBarLayout(opts?.layout)
  if (layout === 'B') return renderTopBarLayoutB(state, extra, width, opts)
  return renderTopBarLayoutC(state, extra, width, opts)
}

const formatSearchLabel = ui => {
  if (!ui?.search?.query) return ''
  const count = ui.search.matches?.length
    ? (ui.search.index + 1) + '/' + ui.search.matches.length
    : '0'
  return LABELS.searchPrefix + clipFlat(ui.search.query, 14) + '" ' + count + LABELS.searchHint
}

const DEFAULT_SHORTCUT_SPECS = {
  'input:newline': 'shift+enter',
  'tools:cycle-level': 'ctrl+o',
  'app:prefix': 'ctrl+b',
}

const formatCompactShortcut = (keymap, action, defaultGlyph) => {
  if (!keymap || typeof keymap.spec !== 'function') return defaultGlyph
  const spec = keymap.spec(action)
  if (!spec) return ''
  const norm = String(spec).trim().toLowerCase()
  if (!norm) return ''
  if (norm === DEFAULT_SHORTCUT_SPECS[action]) return defaultGlyph
  if (norm.startsWith('ctrl+') && norm.length === 6) return '^' + norm.slice(5).toUpperCase()
  return keymap.label?.(action) || defaultGlyph
}

export function renderBottomDivider(state, extra = {}, width = 0, opts = {}) {
  const layout = normalizeStatusBarLayout(opts?.layout)
  const ui = opts?.ui ?? null
  const keymap = opts?.keymap ?? null
  const showSparkline = opts?.showSparkline !== false
  const now = Number.isFinite(opts?.now) ? opts.now : Date.now()

  const searchLabel = formatSearchLabel(ui)
  const editLabel = ui?.editing
    ? '\u270e ' + LABELS.editingQueued
    : (ui?.steer ? '\u21e2 ' + LABELS.steerMode : searchLabel)

  if (layout === 'B') {
    return {
      ruleLabel: editLabel,
      ruleRight: '',
      ruleLabelRole: 'steerAccent',
    }
  }

  const timing = resolveTimingStats(state, extra, now)
  const bgCounts = countActiveBackground(state)
  const bgSummary = [
    bgCounts.jobs > 0 ? S.tool + ' ' + bgCounts.jobs : '',
    bgCounts.agents > 0 ? '\u25c8 ' + bgCounts.agents : '',
  ].filter(Boolean).join(' ')
  const runGlyph = extra?.spin === undefined || extra?.spin === null ? '\u27f3' : spinGlyph(extra.spin)
  const maxLabelW = width > 0 ? Math.max(8, width - 4) : Infinity

  const pickFitting = candidates => {
    for (const cand of candidates) {
      if (cand && visibleWidth(cand) <= maxLabelW) return cand
    }
    return candidates[candidates.length - 1] ?? ''
  }

  let liveText = ''
  let liveRole = 'systemMuted'
  if (extra?.running) {
    liveRole = 'warning'
    const labelVerb = (hasActiveToolCall(state) && !timing.activelyStreaming) ? LABELS.runningTools : LABELS.running
    const buildRunning = ({ withSpark = true, withBg = true, withQueue = true, withRate = true, withElapsed = true } = {}) => {
      const parts = [runGlyph + ' ' + labelVerb]
      if (withElapsed && timing.elapsedMs !== null) parts.push(formatDuration(timing.elapsedMs))
      if (withRate && timing.rateCps !== null) parts.push(timing.rateCps + 'c/s')
      if (withBg && bgSummary) parts.push(bgSummary)
      if (withQueue && extra?.queueSize > 0) parts.push(LABELS.queuePrefix + extra.queueSize)
      const base = parts.join(' \u00b7 ')
      const spark = withSpark && timing.activelyStreaming ? sparklineGlyph(extra?.spin, showSparkline) : ''
      return spark ? base + ' ' + spark : base
    }
    liveText = pickFitting([
      buildRunning({ withSpark: true, withBg: true, withQueue: width >= 90, withRate: true, withElapsed: true }),
      buildRunning({ withSpark: false, withBg: true, withQueue: width >= 90, withRate: true, withElapsed: true }),
      buildRunning({ withSpark: false, withBg: true, withQueue: false, withRate: true, withElapsed: true }),
      buildRunning({ withSpark: false, withBg: true, withQueue: false, withRate: false, withElapsed: true }),
      buildRunning({ withSpark: false, withBg: true, withQueue: false, withRate: false, withElapsed: false }),
      buildRunning({ withSpark: false, withBg: false, withQueue: false, withRate: false, withElapsed: false }),
    ])
  } else if (timing.lastTurnDurationMs !== null) {
    const idleBase = LABELS.idleWithDot + formatDuration(timing.lastTurnDurationMs)
    const queuePart = extra?.queueSize > 0 ? LABELS.queuePrefix + extra.queueSize : ''
    liveText = pickFitting([
      [idleBase, bgSummary, queuePart].filter(Boolean).join(' \u00b7 '),
      [idleBase, bgSummary].filter(Boolean).join(' \u00b7 '),
      idleBase,
    ])
    if (bgSummary) liveRole = 'warning'
  } else if (bgSummary || extra?.queueSize > 0) {
    const queuePart = extra?.queueSize > 0 ? LABELS.queuePrefix + extra.queueSize : ''
    liveText = pickFitting([
      [bgSummary, queuePart].filter(Boolean).join(' \u00b7 '),
      bgSummary || queuePart,
    ])
    liveRole = 'warning'
  }

  let ruleLabel = liveText
  let ruleLabelRole = liveRole
  if (editLabel) {
    ruleLabelRole = 'steerAccent'
    if (liveText && !ui?.search?.query && (width === 0 || width >= 76)) {
      const combined = editLabel + ' \u00b7 ' + liveText
      ruleLabel = visibleWidth(combined) <= maxLabelW ? combined : editLabel
    } else {
      ruleLabel = editLabel
    }
  }

  let ruleRight = ''
  if (opts?.showShortcuts !== false && (width === 0 || width >= 55)) {
    const parts = []
    const nl = formatCompactShortcut(keymap, 'input:newline', '\u21e7\u23ce')
    if (nl) parts.push(nl + LABELS.hintNewline)
    const fold = formatCompactShortcut(keymap, 'tools:cycle-level', '^O')
    if (fold) parts.push(fold + LABELS.hintFold)
    const splitKey = formatCompactShortcut(keymap, 'app:prefix', '^B')
    if (splitKey) parts.push(splitKey + LABELS.hintSplit)
    const hint = parts.join(' \u00b7 ')
    const labelW = ruleLabel ? visibleWidth(ruleLabel) + 4 : 0
    if (hint && (width === 0 || labelW + visibleWidth(hint) + 4 <= width)) {
      ruleRight = hint
    }
  }

  return { ruleLabel, ruleRight, ruleLabelRole }
}

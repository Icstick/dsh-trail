// Card/canvas layout helpers and frame renderer for dsh-trail Home.
// Uses strictly 1-cell safe box/status glyphs (no bare emoji symbols).
import { cleanInline } from '../render/text-utils.mjs'
import { visibleWidth, clipFlat, padTo, wrap } from '../ui/width.mjs'
import { renderHomeBanner } from '../ui/ascii-art.mjs'
import { artPackOf } from '../ui/art-pack.mjs'

// Status capsule, prompt and viewer wording drawn by the Home frame.
const LABELS = Object.freeze({
  // status capsule
  connected: '已连接',
  unauthenticated: '未鉴权',
  disconnected: '未连接',
  hostNotFound: '未找到 Host',
  recentPrefix: '最近：',
  sessions: (total, running) => '  ' + total + ' 个会话（' + running + ' 运行中）',
  // input prompt
  inputTitle: '请输入',
  inputHelp: 'Enter 提交 · Esc 返回',
  inputAllowBlankHelp: 'Enter 提交/空回车建空白 · Esc 返回',
  completeHint: '↑↓ 选 · Tab/Enter 补全 · Esc 关补全',
  inputStatusHint: 'Enter 提交 · Ctrl+U 清空 · Esc 返回',
  referenceHint: (from, to, total) => '  @引用 ' + from + '-' + to + '/' + total + '（↑↓ 选 · Tab/Enter 补全 · Esc 关）',
  // text viewer
  viewerTitle: '详情',
  viewerRange: (from, to, total) => from + '-' + to + '/' + total + ' 行',
  viewerTotal: total => total + ' 行',
  viewerScrollHint: '↑↓/PgUp/PgDn 滚动 · Esc 返回',
  viewerScrollHintShort: '↑↓ 滚动 · Esc 返回',
  // menu card
  menuHint: '↑↓ 选 · Enter 确认 · r 扫描 · n 新建 · d 检查 · Esc 返回',
  menuHintCompact: '↑↓ · Enter · r 扫描 · n 新建 · Esc',
})

function buildRoundedCard({ title, badge, hint, innerLines, boxWidth, leftPad, pal, reset }) {
  const pack = artPackOf(pal)
  const paint = (col, s) => (col && reset ? col + s + reset : s)
  const borderCol = pal.borderFocus || pal.accent || pal.border || ''
  const titleCol = pal.heading || pal.accent || pal.bold || ''
  const dimCol = pal.dim || ''
  const badgeCol = pack === 'atelier' ? (pal.accent || dimCol) : dimCol
  const surfaceBg = pack === 'atelier' && reset ? (pal.surfacePopup || '') : ''
  const innerTop = Math.max(2, boxWidth - 2)
  const innerW = Math.max(1, boxWidth - 4)

  const rawTitle = cleanInline(title)
  const rawBadge = cleanInline(badge)
  const rawHint = cleanInline(hint)
  const cleanTitle = pack === 'atelier' && rawTitle ? '\u2726\uFE0E ' + rawTitle : rawTitle
  const cleanBadge = pack === 'engineering' && rawBadge
    ? '[' + rawBadge + ']'
    : (pack === 'atelier' && rawBadge ? '\u25c8 ' + rawBadge : rawBadge)
  const cleanHint = pack === 'atelier' && rawHint ? '\u25c7 ' + rawHint : rawHint

  const tl = pack === 'engineering' ? '\u250c' : '\u256d'
  const tr = pack === 'engineering' ? '\u2510' : '\u256e'
  const bl = pack === 'engineering' ? '\u2514' : '\u2570'
  const br = pack === 'engineering' ? '\u2518' : '\u256f'
  const divFill = pack === 'atelier' ? '\u2504' : '\u2500'

  let topLine
  if (cleanTitle && cleanBadge && innerTop >= 12) {
    const minTitleCols = Math.min(visibleWidth(cleanTitle), Math.max(8, innerTop - 10))
    const maxBadge = Math.max(1, innerTop - 7 - minTitleCols)
    const badgeBudget = Math.max(1, Math.min(visibleWidth(cleanBadge), Math.max(Math.floor(innerTop * 0.56), maxBadge)))
    const badgeStr = clipFlat(cleanBadge, badgeBudget)
    const badgeW = visibleWidth(badgeStr)
    const titleAvail = innerTop - 7 - badgeW
    if (titleAvail >= 2) {
      const titleStr = clipFlat(cleanTitle, titleAvail)
      const gap = Math.max(1, innerTop - 6 - visibleWidth(titleStr) - badgeW)
      topLine = leftPad
        + paint(borderCol, tl + '\u2500 ')
        + paint(titleCol, titleStr)
        + paint(borderCol, ' ' + '\u2500'.repeat(gap) + ' ')
        + paint(badgeCol, badgeStr)
        + paint(borderCol, ' \u2500' + tr)
    }
  }
  if (!topLine && cleanTitle && innerTop >= 6) {
    const titleStr = clipFlat(cleanTitle, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(titleStr))
    topLine = leftPad
      + paint(borderCol, tl + '\u2500 ')
      + paint(titleCol, titleStr)
      + paint(borderCol, ' ' + '\u2500'.repeat(fill) + tr)
  }
  if (!topLine) {
    topLine = leftPad + paint(borderCol, tl + '\u2500'.repeat(innerTop) + tr)
  }

  let bottomLine
  if (cleanHint && innerTop >= 8) {
    const hintStr = clipFlat(cleanHint, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(hintStr))
    bottomLine = leftPad
      + paint(borderCol, bl + '\u2500 ')
      + paint(dimCol, hintStr)
      + paint(borderCol, ' ' + '\u2500'.repeat(fill) + br)
  } else {
    bottomLine = leftPad + paint(borderCol, bl + '\u2500'.repeat(innerTop) + br)
  }

  const out = [topLine]
  for (const row of innerLines) {
    if (row?.divider) {
      out.push(leftPad + paint(borderCol, '\u251c' + divFill.repeat(innerTop) + '\u2524'))
      continue
    }
    const text = typeof row === 'string' ? row : (row?.text ?? '')
    const rowBg = row?.bg ?? ''
    const fitted = padTo(text, innerW)
    const cellClose = reset || (fitted.includes('\x1b[') ? '\x1b[0m' : '')
    if (rowBg && reset) {
      out.push(
        leftPad
        + paint(borderCol, '\u2502')
        + rowBg + ' ' + fitted + ' ' + reset
        + paint(borderCol, '\u2502'),
      )
    } else if (surfaceBg && reset) {
      out.push(
        leftPad
        + paint(borderCol, '\u2502')
        + surfaceBg + ' ' + fitted.replaceAll(reset, reset + surfaceBg) + ' ' + reset
        + paint(borderCol, '\u2502'),
      )
    } else {
      out.push(
        leftPad
        + paint(borderCol, '\u2502')
        + ' ' + fitted + cellClose + ' '
        + paint(borderCol, '\u2502'),
      )
    }
  }
  out.push(bottomLine)
  return out
}

function buildStatusLines({ st, busyText, short, inner, paint, pal }) {
  const dimCol = pal.dim || ''
  const accentCol = pal.accent || pal.heading || pal.bold || ''
  const okCol = pal.success || pal.accent || ''
  const warnCol = pal.warning || pal.tool || ''
  const errCol = pal.error || ''

  const statusLines = []
  if (busyText) {
    statusLines.push(paint(accentCol, clipFlat('\u25cc ' + busyText, inner)))
  } else if (st.status === 'connected') {
    const line1 = `\u25cf ${LABELS.connected}  ${cleanInline(st.base)}  [${cleanInline(st.sourceLabel || LABELS.connected)}]`
    statusLines.push(paint(okCol, clipFlat(line1, inner)))
    if (!short) {
      const recentInfo = st.recentSession
        ? ` · ${LABELS.recentPrefix}${cleanInline(st.recentSession.title || st.recentSession.id)}`
        : ''
      const line2 = LABELS.sessions(st.totalCount ?? 0, st.runningCount ?? 0) + recentInfo
      statusLines.push(paint(dimCol, clipFlat(line2, inner)))
    }
  } else if (st.status === 'auth_failed') {
    statusLines.push(paint(warnCol, clipFlat(`\u25d0 ${LABELS.unauthenticated}  ${cleanInline(st.base)}  [${cleanInline(st.error || '401')}]`, inner)))
    if (!short && st.hint) {
      statusLines.push(paint(dimCol, clipFlat('  ' + st.hint, inner)))
    }
  } else {
    statusLines.push(paint(errCol, clipFlat(`\u25cb ${LABELS.disconnected}  ${cleanInline(st.base)}  [${cleanInline(st.error || LABELS.hostNotFound)}]`, inner)))
    if (!short && st.hint) {
      statusLines.push(paint(dimCol, clipFlat('  ' + st.hint, inner)))
    }
  }
  return statusLines
}

function renderInputMode({
  inputState,
  notice,
  st,
  statusLines,
  short,
  bodyRows,
  inner,
  boxWidth,
  leftPad,
  leftPadCols,
  headerTitle,
  headerBadge,
  pal,
  reset,
  paint,
  selStyle,
}) {
  const dimCol = pal.dim || ''
  const accentCol = pal.accent || pal.heading || pal.bold || ''
  const borderCol = pal.borderFocus || pal.accent || pal.border || ''
  const okCol = pal.success || pal.accent || ''
  const errCol = pal.error || ''

  const promptHeader = paint(accentCol, clipFlat(inputState.title || LABELS.inputTitle, inner))
  const helpLine = paint(dimCol, clipFlat(inputState.help || LABELS.inputHelp, inner))
  const inputInner = Math.max(1, inner - 4)
  const win = inputState.window
  const inputBoxRow =
    paint(borderCol, '\u250c' + '\u2500'.repeat(Math.max(0, inner - 2)) + '\u2510')
  const inputMidRow =
    paint(borderCol, '\u2502') + ' ' + paint(pal.userText || '', padTo(win.shown, inputInner)) + ' ' + paint(borderCol, '\u2502')
  const inputBotRow =
    paint(borderCol, '\u2514' + '\u2500'.repeat(Math.max(0, inner - 2)) + '\u2518')

  const innerLines = short
    ? [promptHeader, inputBoxRow, inputMidRow, inputBotRow]
    : [...statusLines, { divider: true }, promptHeader, helpLine, '', inputBoxRow, inputMidRow, inputBotRow]
  const compList = Array.isArray(inputState.completions) ? inputState.completions : []
  if (!short && compList.length > 0) {
    const compIdx = Math.max(0, Math.min(compList.length - 1, inputState.completionIndex ?? 0))
    const maxShown = Math.min(5, Math.max(1, bodyRows - innerLines.length - 4))
    const start = compIdx >= maxShown ? Math.min(compList.length - maxShown, compIdx - maxShown + 1) : 0
    const shownComps = compList.slice(start, start + maxShown)
    innerLines.push(paint(dimCol, clipFlat(LABELS.referenceHint(start + 1, start + shownComps.length, compList.length), inner)))
    for (let i = 0; i < shownComps.length; i += 1) {
      const comp = shownComps[i]
      const active = start + i === compIdx
      const namePart = cleanInline(comp.text)
      const descPart = comp.description ? cleanInline(comp.description) : ''
      const rowStr = '  ' + (active ? '\u25b8 ' : '  ') + namePart + (descPart ? '  ' + descPart : '')
      const fittedRow = clipFlat(rowStr, inner)
      if (active && selStyle && reset) {
        innerLines.push({ text: fittedRow, bg: selStyle })
      } else {
        innerLines.push(fittedRow)
      }
    }
  }
  if (notice?.text) {
    innerLines.push(paint(notice.isError ? errCol : okCol, clipFlat(notice.text, inner)))
  }
  const hintText = compList.length > 0
    ? LABELS.completeHint
    : (inputState.allowBlank ? LABELS.inputAllowBlankHelp : LABELS.inputHelp)
  const card = buildRoundedCard({
    title: headerTitle,
    badge: headerBadge,
    hint: hintText,
    innerLines,
    boxWidth,
    leftPad,
    pal,
    reset,
  })
  const top = Math.max(0, Math.floor((bodyRows - card.length) / 2))
  const cardLines = [...Array(top).fill(''), ...card]
  const midCardOffset = innerLines.indexOf(inputMidRow) + 1 // +1 for outer card top border
  const boxMidIndex = top + midCardOffset
  const visibleStart = Math.max(0, cardLines.length - bodyRows)
  const cursorRow = Math.max(1, (boxMidIndex - visibleStart) + 1)
  const cursorColumn = leftPadCols + 5 + win.cursorCols
  const statusBarText = `${cleanInline(st.base)} · ${LABELS.inputStatusHint}`
  return { lines: cardLines, cursorRow, cursorColumn, statusBarText, clampedScroll: 0, inputInner }
}

function renderViewerMode({
  viewerState,
  notice,
  scrollOffset,
  st,
  statusLines,
  short,
  bodyRows,
  inner,
  boxWidth,
  leftPad,
  headerTitle,
  headerBadge,
  pal,
  reset,
  paint,
}) {
  const accentCol = pal.accent || pal.heading || pal.bold || ''
  const okCol = pal.success || pal.accent || ''
  const errCol = pal.error || ''

  const rawLines = Array.isArray(viewerState.lines) ? viewerState.lines : []
  const wrapped = []
  for (const line of rawLines) {
    for (const piece of wrap(String(line ?? ''), inner)) wrapped.push(piece)
  }
  const statusHeaderCost = statusLines.length + 1 // status + divider
  const chromeCost = 2 + (short ? 0 : statusHeaderCost) + 1 + (notice?.text ? 1 : 0)
  const viewBudget = Math.max(2, bodyRows - chromeCost)
  const maxScroll = Math.max(0, wrapped.length - viewBudget)
  const clampedScroll = Math.max(0, Math.min(maxScroll, scrollOffset))
  const slice = wrapped.slice(clampedScroll, clampedScroll + viewBudget)
  const posTag = wrapped.length > viewBudget
    ? LABELS.viewerRange(clampedScroll + 1, Math.min(wrapped.length, clampedScroll + slice.length), wrapped.length)
    : LABELS.viewerTotal(wrapped.length)

  const innerLines = short
    ? [paint(accentCol, clipFlat(`${viewerState.title || LABELS.viewerTitle}  (${posTag})`, inner)), ...slice]
    : [
        ...statusLines,
        { divider: true },
        paint(accentCol, clipFlat(`${viewerState.title || LABELS.viewerTitle}  (${posTag})`, inner)),
        ...slice,
      ]
  if (notice?.text) {
    innerLines.push(paint(notice.isError ? errCol : okCol, clipFlat(notice.text, inner)))
  }
  const card = buildRoundedCard({
    title: headerTitle,
    badge: headerBadge,
    hint: viewerState.hint || LABELS.viewerScrollHint,
    innerLines,
    boxWidth,
    leftPad,
    pal,
    reset,
  })
  const top = Math.max(0, Math.floor((bodyRows - card.length) / 2))
  const cardLines = [...Array(top).fill(''), ...card]
  const statusBarText = `${cleanInline(st.base)} · ${viewerState.hint || LABELS.viewerScrollHintShort}`
  return { lines: cardLines, cursorRow: 1, cursorColumn: 1, statusBarText, clampedScroll, inputInner: inner }
}

/** Render a complete Home screen frame (menu, input prompt, or text viewer). */
export function renderHomeFrame({
  columns,
  rows,
  mode,
  breadcrumb,
  version,
  connStatus,
  busyText,
  page,
  selectedIndex,
  scrollOffset,
  inputState,
  viewerState,
  notice,
  pal,
  compact,
  asciiArt = true,
  capability = null,
}) {
  const bodyRows = Math.max(1, rows - 2)
  const reset = pal.reset || ''
  const paint = (col, s) => (col && reset ? col + s + reset : s)
  const dimCol = pal.dim || ''
  const okCol = pal.success || pal.accent || ''
  const errCol = pal.error || ''
  const selBg = (pal.selectionBg || pal.statusBg || '')
  const selStyle = selBg + (pal.selectionFg || pal.bold || '')

  const preferred = Math.min(82, Math.max(40, Math.floor(columns * 0.78)))
  const boxWidth = columns >= 10
    ? Math.max(8, Math.min(columns - 2, preferred))
    : Math.max(6, columns)
  const leftPadCols = Math.max(0, Math.floor((columns - boxWidth) / 2))
  const leftPad = ' '.repeat(leftPadCols)
  const inner = Math.max(1, boxWidth - 4)

  const pack = artPackOf(pal)
  const headerTitle = `dsh-trail v${version || '0.4.0'}`
  const headerBadge = pack === 'engineering' ? breadcrumb.join(' \u2502 ') : breadcrumb.join(' ▸ ')

  // Status capsule lines (2 lines on normal screens, 1 line on short screens)
  const short = rows < 14
  const st = connStatus ?? { status: 'disconnected', base: 'http://127.0.0.1:3080' }
  const statusLines = buildStatusLines({ st, busyText, short, inner, paint, pal })

  const shared = {
    st,
    statusLines,
    short,
    bodyRows,
    inner,
    boxWidth,
    leftPad,
    leftPadCols,
    headerTitle,
    headerBadge,
    pal,
    reset,
    paint,
    selStyle,
  }

  if (mode === 'input' && inputState) {
    return renderInputMode({ ...shared, inputState, notice })
  }

  if (mode === 'viewer' && viewerState) {
    return renderViewerMode({ ...shared, viewerState, notice, scrollOffset })
  }

  // Menu mode
  const items = page?.items ?? []
  const sel = items.length > 0 ? Math.max(0, Math.min(items.length - 1, selectedIndex)) : 0
  const selectedItem = items[sel] ?? null

  const showStatusInCard = !short && bodyRows >= 10
  const showDescInCard = !short && Boolean(selectedItem?.description) && bodyRows >= 12
  const showNotice = Boolean(notice?.text)
  const fixedInnerRows = (showStatusInCard ? statusLines.length + 1 : 0)
    + (showDescInCard ? 2 : 0)
    + (showNotice ? 1 : 0)
  const showBanner = asciiArt !== false && page?.id === 'root' && !short
  const fullBanner = showBanner ? renderHomeBanner(columns, pal, { asciiArt: true, compact, capability }) : []
  const compactBanner = showBanner ? renderHomeBanner(columns, pal, { asciiArt: true, compact: true, capability }) : []
  const spareBeforeBanner = bodyRows - (showStatusInCard ? statusLines.length + 1 : 0) - (showDescInCard ? 2 : 0) - (showNotice ? 1 : 0) - 2 - items.length
  const bannerLines = fullBanner.length > 0 && spareBeforeBanner >= fullBanner.length + 1
    ? fullBanner
    : (compactBanner.length > 0 && spareBeforeBanner >= compactBanner.length + 1
      ? compactBanner
      : [])
  const bannerCost = bannerLines.length > 0 ? bannerLines.length + 1 : 0
  const maxMenuRows = Math.max(1, bodyRows - 2 - fixedInnerRows - bannerCost)

  let clampedScroll = Math.max(0, scrollOffset)
  if (sel < clampedScroll) clampedScroll = sel
  if (sel >= clampedScroll + maxMenuRows) clampedScroll = sel - maxMenuRows + 1
  const maxOff = Math.max(0, items.length - maxMenuRows)
  clampedScroll = Math.max(0, Math.min(maxOff, clampedScroll))
  const visibleItems = items.slice(clampedScroll, clampedScroll + maxMenuRows)

  const selArrow = pack === 'engineering' ? '\u25aa ' : (pack === 'atelier' ? '\u25c8 ' : '\u25b8 ')
  const menuRows = visibleItems.map((item, offset) => {
    const absIdx = clampedScroll + offset
    const isSel = absIdx === sel
    const arrow = isSel ? selArrow : '  '
    const numPrefix = item.shortcut ? `${item.shortcut}. ` : ''
    const labelClean = cleanInline(item.label)
    const badgeStr = item.badge ? cleanInline(item.badge) : ''

    let rowText
    if (!compact && badgeStr && inner >= 36) {
      const badgeBudget = Math.min(visibleWidth(badgeStr), Math.floor(inner * 0.42))
      const badgeClipped = clipFlat(badgeStr, badgeBudget)
      const leftAvail = Math.max(4, inner - visibleWidth(badgeClipped) - 4)
      const leftStr = arrow + clipFlat(numPrefix + labelClean, leftAvail)
      const gap = Math.max(1, inner - visibleWidth(leftStr) - visibleWidth(badgeClipped))
      rowText = leftStr + ' '.repeat(gap) + badgeClipped
    } else {
      rowText = arrow + clipFlat(numPrefix + labelClean, Math.max(1, inner - 2))
    }

    if (isSel) {
      if (selStyle && reset) {
        return { text: rowText, bg: selStyle }
      }
      return rowText
    }
    if (item.disabled) return paint(dimCol, rowText)
    return rowText
  })

  const innerLines = []
  if (showStatusInCard) {
    innerLines.push(...statusLines, { divider: true })
  }
  innerLines.push(...menuRows)
  if (showDescInCard) {
    innerLines.push({ divider: true })
    innerLines.push(paint(dimCol, clipFlat(selectedItem.description, inner)))
  }
  if (showNotice) {
    innerLines.push(paint(notice.isError ? errCol : okCol, clipFlat(notice.text, inner)))
  }

  const cardHint = bodyRows >= 16 && inner >= 56
    ? LABELS.menuHint
    : LABELS.menuHintCompact
  const card = buildRoundedCard({
    title: headerTitle,
    badge: headerBadge,
    hint: cardHint,
    innerLines,
    boxWidth,
    leftPad,
    pal,
    reset,
  })
  const totalBlockLen = card.length + bannerCost
  const top = Math.max(0, Math.floor((bodyRows - totalBlockLen) / 2))
  const cardLines = bannerLines.length > 0
    ? [...Array(top).fill(''), ...bannerLines, '', ...card]
    : [...Array(top).fill(''), ...card]
  const statusBarText = `${st.status === 'connected' ? '\u25cf' : (st.status === 'auth_failed' ? '\u25d0' : '\u25cb')} ${cleanInline(st.base)} · ${breadcrumb.join(' ▸ ')}`

  return {
    lines: cardLines,
    cursorRow: Math.min(rows - 2, Math.max(1, top + bannerCost + 2)),
    cursorColumn: Math.min(columns, leftPadCols + 3),
    statusBarText,
    clampedScroll,
    inputInner: inner,
  }
}

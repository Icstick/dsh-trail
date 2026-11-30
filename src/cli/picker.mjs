// The session picker: a list, arrow keys, live keyword filter, Enter to attach.
import process from 'node:process'
import { Screen } from '../ui/screen.mjs'
import { titleOf, shortAge, shortCwd } from '../render/text.mjs'
import { stripTerminalControls, createControlStripper } from '../render/sanitize.mjs'
import { segmentGraphemes, visibleWidth, clipTo, clipFlat, padTo } from '../ui/width.mjs'
import { tokenizeKeys, normalizeKey } from '../ui/keymap.mjs'
import { detectColorCapability, createTheme } from '../ui/theme.mjs'
import { paletteOf } from '../ui/palette.mjs'
import { readWorkspaces } from '../ui/workspaces.mjs'

const cleanInline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

const isPrintable = key => {
  if (typeof key !== 'string' || key.length === 0) return false
  const code = key.codePointAt(0)
  if (code === undefined || code < 0x20 || code === 0x7f) return false
  if (code >= 0x80 && code <= 0x9f) return false
  return true
}

const PASTE_START = '\u001b[200~'
const PASTE_END = '\u001b[201~'
const PASTE_START_PREFIXES = ['\u001b[', '\u001b[2', '\u001b[20', '\u001b[200']
const PASTE_END_PREFIXES = ['\u001b', '\u001b[', '\u001b[2', '\u001b[20', '\u001b[201']
const MAX_CTRL_CARRY = 4096

const findCtrlTerminator = (str, start, allowBel) => {
  for (let i = start; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if ((allowBel && code === 0x07) || code === 0x9c || code === 0x18 || code === 0x1a) {
      return i + 1
    }
    if (code === 0x1b && i + 1 < str.length && str.charCodeAt(i + 1) === 0x5c) {
      return i + 2
    }
  }
  return -1
}

const createInputProcessor = () => {
  let pasting = false
  let pasteStripper = createControlStripper({ preserveNewlines: false })
  let pasteTail = ''
  let ctrlCarry = ''

  const consumeOutsidePaste = input => {
    const str = ctrlCarry + input
    ctrlCarry = ''
    let out = ''
    let i = 0
    while (i < str.length) {
      if (str.startsWith(PASTE_START, i)) {
        return { text: out, pasteAt: i + PASTE_START.length, rest: str }
      }
      const code = str.charCodeAt(i)
      if (code === 0x1b) {
        if (i + 1 === str.length) {
          out += '\u001b'
          i += 1
          continue
        }
        const next = str.charCodeAt(i + 1)
        if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
          const end = findCtrlTerminator(str, i + 2, true)
          if (end === -1) {
            const rem = str.slice(i)
            ctrlCarry = rem.length <= MAX_CTRL_CARRY ? rem : ''
            break
          }
          i = end
          continue
        }
        if (next === 0x5b && PASTE_START_PREFIXES.includes(str.slice(i))) {
          ctrlCarry = str.slice(i)
          break
        }
        out += '\u001b'
        i += 1
        continue
      }
      if (code === 0x9b) {
        let j = i + 1
        while (j < str.length) {
          const c = str.charCodeAt(j)
          if (c >= 0x20 && c <= 0x3f) j += 1
          else break
        }
        if (j === str.length) {
          const rem = str.slice(i)
          ctrlCarry = rem.length <= MAX_CTRL_CARRY ? rem : ''
          break
        }
        const term = str.charCodeAt(j)
        if (term >= 0x40 && term <= 0x7e) {
          i = j + 1
          continue
        }
        i += 1
        continue
      }
      if (code === 0x9d || code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
        const end = findCtrlTerminator(str, i + 1, true)
        if (end === -1) {
          const rem = str.slice(i)
          ctrlCarry = rem.length <= MAX_CTRL_CARRY ? rem : ''
          break
        }
        i = end
        continue
      }
      if (code >= 0x80 && code <= 0x9f) {
        i += 1
        continue
      }
      out += str[i]
      i += 1
    }
    return { text: out, pasteAt: -1, rest: '' }
  }

  return chunk => {
    if (chunk === null || chunk === undefined) return []
    let remaining = Buffer.isBuffer(chunk)
      ? chunk.toString('utf8')
      : (typeof chunk === 'string' ? chunk : String(chunk))
    if (remaining.length === 0) return []
    const events = []

    while (remaining.length > 0) {
      if (pasting) {
        const combined = pasteTail + remaining
        pasteTail = ''
        remaining = ''
        const endIdx = combined.indexOf(PASTE_END)
        if (endIdx !== -1) {
          const body = combined.slice(0, endIdx)
          const text = pasteStripper.push(body)
          pasteStripper.flush()
          if (text) events.push({ type: 'paste', text })
          pasting = false
          pasteStripper = createControlStripper({ preserveNewlines: false })
          remaining = combined.slice(endIdx + PASTE_END.length)
          continue
        }
        let hold = 0
        for (const pfx of PASTE_END_PREFIXES) {
          if (combined.endsWith(pfx) && pfx.length > hold) hold = pfx.length
        }
        const safePart = hold > 0 ? combined.slice(0, -hold) : combined
        pasteTail = hold > 0 ? combined.slice(-hold) : ''
        const text = pasteStripper.push(safePart)
        if (text) events.push({ type: 'paste', text })
        break
      }

      const res = consumeOutsidePaste(remaining)
      if (res.text) {
        for (const rawKey of tokenizeKeys(res.text)) {
          events.push({ type: 'key', key: rawKey })
        }
      }
      if (res.pasteAt === -1) break
      pasting = true
      pasteStripper = createControlStripper({ preserveNewlines: false })
      pasteTail = ''
      remaining = res.rest.slice(res.pasteAt)
    }

    return events
  }
}

export const picker = async ({
  rpc,
  open,
  BASE,
  list,
  openStream,
  cookie,
  authority,
  stdin = process.stdin,
  stdout = process.stdout,
  screen: injectedScreen = null,
  theme,
  colorMode,
  outerBorder = false,
  cwd = () => process.cwd(),
  env = process.env,
}) => {
  if (!stdout?.isTTY) { await list(); return }
  const loaded = await rpc('session/list', { _request: {} })
  // Archived Sessions are still listed by the Host; the archived set rides on the
  // workspace stream. A filter that cannot be fetched must not hide the list.
  let archived = new Set()
  if (openStream && cookie) {
    try {
      const registry = await readWorkspaces({ openStream, BASE, cookie, authority })
      archived = registry.archived
    } catch { /* show everything rather than nothing */ }
  }
  const items = (loaded?.items ?? [])
    .filter(item => !archived.has(item.sessionId))
    .map(item => ({
      id: cleanInline(item.sessionId),
      title: cleanInline(titleOf(item)),
      running: Boolean(item.running),
      rawCwd: String(item.cwd ?? ''),
      cwd: cleanInline(shortCwd(item.cwd)),
      updatedAt: item.updatedAt,
    }))
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  if (items.length === 0) { await list(); return }

  const screen = injectedScreen ?? new Screen(stdout)
  const capability = detectColorCapability(env, stdout, colorMode)
  const themeObj = createTheme(theme, { capability, env, stream: stdout, colorMode })
  const pal = paletteOf(themeObj, capability)
  const reset = pal.reset || ''
  const paint = (col, s) => (col && reset ? col + s + reset : s)

  const safeBase = cleanInline(BASE)
  const normPath = p => String(p ?? '').replace(/[\\/]+$/u, '').toLowerCase()
  const currentCwd = normPath(typeof cwd === 'function' ? cwd() : cwd)
  const FILTER_MODES = ['all', 'running', 'cwd']
  const FILTER_LABELS = { all: '全部', running: '运行中', cwd: '当前目录' }
  let filterMode = 'all'
  let filter = ''
  let index = 0
  let scrollOffset = 0
  let splitFirst = null
  let chosen = null

  const getFiltered = () => {
    let baseList = items
    if (filterMode === 'running') {
      baseList = baseList.filter(it => it.running)
    } else if (filterMode === 'cwd' && currentCwd) {
      baseList = baseList.filter(it => normPath(it.rawCwd) === currentCwd)
    }
    const needle = filter.trim().toLowerCase()
    if (!needle) return baseList
    return baseList.filter(it =>
      it.title.toLowerCase().includes(needle)
      || it.cwd.toLowerCase().includes(needle)
      || it.id.toLowerCase().includes(needle),
    )
  }

  const clampViewport = (filtered, visible) => {
    if (filtered.length === 0) {
      index = 0
      scrollOffset = 0
      return
    }
    index = Math.max(0, Math.min(filtered.length - 1, index))
    if (index < scrollOffset) scrollOffset = index
    if (index >= scrollOffset + visible) scrollOffset = index - visible + 1
    const maxOff = Math.max(0, filtered.length - visible)
    scrollOffset = Math.max(0, Math.min(maxOff, scrollOffset))
  }

  const draw = () => {
    const { columns: rawCols, rows: rawRows } = screen.size()
    const useOuterBorder = Boolean(outerBorder) && rawCols >= 30 && rawRows >= 8
    const columns = useOuterBorder ? rawCols - 2 : rawCols
    const rows = useOuterBorder ? rawRows - 2 : rawRows
    const narrow = columns < 60
    const rowsPerItem = narrow ? 2 : 1
    const headerRows = 4
    const chromeReserve = 2
    const bodyBudget = Math.max(rowsPerItem, rows - headerRows - chromeReserve)
    const visible = Math.max(1, Math.floor(bodyBudget / rowsPerItem))

    const filtered = getFiltered()
    clampViewport(filtered, visible)

    const posText = filtered.length > 0
      ? '第 ' + (index + 1) + '/' + filtered.length + ' 项'
      : '0/0 项'
    const modeTag = '[' + FILTER_LABELS[filterMode] + ']'
    const headPrefix = '  dsh-trail  ·  '
    const headSep = '  ·  '
    const fullHead = headPrefix + safeBase + headSep + modeTag + ' ' + posText
    let headRaw = fullHead
    if (visibleWidth(fullHead) > columns) {
      const posW = visibleWidth(posText)
      const baseAvail = columns - visibleWidth(headPrefix) - visibleWidth(headSep) - posW
      if (baseAvail >= 4 && safeBase) {
        headRaw = headPrefix + clipTo(safeBase, baseAvail, { ellipsis: '\u2026' }) + headSep + posText
      } else {
        const titleAvail = columns - 2 - visibleWidth(headSep) - posW
        if (titleAvail >= 4) {
          headRaw = '  ' + clipTo('dsh-trail', titleAvail, { ellipsis: '\u2026' }) + headSep + posText
        } else {
          headRaw = '  ' + posText
        }
      }
    }
    const splitNotice = splitFirst
      ? '  分屏第1格: ' + clipFlat(splitFirst.title || splitFirst.id, 20) + ' -> Enter 选第2格'
      : ''
    const filterRaw = splitNotice
      ? splitNotice
      : (filter
        ? '  过滤: ' + filter + '  (Esc 清空 · Tab 切视图)'
        : '  过滤: (输入关键词 · Tab 切视图:' + FILTER_LABELS[filterMode] + ' · Ctrl+S 分屏)')

    const lines = [
      '',
      paint(pal.heading || pal.accent || pal.bold || '', clipTo(headRaw, columns, { ellipsis: '\u2026' })),
      paint((filter || splitFirst) ? (pal.accent || '') : (pal.dim || ''), clipTo(filterRaw, columns, { ellipsis: '\u2026' })),
      '',
    ]

    if (filtered.length === 0) {
      lines.push(paint(pal.dim || '', clipTo('  没有匹配的会话', columns)))
    } else {
      const end = Math.min(filtered.length, scrollOffset + visible)
      const selStyle = (pal.selectionBg ?? '') + (pal.selectionFg ?? '')
      for (let cursor = scrollOffset; cursor < end; cursor += 1) {
        const item = filtered[cursor]
        const selected = cursor === index
        const arrow = selected ? '\u25b8 ' : '  '
        const dot = item.running ? '\u25cf ' : '  '
        const ageStr = shortAge(item.updatedAt)

        if (!narrow) {
          const avail = Math.max(10, columns - 6)
          const ageW = Math.min(10, Math.max(6, Math.floor(avail * 0.14)))
          const cwdW = Math.min(30, Math.max(12, Math.floor(avail * 0.34)))
          const titleW = Math.max(8, avail - cwdW - ageW - 2)
          const titleCell = padTo(clipFlat(item.title, titleW), titleW)
          const cwdCell = padTo(clipFlat(item.cwd, cwdW), cwdW)
          const ageCell = padTo(clipFlat(ageStr, ageW), ageW, 'right')
          const rowPlain = clipTo('  ' + arrow + dot + titleCell + ' ' + cwdCell + ' ' + ageCell, columns)
          lines.push(selected && selStyle && reset ? selStyle + padTo(rowPlain, columns) + reset : rowPlain)
        } else {
          const innerW = Math.max(4, columns - 6)
          const l1 = clipTo('  ' + arrow + dot + clipFlat(item.title, innerW), columns)
          const meta = [item.cwd, ageStr].filter(Boolean).join(' \u00b7 ')
          const l2 = clipTo('      ' + clipFlat(meta, innerW), columns)
          if (selected && selStyle && reset) {
            lines.push(selStyle + padTo(l1, columns) + reset)
            lines.push(selStyle + padTo(l2, columns) + reset)
          } else {
            lines.push(l1)
            lines.push(paint(pal.dim || '', l2))
          }
        }
      }
    }

    const status = splitFirst
      ? '\u2191\u2193 选择第2格 · Enter 双屏打开 · Esc 取消分屏'
      : '\u2191\u2193 选 · Tab 切(' + FILTER_LABELS[filterMode] + ') · Ctrl+S 分屏 · Enter 打开 · Esc ' + (filter ? '清空' : '退出')
    screen.draw(lines, {
      input: '',
      prompt: '',
      status,
      outerBorder: useOuterBorder,
      outerTitle: 'dsh-trail · 会话选择器',
      outerBadge: FILTER_LABELS[filterMode] + ' · ' + posText,
      palette: pal,
      capability,
    })
  }

  const wasRaw = Boolean(stdin?.isRaw)
  let onData = null

  try {
    screen.enter()
    screen.onResize = draw
    if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(true)
    stdin?.resume?.()
    stdin?.setEncoding?.('utf8')

    const processChunk = createInputProcessor()
    await new Promise(resolve => {
      onData = chunk => {
        for (const ev of processChunk(chunk)) {
          if (ev.type === 'paste') {
            filter += ev.text
            index = 0
            scrollOffset = 0
            draw()
            continue
          }
          const key = normalizeKey(ev.key)
          if (key === '\u0003' || key === '\u0004') {
            resolve(); return
          }
          if (key === '\u001b') {
            if (splitFirst) {
              splitFirst = null
              draw()
              continue
            }
            if (filter.length > 0) {
              filter = ''
              index = 0
              scrollOffset = 0
              draw()
              continue
            }
            resolve(); return
          }
          if (key === '\t') {
            const nextIdx = (FILTER_MODES.indexOf(filterMode) + 1) % FILTER_MODES.length
            filterMode = FILTER_MODES[nextIdx]
            index = 0
            scrollOffset = 0
            draw()
            continue
          }
          if (key === 'q' && filter === '') {
            resolve(); return
          }
          const filtered = getFiltered()
          if (key === '\u0013' || (key === 's' && filter === '')) {
            const curItem = filtered[index]
            if (curItem) {
              if (!splitFirst) {
                splitFirst = curItem
                draw()
              } else {
                chosen = curItem
                resolve(); return
              }
            }
            continue
          }
          if (key === '\r' || key === '\n') {
            if (filtered[index]) {
              chosen = filtered[index]
              resolve(); return
            }
            continue
          }
          if (key === '\u001b[A' || key === '\u0010') {
            if (filtered.length > 0) {
              index = (index - 1 + filtered.length) % filtered.length
              draw()
            }
            continue
          }
          if (key === '\u001b[B' || key === '\u000e') {
            if (filtered.length > 0) {
              index = (index + 1) % filtered.length
              draw()
            }
            continue
          }
          if (key === '\u001b[5~') {
            if (filtered.length > 0) {
              index = Math.max(0, index - 10)
              draw()
            }
            continue
          }
          if (key === '\u001b[6~') {
            if (filtered.length > 0) {
              index = Math.min(filtered.length - 1, index + 10)
              draw()
            }
            continue
          }
          if (key === '\u001b[H') {
            if (filtered.length > 0) {
              index = 0
              draw()
            }
            continue
          }
          if (key === '\u001b[F') {
            if (filtered.length > 0) {
              index = filtered.length - 1
              draw()
            }
            continue
          }
          if (key === '\u007f' || key === '\b') {
            if (filter.length > 0) {
              filter = segmentGraphemes(filter).slice(0, -1).join('')
              index = 0
              scrollOffset = 0
              draw()
            }
            continue
          }
          if (isPrintable(key)) {
            filter += key
            index = 0
            scrollOffset = 0
            draw()
          }
        }
      }
      stdin?.on?.('data', onData)
      draw()
    })
  } finally {
    if (onData) stdin?.off?.('data', onData)
    try {
      if (typeof stdin?.setRawMode === 'function') stdin.setRawMode(wasRaw)
    } catch {}
    stdin?.pause?.()
    screen.onResize = null
    screen.exit()
  }

  if (chosen) {
    if (splitFirst) {
      stdout.write('分屏打开 ' + splitFirst.id + ' + ' + chosen.id + '\n')
      const openRes = await open(splitFirst.id, chosen.id)
      return { chosen: splitFirst, second: chosen, ...(openRes?.action ? { action: openRes.action } : {}) }
    }
    stdout.write('打开 ' + chosen.id + '  ' + chosen.title + '\n')
    const openRes = await open(chosen.id)
    return { chosen, ...(openRes?.action ? { action: openRes.action } : {}) }
  }
  return { quit: true }
}

// Opaque-box CLI, TUI, and isolated art-pack workspace runner for dsh-trail E2E tests.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripAnsi, parseOsc52, assertFrameBounds, graphemeWidth } from './assertions.mjs'

const SCREEN_GRAPHEME_SEGMENTER = new Intl.Segmenter('und', { granularity: 'grapheme' })

function makeBlankCell() {
  return { char: ' ', width: 1, sgr: '', osc8: '' }
}

function makeBlankRow(columns) {
  return Array.from({ length: columns }, () => makeBlankCell())
}

function clampInt(val, min, max) {
  return Math.max(min, Math.min(max, val))
}

function isByteInt(n) {
  return Number.isInteger(n) && n >= 0 && n <= 255
}

function createDefaultSgrState() {
  return {
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
    strike: false,
    fg: null,
    bg: null,
  }
}

function serializeSgrState(st) {
  const parts = []
  if (st.bold) parts.push('1')
  if (st.dim) parts.push('2')
  if (st.italic) parts.push('3')
  if (st.underline) parts.push('4')
  if (st.inverse) parts.push('7')
  if (st.strike) parts.push('9')
  if (st.fg) parts.push(st.fg)
  if (st.bg) parts.push(st.bg)
  return parts.length > 0 ? `\x1b[${parts.join(';')}m` : ''
}

export class VirtualScreen {
  constructor(columns = 100, rows = 30) {
    this.columns = Math.max(1, Number(columns) || 100)
    this.rows = Math.max(1, Number(rows) || 30)
    this.cursorRow = 1
    this.cursorCol = 1
    this.scrollTop = 1
    this.scrollBottom = this.rows
    this.pendingWrap = false
    this.lastCellPos = null
    this.savedCursor = null
    this.sgrState = createDefaultSgrState()
    this.activeSgr = ''
    this.activeOsc8 = ''
    this.updateSeq = 0
    this.inSyncBlock = false
    this.pendingSyncCommit = false
    this.pendingEscape = ''
    this.grid = Array.from({ length: this.rows }, () => makeBlankRow(this.columns))
  }

  getUpdateSeq() {
    return this.updateSeq
  }

  _resetAttrs() {
    this.sgrState = createDefaultSgrState()
    this.activeSgr = ''
  }

  _clearCellAt(rowIdx, colIdx) {
    if (rowIdx < 0 || rowIdx >= this.rows || colIdx < 0 || colIdx >= this.columns) return
    const row = this.grid[rowIdx]
    const cell = row[colIdx]
    if (cell.width === 0 && colIdx > 0) {
      row[colIdx - 1] = makeBlankCell()
    } else if (cell.width === 2 && colIdx + 1 < this.columns) {
      row[colIdx + 1] = makeBlankCell()
    }
    row[colIdx] = makeBlankCell()
  }

  _clearColRange(rowIdx, startCol, endCol) {
    if (rowIdx < 0 || rowIdx >= this.rows) return
    const from = Math.max(0, startCol)
    const to = Math.min(this.columns - 1, endCol)
    for (let c = from; c <= to; c += 1) {
      this._clearCellAt(rowIdx, c)
    }
  }

  _clearAll() {
    this.grid = Array.from({ length: this.rows }, () => makeBlankRow(this.columns))
    this.lastCellPos = null
  }

  _scrollRegionUp(topRow, bottomRow, count = 1) {
    const topIdx = clampInt(topRow, 1, this.rows) - 1
    const botIdx = clampInt(bottomRow, 1, this.rows) - 1
    if (topIdx > botIdx) return
    const height = botIdx - topIdx + 1
    const shift = Math.min(Math.max(1, count), height)
    for (let r = topIdx; r <= botIdx - shift; r += 1) {
      this.grid[r] = this.grid[r + shift]
    }
    for (let r = botIdx - shift + 1; r <= botIdx; r += 1) {
      this.grid[r] = makeBlankRow(this.columns)
    }
    this.lastCellPos = null
  }

  _scrollRegionDown(topRow, bottomRow, count = 1) {
    const topIdx = clampInt(topRow, 1, this.rows) - 1
    const botIdx = clampInt(bottomRow, 1, this.rows) - 1
    if (topIdx > botIdx) return
    const height = botIdx - topIdx + 1
    const shift = Math.min(Math.max(1, count), height)
    for (let r = botIdx; r >= topIdx + shift; r -= 1) {
      this.grid[r] = this.grid[r - shift]
    }
    for (let r = topIdx; r < topIdx + shift; r += 1) {
      this.grid[r] = makeBlankRow(this.columns)
    }
    this.lastCellPos = null
  }

  _newline() {
    this.lastCellPos = null
    if (this.cursorRow === this.scrollBottom) {
      this._scrollRegionUp(this.scrollTop, this.scrollBottom, 1)
    } else if (this.cursorRow < this.rows) {
      this.cursorRow += 1
    }
  }

  _writeGrapheme(seg) {
    const gw = graphemeWidth(seg, this.cursorCol - 1)
    if (gw === 0) {
      if (/^[\p{Mark}\uFE00-\uFE0F\u200D]+$/u.test(seg) && this.lastCellPos) {
        const { row: r, col: c } = this.lastCellPos
        if (r >= 0 && r < this.rows && c >= 0 && c < this.columns) {
          const prev = this.grid[r][c]
          if (prev.width > 0 && prev.char !== ' ') {
            const combined = prev.char + seg
            const rawW = Math.max(1, graphemeWidth(combined, c))
            if (prev.width === 2 && rawW === 1) {
              if (c + 1 < this.columns) {
                this.grid[r][c + 1] = makeBlankCell()
              }
              prev.char = combined
              prev.width = 1
              if (c + 1 >= this.columns) {
                this.cursorCol = this.columns
                this.pendingWrap = true
              } else {
                this.cursorCol = c + 2
                this.pendingWrap = false
              }
            } else if (prev.width === 1 && rawW === 2) {
              if (c + 1 < this.columns) {
                this._clearCellAt(r, c + 1)
                prev.char = combined
                prev.width = 2
                this.grid[r][c + 1] = {
                  char: '',
                  width: 0,
                  sgr: prev.sgr,
                  osc8: prev.osc8,
                }
                if (c + 2 >= this.columns) {
                  this.cursorCol = this.columns
                  this.pendingWrap = true
                } else {
                  this.cursorCol = c + 3
                  this.pendingWrap = false
                }
              } else if (this.columns >= 2) {
                const prevSgr = prev.sgr
                const prevOsc8 = prev.osc8
                this.grid[r][c] = makeBlankCell()
                this._newline()
                const newR = this.cursorRow - 1
                this._clearCellAt(newR, 0)
                this._clearCellAt(newR, 1)
                this.grid[newR][0] = {
                  char: combined,
                  width: 2,
                  sgr: prevSgr,
                  osc8: prevOsc8,
                }
                this.grid[newR][1] = {
                  char: '',
                  width: 0,
                  sgr: prevSgr,
                  osc8: prevOsc8,
                }
                if (this.columns === 2) {
                  this.cursorCol = this.columns
                  this.pendingWrap = true
                } else {
                  this.cursorCol = 3
                  this.pendingWrap = false
                }
                this.lastCellPos = { row: newR, col: 0 }
              } else {
                prev.char = '\uFFFD'
                prev.width = 1
                this.cursorCol = 1
                this.pendingWrap = true
              }
            } else {
              prev.char = combined
            }
          }
        }
      }
      return
    }

    const needWrap = this.pendingWrap || (gw === 2 && this.cursorCol === this.columns && this.columns >= 2)
    if (needWrap) {
      this.pendingWrap = false
      this.cursorCol = 1
      this._newline()
    }

    const r = this.cursorRow - 1
    const c = this.cursorCol - 1
    const charToWrite = gw > this.columns ? '\uFFFD' : seg
    const cellWidth = gw > this.columns ? 1 : gw
    this._clearCellAt(r, c)
    if (cellWidth === 2 && c + 1 < this.columns) {
      this._clearCellAt(r, c + 1)
    }

    this.grid[r][c] = {
      char: charToWrite,
      width: cellWidth,
      sgr: this.activeSgr,
      osc8: this.activeOsc8,
    }
    if (cellWidth === 2 && c + 1 < this.columns) {
      this.grid[r][c + 1] = {
        char: '',
        width: 0,
        sgr: this.activeSgr,
        osc8: this.activeOsc8,
      }
    }
    this.lastCellPos = { row: r, col: c }

    if (c + cellWidth >= this.columns) {
      this.cursorCol = this.columns
      this.pendingWrap = true
    } else {
      this.cursorCol += cellWidth
      this.pendingWrap = false
    }
  }

  _applySgr(paramStr) {
    if (!paramStr) {
      this._resetAttrs()
      return
    }
    const parts = paramStr.split(';')
    let i = 0
    while (i < parts.length) {
      const token = parts[i]
      if (token.includes(':')) {
        const sub = token.split(':').map(x => (x === '' ? 0 : Number(x)))
        const head = sub[0]
        if (head === 38 || head === 48) {
          if (sub[1] === 2) {
            let r, g, b
            if (sub.length >= 6) {
              r = sub[3]; g = sub[4]; b = sub[5]
            } else if (sub.length === 5) {
              r = sub[2]; g = sub[3]; b = sub[4]
            }
            if (isByteInt(r) && isByteInt(g) && isByteInt(b)) {
              const sgrVal = `${head};2;${r};${g};${b}`
              if (head === 38) this.sgrState.fg = sgrVal
              else this.sgrState.bg = sgrVal
            }
          } else if (sub[1] === 5 && sub.length >= 3 && isByteInt(sub[2])) {
            const sgrVal = `${head};5;${sub[2]}`
            if (head === 38) this.sgrState.fg = sgrVal
            else this.sgrState.bg = sgrVal
          }
        }
        i += 1
        continue
      }

      const code = token === '' ? 0 : Number(token)
      if (!Number.isInteger(code)) {
        i += 1
        continue
      }

      if (code === 0) {
        this.sgrState = createDefaultSgrState()
      } else if (code === 1) {
        this.sgrState.bold = true
      } else if (code === 2) {
        this.sgrState.dim = true
      } else if (code === 3) {
        this.sgrState.italic = true
      } else if (code === 4) {
        this.sgrState.underline = true
      } else if (code === 7) {
        this.sgrState.inverse = true
      } else if (code === 9) {
        this.sgrState.strike = true
      } else if (code === 22) {
        this.sgrState.bold = false
        this.sgrState.dim = false
      } else if (code === 23) {
        this.sgrState.italic = false
      } else if (code === 24) {
        this.sgrState.underline = false
      } else if (code === 27) {
        this.sgrState.inverse = false
      } else if (code === 29) {
        this.sgrState.strike = false
      } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
        this.sgrState.fg = String(code)
      } else if (code === 39) {
        this.sgrState.fg = null
      } else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
        this.sgrState.bg = String(code)
      } else if (code === 49) {
        this.sgrState.bg = null
      } else if (code === 38 || code === 48 || code === 58) {
        if (parts[i + 1] === '2' && i + 4 < parts.length) {
          const r = Number(parts[i + 2])
          const g = Number(parts[i + 3])
          const b = Number(parts[i + 4])
          if (isByteInt(r) && isByteInt(g) && isByteInt(b) && (code === 38 || code === 48)) {
            const sgrVal = `${code};2;${r};${g};${b}`
            if (code === 38) this.sgrState.fg = sgrVal
            else this.sgrState.bg = sgrVal
          }
          i += 5
          continue
        }
        if (parts[i + 1] === '5' && i + 2 < parts.length) {
          const n = Number(parts[i + 2])
          if (isByteInt(n) && (code === 38 || code === 48)) {
            const sgrVal = `${code};5;${n}`
            if (code === 38) this.sgrState.fg = sgrVal
            else this.sgrState.bg = sgrVal
          }
          i += 3
          continue
        }
      }
      i += 1
    }
    this.activeSgr = serializeSgrState(this.sgrState)
  }

  _handleCsi(paramsAndFinal) {
    const finalByte = paramsAndFinal[paramsAndFinal.length - 1]
    const body = paramsAndFinal.slice(0, -1)

    if (body.startsWith('?')) {
      const codes = body.slice(1).split(';').map(s => parseInt(s, 10)).filter(Number.isFinite)
      if (finalByte === 'h') {
        for (const c of codes) {
          if (c === 2026) this.inSyncBlock = true
          else if (c === 25) {
            this.updateSeq += 1
            this.pendingSyncCommit = false
          } else if (c === 1049) {
            this._clearAll()
            this.cursorRow = 1
            this.cursorCol = 1
            this.scrollTop = 1
            this.scrollBottom = this.rows
            this.pendingWrap = false
            this._resetAttrs()
            this.activeOsc8 = ''
          }
        }
      } else if (finalByte === 'l') {
        for (const c of codes) {
          if (c === 2026) {
            this.inSyncBlock = false
            this.pendingSyncCommit = true
          }
        }
      }
      return
    }

    if (body.startsWith('>') || body.startsWith('<') || body.startsWith('=')) {
      return
    }

    const params = body === '' ? [] : body.split(';').map(s => (s === '' ? 0 : parseInt(s, 10)))
    const p0 = Number.isFinite(params[0]) ? params[0] : 0
    const p1 = Number.isFinite(params[1]) ? params[1] : 0

    switch (finalByte) {
      case 'H':
      case 'f': {
        this.cursorRow = clampInt(p0 || 1, 1, this.rows)
        this.cursorCol = clampInt(p1 || 1, 1, this.columns)
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'G': {
        this.cursorCol = clampInt(p0 || 1, 1, this.columns)
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'd': {
        this.cursorRow = clampInt(p0 || 1, 1, this.rows)
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'A': {
        this.cursorRow = Math.max(1, this.cursorRow - (p0 || 1))
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'B': {
        this.cursorRow = Math.min(this.rows, this.cursorRow + (p0 || 1))
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'C': {
        this.cursorCol = Math.min(this.columns, this.cursorCol + (p0 || 1))
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'D': {
        this.cursorCol = Math.max(1, this.cursorCol - (p0 || 1))
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'E': {
        this.cursorRow = Math.min(this.rows, this.cursorRow + (p0 || 1))
        this.cursorCol = 1
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'F': {
        this.cursorRow = Math.max(1, this.cursorRow - (p0 || 1))
        this.cursorCol = 1
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'K': {
        const r = this.cursorRow - 1
        const c = this.cursorCol - 1
        const mode = p0 || 0
        if (mode === 0) this._clearColRange(r, c, this.columns - 1)
        else if (mode === 1) this._clearColRange(r, 0, c)
        else if (mode === 2) this._clearColRange(r, 0, this.columns - 1)
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'J': {
        const r = this.cursorRow - 1
        const c = this.cursorCol - 1
        const mode = p0 || 0
        if (mode === 0) {
          this._clearColRange(r, c, this.columns - 1)
          for (let row = r + 1; row < this.rows; row += 1) {
            this.grid[row] = makeBlankRow(this.columns)
          }
        } else if (mode === 1) {
          for (let row = 0; row < r; row += 1) {
            this.grid[row] = makeBlankRow(this.columns)
          }
          this._clearColRange(r, 0, c)
        } else if (mode === 2 || mode === 3) {
          this._clearAll()
        }
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'm': {
        this._applySgr(body)
        break
      }
      case 'r': {
        if (this.rows < 2) {
          this.scrollTop = 1
          this.scrollBottom = this.rows
        } else {
          const top = clampInt(p0 || 1, 1, this.rows)
          const bottom = clampInt(p1 || this.rows, 1, this.rows)
          if (top < bottom) {
            this.scrollTop = top
            this.scrollBottom = bottom
          }
        }
        this.cursorRow = 1
        this.cursorCol = 1
        this.pendingWrap = false
        this.lastCellPos = null
        break
      }
      case 'S': {
        this._scrollRegionUp(this.scrollTop, this.scrollBottom, p0 || 1)
        this.pendingWrap = false
        break
      }
      case 'T': {
        this._scrollRegionDown(this.scrollTop, this.scrollBottom, p0 || 1)
        this.pendingWrap = false
        break
      }
      case 'L': {
        if (this.cursorRow >= this.scrollTop && this.cursorRow <= this.scrollBottom) {
          this._scrollRegionDown(this.cursorRow, this.scrollBottom, p0 || 1)
        }
        this.pendingWrap = false
        break
      }
      case 'M': {
        if (this.cursorRow >= this.scrollTop && this.cursorRow <= this.scrollBottom) {
          this._scrollRegionUp(this.cursorRow, this.scrollBottom, p0 || 1)
        }
        this.pendingWrap = false
        break
      }
      case 's': {
        this.savedCursor = {
          row: this.cursorRow,
          col: this.cursorCol,
          pendingWrap: this.pendingWrap,
        }
        break
      }
      case 'u': {
        if (this.savedCursor) {
          this.cursorRow = clampInt(this.savedCursor.row, 1, this.rows)
          this.cursorCol = clampInt(this.savedCursor.col, 1, this.columns)
          this.pendingWrap = Boolean(this.savedCursor.pendingWrap)
          this.lastCellPos = null
        }
        break
      }
      default:
        break
    }
  }

  _handleOsc(body) {
    if (body.startsWith('8;')) {
      const rest = body.slice(2)
      const sep = rest.indexOf(';')
      if (sep !== -1) {
        const uri = rest.slice(sep + 1)
        this.activeOsc8 = uri ? `\x1b]8;;${uri}\x07` : ''
      }
    }
  }

  feed(chunk) {
    const buf = this.pendingEscape + String(chunk ?? '')
    this.pendingEscape = ''
    const len = buf.length
    let i = 0

    while (i < len) {
      const code = buf.charCodeAt(i)
      if (code === 0x1b) {
        if (i + 1 === len) {
          this.pendingEscape = buf.slice(i)
          break
        }
        const next = buf[i + 1]
        if (next === '[') {
          let j = i + 2
          while (j < len) {
            const cc = buf.charCodeAt(j)
            if (cc >= 0x20 && cc <= 0x3f) {
              j += 1
              continue
            }
            break
          }
          if (j === len) {
            this.pendingEscape = buf.slice(i)
            break
          }
          const finalCode = buf.charCodeAt(j)
          if (finalCode >= 0x40 && finalCode <= 0x7e) {
            this._handleCsi(buf.slice(i + 2, j + 1))
            i = j + 1
          } else {
            i += 2
          }
          continue
        }
        if (next === ']') {
          let j = i + 2
          let termStart = -1
          let termEnd = -1
          while (j < len) {
            const cc = buf.charCodeAt(j)
            if (cc === 0x07 || cc === 0x9c) {
              termStart = j
              termEnd = j + 1
              break
            }
            if (cc === 0x1b) {
              if (j + 1 === len) {
                termStart = -2
                break
              }
              if (buf[j + 1] === '\\') {
                termStart = j
                termEnd = j + 2
                break
              }
            }
            j += 1
          }
          if (termStart < 0) {
            this.pendingEscape = buf.slice(i)
            break
          }
          this._handleOsc(buf.slice(i + 2, termStart))
          i = termEnd
          continue
        }

        // 2-char ESC sequence
        if (next === '7') {
          this.savedCursor = { row: this.cursorRow, col: this.cursorCol, pendingWrap: this.pendingWrap }
        } else if (next === '8' && this.savedCursor) {
          this.cursorRow = clampInt(this.savedCursor.row, 1, this.rows)
          this.cursorCol = clampInt(this.savedCursor.col, 1, this.columns)
          this.pendingWrap = Boolean(this.savedCursor.pendingWrap)
          this.lastCellPos = null
        } else if (next === 'c') {
          this._clearAll()
          this.cursorRow = 1
          this.cursorCol = 1
          this.scrollTop = 1
          this.scrollBottom = this.rows
          this.pendingWrap = false
          this.savedCursor = null
          this._resetAttrs()
          this.activeOsc8 = ''
        }
        i += 2
        continue
      }

      if (code === 0x0d) {
        this.cursorCol = 1
        this.pendingWrap = false
        this.lastCellPos = null
        i += 1
        continue
      }
      if (code === 0x0a) {
        this.pendingWrap = false
        this._newline()
        i += 1
        continue
      }
      if (code === 0x08) {
        this.pendingWrap = false
        this.lastCellPos = null
        if (this.cursorCol > 1) this.cursorCol -= 1
        i += 1
        continue
      }
      if (code === 0x09) {
        this.pendingWrap = false
        const targetCol = Math.min(this.columns, (((this.cursorCol - 1) >> 3) + 1) * 8 + 1)
        const spaces = Math.max(1, targetCol - this.cursorCol)
        for (let s = 0; s < spaces; s += 1) this._writeGrapheme(' ')
        i += 1
        continue
      }
      if (code < 0x20 || code === 0x7f) {
        i += 1
        continue
      }

      let j = i + 1
      while (j < len) {
        const cc = buf.charCodeAt(j)
        if (cc < 0x20 || cc === 0x7f) break
        j += 1
      }
      const run = buf.slice(i, j)
      for (const item of SCREEN_GRAPHEME_SEGMENTER.segment(run)) {
        this._writeGrapheme(item.segment)
      }
      i = j
    }

    if (this.pendingSyncCommit) {
      this.updateSeq += 1
      this.pendingSyncCommit = false
    }
  }

  resize(nextCols, nextRows) {
    const newCols = Math.max(1, Number(nextCols) || this.columns)
    const newRows = Math.max(1, Number(nextRows) || this.rows)
    const nextGrid = Array.from({ length: newRows }, () => makeBlankRow(newCols))
    const copyRows = Math.min(this.rows, newRows)
    const copyCols = Math.min(this.columns, newCols)

    for (let r = 0; r < copyRows; r += 1) {
      for (let c = 0; c < copyCols; c += 1) {
        const cell = this.grid[r][c]
        if (cell.width === 2 && c === newCols - 1) {
          nextGrid[r][c] = makeBlankCell()
        } else {
          nextGrid[r][c] = { ...cell }
        }
      }
    }

    this.columns = newCols
    this.rows = newRows
    this.grid = nextGrid
    this.scrollTop = 1
    this.scrollBottom = newRows
    this.cursorRow = clampInt(this.cursorRow, 1, newRows)
    this.cursorCol = clampInt(this.cursorCol, 1, newCols)
    this.pendingWrap = false
    this.lastCellPos = null
  }

  snapshot() {
    const outRows = []
    const plainRows = []
    for (let r = 0; r < this.rows; r += 1) {
      const row = this.grid[r]
      let lastNonDefault = -1
      for (let c = this.columns - 1; c >= 0; c -= 1) {
        const cell = row[c]
        if (cell.char !== ' ' || cell.sgr !== '' || cell.osc8 !== '') {
          lastNonDefault = c
          break
        }
      }

      if (lastNonDefault === -1) {
        outRows.push('')
        plainRows.push('')
        continue
      }

      let plain = ''
      let ansi = ''
      let curSgr = ''
      let curOsc8 = ''
      for (let c = 0; c <= lastNonDefault; c += 1) {
        const cell = row[c]
        if (cell.width === 0) continue
        plain += cell.char
        if (cell.osc8 !== curOsc8) {
          if (curOsc8) ansi += '\x1b]8;;\x07'
          if (cell.osc8) ansi += cell.osc8
          curOsc8 = cell.osc8
        }
        if (cell.sgr !== curSgr) {
          if (cell.sgr === '') ansi += '\x1b[0m'
          else if (curSgr === '') ansi += cell.sgr
          else ansi += `\x1b[0m${cell.sgr}`
          curSgr = cell.sgr
        }
        ansi += cell.char
      }
      if (curOsc8) ansi += '\x1b]8;;\x07'
      if (curSgr) ansi += '\x1b[0m'
      outRows.push(ansi)
      plainRows.push(plain)
    }

    return {
      rows: outRows,
      plainRows,
      cursor: { row: this.cursorRow, col: this.cursorCol },
      columns: this.columns,
      viewportRows: this.rows,
      updateSeq: this.updateSeq,
    }
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const DEFAULT_ENTRY = path.join(REPO_ROOT, 'src', 'main.mjs')
const TTY_PRELOAD_URL = pathToFileURL(path.join(HERE, 'tty-preload.mjs')).href

/**
 * Build an isolated environment in `baseDir` (stripping inherited DSH_TRAIL_* / DSH_TUI_* / DSH_HOME)
 * and optionally writing config.toml, cookie file, or .credentials.yaml.
 */
export function buildIsolatedEnv(baseDir, options = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase()
    if (
      key.startsWith('DSH_TRAIL_')
      || key.startsWith('DSH_TUI_')
      || key === 'DSH_HOME'
      || upper === 'NO_COLOR'
      || upper === 'FORCE_COLOR'
    ) {
      delete env[key]
    }
  }

  const dshHome = path.join(baseDir, '.dsh')
  const configPath = options.configPath ?? path.join(baseDir, 'config.toml')
  const cacheDir = options.cacheDir ?? path.join(baseDir, 'cache')

  env.HOME = baseDir
  env.USERPROFILE = baseDir
  env.DSH_HOME = dshHome
  env.DSH_TRAIL_CONFIG = configPath
  env.DSH_TRAIL_CACHE = cacheDir
  env.DSH_TRAIL_AUTO_PROBE = options.autoProbe ? '1' : '0'

  if (options.base) {
    env.DSH_TRAIL_BASE = String(options.base)
  }

  if (options.configToml !== undefined) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, String(options.configToml), 'utf8')
  }

  if (options.cookieFile) {
    env.DSH_TRAIL_COOKIE_FILE = options.cookieFile
  } else if (options.cookie !== undefined && options.cookie !== null) {
    const cookiePath = path.join(baseDir, 'cookie.txt')
    fs.mkdirSync(path.dirname(cookiePath), { recursive: true })
    fs.writeFileSync(cookiePath, String(options.cookie), { encoding: 'utf8', mode: 0o600 })
    env.DSH_TRAIL_COOKIE_FILE = cookiePath
  }

  if (options.secret) {
    fs.mkdirSync(dshHome, { recursive: true })
    const credPath = path.join(dshHome, '.credentials.yaml')
    fs.writeFileSync(
      credPath,
      `client-connection/browser-session:\n  secret: "${String(options.secret)}"\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
  }

  if (options.env && typeof options.env === 'object') {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined || v === null) delete env[k]
      else env[k] = String(v)
    }
  }

  return { env, configPath, dshHome, cacheDir }
}

/**
 * Run `node <entry> ...args` in an isolated temp directory and capture exit code/output.
 */
export async function runCli(args = [], options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-cli-'))
  const entry = options.entry ? path.resolve(REPO_ROOT, options.entry) : DEFAULT_ENTRY
  const timeoutMs = options.timeoutMs ?? 15_000
  const { env, configPath } = buildIsolatedEnv(tmpDir, options)

  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry, ...args], {
        cwd: options.cwd ?? REPO_ROOT,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      child.stdin?.on('error', () => {})

      const outChunks = []
      const errChunks = []
      let settled = false

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill('SIGKILL') } catch {}
        reject(new Error(`runCli(${args.join(' ')}) timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()

      child.stdout.on('data', chunk => outChunks.push(chunk))
      child.stderr.on('data', chunk => errChunks.push(chunk))
      child.on('error', err => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(err)
        }
      })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          resolve({
            code,
            signal,
            stdout: Buffer.concat(outChunks).toString('utf8'),
            stderr: Buffer.concat(errChunks).toString('utf8'),
            configPath,
          })
        }
      })

      try {
        if (options.stdin !== undefined && options.stdin !== null && child.stdin.writable && !child.stdin.destroyed) {
          child.stdin.write(String(options.stdin))
        }
        if (child.stdin.writable && !child.stdin.destroyed) {
          child.stdin.end()
        }
      } catch {}
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

/**
 * Spawn `node --import tty-preload.mjs <entry> ...args` as an opaque-box TUI subprocess
 * with controlled terminal dimensions, IPC resize, ANSI/OSC52 inspection, and clean teardown.
 */
export async function spawnTui(args = [], options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-tui-'))
  const entry = options.entry ? path.resolve(REPO_ROOT, options.entry) : DEFAULT_ENTRY
  let cols = options.columns ?? 100
  let rows = options.rows ?? 30

  const { env, configPath } = buildIsolatedEnv(tmpDir, {
    ...options,
    env: {
      DSH_E2E_TTY_COLS: String(cols),
      DSH_E2E_TTY_ROWS: String(rows),
      TERM: options.term ?? 'xterm-256color',
      COLORTERM: options.colorterm ?? 'truecolor',
      ...(options.env ?? {}),
    },
  })

  const child = spawn(process.execPath, ['--import', TTY_PRELOAD_URL, entry, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  })
  child.stdin?.on('error', () => {})

  let rawStdout = ''
  let rawStderr = ''
  let exited = false
  let exitInfo = null
  const screen = new VirtualScreen(cols, rows)
  const waiters = new Set()
  const exitWaiters = new Set()

  const notifyWaiters = () => {
    for (const w of [...waiters]) w()
  }

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')

  child.stdout.on('data', chunk => {
    rawStdout += chunk
    screen.feed(chunk)
    notifyWaiters()
  })
  child.stderr.on('data', chunk => {
    rawStderr += chunk
  })
  child.on('error', () => {})
  child.on('close', (code, signal) => {
    exited = true
    exitInfo = { code, signal }
    notifyWaiters()
    for (const resolve of exitWaiters) resolve(exitInfo)
    exitWaiters.clear()
  })

  async function waitForText(pattern, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8000
    const strip = opts.stripAnsi !== false
    const fromOffset = opts.fromOffset ?? 0
    const matches = () => {
      const slice = rawStdout.slice(fromOffset)
      const haystack = strip ? stripAnsi(slice) : slice
      if (pattern instanceof RegExp) return pattern.test(haystack)
      return haystack.includes(String(pattern))
    }

    if (matches()) return true
    if (exited) {
      throw new Error(
        `TUI exited (code=${exitInfo?.code}) before matching ${String(pattern)}.\nPlain output:\n${stripAnsi(rawStdout)}\nStderr:\n${rawStderr}`,
      )
    }

    return new Promise((resolve, reject) => {
      let timer = null
      const check = () => {
        if (matches()) {
          cleanupWaiter()
          resolve(true)
        } else if (exited) {
          cleanupWaiter()
          reject(new Error(
            `TUI exited (code=${exitInfo?.code}) before matching ${String(pattern)}.\nPlain output:\n${stripAnsi(rawStdout)}\nStderr:\n${rawStderr}`,
          ))
        }
      }
      const cleanupWaiter = () => {
        waiters.delete(check)
        if (timer) clearTimeout(timer)
      }
      timer = setTimeout(() => {
        cleanupWaiter()
        reject(new Error(
          `Timed out after ${timeoutMs}ms waiting for ${String(pattern)}.\nPlain output:\n${stripAnsi(rawStdout)}\nStderr:\n${rawStderr}`,
        ))
      }, timeoutMs)
      timer.unref?.()
      waiters.add(check)
    })
  }

  function sendKeys(seq) {
    if (exited || !child.stdin.writable || child.stdin.destroyed) return false
    try {
      child.stdin.write(String(seq))
      return true
    } catch {
      return false
    }
  }

  function resize(nextCols, nextRows) {
    cols = nextCols
    rows = nextRows
    screen.resize(nextCols, nextRows)
    if (!exited && child.connected) {
      try {
        child.send({ type: 'resize', columns: nextCols, rows: nextRows })
      } catch {}
    }
  }

  function getUpdateSeq() {
    return screen.getUpdateSeq()
  }

  function getScreenFrame(opts = {}) {
    const c = opts.columns ?? cols
    const r = opts.rows ?? rows
    const snap = screen.snapshot()
    assertFrameBounds(snap.rows.join('\r\n'), c, r, opts.label ?? 'screen-frame')
    return snap
  }

  async function waitForScreenFrame(predicate, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8000
    const fromSeq = opts.fromSeq ?? 0
    const label = opts.label ?? 'screen-frame'

    const tryMatch = () => {
      if (screen.getUpdateSeq() <= fromSeq) return null
      const snap = screen.snapshot()
      if (!predicate(snap)) return null
      assertFrameBounds(snap.rows.join('\r\n'), opts.columns ?? cols, opts.rows ?? rows, label)
      return snap
    }

    const immediate = tryMatch()
    if (immediate) return immediate
    if (exited) {
      throw new Error(
        `TUI exited (code=${exitInfo?.code}) before matching waitForScreenFrame (${label}).\nVirtual screen:\n${screen.snapshot().plainRows.join('\n')}\nStderr:\n${rawStderr}`,
      )
    }

    return new Promise((resolve, reject) => {
      let timer = null
      const check = () => {
        try {
          const hit = tryMatch()
          if (hit) {
            cleanupWaiter()
            resolve(hit)
          } else if (exited) {
            cleanupWaiter()
            reject(new Error(
              `TUI exited (code=${exitInfo?.code}) before matching waitForScreenFrame (${label}).\nVirtual screen:\n${screen.snapshot().plainRows.join('\n')}\nStderr:\n${rawStderr}`,
            ))
          }
        } catch (err) {
          cleanupWaiter()
          reject(err)
        }
      }
      const cleanupWaiter = () => {
        waiters.delete(check)
        if (timer) clearTimeout(timer)
      }
      timer = setTimeout(() => {
        cleanupWaiter()
        reject(new Error(
          `Timed out after ${timeoutMs}ms in waitForScreenFrame (${label}).\nVirtual screen:\n${screen.snapshot().plainRows.join('\n')}\nStderr:\n${rawStderr}`,
        ))
      }, timeoutMs)
      timer.unref?.()
      waiters.add(check)
    })
  }

  function getOutput() {
    return rawStdout
  }

  function getPlainOutput() {
    return stripAnsi(rawStdout)
  }

  function getStderr() {
    return rawStderr
  }

  function getOsc52() {
    return parseOsc52(rawStdout)
  }

  function extractCompleteFrameSlice(fromOffset = 0) {
    const slice = rawStdout.slice(fromOffset)
    const endMatch = [...slice.matchAll(/\x1b\[\d+;\d+H\x1b\[\?25h/g)]
    if (endMatch.length > 0) {
      const lastEnd = endMatch[endMatch.length - 1]
      const endPos = lastEnd.index + lastEnd[0].length
      const startPos = slice.lastIndexOf('\x1b[H', endPos)
      if (startPos !== -1) return slice.slice(startPos, endPos)
    }
    const homeIdx = rawStdout.lastIndexOf('\x1b[H')
    return homeIdx !== -1 ? rawStdout.slice(homeIdx) : rawStdout
  }

  function getLatestFrame(opts = {}) {
    const c = opts.columns ?? cols
    const r = opts.rows ?? rows
    const raw = extractCompleteFrameSlice(opts.fromOffset ?? 0)
    const { frameRows, plainRows } = assertFrameBounds(raw, c, r, opts.label ?? 'tui-frame')
    const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(raw)
    return {
      raw,
      rows: frameRows,
      plainRows,
      cursor: cursorMatch ? { row: Number(cursorMatch[1]), col: Number(cursorMatch[2]) } : null,
    }
  }

  async function waitForFrame(predicate, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8000
    const fromOffset = opts.fromOffset ?? 0
    const tryMatch = () => {
      const slice = rawStdout.slice(fromOffset)
      const endMatches = [...slice.matchAll(/\x1b\[\d+;\d+H\x1b\[\?25h/g)]
      if (endMatches.length === 0) return null
      const lastEnd = endMatches[endMatches.length - 1]
      const endPos = lastEnd.index + lastEnd[0].length
      const startPos = slice.lastIndexOf('\x1b[H', endPos)
      if (startPos === -1) return null
      const raw = slice.slice(startPos, endPos)
      const withoutCursor = raw.replace(/\x1b\[\d+;\d+H\x1b\[\?25h$/u, '').replace(/^\x1b\[H/u, '')
      const frameRows = withoutCursor.split('\r\n')
      const plainRows = frameRows.map(stripAnsi)
      const cursorMatch = /\x1b\[(\d+);(\d+)H\x1b\[\?25h$/u.exec(raw)
      const frame = {
        raw,
        rows: frameRows,
        plainRows,
        cursor: cursorMatch ? { row: Number(cursorMatch[1]), col: Number(cursorMatch[2]) } : null,
      }
      return predicate(frame) ? frame : null
    }

    const immediate = tryMatch()
    if (immediate) return immediate
    if (exited) {
      throw new Error(`TUI exited (code=${exitInfo?.code}) before matching waitForFrame.\nPlain output:\n${stripAnsi(rawStdout)}`)
    }

    return new Promise((resolve, reject) => {
      let timer = null
      const check = () => {
        const hit = tryMatch()
        if (hit) {
          cleanupWaiter()
          resolve(hit)
        } else if (exited) {
          cleanupWaiter()
          reject(new Error(`TUI exited (code=${exitInfo?.code}) before matching waitForFrame.\nPlain output:\n${stripAnsi(rawStdout)}`))
        }
      }
      const cleanupWaiter = () => {
        waiters.delete(check)
        if (timer) clearTimeout(timer)
      }
      timer = setTimeout(() => {
        cleanupWaiter()
        reject(new Error(`Timed out after ${timeoutMs}ms in waitForFrame.\nPlain output:\n${stripAnsi(rawStdout)}`))
      }, timeoutMs)
      timer.unref?.()
      waiters.add(check)
    })
  }

  async function waitForExit(timeoutMs = 5000) {
    if (exited) return exitInfo
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        exitWaiters.delete(onExit)
        reject(new Error(`TUI did not exit within ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      const onExit = info => {
        clearTimeout(timer)
        resolve(info)
      }
      exitWaiters.add(onExit)
    })
  }

  let closed = false
  async function close() {
    if (closed) return exitInfo
    closed = true
    try {
      if (!exited && child.stdin.writable && !child.stdin.destroyed) {
        child.stdin.write('\u0004')
        child.stdin.end()
      }
    } catch {}
    if (!exited) {
      try {
        await waitForExit(1500)
      } catch {
        try { child.kill('SIGKILL') } catch {}
        await waitForExit(2000).catch(() => {})
      }
    }
    try {
      if (child.connected) child.disconnect()
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true })
    return exitInfo
  }

  return {
    pid: child.pid,
    tmpDir,
    configPath,
    sendKeys,
    resize,
    getUpdateSeq,
    getScreenFrame,
    waitForScreenFrame,
    waitForText,
    waitForFrame,
    getLatestFrame,
    getOutput,
    getPlainOutput,
    getOsc52,
    getStderr,
    waitForExit,
    close,
  }
}

/**
 * Create an isolated temporary copy of the project in `os.tmpdir()` with an
 * initialized git repo and junctioned/symlinked `node_modules` for safely
 * testing `art-pack` patches without modifying the repo working tree.
 */
export function createTempArtPackWorkspace(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-e2e-artpack-'))
  const includePaths = options.include ?? [
    'src',
    'test',
    'deploy',
    'scripts',
    'art-packs',
    'types',
    'package.json',
    'sea-config.json',
    'README.md',
    'LICENSE',
    '.gitignore',
  ]

  try {
    for (const rel of includePaths) {
      const src = path.join(REPO_ROOT, rel)
      if (!fs.existsSync(src)) continue
      const dst = path.join(dir, rel)
      fs.cpSync(src, dst, {
        recursive: true,
        filter: p => {
          const base = path.basename(p)
          if (base === '.git' || base === 'node_modules' || base === 'dist' || base === '.agents') return false
          const relPath = path.relative(REPO_ROOT, p).replace(/\\/g, '/')
          if (relPath.startsWith('deploy/local') || relPath.startsWith('test/e2e')) return false
          return true
        },
      })
    }

    const git = (gitArgs, extra = {}) => execFileSync('git', gitArgs, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...extra,
    })

    git(['init', '-q'])
    git(['config', 'core.autocrlf', 'false'])
    git(['config', 'user.email', 'e2e@local.invalid'])
    git(['config', 'user.name', 'E2E Runner'])

    const excludePath = path.join(dir, '.git', 'info', 'exclude')
    fs.mkdirSync(path.dirname(excludePath), { recursive: true })
    fs.appendFileSync(excludePath, '\nnode_modules/\n.e2e-home/\n', 'utf8')

    git(['add', '-A'])
    git(['commit', '-q', '-m', 'baseline'])

    const srcModules = path.join(REPO_ROOT, 'node_modules')
    const dstModules = path.join(dir, 'node_modules')
    if (fs.existsSync(srcModules)) {
      fs.symlinkSync(srcModules, dstModules, process.platform === 'win32' ? 'junction' : 'dir')
    }

    const resolvePatch = p => (path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p))

    const checkPatch = patchPath => {
      try {
        const stdout = git(['apply', '--check', resolvePatch(patchPath)])
        return { ok: true, code: 0, stdout, stderr: '' }
      } catch (err) {
        return {
          ok: false,
          code: err.status ?? 1,
          stdout: err.stdout ?? '',
          stderr: err.stderr ?? err.message ?? '',
        }
      }
    }

    const applyPatch = patchPath => {
      git(['apply', resolvePatch(patchPath)])
      return { ok: true }
    }

    const revertPatch = patchPath => {
      git(['apply', '-R', resolvePatch(patchPath)])
      return { ok: true }
    }

    const reset = () => {
      git(['checkout', '--', '.'])
      git(['clean', '-fd', '-e', 'node_modules'])
      return { ok: true }
    }

    const runTests = (testFiles = ['test/symbols.test.mjs'], testOpts = {}) => {
      const files = Array.isArray(testFiles) ? testFiles : [testFiles]
      const { env } = buildIsolatedEnv(path.join(dir, '.e2e-home'), testOpts)
      try {
        const stdout = execFileSync(process.execPath, ['--test', ...files], {
          cwd: dir,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { code: 0, stdout, stderr: '' }
      } catch (err) {
        return {
          code: err.status ?? 1,
          stdout: err.stdout ?? '',
          stderr: err.stderr ?? err.message ?? '',
        }
      }
    }

    const cleanup = () => {
      fs.rmSync(dir, { recursive: true, force: true })
    }

    return {
      dir,
      checkPatch,
      applyPatch,
      revertPatch,
      reset,
      runTests,
      cleanup,
    }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

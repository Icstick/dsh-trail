// Truecolor pixel sprite definitions for DeepSeek Whale-Girl (chibi fanart)
// and Gemini Cat-Girl (chibi heterochromia companion), plus 1-cell-safe Quadrant wordmarks.
// Palette keys map single characters to [r, g, b]; '.' represents transparent.
import { defineLabels } from '../i18n.mjs'

// Pose names, descriptions and captions shown by /mascot.
const LABELS = defineLabels('asciiSprites', {
  idleLabel: '日常待机',
  idleDesc: '鲸鱼娘与哈基米标准待机站姿',
  idleCaption: '日常待机中 · 直接输入开始新会话',
  napLabel: '摸鱼打盹',
  napDesc: '打盹 Zzz + 慵懒猫耳少女哈基米',
  napCaption: '摸鱼打盹中 · Zzz…',
  workLabel: '认真干活',
  workDesc: '星辉闪耀 + 专注流式输出姿态',
  workCaption: '全力推进中 · 星星能量满格',
  duoLabel: '双人互动',
  duoDesc: '鲸鱼娘与哈基米比心贴贴互动',
  duoCaption: '鲸鱼娘 \u2665\uFE0E 哈基米 贴贴互动中',
})

export const WORDMARK_LINES = Object.freeze([
  '███▙  ▟███▖ █  ▐▌    ▐████▌▐███▖  ▗██▖ ▐██▌▐▌   ',
  '█  ▜▌ █▖ ▝▘ █  ▐▌      ▐▌  ▐▌ ▐▌ ▗█▘▝█▖ ▐▌ ▐▌   ',
  '█  ▐▌ ▝▜█▙▖ ████▌▐██▌  ▐▌  ▐███▘ ▐▙▄▄▟▌ ▐▌ ▐▌   ',
  '█  ▟▌ ▄  ▐▛ █  ▐▌      ▐▌  ▐▌▝█▖ ▐▛▀▀▜▌ ▐▌ ▐▌   ',
  '███▛  ▜███▘ █  ▐▌      ▐▌  ▐▌ ▝█▖▐▌  ▐▌▐██▌▐███▌',
])

export const COMPACT_WORDMARK_LINES = Object.freeze([
  '█▀▙ ▟▀▀ █ █   ▀█▀ █▀▙ ▟▀▙ ▀█▀ █  ',
  '█ █ ▝▀▙ █▀█ ▀▀ █  █▀▘ █▀█  █  █  ',
  '█▄▛ ▄▄▛ █ █    █  █ ▚ █ █ ▄█▄ █▄▄',
])

// Chibi DeepSeek Whale-Girl (28x38 px -> 28x19 cells)
export const WHALE_GIRL_SPRITE = Object.freeze({
  width: 28,
  height: 38,
  palette: Object.freeze({
    "0": [255, 255, 255],
    "1": [255, 255, 250],
    "2": [250, 255, 255],
    "3": [254, 252, 253],
    "4": [250, 246, 251],
    "5": [252, 236, 236],
    "6": [243, 244, 251],
    "7": [240, 236, 249],
    "8": [235, 225, 237],
    "9": [205, 232, 251],
    "a": [201, 216, 243],
    "b": [221, 204, 221],
    "c": [205, 201, 230],
    "d": [196, 200, 232],
    "e": [174, 200, 247],
    "f": [192, 183, 212],
    "g": [172, 178, 220],
    "h": [152, 201, 252],
    "i": [153, 191, 247],
    "j": [138, 181, 247],
    "k": [148, 168, 227],
    "l": [127, 169, 243],
    "m": [148, 155, 207],
    "n": [120, 158, 237],
    "o": [133, 142, 202],
    "p": [129, 127, 176],
    "q": [106, 149, 229],
    "r": [102, 135, 218],
    "s": [100, 125, 213],
    "t": [102, 122, 195],
    "u": [89, 121, 210],
    "v": [98, 113, 186],
    "w": [83, 111, 199],
    "x": [96, 103, 167],
    "y": [76, 106, 196],
    "z": [72, 98, 190],
    "A": [92, 86, 137],
    "B": [63, 88, 175],
    "C": [66, 73, 142],
    "D": [50, 52, 118],
  }),
  rows: Object.freeze([
    "........llu.................",
    "......nl...y................",
    "...........e67000...........",
    ".....l...403474000..........",
    ".....l.077coxtogb34.........",
    ".......77oCBBBBwkd46........",
    "......08oBBwwwwunsg3a.......",
    "......4kBByrnuqryyycd.......",
    ".....0dquwrnqwvuwwwtmn......",
    ".....6owuwywusgmstuwqq......",
    ".....gwzyttsrof1fvrsBDo.....",
    ".....vyuwmfrkmbpCAprwxxo6...",
    "....lBzuyg5fgf8pzfmqzg8ad0..",
    "....qBzutmAAb848abgnBze.....",
    "....xCzroppyc1555bkwBBr.....",
    "..ammmtrlp8a55b51btwywea....",
    "..376kBzqnf55455cxylys9i....",
    ".....yBBylog8bbborhqBrij....",
    "....0zyyBtik8mDACkiByuje..q.",
    "..ljwznrztam8fAAAoamulnh..ws",
    ".9jkuusjrvADpf8bfbfknll90ews",
    "elqqjuobbpDDDx6470ABqzog9wul",
    "lqqlhrfb5pDCoDDCAADxgoBzzyl9",
    ".nqjiqrkcpAxcfmxpCDp55orqqe.",
    "2jnjhehrBADf740038Cp8fkienr.",
    "jheqqjnCDDA4433440fCkrll9aB.",
    "9hiqqmACADp43430037Azjhljgy0",
    ".0hqd8oAxDC64437834xCkeilwu2",
    ".hhqa80fAACg373fpb6ADpcnszn0",
    ".9ejdcc0mDAtc74483gAAp7vzue.",
    "...li837gDtkstd8bgvAA88Bsi2.",
    "...lji840ckmgmsttomAx4kj99..",
    "....hhje804dkmmmmmod4dji6...",
    ".......hia978cdgga77kl6.....",
    "...........04ce870.9........",
    "...........ebglff...........",
    "........hjinAxtxvjj2........",
    "...........0zCqCj...........",
  ]),
})

// Chibi Gemini Cat-Girl with heterochromia eyes (26x38 px -> 26x19 cells)
export const GEMINI_CAT_SPRITE = Object.freeze({
  width: 26,
  height: 38,
  palette: Object.freeze({
    "0": [255, 255, 255],
    "1": [255, 255, 235],
    "2": [254, 248, 242],
    "3": [254, 238, 236],
    "4": [253, 233, 237],
    "5": [247, 226, 230],
    "6": [245, 216, 236],
    "7": [248, 200, 220],
    "8": [220, 211, 238],
    "9": [215, 194, 226],
    "a": [243, 180, 237],
    "b": [239, 172, 242],
    "c": [210, 179, 229],
    "d": [224, 162, 249],
    "e": [203, 160, 235],
    "f": [187, 173, 236],
    "g": [185, 160, 216],
    "h": [181, 152, 221],
    "i": [146, 167, 254],
    "j": [145, 153, 248],
    "k": [206, 142, 233],
    "l": [183, 137, 236],
    "m": [171, 142, 217],
    "n": [156, 143, 240],
    "o": [155, 130, 219],
    "p": [134, 140, 248],
    "q": [132, 135, 240],
    "r": [136, 126, 210],
    "s": [116, 135, 250],
    "t": [111, 123, 244],
    "u": [141, 109, 218],
    "v": [146, 107, 158],
    "w": [116, 113, 234],
    "x": [117, 102, 170],
    "y": [94, 111, 234],
    "z": [91, 101, 220],
    "A": [124, 84, 165],
    "B": [94, 73, 161],
    "C": [74, 69, 169],
    "D": [61, 44, 135],
  }),
  rows: Object.freeze([
    "..........................",
    "..........................",
    "..........8......0........",
    ".........i8....0e7........",
    ".........p....tjc70.......",
    ".........8pzjisj026.......",
    "......02fzzyzspp87hf4.....",
    "...0bnissztsjsqnnmcnf0....",
    "....77ftttiisjinmolupd....",
    "....608wttspijiprxmztn....",
    "....pentppiifnlnngxzq6....",
    "...4izytswijjf6clnqop.....",
    "...ejyypphnnec5vAmjrj.....",
    "...fszypp9cdbavDvkisn0....",
    "....pzyin99ca7577dntf6....",
    ".....sznlvDv53357kwyl6....",
    ".....szwlv7a55537uyyqd0...",
    ".....8qCuoc53119znpynl60..",
    "..8..0tzzcgr9vvDzlzzla8e..",
    "..eccitz93mr4xBBuuzstldd0.",
    ".bdljtyr56xBrx96mgzyqond40",
    "dbdftyyDg9mDDDxvDfmz75gla0",
    "6bepptyg7m6DBkgmArBm59npbb",
    ".dddnyr9olgDv713uBDg6undbd",
    "dedetppCBgDDvBgvvDDm5ul40.",
    "0dbdlnpyDDDmxBBBgeDv9und..",
    "0adkntzrvBx6xDDvc6mBvunn..",
    "abdsisyzxBg4cAC9262xxpfd..",
    ".2niitwCBAvggg9556cBu2....",
    "..p0i.bmmozg73757rxuxe00..",
    "..n....08hyg33339tokrhb...",
    "..l......8f627917dh90d....",
    "..4d.......437cgo0...0....",
    "....bd6...B7288g89...0....",
    "......k...94066606u.......",
    "..........o9mg8rvvu.......",
    "..........xDDxfxrr........",
    "..........8wff............",
  ]),
})

// Home Banner Chibi Whale-Girl bust (18x16 px -> 18x8 cells)
export const HOME_CHIBI_SPRITE = Object.freeze({
  width: 18,
  height: 16,
  palette: Object.freeze({
    "0": [255, 255, 255],
    "1": [254, 249, 248],
    "2": [249, 240, 242],
    "3": [247, 233, 237],
    "4": [239, 224, 229],
    "5": [220, 207, 228],
    "6": [192, 203, 237],
    "7": [164, 203, 250],
    "8": [201, 185, 209],
    "9": [167, 181, 228],
    "a": [167, 166, 210],
    "b": [154, 148, 193],
    "c": [129, 170, 237],
    "d": [122, 155, 227],
    "e": [128, 148, 218],
    "f": [108, 146, 225],
    "g": [131, 135, 200],
    "h": [123, 120, 172],
    "i": [101, 132, 214],
    "j": [100, 122, 202],
    "k": [93, 126, 212],
    "l": [90, 120, 206],
    "m": [91, 117, 202],
    "n": [85, 116, 203],
    "o": [100, 108, 178],
    "p": [81, 109, 196],
    "q": [77, 108, 197],
    "r": [74, 101, 193],
    "s": [72, 91, 175],
    "t": [63, 89, 178],
    "u": [74, 74, 135],
    "v": [52, 76, 164],
  }),
  rows: Object.freeze([
    "..................",
    "....003665210.....",
    ".7.12aovspe600....",
    "..02gvtrstica00...",
    "..0etsnikfikq95...",
    ".06irldcmjkpnm9f..",
    ".1eklnmlkagklnid..",
    ".9pqmhlie63bjinve.",
    ".pqlj8eea5huhelsog",
    "ctqlj48a84ji8enb56",
    "gtribhua21348cptc.",
    "ssmfgbd613348itrf.",
    "5apfd8333412hlkp67",
    "0kvtfe83214gp7pn77",
    ".rrtnce5ahbo7etnc7",
    "jrfqt9748uuu6aqfc7",
  ]),
})

// Compact Chibi Whale-Girl head (11x8 px -> 11x4 cells)
export const COMPACT_CHIBI_SPRITE = Object.freeze({
  width: 11,
  height: 8,
  palette: Object.freeze({
    "0": [255, 251, 249],
    "1": [251, 237, 235],
    "2": [254, 231, 226],
    "3": [232, 228, 244],
    "4": [193, 202, 234],
    "5": [190, 184, 214],
    "6": [167, 171, 218],
    "7": [163, 164, 216],
    "8": [153, 167, 220],
    "9": [163, 150, 184],
    "a": [118, 143, 218],
    "b": [106, 138, 217],
    "c": [124, 128, 186],
    "d": [106, 128, 210],
    "e": [98, 122, 203],
    "f": [90, 127, 211],
    "g": [90, 122, 209],
    "h": [89, 117, 201],
    "i": [91, 112, 194],
    "j": [80, 110, 202],
    "k": [77, 105, 189],
    "l": [88, 98, 167],
    "m": [70, 100, 191],
    "n": [58, 81, 171],
  }),
  rows: Object.freeze([
    ".06lni40...",
    "06njhgf83..",
    "4gjabdjj84.",
    "djehd57ehl.",
    "kj6675lcfc.",
    "md9c3355gd.",
    "ia961217mk.",
    "kg82125ebd.",
  ]),
})

// Compact Chibi Gemini Cat-Girl head (11x8 px -> 11x4 cells)
export const COMPACT_CAT_SPRITE = Object.freeze({
  width: 11,
  height: 8,
  palette: Object.freeze({
    "0": [252, 244, 243],
    "1": [243, 229, 229],
    "2": [238, 211, 236],
    "3": [231, 183, 222],
    "4": [187, 180, 247],
    "5": [211, 162, 221],
    "6": [172, 161, 241],
    "7": [154, 157, 254],
    "8": [160, 151, 255],
    "9": [146, 153, 254],
    "a": [138, 151, 255],
    "b": [128, 153, 254],
    "c": [185, 142, 207],
    "d": [160, 146, 252],
    "e": [155, 141, 243],
    "f": [148, 145, 246],
    "g": [147, 132, 238],
    "h": [163, 119, 218],
    "i": [162, 126, 158],
    "j": [130, 137, 250],
    "k": [111, 131, 249],
    "l": [109, 121, 247],
    "m": [109, 111, 227],
    "n": [91, 106, 228],
  }),
  rows: Object.freeze([
    "...74a700..",
    "02ankj8242.",
    "2albb9ehe9.",
    "3fka76dhmm.",
    "nljf835hg9.",
    "nk6333ic8e.",
    "njci3013md.",
    "9mh5101hmj.",
  ]),
})

const DUO_SAFE_KEYS = (
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  + '!#$%&()*+,-/:;<=>?@[]^_{|}~'
)

const overlayPixels = (base, extraPalette, patches) => {
  const grid = base.rows.map(r => [...r])
  for (const [x, y, key] of patches) {
    if (y >= 0 && y < base.height && x >= 0 && x < base.width) {
      grid[y][x] = key
    }
  }
  return Object.freeze({
    width: base.width,
    height: base.height,
    palette: Object.freeze({ ...base.palette, ...extraPalette }),
    rows: Object.freeze(grid.map(r => r.join(''))),
  })
}

// Slacking / idle-rest Whale-Girl (Zzz in top-right sky)
export const WHALE_GIRL_SLACKING_SPRITE = overlayPixels(
  WHALE_GIRL_SPRITE,
  { '~': [148, 198, 255], '^': [212, 234, 255] },
  [
    [23, 0, '^'], [24, 0, '^'], [25, 0, '^'],
    [24, 1, '^'],
    [23, 2, '^'], [24, 2, '^'], [25, 2, '^'],
    [22, 4, '~'], [23, 4, '~'],
    [23, 5, '~'],
    [22, 6, '~'], [23, 6, '~'],
  ],
)

// Slacking Gemini Cat-Girl (sleepy soft lavender zz)
export const GEMINI_CAT_SLACKING_SPRITE = overlayPixels(
  GEMINI_CAT_SPRITE,
  { '~': [168, 152, 238], '^': [224, 212, 255] },
  [
    [21, 0, '^'], [22, 0, '^'], [23, 0, '^'],
    [22, 1, '^'],
    [21, 2, '^'], [22, 2, '^'], [23, 2, '^'],
    [21, 4, '~'], [22, 4, '~'],
    [22, 5, '~'],
    [21, 6, '~'], [22, 6, '~'],
  ],
)

// Working / streaming Whale-Girl (golden & cyan focus sparkles)
export const WHALE_GIRL_WORKING_SPRITE = overlayPixels(
  WHALE_GIRL_SPRITE,
  { '*': [255, 222, 102], '+': [122, 236, 255] },
  [
    [24, 0, '*'], [23, 1, '*'], [24, 1, '+'], [25, 1, '*'], [24, 2, '*'],
    [2, 2, '+'], [1, 3, '*'], [2, 3, '+'], [3, 3, '*'], [2, 4, '+'],
    [25, 4, '+'], [24, 5, '+'], [25, 5, '*'], [26, 5, '+'], [25, 6, '+'],
  ],
)

// Working Gemini Cat-Girl (bright golden & cyan 4-point star sparkles)
export const GEMINI_CAT_WORKING_SPRITE = overlayPixels(
  GEMINI_CAT_SPRITE,
  { '*': [255, 232, 128], '+': [130, 244, 255] },
  [
    [3, 1, '+'], [2, 2, '+'], [3, 2, '*'], [4, 2, '+'], [3, 3, '+'],
    [22, 0, '*'], [21, 1, '*'], [22, 1, '+'], [23, 1, '*'], [22, 2, '*'],
    [23, 4, '+'], [22, 5, '+'], [23, 5, '*'], [24, 5, '+'], [23, 6, '+'],
  ],
)

// Duo interaction Whale-Girl (pink sparkle accent)
export const WHALE_GIRL_DUO_SPRITE = overlayPixels(
  WHALE_GIRL_SPRITE,
  { '*': [255, 128, 172], '+': [255, 204, 224] },
  [
    [24, 4, '+'], [23, 5, '*'], [24, 5, '+'], [25, 5, '*'], [24, 6, '*'],
  ],
)

// Duo interaction Gemini Cat-Girl (pink sparkle accent)
export const GEMINI_CAT_DUO_SPRITE = overlayPixels(
  GEMINI_CAT_SPRITE,
  { '*': [255, 128, 172], '+': [255, 204, 224] },
  [
    [2, 2, '+'], [1, 3, '*'], [2, 3, '+'], [3, 3, '*'], [2, 4, '*'],
  ],
)

const buildDuoSceneSprite = () => {
  const palette = {
    ...WHALE_GIRL_DUO_SPRITE.palette,
    '@': [255, 118, 156],
    '#': [255, 196, 216],
  }
  const used = new Set(Object.keys(palette))
  const freeKeys = [...DUO_SAFE_KEYS].filter(k => !used.has(k))
  const catMap = {}
  for (const [k, rgb] of Object.entries(GEMINI_CAT_DUO_SPRITE.palette)) {
    if (!used.has(k)) {
      catMap[k] = k
      palette[k] = rgb
      used.add(k)
    } else {
      const next = freeKeys.shift()
      if (!next) throw new Error('Duo sprite palette overflow')
      catMap[k] = next
      palette[next] = rgb
      used.add(next)
    }
  }
  const catOffset = WHALE_GIRL_DUO_SPRITE.height - GEMINI_CAT_DUO_SPRITE.height
  const heartGap = rowIdx => {
    if (rowIdx === 15) return '#..#'
    if (rowIdx === 16) return '@@@@'
    if (rowIdx === 17) return '@@@@'
    if (rowIdx === 18) return '.@@.'
    return '....'
  }
  const blankCat = '.'.repeat(GEMINI_CAT_DUO_SPRITE.width)
  const rows = WHALE_GIRL_DUO_SPRITE.rows.map((wRow, idx) => {
    const cIdx = idx - catOffset
    const rawCat = cIdx >= 0 && cIdx < GEMINI_CAT_DUO_SPRITE.rows.length
      ? GEMINI_CAT_DUO_SPRITE.rows[cIdx]
      : blankCat
    const mappedCat = [...rawCat].map(ch => (ch === '.' ? '.' : (catMap[ch] ?? ch))).join('')
    return wRow + heartGap(idx) + mappedCat
  })
  return Object.freeze({
    width: WHALE_GIRL_DUO_SPRITE.width + 4 + GEMINI_CAT_DUO_SPRITE.width,
    height: WHALE_GIRL_DUO_SPRITE.height,
    palette: Object.freeze(palette),
    rows: Object.freeze(rows),
  })
}

let cachedDuoSceneSprite = null

/** Lazily build and memoize the combined Whale-Girl + Cat-Girl duo sprite. */
export function getDuoSceneSprite() {
  if (cachedDuoSceneSprite === null) {
    cachedDuoSceneSprite = buildDuoSceneSprite()
  }
  return cachedDuoSceneSprite
}

/** Lazy compatibility view for MASCOT_DUO_SCENE_SPRITE (builds only on first property read). */
export const MASCOT_DUO_SCENE_SPRITE = Object.freeze({
  get width() { return getDuoSceneSprite().width },
  get height() { return getDuoSceneSprite().height },
  get palette() { return getDuoSceneSprite().palette },
  get rows() { return getDuoSceneSprite().rows },
})

const duoPose = {
  id: 'duo',
  get label() { return LABELS.duoLabel },
  get description() { return LABELS.duoDesc },
  whale: WHALE_GIRL_DUO_SPRITE,
  cat: GEMINI_CAT_DUO_SPRITE,
  compact: COMPACT_CAT_SPRITE,
  get caption() { return LABELS.duoCaption },
}
Object.defineProperty(duoPose, 'combined', {
  enumerable: true,
  configurable: false,
  get: getDuoSceneSprite,
})
Object.freeze(duoPose)

export const MASCOT_POSES = Object.freeze({
  idle: Object.freeze({
    id: 'idle',
    get label() { return LABELS.idleLabel },
    get description() { return LABELS.idleDesc },
    whale: WHALE_GIRL_SPRITE,
    cat: GEMINI_CAT_SPRITE,
    compact: COMPACT_CHIBI_SPRITE,
    combined: null,
    get caption() { return LABELS.idleCaption },
  }),
  slacking: Object.freeze({
    id: 'slacking',
    get label() { return LABELS.napLabel },
    get description() { return LABELS.napDesc },
    whale: WHALE_GIRL_SLACKING_SPRITE,
    cat: GEMINI_CAT_SLACKING_SPRITE,
    compact: COMPACT_CAT_SPRITE,
    combined: null,
    get caption() { return LABELS.napCaption },
  }),
  working: Object.freeze({
    id: 'working',
    get label() { return LABELS.workLabel },
    get description() { return LABELS.workDesc },
    whale: WHALE_GIRL_WORKING_SPRITE,
    cat: GEMINI_CAT_WORKING_SPRITE,
    compact: COMPACT_CHIBI_SPRITE,
    combined: null,
    get caption() { return LABELS.workCaption },
  }),
  duo: duoPose,
})

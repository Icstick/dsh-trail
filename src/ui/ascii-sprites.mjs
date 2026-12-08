// Truecolor pixel sprite definitions for DeepSeek Whale-Girl (community fanart)
// and Gemini Cat (easter egg), plus 1-cell-safe half-block wordmark.
// Palette keys map single characters to [r, g, b]; '.' represents transparent.

// Pose names, descriptions and captions shown by /mascot.
const LABELS = Object.freeze({
  idleLabel: '日常待机',
  idleDesc: '鲸鱼娘与哈基米标准待机站姿',
  idleCaption: '日常待机中 · 直接输入开始新会话',
  napLabel: '摸鱼打盹',
  napDesc: '打盹 Zzz + 窝成一团的哈基米',
  napCaption: '摸鱼打盹中 · Zzz…',
  workLabel: '认真干活',
  workDesc: '高光星星眼 + 专注流式输出姿态',
  workCaption: '全力推进中 · 星星能量满格',
  duoLabel: '双人互动',
  duoDesc: '鲸鱼娘与哈基米比心贴贴互动',
  duoCaption: '鲸鱼娘 \u2665\uFE0E 哈基米 贴贴互动中',
})

export const WORDMARK_LINES = Object.freeze([
  '█▀▄ █▀▀ █ █    ▀█▀ █▀▄ ▄▀▄ █ █  ',
  '█ █ ▀▀█ █▀█ ▀▀  █  █▀▄ █▀█ █ █  ',
  '▀▀  ▀▀▀ ▀ ▀     ▀  ▀ ▀ ▀ ▀ ▀ ▀▀▀',
])

// Full-body DeepSeek Whale-Girl (蓝发呆毛 + 女仆头饰 + 鲸鱼头鳍 + 蓝白女仆装 + 大鲸尾, 23x28 px -> 23x14 cells)
export const WHALE_GIRL_SPRITE = Object.freeze({
  width: 23,
  height: 28,
  palette: Object.freeze({
    0: [39, 74, 160],
    1: [0, 6, 59],
    2: [38, 73, 159],
    3: [3, 5, 56],
    4: [100, 155, 212],
    5: [254, 250, 245],
    6: [181, 191, 219],
    7: [53, 95, 172],
    8: [186, 217, 240],
    9: [2, 10, 56],
    a: [40, 62, 129],
    b: [21, 36, 90],
    c: [215, 156, 145],
    d: [255, 212, 181],
    e: [16, 36, 98],
    f: [232, 248, 255],
    g: [54, 119, 207],
    h: [36, 126, 232],
    i: [106, 206, 255],
    j: [246, 138, 152],
    k: [255, 212, 184],
    l: [196, 108, 102],
  }),
  rows: Object.freeze([
    '.........01............',
    '........21.............',
    '........33.............',
    '.....45655654..........',
    '....5565555665.........',
    '...661022000167........',
    '...642000002048........',
    '..96471777a4a46........',
    '..9b22c2023220b0.......',
    '..9aacdb21ccb010.......',
    '..4aaefdc1fec0bg.......',
    '9ggaahidddih60bgg9.....',
    '.66aajkdddkjd4306......',
    '..1b4cddldddc4a0.......',
    '..9444cdddd43442.......',
    '..24g343cc361142.......',
    '..04415gba651440.......',
    '.1247a4ggg51a14001.....',
    '.11446165563644020g939g',
    '...47d391191d94...gggga',
    '....dc66555bcd0...9gg2.',
    '...cd35555561cd9..gg...',
    '....aa555555abg11ggg...',
    '....aaa6553aa1aggg53...',
    '.....6bbbb1a6g44856....',
    '......333313655586.....',
    '.......5a35.9669.......',
    '.......he.h............',
  ]),
})

// Gemini Cat / 哈基米 (蓝紫毛色 + 星瞳 + 头顶发光四角星, 18x20 px -> 18x10 cells)
export const GEMINI_CAT_SPRITE = Object.freeze({
  width: 18,
  height: 20,
  palette: Object.freeze({
    0: [164, 146, 248],
    1: [132, 214, 255],
    2: [224, 252, 255],
    3: [44, 44, 110],
    4: [104, 106, 203],
    5: [132, 142, 241],
    6: [134, 142, 241],
    7: [24, 8, 85],
    8: [183, 177, 236],
    9: [145, 139, 231],
    a: [221, 236, 252],
    b: [246, 243, 253],
    c: [245, 243, 254],
    d: [38, 24, 102],
    e: [246, 242, 253],
    f: [246, 174, 204],
    g: [46, 30, 106],
    h: [246, 244, 255],
  }),
  rows: Object.freeze([
    '......0...........',
    '......1...........',
    '....01210.........',
    '.34...1....53.....',
    '.465..0..7584.....',
    '.486466635884.....',
    '.496666666484.....',
    '.4666a9666647.....',
    '.3666bc656657.....',
    '.6d2cbc72d663.....',
    '7601ccc710664.....',
    '7efbcggcefc97.77..',
    '..bbbccccc87.7665.',
    '...78aa88447.76667',
    '....baaec8663..367',
    '...7cceccc866..757',
    '...7ccccch9667764.',
    '....bc8cc8565744..',
    '....3cec383647....',
    '.....373.733......',
  ]),
})

// Home Banner Chibi Whale-Girl bust (19x16 px -> 19x8 cells)
export const HOME_CHIBI_SPRITE = Object.freeze({
  width: 19,
  height: 16,
  palette: Object.freeze({
    0: [38, 74, 161],
    1: [7, 21, 66],
    2: [3, 4, 57],
    3: [40, 71, 154],
    4: [253, 248, 243],
    5: [216, 219, 230],
    6: [132, 196, 238],
    7: [27, 64, 140],
    8: [214, 172, 165],
    9: [40, 74, 158],
    a: [37, 74, 162],
    b: [255, 212, 181],
    c: [92, 121, 182],
    d: [16, 36, 98],
    e: [232, 248, 255],
    f: [255, 214, 184],
    g: [36, 126, 232],
    h: [106, 206, 255],
    i: [246, 138, 152],
    j: [255, 212, 184],
    k: [196, 108, 102],
  }),
  rows: Object.freeze([
    '.........01........',
    '........23.........',
    '.........2.........',
    '.....24544454......',
    '....46555554471....',
    '...44890a000154....',
    '...55a0000009052...',
    '...5673a63396615...',
    '...1998907070700...',
    '...307b300982103...',
    '..29082b838822022..',
    '.cc00de7ffbed20ccc.',
    '24400ghffffhg802442',
    '...96ijffffji860...',
    '...062bbkkff87c9...',
    '..2a2222882226c02..',
  ]),
})

// Compact Chibi Whale-Girl head (11x8 px -> 11x4 cells)
export const COMPACT_CHIBI_SPRITE = Object.freeze({
  width: 11,
  height: 8,
  palette: Object.freeze({
    0: [48, 126, 224],
    1: [242, 248, 255],
    2: [24, 78, 178],
    3: [122, 200, 252],
    4: [255, 212, 184],
    5: [36, 126, 232],
    6: [106, 206, 255],
    7: [246, 138, 152],
    8: [16, 32, 76],
  }),
  rows: Object.freeze([
    '.....0.....',
    '...11011...',
    '..10000011.',
    '.200303002.',
    '32045454023',
    '12064446021',
    '.207444070.',
    '..82444228.',
  ]),
})

// Compact Gemini Cat head (11x8 px -> 11x4 cells) for sidepanel & compact previews
export const COMPACT_CAT_SPRITE = Object.freeze({
  width: 11,
  height: 8,
  palette: Object.freeze({
    0: [164, 146, 248],
    1: [132, 214, 255],
    2: [132, 142, 241],
    3: [44, 44, 110],
    4: [245, 243, 254],
    5: [38, 24, 102],
    6: [246, 174, 204],
    7: [24, 8, 85],
  }),
  rows: Object.freeze([
    '.....1.....',
    '.32..0..23.',
    '.242222242.',
    '.224424422.',
    '.251444152.',
    '76444544467',
    '.744444447.',
    '..3777773..',
  ]),
})

// Slacking / idle-rest Whale-Girl (sleepy eyes + gentle blush + Zzz, 23x28 -> 23x14 cells)
export const WHALE_GIRL_SLACKING_SPRITE = Object.freeze({
  width: 23,
  height: 28,
  palette: Object.freeze({
    ...WHALE_GIRL_SPRITE.palette,
    m: [148, 198, 255],
    n: [212, 234, 255],
  }),
  rows: Object.freeze([
    '.........01......nnn...',
    '........21.........n...',
    '........33.......nnn...',
    '.....45655654..........',
    '....5565555665....mm...',
    '...661022000167....m...',
    '...642000002048...mm...',
    '..96471777a4a46........',
    '..9b22c2023220b0.......',
    '..9aacdb21ccb010.......',
    '..4aadadc1dad0bg.......',
    '9ggaabbbbdbbb60bgg9....',
    '.66aajkdddkjd4306......',
    '..1b4cddldddc4a0.......',
    '..9444cdddd43442.......',
    '..24g343cc361142.......',
    '..04415gba651440.......',
    '.1247a4ggg51a14001.....',
    '.11446165563644020g939g',
    '...47d391191d94...gggga',
    '....dc66555bcd0...9gg2.',
    '...cd35555561cd9..gg...',
    '....aa555555abg11ggg...',
    '....aaa6553aa1aggg53...',
    '.....6bbbb1a6g44856....',
    '......333313655586.....',
    '.......5a35.9669.......',
    '.......he.h............',
  ]),
})

// Slacking Gemini Cat (loafing with sleepy eyes & dimmed star, 18x20 -> 18x10 cells)
export const GEMINI_CAT_SLACKING_SPRITE = Object.freeze({
  width: 18,
  height: 20,
  palette: Object.freeze({
    ...GEMINI_CAT_SPRITE.palette,
    i: [120, 128, 198],
  }),
  rows: Object.freeze([
    '..................',
    '......i...........',
    '.....i0i..........',
    '.34...i....53.....',
    '.465.....7584.....',
    '.486466635884.....',
    '.496666666484.....',
    '.4666a9666647.....',
    '.3666bc656657.....',
    '.6777bc677763.....',
    '760iiccci0664.....',
    '7efbcggcefc97.77..',
    '..bbbccccc87.7665.',
    '...78aa88447.76667',
    '....baaec8663..367',
    '...7cceccc866..757',
    '...7ccccch9667764.',
    '....bc8cc8565744..',
    '....3cec383647....',
    '.....373.733......',
  ]),
})

// Working / streaming Whale-Girl (bright focus eyes + golden/cyan spark, 23x28 -> 23x14 cells)
export const WHALE_GIRL_WORKING_SPRITE = Object.freeze({
  width: 23,
  height: 28,
  palette: Object.freeze({
    ...WHALE_GIRL_SPRITE.palette,
    m: [255, 222, 102],
    n: [122, 236, 255],
  }),
  rows: Object.freeze([
    '.........01.......m....',
    '........21.......mnm...',
    '........33........m....',
    '.....45655654..........',
    '....5565555665.........',
    '...661022000167........',
    '...642000002048........',
    '..96471777a4a46........',
    '..9b22c2023220b0.......',
    '..9aacdb21ccb010.......',
    '..4aaifdc1fic0bg.......',
    '9ggaahiiddih60bgg9.....',
    '.66aajkdddkjd4306......',
    '..1b4cddmdddc4a0.......',
    '..9444cdddd43442.......',
    '..24g343cc361142..nnnn.',
    '..04415gba651440..nmmn.',
    '.1247a4ggg51a14001nnnn.',
    '.11446165563644020g939g',
    '...47d391191d94...gggga',
    '....dc66555bcd0...9gg2.',
    '...cd35555561cd9..gg...',
    '....aa555555abg11ggg...',
    '....aaa6553aa1aggg53...',
    '.....6bbbb1a6g44856....',
    '......333313655586.....',
    '.......5a35.9669.......',
    '.......he.h............',
  ]),
})

// Working Gemini Cat (bright glowing star + alert eyes, 18x20 -> 18x10 cells)
export const GEMINI_CAT_WORKING_SPRITE = Object.freeze({
  width: 18,
  height: 20,
  palette: Object.freeze({
    ...GEMINI_CAT_SPRITE.palette,
    i: [255, 232, 128],
    j: [130, 244, 255],
  }),
  rows: Object.freeze([
    '......i...........',
    '.....iji..........',
    '...01j2j10........',
    '.34..iji...53.....',
    '.465..0..7584.....',
    '.486466635884.....',
    '.496666666484.....',
    '.4666a9666647.....',
    '.3666bc656657.....',
    '.6d2cbc72d663.....',
    '760jcccj10664.....',
    '7efbcggcefc97.77..',
    '..bbbccccc87.7665.',
    '...78aa88447.76667',
    '....baaec8663..367',
    '...7cceccc866..757',
    '...7ccccch9667764.',
    '....bc8cc8565744..',
    '....3cec383647....',
    '.....373.733......',
  ]),
})

// Duo interaction Whale-Girl (cheerful wink/smile looking right, 23x28 -> 23x14 cells)
export const WHALE_GIRL_DUO_SPRITE = Object.freeze({
  width: 23,
  height: 28,
  palette: Object.freeze({
    ...WHALE_GIRL_SPRITE.palette,
    m: [255, 118, 156],
  }),
  rows: Object.freeze([
    '.........01............',
    '........21.............',
    '........33.............',
    '.....45655654..........',
    '....5565555665.........',
    '...661022000167........',
    '...642000002048........',
    '..96471777a4a46........',
    '..9b22c2023220b0.......',
    '..9aacdb21ccb010.......',
    '..4aaefdc1b1c0bg.......',
    '9ggaahiddddb60bgg9.....',
    '.66aajkdddkjd4306......',
    '..1b4cddmdddc4a0.......',
    '..9444cdddd43442.......',
    '..24g343cc361142.......',
    '..04415gba651440.......',
    '.1247a4ggg51a14001.....',
    '.11446165563644020g939g',
    '...47d391191d94...gggga',
    '....dc66555bcd0...9gg2.',
    '...cd35555561cd9..gg...',
    '....aa555555abg11ggg...',
    '....aaa6553aa1aggg53...',
    '.....6bbbb1a6g44856....',
    '......333313655586.....',
    '.......5a35.9669.......',
    '.......he.h............',
  ]),
})

// Duo interaction Gemini Cat (happy eyes looking left, 18x20 -> 18x10 cells)
export const GEMINI_CAT_DUO_SPRITE = Object.freeze({
  width: 18,
  height: 20,
  palette: Object.freeze({
    ...GEMINI_CAT_SPRITE.palette,
    i: [255, 118, 156],
  }),
  rows: Object.freeze([
    '......0...........',
    '......1...........',
    '....01210.........',
    '.34...1....53.....',
    '.465..0..7584.....',
    '.486466635884.....',
    '.496666666484.....',
    '.4666a9666647.....',
    '.3666bc656657.....',
    '.6d77bc77d663.....',
    '7601ccc106664.....',
    '7efbcggcefc97.77..',
    '..bbbccccc87.7665.',
    '...78aa88447.76667',
    '....baaec8663..367',
    '...7cceccc866..757',
    '...7ccccch9667764.',
    '....bc8cc8565744..',
    '....3cec383647....',
    '.....373.733......',
  ]),
})

const buildDuoSceneSprite = () => {
  const catOffset = WHALE_GIRL_DUO_SPRITE.height - GEMINI_CAT_DUO_SPRITE.height
  const catMap = {
    0: 'A', 1: 'B', 2: 'C', 3: 'D', 4: 'E', 5: 'F', 6: 'G', 7: 'H', 8: 'I', 9: 'J',
    a: 'K', b: 'L', c: 'M', d: 'N', e: 'O', f: 'P', g: 'Q', h: 'R', i: 'S',
  }
  const palette = {
    ...WHALE_GIRL_DUO_SPRITE.palette,
    '*': [255, 118, 156],
    '+': [255, 196, 216],
  }
  for (const [k, v] of Object.entries(GEMINI_CAT_DUO_SPRITE.palette)) {
    if (catMap[k]) palette[catMap[k]] = v
  }
  const heartGap = rowIdx => {
    if (rowIdx === 12) return '+..+'
    if (rowIdx === 13) return '****'
    if (rowIdx === 14) return '****'
    if (rowIdx === 15) return '.**.'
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

export const MASCOT_DUO_SCENE_SPRITE = buildDuoSceneSprite()

export const MASCOT_POSES = Object.freeze({
  idle: Object.freeze({
    id: 'idle',
    label: LABELS.idleLabel,
    description: LABELS.idleDesc,
    whale: WHALE_GIRL_SPRITE,
    cat: GEMINI_CAT_SPRITE,
    compact: COMPACT_CHIBI_SPRITE,
    combined: null,
    caption: LABELS.idleCaption,
  }),
  slacking: Object.freeze({
    id: 'slacking',
    label: LABELS.napLabel,
    description: LABELS.napDesc,
    whale: WHALE_GIRL_SLACKING_SPRITE,
    cat: GEMINI_CAT_SLACKING_SPRITE,
    compact: COMPACT_CAT_SPRITE,
    combined: null,
    caption: LABELS.napCaption,
  }),
  working: Object.freeze({
    id: 'working',
    label: LABELS.workLabel,
    description: LABELS.workDesc,
    whale: WHALE_GIRL_WORKING_SPRITE,
    cat: GEMINI_CAT_WORKING_SPRITE,
    compact: COMPACT_CHIBI_SPRITE,
    combined: null,
    caption: LABELS.workCaption,
  }),
  duo: Object.freeze({
    id: 'duo',
    label: LABELS.duoLabel,
    description: LABELS.duoDesc,
    whale: WHALE_GIRL_DUO_SPRITE,
    cat: GEMINI_CAT_DUO_SPRITE,
    compact: COMPACT_CAT_SPRITE,
    combined: MASCOT_DUO_SCENE_SPRITE,
    caption: LABELS.duoCaption,
  }),
})

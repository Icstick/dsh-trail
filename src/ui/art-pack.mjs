// Built-in visual art-pack definitions and token overrides.
// Strictly 1-cell safe glyphs only (every U+2726 carries U+FE0E).
import { defineLabels } from '../i18n.mjs'

// One-line descriptions shown in the art-pack picker.
const LABELS = defineLabels('artPack', {
  defaultDesc: '基线风格（默认）',
  engineeringDesc: '工程秩序风：高对比直角网格、方块进度条',
  atelierDesc: '鲸鱼娘与猫猫画室风：多层底色、圆角星标、宽屏双立绘',
})

export const ART_PACKS = ['default', 'engineering', 'atelier']

export const ART_PACK_OPTIONS = [
  { id: 'default', label: 'default', get desc() { return LABELS.defaultDesc } },
  { id: 'engineering', label: 'engineering', get desc() { return LABELS.engineeringDesc } },
  { id: 'atelier', label: 'atelier', get desc() { return LABELS.atelierDesc } },
]

export function isValidArtPack(value) {
  return typeof value === 'string' && ART_PACKS.includes(value)
}

export function normalizeArtPack(value) {
  if (typeof value === 'string') {
    const k = value.trim().toLowerCase()
    if (k === 'engineering' || k === 'engineering-order' || k === '01-engineering-order' || k === '1') {
      return 'engineering'
    }
    if (k === 'atelier' || k === 'whale-cat-atelier' || k === '02-whale-cat-atelier' || k === '2') {
      return 'atelier'
    }
    if (k === 'default' || k === '0') return 'default'
  }
  return 'default'
}

export function artPackOf(palOrOpt) {
  if (typeof palOrOpt === 'string') return normalizeArtPack(palOrOpt)
  return normalizeArtPack(palOrOpt?.artPack)
}

export const ART_PACK_TOKEN_OVERRIDES = {
  engineering: {
    mono: {
      all: {
        statusBg: '7',
        statusPillBg: '1;7',
      },
    },
    midnight: {
      truecolor: {
        status: '48;2;17;24;39;38;2;241;245;249',
        user: '38;2;125;211;252',
        assistant: '38;2;241;245;249',
        tool: '38;2;251;191;36',
        job: '38;2;192;132;252',
        error: '38;2;248;113;113',
        accent: '38;2;56;189;248',
        userBar: '38;2;56;189;248',
        userText: '38;2;186;230;253',
        userSurface: '48;2;14;23;42',
        assistantText: '38;2;241;245;249',
        heading: '1;38;2;125;211;252',
        codeSurface: '48;2;10;15;28',
        codeHeader: '1;38;2;56;189;248',
        codeGutter: '38;2;100;116;139',
        inlineCode: '38;2;251;191;36',
        quoteBar: '38;2;56;189;248',
        link: '4;38;2;96;165;250',
        border: '38;2;71;85;105',
        borderFocus: '38;2;56;189;248',
        selectionBg: '48;2;30;58;138',
        statusBg: '48;2;17;24;39',
        statusFg: '38;2;241;245;249',
        statusPillBg: '48;2;30;41;59',
        steerAccent: '38;2;251;191;36',
        success: '38;2;52;211;153',
        warning: '38;2;251;191;36',
        info: '38;2;56;189;248',
      },
      ansi256: {
        status: '48;5;234;38;5;255',
        user: '38;5;117',
        assistant: '38;5;255',
        tool: '38;5;220',
        job: '38;5;177',
        error: '38;5;203',
        accent: '38;5;39',
        userBar: '38;5;39',
        assistantText: '38;5;255',
        heading: '1;38;5;117',
        codeSurface: '48;5;233',
        codeHeader: '1;38;5;39',
        codeGutter: '38;5;242',
        inlineCode: '38;5;220',
        quoteBar: '38;5;39',
        border: '38;5;242',
        borderFocus: '38;5;39',
        surfacePopup: '48;5;235',
        selectionBg: '48;5;24',
        statusBg: '48;5;234',
        statusFg: '38;5;255',
        statusPillBg: '48;5;237',
        steerAccent: '38;5;220',
        success: '38;5;78',
        warning: '38;5;220',
        info: '38;5;39',
      },
      basic16: {
        heading: '1;96',
        codeHeader: '1;96',
      },
    },
    'nord-mist': {
      truecolor: {
        status: '48;2;36;41;51;38;2;236;239;244',
        userBar: '38;2;136;192;208',
        userText: '38;2;216;222;233',
        userSurface: '48;2;43;49;61',
        codeSurface: '48;2;36;41;51',
        codeHeader: '1;38;2;136;192;208',
        codeGutter: '38;2;97;110;136',
        systemMuted: '38;2;97;110;136',
        border: '38;2;97;110;136',
        selectionBg: '48;2;76;86;106',
        statusBg: '48;2;36;41;51',
        statusFg: '38;2;236;239;244',
      },
      ansi256: {
        status: '48;5;236;38;5;255',
        userBar: '38;5;110',
        userText: '38;5;253',
        heading: '1;38;5;117',
        codeSurface: '48;5;236',
        codeHeader: '1;38;5;110',
        codeGutter: '38;5;243',
        systemMuted: '38;5;243',
        border: '38;5;243',
        statusBg: '48;5;236',
        statusFg: '38;5;255',
      },
    },
    'catppuccin-mocha': {
      truecolor: {
        status: '48;2;17;17;27;38;2;205;214;244',
        reasoning: '38;2;127;132;156',
        userSurface: '48;2;24;24;37',
        heading: '1;38;2;180;190;254',
        codeHeader: '1;38;2;137;180;250',
        codeGutter: '38;2;108;112;134',
        systemMuted: '38;2;108;112;134',
        border: '38;2;88;91;112',
        borderFocus: '38;2;137;180;250',
        selectionBg: '48;2;69;71;90',
        selectionFg: '38;2;245;224;220',
        statusBg: '48;2;17;17;27',
        statusFg: '38;2;205;214;244',
      },
      ansi256: {
        status: '48;5;233;38;5;254',
        reasoning: '38;5;244',
        heading: '1;38;5;147',
        codeHeader: '1;38;5;111',
        codeGutter: '38;5;242',
        systemMuted: '38;5;242',
        border: '38;5;241',
        borderFocus: '38;5;111',
        selectionBg: '48;5;238',
        selectionFg: '38;5;255',
        statusBg: '48;5;233',
        statusFg: '38;5;254',
        statusPillBg: '48;5;237',
      },
    },
    'paper-light': {
      truecolor: {
        status: '48;2;226;232;240;38;2;15;23;42',
        assistant: '38;2;15;23;42',
        reasoning: '38;2;71;85;105',
        accent: '38;2;29;78;216',
        userBar: '38;2;29;78;216',
        userText: '38;2;30;58;138',
        assistantText: '38;2;15;23;42',
        codeText: '38;2;15;23;42',
        codeHeader: '1;38;2;29;78;216',
        codeGutter: '38;2;100;116;139',
        quoteBar: '38;2;29;78;216',
        quoteText: '38;2;51;65;85',
        link: '4;38;2;29;78;216',
        systemMuted: '38;2;100;116;139',
        border: '38;2;148;163;184',
        borderFocus: '38;2;29;78;216',
        selectionBg: '48;2;219;234;254',
        statusFg: '38;2;15;23;42',
        info: '38;2;29;78;216',
      },
      ansi256: {
        status: '48;5;254;38;5;233',
        assistant: '38;5;233',
        reasoning: '38;5;243',
        accent: '38;5;26',
        userBar: '38;5;26',
        userText: '38;5;18',
        assistantText: '38;5;233',
        codeText: '38;5;233',
        codeHeader: '1;38;5;26',
        codeGutter: '38;5;245',
        quoteBar: '38;5;26',
        quoteText: '38;5;239',
        link: '4;38;5;26',
        systemMuted: '38;5;245',
        border: '38;5;248',
        borderFocus: '38;5;26',
        selectionBg: '48;5;153',
        selectionFg: '38;5;16',
        statusFg: '38;5;233',
        info: '38;5;26',
      },
    },
    'violet-frost': {
      truecolor: {
        status: '48;2;237;233;254;38;2;46;16;101',
        codeHeader: '1;38;2;109;40;217',
        codeGutter: '38;2;124;58;237',
        border: '38;2;196;181;253',
        borderFocus: '38;2;109;40;217',
        selectionFg: '38;2;46;16;101',
        statusBg: '48;2;237;233;254',
        statusFg: '38;2;46;16;101',
        statusPillBg: '48;2;221;214;254',
      },
      ansi256: {
        status: '48;5;254;38;5;17',
        codeHeader: '1;38;5;55',
        border: '38;5;183',
        borderFocus: '38;5;55',
        selectionFg: '38;5;17',
        statusBg: '48;5;254',
        statusFg: '38;5;17',
      },
    },
  },
  atelier: {
    mono: {
      all: {
        userBar: '2',
        heading: '1',
        codeHeader: '4',
      },
    },
    midnight: {
      truecolor: {
        status: '48;2;24;38;66;38;2;226;232;240',
        tool: '38;2;252;211;77',
        job: '38;2;244;114;182',
        error: '38;2;251;113;133',
        accent: '38;2;45;212;191',
        userBar: '38;2;45;212;191',
        userText: '38;2;207;250;254',
        userSurface: '48;2;17;28;50',
        codeSurface: '48;2;12;20;38',
        codeHeader: '38;2;45;212;191',
        codeGutter: '38;2;71;96;130',
        inlineCode: '38;2;252;211;77',
        quoteBar: '38;2;244;114;182',
        link: '4;38;2;103;232;249',
        border: '38;2;56;78;112',
        borderFocus: '38;2;45;212;191',
        surfacePopup: '48;2;20;32;56',
        selectionBg: '48;2;36;56;92',
        selectionFg: '38;2;240;253;250',
        statusBg: '48;2;24;38;66',
        statusPillBg: '48;2;36;56;92',
        steerAccent: '38;2;244;114;182',
        success: '38;2;52;211;153',
        warning: '38;2;252;211;77',
        info: '38;2;103;232;249',
      },
      ansi256: {
        status: '48;5;235;38;5;254',
        tool: '38;5;221',
        job: '38;5;212',
        error: '38;5;204',
        accent: '38;5;44',
        userBar: '38;5;44',
        codeSurface: '48;5;233',
        codeHeader: '38;5;44',
        codeGutter: '38;5;60',
        inlineCode: '38;5;221',
        quoteBar: '38;5;212',
        link: '4;38;5;81',
        border: '38;5;60',
        borderFocus: '38;5;44',
        surfacePopup: '48;5;235',
        statusBg: '48;5;235',
        steerAccent: '38;5;212',
        success: '38;5;79',
        warning: '38;5;221',
        info: '38;5;81',
      },
      basic16: {
        heading: '1;96',
        steerAccent: '95',
      },
    },
    'nord-mist': {
      truecolor: {
        status: '48;2;40;46;58;38;2;236;239;244',
        user: '38;2;143;188;187',
        accent: '38;2;143;188;187',
        userBar: '38;2;143;188;187',
        userText: '38;2;216;222;233',
        codeSurface: '48;2;38;44;56',
        codeHeader: '38;2;143;188;187',
        quoteBar: '38;2;180;142;173',
        surfacePopup: '48;2;50;57;70',
        statusBg: '48;2;40;46;58',
        info: '38;2;136;192;208',
      },
      ansi256: {
        status: '48;5;236;38;5;255',
        user: '38;5;109',
        accent: '38;5;109',
        userText: '38;5;253',
        codeSurface: '48;5;236',
        codeHeader: '38;5;109',
        quoteBar: '38;5;139',
        surfacePopup: '48;5;238',
        statusBg: '48;5;236',
        info: '38;5;110',
      },
    },
    'catppuccin-mocha': {
      truecolor: {
        status: '48;2;24;24;37;38;2;205;214;244',
        user: '38;2;245;194;231',
        reasoning: '38;2;147;153;178',
        userBar: '38;2;245;194;231',
        userText: '38;2;242;205;205',
        userSurface: '48;2;36;34;52',
        heading: '1;38;2;245;194;231',
        codeHeader: '38;2;245;194;231',
        codeGutter: '38;2;108;112;134',
        quoteBar: '38;2;203;166;247',
        quoteText: '38;2;186;194;222',
        systemMuted: '38;2;108;112;134',
        border: '38;2;88;91;112',
        borderFocus: '38;2;245;194;231',
        selectionBg: '48;2;69;71;90',
        selectionFg: '38;2;245;224;220',
        statusFg: '38;2;205;214;244',
        statusPillBg: '48;2;54;56;76',
      },
      ansi256: {
        status: '48;5;234;38;5;252',
        user: '38;5;218',
        reasoning: '38;5;244',
        userBar: '38;5;218',
        userText: '38;5;224',
        userSurface: '48;5;236',
        heading: '1;38;5;218',
        codeHeader: '38;5;218',
        quoteBar: '38;5;183',
        quoteText: '38;5;250',
        borderFocus: '38;5;218',
        selectionBg: '48;5;237',
        selectionFg: '38;5;255',
        statusFg: '38;5;252',
        statusPillBg: '48;5;238',
      },
      basic16: {
        userBar: '95',
        userText: '95',
        quoteBar: '95',
      },
    },
    'paper-light': {
      truecolor: {
        status: '48;2;237;232;222;38;2;41;37;36',
        user: '38;2;15;118;110',
        assistant: '38;2;41;37;36',
        tool: '38;2;194;65;12',
        job: '38;2;147;51;234',
        reasoning: '38;2;120;113;108',
        accent: '38;2;15;118;110',
        userBar: '38;2;15;118;110',
        userText: '38;2;17;94;89',
        userSurface: '48;2;238;244;255',
        assistantText: '38;2;41;37;36',
        heading: '1;38;2;17;94;89',
        codeText: '38;2;41;37;36',
        codeSurface: '48;2;244;241;234',
        codeHeader: '38;2;15;118;110',
        codeGutter: '38;2;168;162;158',
        inlineCode: '38;2;194;65;12',
        quoteBar: '38;2;147;51;234',
        quoteText: '38;2;87;83;78',
        link: '4;38;2;15;118;110',
        systemMuted: '38;2;168;162;158',
        border: '38;2;214;205;190',
        borderFocus: '38;2;15;118;110',
        surfacePopup: '48;2;252;250;246',
        selectionBg: '48;2;224;242;241',
        selectionFg: '38;2;17;94;89',
        statusBg: '48;2;237;232;222',
        statusFg: '38;2;41;37;36',
        statusPillBg: '48;2;222;214;200',
        steerAccent: '38;2;194;65;12',
        warning: '38;2;194;65;12',
        info: '38;2;15;118;110',
      },
      ansi256: {
        user: '38;5;30',
        tool: '38;5;166',
        job: '38;5;129',
        accent: '38;5;30',
        userBar: '38;5;30',
        userText: '38;5;23',
        heading: '1;38;5;23',
        codeHeader: '38;5;30',
        inlineCode: '38;5;166',
        quoteBar: '38;5;129',
        link: '4;38;5;30',
        border: '38;5;250',
        borderFocus: '38;5;30',
        selectionBg: '48;5;195',
        selectionFg: '38;5;23',
        steerAccent: '38;5;166',
        warning: '38;5;166',
        info: '38;5;30',
      },
    },
    'violet-frost': {
      truecolor: {
        status: '48;2;237;229;255;38;2;59;7;100',
        job: '38;2;192;38;211',
        userSurface: '48;2;243;238;255',
        codeSurface: '48;2;246;242;255',
        inlineCode: '38;2;147;51;234',
        quoteBar: '38;2;192;132;252',
        border: '38;2;196;181;253',
        surfacePopup: '48;2;250;246;255',
        statusBg: '48;2;237;229;255',
        statusPillBg: '48;2;224;208;255',
      },
      ansi256: {
        quoteBar: '38;5;141',
        border: '38;5;183',
      },
    },
  },
}

// Legacy presets whose token tables are shared with a canonical one, so the art
// pack overrides must be looked up under the canonical preset name.
const PRESET_TOKEN_ALIASES = {
  default: 'midnight',
  dark: 'midnight',
  light: 'paper-light',
}

export function applyArtPackTokens(presetName, baseTokens, artPack = 'default') {
  const pack = normalizeArtPack(artPack)
  if (pack === 'default' || !baseTokens || typeof baseTokens !== 'object') {
    return baseTokens
  }
  const overrideName = PRESET_TOKEN_ALIASES[presetName] ?? presetName
  const byPack = ART_PACK_TOKEN_OVERRIDES[pack]?.[overrideName]
  if (!byPack) return baseTokens
  const common = byPack.all ?? null
  return {
    truecolor: common || byPack.truecolor
      ? { ...(baseTokens.truecolor ?? {}), ...(common ?? {}), ...(byPack.truecolor ?? {}) }
      : baseTokens.truecolor,
    ansi256: common || byPack.ansi256
      ? { ...(baseTokens.ansi256 ?? {}), ...(common ?? {}), ...(byPack.ansi256 ?? {}) }
      : baseTokens.ansi256,
    basic16: common || byPack.basic16
      ? { ...(baseTokens.basic16 ?? {}), ...(common ?? {}), ...(byPack.basic16 ?? {}) }
      : baseTokens.basic16,
  }
}

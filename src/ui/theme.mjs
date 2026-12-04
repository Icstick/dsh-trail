// ANSI colour roles and 4-level capability detection.
// Values are SGR parameters (without the ESC [ ... m wrapper) so configs can
// override them with plain "36", "1;33", "38;5;208", or "38;2;R;G;B" strings.
import { normalizeArtPack, applyArtPackTokens } from './art-pack.mjs'

export const DEFAULT_THEME = {
  user: '36',
  assistant: '37',
  tool: '33',
  job: '35',
  error: '31',
  reasoning: '90',
  dim: '2',
  accent: '96',
}

export const SEMANTIC_ROLES = [
  'reset', 'bold', 'status', 'dim',
  'user', 'assistant', 'tool', 'job', 'error', 'reasoning', 'accent',
  'userBar', 'userText', 'userSurface', 'assistantText', 'heading',
  'codeText', 'codeSurface', 'codeHeader', 'codeGutter', 'inlineCode',
  'quoteBar', 'quoteText', 'link', 'systemMuted',
  'border', 'borderFocus', 'surfacePopup', 'selectionBg', 'selectionFg',
  'statusBg', 'statusFg', 'statusPillBg', 'steerAccent',
  'success', 'warning', 'info',
]

export const PRESETS = {
  default: DEFAULT_THEME,

  // Brighter text overall, dim reasoning pushed further back: comfortable on a
  // dark terminal during a long session.
  dark: {
    user: '1;36',
    assistant: '1;37',
    tool: '33',
    job: '35',
    error: '1;31',
    reasoning: '2;37',
    dim: '2',
    accent: '1;96',
  },

  // For light terminals: dark ink on a pale background. The default palette is
  // unreadable there because 37 is near-white.
  light: {
    user: '34',
    assistant: '30',
    tool: '33',
    job: '35',
    error: '31',
    reasoning: '2;30',
    dim: '2',
    accent: '36',
  },

  // No hue at all, for monochrome terminals and for people who do not want
  // colour carrying meaning. Hierarchy still reads through weight and dimming.
  mono: {
    user: '1',
    assistant: '0',
    tool: '2',
    job: '2',
    error: '1;4',
    reasoning: '2',
    dim: '2',
    accent: '4',
  },

  // Modern dark slate with crisp cyan accents.
  midnight: {
    user: '96',
    assistant: '97',
    tool: '93',
    job: '95',
    error: '91',
    reasoning: '90',
    dim: '2',
    accent: '1;36',
  },

  // Cool arctic fog palette with low-fatigue contrast.
  'nord-mist': {
    user: '36',
    assistant: '97',
    tool: '33',
    job: '35',
    error: '31',
    reasoning: '90',
    dim: '2',
    accent: '94',
  },

  // Warm pastel dark theme.
  'catppuccin-mocha': {
    user: '94',
    assistant: '37',
    tool: '33',
    job: '95',
    error: '91',
    reasoning: '90',
    dim: '2',
    accent: '95',
  },

  // Warm daylight paper theme.
  'paper-light': {
    user: '34',
    assistant: '30',
    tool: '33',
    job: '35',
    error: '91',
    reasoning: '90',
    dim: '2',
    accent: '1;34',
  },

  // Crisp frost-white light theme with violet accents.
  'violet-frost': {
    user: '35',
    assistant: '30',
    tool: '34',
    job: '35',
    error: '31',
    reasoning: '90',
    dim: '2',
    accent: '35',
  },
}

const DEFAULT_EXTENDED_BASIC16 = {
  reset: '0',
  bold: '1',
  status: '7',
  userBar: '36',
  userText: '36',
  userSurface: '',
  assistantText: '37',
  heading: '1;37',
  codeText: '37',
  codeSurface: '',
  codeHeader: '96',
  codeGutter: '90',
  inlineCode: '33',
  quoteBar: '36',
  quoteText: '90',
  link: '4;36',
  systemMuted: '2',
  border: '90',
  borderFocus: '96',
  surfacePopup: '',
  selectionBg: '7',
  selectionFg: '',
  statusBg: '',
  statusFg: '37',
  statusPillBg: '',
  steerAccent: '33',
  success: '32',
  warning: '33',
  info: '36',
}

const LIGHT_EXTENDED_BASIC16 = {
  ...DEFAULT_EXTENDED_BASIC16,
  userBar: '34',
  userText: '34',
  assistantText: '30',
  heading: '1;30',
  codeText: '30',
  codeSurface: '47;30',
  codeHeader: '34',
  codeGutter: '90',
  inlineCode: '35',
  quoteBar: '34',
  quoteText: '2;30',
  link: '4;34',
  systemMuted: '2;30',
  border: '37',
  borderFocus: '34',
  surfacePopup: '47',
  selectionBg: '47',
  selectionFg: '30',
  statusBg: '47',
  statusFg: '30',
  statusPillBg: '47',
  steerAccent: '33',
  success: '32',
  warning: '33',
  info: '34',
}

const MONO_TOKENS = {
  reset: '0',
  bold: '1',
  status: '7',
  dim: '2',
  user: '1',
  assistant: '0',
  tool: '2',
  job: '2',
  error: '1;4',
  reasoning: '2',
  accent: '4',
  userBar: '1',
  userText: '1',
  userSurface: '',
  assistantText: '0',
  heading: '1;4',
  codeText: '0',
  codeSurface: '',
  codeHeader: '1',
  codeGutter: '2',
  inlineCode: '4',
  quoteBar: '2',
  quoteText: '2',
  link: '4',
  systemMuted: '2',
  border: '2',
  borderFocus: '1',
  surfacePopup: '',
  selectionBg: '7',
  selectionFg: '1',
  statusBg: '',
  statusFg: '0',
  statusPillBg: '7',
  steerAccent: '1;4',
  success: '1',
  warning: '4',
  info: '2',
}

const MIDNIGHT_TOKENS = {
  truecolor: {
    reset: '0',
    bold: '1',
    status: '48;2;30;41;59;38;2;226;232;240',
    dim: '2',
    user: '38;2;103;232;249',
    assistant: '38;2;226;232;240',
    tool: '38;2;229;192;123',
    job: '38;2;198;120;221',
    error: '38;2;224;108;117',
    reasoning: '38;2;148;163;184',
    accent: '38;2;86;182;194',
    userBar: '38;2;86;182;194',
    userText: '38;2;165;243;252',
    userSurface: '48;2;15;23;42',
    assistantText: '38;2;226;232;240',
    heading: '1;38;2;103;232;249',
    codeText: '38;2;226;232;240',
    codeSurface: '48;2;15;23;42',
    codeHeader: '38;2;86;182;194',
    codeGutter: '38;2;71;85;105',
    inlineCode: '38;2;229;192;123',
    quoteBar: '38;2;86;182;194',
    quoteText: '38;2;148;163;184',
    link: '4;38;2;97;175;239',
    systemMuted: '38;2;100;116;139',
    border: '38;2;51;65;85',
    borderFocus: '38;2;86;182;194',
    surfacePopup: '48;2;15;23;42',
    selectionBg: '48;2;51;65;85',
    selectionFg: '38;2;248;250;252',
    statusBg: '48;2;30;41;59',
    statusFg: '38;2;226;232;240',
    statusPillBg: '48;2;51;65;85',
    steerAccent: '38;2;229;192;123',
    success: '38;2;152;195;121',
    warning: '38;2;229;192;123',
    info: '38;2;97;175;239',
  },
  ansi256: {
    reset: '0',
    bold: '1',
    status: '48;5;236;38;5;254',
    dim: '2',
    user: '38;5;81',
    assistant: '38;5;254',
    tool: '38;5;180',
    job: '38;5;176',
    error: '38;5;168',
    reasoning: '38;5;246',
    accent: '38;5;73',
    userBar: '38;5;73',
    userText: '38;5;159',
    userSurface: '48;5;234',
    assistantText: '38;5;254',
    heading: '1;38;5;81',
    codeText: '38;5;254',
    codeSurface: '48;5;234',
    codeHeader: '38;5;73',
    codeGutter: '38;5;240',
    inlineCode: '38;5;180',
    quoteBar: '38;5;73',
    quoteText: '38;5;246',
    link: '4;38;5;75',
    systemMuted: '38;5;243',
    border: '38;5;238',
    borderFocus: '38;5;73',
    surfacePopup: '48;5;234',
    selectionBg: '48;5;238',
    selectionFg: '38;5;255',
    statusBg: '48;5;236',
    statusFg: '38;5;254',
    statusPillBg: '48;5;238',
    steerAccent: '38;5;180',
    success: '38;5;114',
    warning: '38;5;180',
    info: '38;5;75',
  },
  basic16: {
    ...DEFAULT_EXTENDED_BASIC16,
    ...PRESETS.midnight,
    userBar: '96',
    userText: '96',
    assistantText: '97',
    heading: '1;97',
    codeText: '97',
    codeHeader: '96',
    borderFocus: '96',
    statusFg: '97',
    steerAccent: '93',
  },
}

const NORD_MIST_TOKENS = {
  truecolor: {
    reset: '0',
    bold: '1',
    status: '48;2;46;52;64;38;2;236;239;244',
    dim: '2',
    user: '38;2;136;192;208',
    assistant: '38;2;236;239;244',
    tool: '38;2;235;203;139',
    job: '38;2;180;142;173',
    error: '38;2;191;97;106',
    reasoning: '38;2;129;161;193',
    accent: '38;2;136;192;208',
    userBar: '38;2;129;161;193',
    userText: '38;2;143;188;187',
    userSurface: '48;2;46;52;64',
    assistantText: '38;2;236;239;244',
    heading: '1;38;2;136;192;208',
    codeText: '38;2;229;233;240',
    codeSurface: '48;2;46;52;64',
    codeHeader: '38;2;136;192;208',
    codeGutter: '38;2;76;86;106',
    inlineCode: '38;2;235;203;139',
    quoteBar: '38;2;129;161;193',
    quoteText: '38;2;216;222;233',
    link: '4;38;2;136;192;208',
    systemMuted: '38;2;76;86;106',
    border: '38;2;76;86;106',
    borderFocus: '38;2;136;192;208',
    surfacePopup: '48;2;46;52;64',
    selectionBg: '48;2;67;76;94',
    selectionFg: '38;2;236;239;244',
    statusBg: '48;2;46;52;64',
    statusFg: '38;2;216;222;233',
    statusPillBg: '48;2;67;76;94',
    steerAccent: '38;2;235;203;139',
    success: '38;2;163;190;140',
    warning: '38;2;235;203;139',
    info: '38;2;129;161;193',
  },
  ansi256: {
    reset: '0',
    bold: '1',
    status: '48;5;237;38;5;255',
    dim: '2',
    user: '38;5;110',
    assistant: '38;5;255',
    tool: '38;5;222',
    job: '38;5;139',
    error: '38;5;131',
    reasoning: '38;5;109',
    accent: '38;5;110',
    userBar: '38;5;109',
    userText: '38;5;109',
    userSurface: '48;5;237',
    assistantText: '38;5;255',
    heading: '1;38;5;110',
    codeText: '38;5;254',
    codeSurface: '48;5;237',
    codeHeader: '38;5;110',
    codeGutter: '38;5;60',
    inlineCode: '38;5;222',
    quoteBar: '38;5;109',
    quoteText: '38;5;252',
    link: '4;38;5;110',
    systemMuted: '38;5;242',
    border: '38;5;60',
    borderFocus: '38;5;110',
    surfacePopup: '48;5;237',
    selectionBg: '48;5;239',
    selectionFg: '38;5;255',
    statusBg: '48;5;237',
    statusFg: '38;5;252',
    statusPillBg: '48;5;239',
    steerAccent: '38;5;222',
    success: '38;5;144',
    warning: '38;5;222',
    info: '38;5;109',
  },
  basic16: {
    ...DEFAULT_EXTENDED_BASIC16,
    ...PRESETS['nord-mist'],
    assistantText: '97',
    heading: '1;96',
    codeText: '97',
    borderFocus: '94',
  },
}

const CATPPUCCIN_MOCHA_TOKENS = {
  truecolor: {
    reset: '0',
    bold: '1',
    status: '48;2;24;24;37;38;2;186;194;222',
    dim: '2',
    user: '38;2;180;190;254',
    assistant: '38;2;205;214;244',
    tool: '38;2;250;179;135',
    job: '38;2;245;194;231',
    error: '38;2;243;139;168',
    reasoning: '38;2;108;112;134',
    accent: '38;2;203;166;247',
    userBar: '38;2;137;180;250',
    userText: '38;2;180;190;254',
    userSurface: '48;2;30;30;46',
    assistantText: '38;2;205;214;244',
    heading: '1;38;2;203;166;247',
    codeText: '38;2;205;214;244',
    codeSurface: '48;2;24;24;37',
    codeHeader: '38;2;203;166;247',
    codeGutter: '38;2;88;91;112',
    inlineCode: '38;2;245;194;231',
    quoteBar: '38;2;137;180;250',
    quoteText: '38;2;166;173;200',
    link: '4;38;2;137;180;250',
    systemMuted: '38;2;88;91;112',
    border: '38;2;69;71;90',
    borderFocus: '38;2;203;166;247',
    surfacePopup: '48;2;30;30;46',
    selectionBg: '48;2;49;50;68',
    selectionFg: '38;2;205;214;244',
    statusBg: '48;2;24;24;37',
    statusFg: '38;2;186;194;222',
    statusPillBg: '48;2;49;50;68',
    steerAccent: '38;2;249;226;175',
    success: '38;2;166;227;161',
    warning: '38;2;249;226;175',
    info: '38;2;137;220;235',
  },
  ansi256: {
    reset: '0',
    bold: '1',
    status: '48;5;234;38;5;250',
    dim: '2',
    user: '38;5;147',
    assistant: '38;5;252',
    tool: '38;5;216',
    job: '38;5;218',
    error: '38;5;211',
    reasoning: '38;5;243',
    accent: '38;5;183',
    userBar: '38;5;111',
    userText: '38;5;147',
    userSurface: '48;5;235',
    assistantText: '38;5;252',
    heading: '1;38;5;183',
    codeText: '38;5;252',
    codeSurface: '48;5;234',
    codeHeader: '38;5;183',
    codeGutter: '38;5;240',
    inlineCode: '38;5;218',
    quoteBar: '38;5;111',
    quoteText: '38;5;248',
    link: '4;38;5;111',
    systemMuted: '38;5;240',
    border: '38;5;238',
    borderFocus: '38;5;183',
    surfacePopup: '48;5;235',
    selectionBg: '48;5;236',
    selectionFg: '38;5;253',
    statusBg: '48;5;234',
    statusFg: '38;5;250',
    statusPillBg: '48;5;236',
    steerAccent: '38;5;223',
    success: '38;5;151',
    warning: '38;5;223',
    info: '38;5;117',
  },
  basic16: {
    ...DEFAULT_EXTENDED_BASIC16,
    ...PRESETS['catppuccin-mocha'],
    userBar: '94',
    userText: '94',
    assistantText: '37',
    heading: '1;95',
    codeText: '37',
    codeSurface: '40',
    codeHeader: '95',
    inlineCode: '95',
    quoteBar: '94',
    quoteText: '2;37',
    link: '4;94',
    systemMuted: '2;37',
    border: '90',
    borderFocus: '95',
    surfacePopup: '40',
    selectionBg: '44',
    selectionFg: '37',
    statusBg: '40',
    statusFg: '37',
    statusPillBg: '40',
    steerAccent: '93',
    success: '92',
    warning: '93',
    info: '96',
  },
}

const PAPER_LIGHT_TOKENS = {
  truecolor: {
    reset: '0',
    bold: '1',
    status: '48;2;226;232;240;38;2;30;41;59',
    dim: '2',
    user: '38;2;29;78;216',
    assistant: '38;2;30;41;59',
    tool: '38;2;180;83;9',
    job: '38;2;126;34;206',
    error: '38;2;185;28;28',
    reasoning: '38;2;100;116;139',
    accent: '38;2;37;99;235',
    userBar: '38;2;37;99;235',
    userText: '38;2;30;64;175',
    userSurface: '48;2;239;246;255',
    assistantText: '38;2;30;41;59',
    heading: '1;38;2;15;23;42',
    codeText: '38;2;30;41;59',
    codeSurface: '48;2;241;245;249',
    codeHeader: '38;2;37;99;235',
    codeGutter: '38;2;148;163;184',
    inlineCode: '38;2;180;83;9',
    quoteBar: '38;2;37;99;235',
    quoteText: '38;2;71;85;105',
    link: '4;38;2;37;99;235',
    systemMuted: '38;2;148;163;184',
    border: '38;2;203;213;225',
    borderFocus: '38;2;37;99;235',
    surfacePopup: '48;2;248;250;252',
    selectionBg: '48;2;226;232;240',
    selectionFg: '38;2;15;23;42',
    statusBg: '48;2;226;232;240',
    statusFg: '38;2;30;41;59',
    statusPillBg: '48;2;203;213;225',
    steerAccent: '38;2;180;83;9',
    success: '38;2;21;128;61',
    warning: '38;2;180;83;9',
    info: '38;2;37;99;235',
  },
  ansi256: {
    reset: '0',
    bold: '1',
    status: '48;5;254;38;5;235',
    dim: '2',
    user: '38;5;26',
    assistant: '38;5;235',
    tool: '38;5;130',
    job: '38;5;91',
    error: '38;5;124',
    reasoning: '38;5;244',
    accent: '38;5;27',
    userBar: '38;5;27',
    userText: '38;5;25',
    userSurface: '48;5;255',
    assistantText: '38;5;235',
    heading: '1;38;5;233',
    codeText: '38;5;235',
    codeSurface: '48;5;255',
    codeHeader: '38;5;27',
    codeGutter: '38;5;247',
    inlineCode: '38;5;130',
    quoteBar: '38;5;27',
    quoteText: '38;5;240',
    link: '4;38;5;27',
    systemMuted: '38;5;247',
    border: '38;5;252',
    borderFocus: '38;5;27',
    surfacePopup: '48;5;255',
    selectionBg: '48;5;254',
    selectionFg: '38;5;233',
    statusBg: '48;5;254',
    statusFg: '38;5;235',
    statusPillBg: '48;5;252',
    steerAccent: '38;5;130',
    success: '38;5;28',
    warning: '38;5;130',
    info: '38;5;27',
  },
  basic16: {
    ...LIGHT_EXTENDED_BASIC16,
    ...PRESETS['paper-light'],
  },
}

const VIOLET_FROST_TOKENS = {
  truecolor: {
    reset: '0',
    bold: '1',
    status: '48;2;243;232;255;38;2;59;7;100',
    dim: '2',
    user: '38;2;76;29;149',
    assistant: '38;2;30;27;75',
    tool: '38;2;2;132;199',
    job: '38;2;147;51;234',
    error: '38;2;220;38;38',
    reasoning: '38;2;107;114;128',
    accent: '38;2;124;58;237',
    userBar: '38;2;139;92;246',
    userText: '38;2;76;29;149',
    userSurface: '48;2;245;243;255',
    assistantText: '38;2;30;27;75',
    heading: '1;38;2;91;33;182',
    codeText: '38;2;30;27;75',
    codeSurface: '48;2;245;243;255',
    codeHeader: '38;2;124;58;237',
    codeGutter: '38;2;167;139;250',
    inlineCode: '38;2;109;40;217',
    quoteBar: '38;2;139;92;246',
    quoteText: '38;2;76;29;149',
    link: '4;38;2;2;132;199',
    systemMuted: '38;2;156;163;175',
    border: '38;2;221;214;254',
    borderFocus: '38;2;124;58;237',
    surfacePopup: '48;2;250;245;255',
    selectionBg: '48;2;237;233;254',
    selectionFg: '38;2;59;7;100',
    statusBg: '48;2;243;232;255',
    statusFg: '38;2;59;7;100',
    statusPillBg: '48;2;233;213;255',
    steerAccent: '38;2;217;119;6',
    success: '38;2;13;148;136',
    warning: '38;2;217;119;6',
    info: '38;2;2;132;199',
  },
  ansi256: {
    reset: '0',
    bold: '1',
    status: '48;5;255;38;5;54',
    dim: '2',
    user: '38;5;55',
    assistant: '38;5;17',
    tool: '38;5;32',
    job: '38;5;129',
    error: '38;5;160',
    reasoning: '38;5;242',
    accent: '38;5;93',
    userBar: '38;5;99',
    userText: '38;5;55',
    userSurface: '48;5;255',
    assistantText: '38;5;17',
    heading: '1;38;5;55',
    codeText: '38;5;17',
    codeSurface: '48;5;255',
    codeHeader: '38;5;93',
    codeGutter: '38;5;141',
    inlineCode: '38;5;92',
    quoteBar: '38;5;99',
    quoteText: '38;5;55',
    link: '4;38;5;32',
    systemMuted: '38;5;246',
    border: '38;5;189',
    borderFocus: '38;5;93',
    surfacePopup: '48;5;255',
    selectionBg: '48;5;255',
    selectionFg: '38;5;53',
    statusBg: '48;5;255',
    statusFg: '38;5;54',
    statusPillBg: '48;5;225',
    steerAccent: '38;5;172',
    success: '38;5;30',
    warning: '38;5;172',
    info: '38;5;32',
  },
  basic16: {
    ...LIGHT_EXTENDED_BASIC16,
    ...PRESETS['violet-frost'],
    userBar: '35',
    userText: '35',
    assistantText: '30',
    heading: '1;35',
    codeText: '30',
    codeSurface: '47;30',
    codeHeader: '35',
    inlineCode: '35',
    quoteBar: '35',
    quoteText: '2;30',
    link: '4;34',
    systemMuted: '2;30',
    border: '37',
    borderFocus: '35',
    surfacePopup: '47',
    selectionBg: '47',
    selectionFg: '30',
    statusBg: '47',
    statusFg: '30',
    statusPillBg: '47',
    steerAccent: '33',
    success: '32',
    warning: '33',
    info: '34',
  },
}

export const PRESET_TOKENS = {
  midnight: MIDNIGHT_TOKENS,
  'nord-mist': NORD_MIST_TOKENS,
  'catppuccin-mocha': CATPPUCCIN_MOCHA_TOKENS,
  'paper-light': PAPER_LIGHT_TOKENS,
  'violet-frost': VIOLET_FROST_TOKENS,
  mono: {
    truecolor: MONO_TOKENS,
    ansi256: MONO_TOKENS,
    basic16: MONO_TOKENS,
  },
  default: {
    truecolor: MIDNIGHT_TOKENS.truecolor,
    ansi256: MIDNIGHT_TOKENS.ansi256,
    basic16: {
      ...DEFAULT_EXTENDED_BASIC16,
      ...DEFAULT_THEME,
    },
  },
  dark: {
    truecolor: MIDNIGHT_TOKENS.truecolor,
    ansi256: MIDNIGHT_TOKENS.ansi256,
    basic16: {
      ...DEFAULT_EXTENDED_BASIC16,
      ...PRESETS.dark,
      userBar: '1;36',
      userText: '1;36',
      assistantText: '1;37',
      heading: '1;37',
      codeText: '1;37',
      codeHeader: '1;96',
      borderFocus: '1;96',
    },
  },
  light: {
    truecolor: PAPER_LIGHT_TOKENS.truecolor,
    ansi256: PAPER_LIGHT_TOKENS.ansi256,
    basic16: {
      ...LIGHT_EXTENDED_BASIC16,
      ...PRESETS.light,
    },
  },
}

const TRUECOLOR_PROGRAMS = new Set([
  'iterm.app',
  'wezterm',
  'ghostty',
  'vscode',
  'alacritty',
  'hyper',
  'warpterminal',
  'rio',
  'tabby',
  'mintty',
])

export function normalizeCapability(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'none' || normalized === 'off' || normalized === 'false') return 'none'
  if (normalized === 'basic16' || normalized === '16') return 'basic16'
  if (normalized === 'ansi256' || normalized === '256') return 'ansi256'
  if (normalized === 'truecolor' || normalized === '24bit') return 'truecolor'
  return null
}

export function detectColorCapability(env = process.env, stream = process.stdout, colorMode = 'auto') {
  const e = env ?? {}

  // 1. Explicit FORCE_COLOR overrides !stream?.isTTY, colorMode, and NO_COLOR.
  if (e.FORCE_COLOR !== undefined && String(e.FORCE_COLOR).trim() !== '') {
    const fc = String(e.FORCE_COLOR).trim().toLowerCase()
    if (fc === '0' || fc === 'false') return 'none'
    if (fc === '1' || fc === 'true') return 'basic16'
    if (fc === '2') return 'ansi256'
    if (fc === '3') return 'truecolor'
  }

  // 2. Explicit colorMode (skip when 'auto' or omitted) overrides NO_COLOR.
  if (typeof colorMode === 'string') {
    const mode = colorMode.trim().toLowerCase()
    if (mode && mode !== 'auto') {
      const explicit = normalizeCapability(mode)
      if (explicit) return explicit
    }
  }

  // 3. NO_COLOR (non-empty disables all colour).
  if (e.NO_COLOR !== undefined && e.NO_COLOR !== '') return 'none'

  // 4. Dumb terminal.
  const term = String(e.TERM ?? '').trim().toLowerCase()
  if (term === 'dumb') return 'none'

  // 5. Non-TTY stream.
  if (!stream?.isTTY) return 'none'

  // 6. TrueColor signals.
  const colorTerm = String(e.COLORTERM ?? '').trim().toLowerCase()
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 'truecolor'
  if (typeof e.WT_SESSION === 'string' && e.WT_SESSION.length > 0) return 'truecolor'
  const termProgram = String(e.TERM_PROGRAM ?? '').trim().toLowerCase()
  if (TRUECOLOR_PROGRAMS.has(termProgram)) return 'truecolor'
  if (term.includes('truecolor') || term.includes('24bit') || term.includes('-direct')) return 'truecolor'

  // 7. 256-colour terminal.
  if (term.includes('256color')) return 'ansi256'

  // Explicit basic16 terminal signals (before probing stream.getColorDepth).
  if (Object.hasOwn(e, 'WT_SESSION') && e.WT_SESSION === '') return 'basic16'
  if (termProgram === 'apple_terminal') return 'basic16'

  // 8. Native stream colour depth (e.g. Windows 10/11 ConPTY / PowerShell 7).
  if (typeof stream?.getColorDepth === 'function') {
    const depth = stream.getColorDepth(e)
    if (depth >= 24) return 'truecolor'
    if (depth >= 8) return 'ansi256'
    if (depth >= 4) return 'basic16'
    return 'none'
  }

  // 9. Active TTY fallback.
  return 'basic16'
}

const resolveName = value => {
  if (typeof value === 'string' && Object.hasOwn(PRESETS, value)) return value
  if (value && typeof value === 'object') {
    if (typeof value.preset === 'string' && Object.hasOwn(PRESETS, value.preset)) return value.preset
    if (typeof value.name === 'string' && Object.hasOwn(PRESETS, value.name)) return value.name
  }
  return 'default'
}

const resolveCapability = options => {
  if (!options || typeof options !== 'object') return 'basic16'
  if (options.capability !== undefined && options.capability !== 'auto') {
    return normalizeCapability(options.capability) ?? 'basic16'
  }
  if (
    options.capability === 'auto' ||
    options.env !== undefined ||
    options.stream !== undefined ||
    options.colorMode !== undefined
  ) {
    return detectColorCapability(
      options.env ?? process.env,
      options.stream ?? process.stdout,
      options.colorMode ?? 'auto',
    )
  }
  return 'basic16'
}

export const CONTRAST_LEVELS = Object.freeze([0.9, 1.0, 1.15])

const LIGHT_PRESETS = new Set(['light', 'paper-light', 'violet-frost'])
const LIGHT_ANCHOR = Object.freeze([246, 247, 250])
const DARK_ANCHOR = Object.freeze([18, 22, 32])
const CUBE_LEVELS = Object.freeze([0, 95, 135, 175, 215, 255])

export function normalizeContrast(value) {
  if (typeof value === 'number') {
    if (value === 0.9) return 0.9
    if (value === 1) return 1.0
    if (value === 1.15) return 1.15
    return 1.0
  }
  if (typeof value === 'string') {
    const s = value.trim()
    if (s === '0.9') return 0.9
    if (s === '1' || s === '1.0') return 1.0
    if (s === '1.15') return 1.15
  }
  return 1.0
}

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function scaleRgb(rgb, anchor, factor) {
  return [
    clampByte(anchor[0] + (rgb[0] - anchor[0]) * factor),
    clampByte(anchor[1] + (rgb[1] - anchor[1]) * factor),
    clampByte(anchor[2] + (rgb[2] - anchor[2]) * factor),
  ]
}

function ansi256ToRgb(n) {
  if (n >= 16 && n <= 231) {
    const idx = n - 16
    return [
      CUBE_LEVELS[Math.floor(idx / 36)],
      CUBE_LEVELS[Math.floor((idx % 36) / 6)],
      CUBE_LEVELS[idx % 6],
    ]
  }
  const v = 8 + (n - 232) * 10
  return [v, v, v]
}

function rgbToAnsi256([r, g, b]) {
  let bestIdx = 16
  let bestDist = Infinity
  for (let idx = 16; idx <= 255; idx += 1) {
    const [cr, cg, cb] = ansi256ToRgb(idx)
    const dr = r - cr
    const dg = g - cg
    const db = b - cb
    const dist = dr * dr + dg * dg + db * db
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = idx
      if (dist === 0) break
    }
  }
  return bestIdx
}

function scaleSgrString(sgr, anchor, factor) {
  if (typeof sgr !== 'string' || !sgr) return sgr
  const parts = sgr.split(';')
  const out = []
  let i = 0
  while (i < parts.length) {
    const code = parts[i]
    if ((code === '38' || code === '48') && parts[i + 1] === '2' && i + 4 < parts.length) {
      const r = Number(parts[i + 2])
      const g = Number(parts[i + 3])
      const b = Number(parts[i + 4])
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        const eff = code === '48' ? 1 + (factor - 1) * 0.4 : factor
        const [sr, sg, sb] = scaleRgb([r, g, b], anchor, eff)
        out.push(code, '2', String(sr), String(sg), String(sb))
        i += 5
        continue
      }
    }
    if ((code === '38' || code === '48') && parts[i + 1] === '5' && i + 2 < parts.length) {
      const idx = Number(parts[i + 2])
      if (Number.isInteger(idx) && idx >= 16 && idx <= 255) {
        const eff = code === '48' ? 1 + (factor - 1) * 0.4 : factor
        const [sr, sg, sb] = scaleRgb(ansi256ToRgb(idx), anchor, eff)
        out.push(code, '5', String(rgbToAnsi256([sr, sg, sb])))
        i += 3
        continue
      }
    }
    out.push(code)
    i += 1
  }
  return out.join(';')
}

function scaleTokenTable(table, anchor, factor) {
  if (!table || typeof table !== 'object') return table
  const out = {}
  for (const [role, sgr] of Object.entries(table)) {
    out[role] = scaleSgrString(sgr, anchor, factor)
  }
  return out
}

export function applyContrastTokens(name, tokens, contrast = 1.0) {
  const factor = normalizeContrast(contrast)
  if (factor === 1.0 || !tokens || typeof tokens !== 'object') {
    return tokens
  }
  const anchor = LIGHT_PRESETS.has(name) ? LIGHT_ANCHOR : DARK_ANCHOR
  return {
    ...tokens,
    truecolor: scaleTokenTable(tokens.truecolor, anchor, factor),
    ansi256: scaleTokenTable(tokens.ansi256, anchor, factor),
    basic16: tokens.basic16,
  }
}

export function createTheme(overrides = {}, options = {}) {
  const name = resolveName(overrides)
  const capability = resolveCapability(options)
  const artPack = normalizeArtPack(options?.artPack)
  const contrast = normalizeContrast(options?.contrast)
  const artTokens = applyArtPackTokens(name, PRESET_TOKENS[name], artPack)
  const tokens = applyContrastTokens(name, artTokens, contrast)
  const baseCore = capability === 'none'
    ? Object.fromEntries(Object.keys(DEFAULT_THEME).map(key => [key, '']))
    : Object.fromEntries(Object.keys(DEFAULT_THEME).map(key => [key, tokens[capability][key]]))
  const values = { ...baseCore }
  const explicitOverrides = {}

  if (overrides && typeof overrides === 'object') {
    for (const [key, raw] of Object.entries(overrides)) {
      if (!SEMANTIC_ROLES.includes(key)) continue
      if (typeof raw !== 'string') continue
      // An empty string is meaningful: it turns that role off entirely.
      if (!/^[0-9;]*$/u.test(raw)) continue
      explicitOverrides[key] = raw
      if (Object.hasOwn(values, key) && capability !== 'none') values[key] = raw
    }
  }

  return {
    name,
    capability,
    artPack,
    contrast,
    values,
    tokens,
    overrides: explicitOverrides,
    paint(key, text) {
      if (capability === 'none') return text
      const code = Object.hasOwn(explicitOverrides, key)
        ? explicitOverrides[key]
        : (Object.hasOwn(values, key) ? values[key] : tokens[capability]?.[key])
      return code ? '\x1b[' + code + 'm' + text + '\x1b[0m' : text
    },
  }
}

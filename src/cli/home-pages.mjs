// Multi-level Home menu page definitions and option constants for dsh-trail.
import { shortAge, shortCwd } from '../render/text.mjs'
import { cleanInline, normPath } from '../render/text-utils.mjs'
import { clipFlat } from '../ui/width.mjs'
import { ART_PACK_OPTIONS, normalizeArtPack } from '../ui/art-pack.mjs'
import { normalizeStatusBarLayout, normalizeProcessStyle, normalizeContrast } from '../config.mjs'
import { buildSessionIndex, sortSessions } from '../ui/session-index.mjs'

// Page titles, item labels and descriptions for the multi-level Home menu.
const LABELS = Object.freeze({
  back: '◂ 返回',
  current: '当前',
  noneText: '无',
  notConnected: '未连接',
  needHost: '需先连接 Host',
  noRecentSessions: '暂无会话',
  daemonNotRunning: '未运行',
  newSessionBadge: n => n + ' 工作区 · n',
  rootTitle: '主菜单',
  resumeRecent: '继续最近会话',
  newSession: '新建对话…',
  chooseWorkspaceOrDir: '选择工作区或目录',
  currentCwd: '当前目录',
  sessionsTitle: '会话',
  sessionsDesc: '搜索、分屏、按目录或 ID 打开',
  hostTitle: '连接与 Host',
  connectedBadge: '已连接 ▸',
  notConnectedBadge: '未连接 ▸',
  hostDesc: '扫描端口 (r)、切节点、手动连接或启动 Host',
  serveTitle: '后台缓存 (serve)',
  serveDesc: '启停后台缓存，查看本地缓存',
  prefsTitle: '偏好设置',
  prefsDesc: '主题、分屏、边框与响铃',
  doctorTitle: '环境检查 (doctor)',
  doctorDesc: '检查环境、配置、凭据与连接',
  quit: '退出',
  searchSessions: '搜索会话',
  searchSessionsDesc: '关键词过滤并打开',
  newInWorkspace: '按工作区新建…',
  newInWorkspaceDesc: '从工作区或自定义目录新建',
  newPrompt: '新建并发送…',
  newBlank: '新建空白会话',
  newCwd: '指定目录新建…',
  badgePath: '路径',
  inputDirPath: '输入目录路径',
  splitOpen: '双格分屏',
  splitPickTwo: '选两格 ▸',
  splitNeedTwo: '需 >=2 会话',
  splitOpenDesc: '选两个会话分屏打开',
  openId: '按 ID 打开…',
  badgeIdPrefix: 'ID / 前缀',
  inputIdPrefix: '输入会话 ID 或唯一前缀',
  chooseWorkspaceTitle: '选择工作区',
  newInCwd: '在当前目录新建…',
  newCustomCwd: '指定其他目录…',
  inputPathForBlank: '输入路径创建空白会话',
  registerWorkspace: '+ 注册新工作区…',
  registerWorkspaceDesc: '注册目录并新建会话',
  splitSecondTitle: name => '选择第 2 格（已选 ' + name + '）',
  splitFirstTitle: '选择第 1 格会话',
  hiddenSubagents: n => '已隐藏 ' + n + ' 条子代理',
  archiveUnreadable: '归档集未读到',
  sessionDesc: id => '会话 ' + id,
  reprobe: '扫描本机端口',
  reprobeDesc: '扫描 3080 / 2830 / 19387 / 38080 及本机监听端口',
  refresh: '刷新状态',
  refreshDesc: '重新校验凭据与会话',
  hostSwitchTitle: '切换节点',
  hostSwitchDesc: 'config.toml 中的 [[hosts]]',
  manualBase: '手动输入地址…',
  manualBaseDesc: '回环或 HTTPS 地址',
  bootHost: '启动本地 Host',
  bootHostDesc: '后台启动 dsh 并连接',
  whereTitle: '路径与配置 (where)',
  whereDesc: '配置、凭据与缓存路径',
  bootCustom: '自定义 profile[:port]…',
  badgeInput: '输入',
  bootCustomDesc: '例如 web:3080',
  serveStatus: '状态与日志',
  serveStatusDesc: '查看进程状态与 serve.log 末尾',
  serveStartLabel: n => '启动（最近 ' + n + ' 个会话）',
  serveAlreadyRunning: '已有实例在运行',
  serveStartDesc: n => '后台缓存最近 ' + n + ' 个会话',
  serveStop: '停止后台进程',
  serveStopDesc: '停止 serve 或清理旧 pid',
  cacheTitle: '本地缓存 (cache)',
  cacheDesc: '查看缓存大小、帧数与更新时间',
  orientHorizontal: 'horizontal (上下)',
  orientVertical: 'vertical (左右)',
  prefsThemeTitle: '主题配色',
  themeDesc: '6 套内置配色',
  prefsArtPackTitle: '视觉风格',
  contrast: '对比度',
  contrastDesc: '0.9 柔和 / 1.0 标准（默认）/ 1.15 高对比（Enter 循环切换）',
  prefsLayoutTitle: '顶栏布局',
  layoutDesc: 'C 单行静态身份 / B 双层工作台',
  prefsProcessStyleTitle: '过程事件风格',
  processStyleDesc: '1 左轨 / 2 聚合树（默认）/ 3 微胶囊',
  prefsSystemDetailTitle: '后台消息显示',
  systemDetailDesc: '[work-state] / [acp:observation] 折叠方式',
  orientation: '分屏方向',
  orientationDesc: '左右并排 / 上下堆叠',
  splitKeys: '分屏前缀键',
  splitKeysDesc: 'Ctrl+B 前缀或 Alt 键',
  on: '开',
  off: '关',
  saveConfig: '保存到 config.toml',
  badgeWrite: '写入',
  saveConfigDesc: '写入 ~/.dsh-trail/config.toml',
  initConfig: '生成默认配置 (init)',
  initConfigDesc: '仅在文件不存在时创建',
  contrastFallback: '1.0 · 标准（默认）',
})

export const THEME_OPTIONS = [
  { id: 'midnight', label: 'midnight', desc: '深蓝（默认）' },
  { id: 'nord-mist', label: 'nord-mist', desc: '低对比冷灰' },
  { id: 'catppuccin-mocha', label: 'catppuccin-mocha', desc: '暖调深色' },
  { id: 'paper-light', label: 'paper-light', desc: '浅底黑字' },
  { id: 'violet-frost', label: 'violet-frost', desc: '浅底紫调' },
  { id: 'mono', label: 'mono', desc: '黑白单色' },
]

export const SYSTEM_DETAIL_OPTIONS = [
  { id: 'collapsed', label: 'collapsed', desc: '折叠为单行' },
  { id: 'hidden', label: 'hidden', desc: '隐藏后台注入消息' },
  { id: 'full', label: 'full', desc: '完整展开' },
]

export const STATUS_BAR_LAYOUT_OPTIONS = [
  { id: 'C', label: 'C · 单行静态顶栏', desc: '上身份 + 下分割线瞬态（默认）' },
  { id: 'B', label: 'B · 双层工作台顶栏', desc: '双行状态、任务计数与配额条' },
]

export const PROCESS_STYLE_OPTIONS = [
  { id: 1, label: '1 · 统一左轨状态槽', desc: '2 列状态槽 + 连续左轨' },
  { id: 2, label: '2 · 聚合步骤树', desc: '可折叠分组 + 内联 Diff（默认）' },
  { id: 3, label: '3 · 语义微胶囊列', desc: '着色锚点（basic16/NO_COLOR 降级为 [TAG]）' },
]

export const CONTRAST_OPTIONS = [
  { id: 0.9, label: '0.9 · 柔和', desc: '降低对比度，柔和护眼' },
  { id: 1.0, label: '1.0 · 标准（默认）', desc: '原始主题配色' },
  { id: 1.15, label: '1.15 · 高对比', desc: '增强前景色差，清晰锐利' },
]

const PREF_BOOL_TOGGLES = [
  ['pref-syntax', '代码语法高亮', 'syntaxHighlight', true, '代码块关键字着色'],
  ['pref-code-prefix', '代码块左侧竖线', 'codeBlockPrefix', true, '关闭后方便直接鼠标框选复制'],
  ['pref-sidepanel-work', '侧栏 [work-state] 摘要', 'sidepanelWorkState', true, '>=120 列时在右侧栏显示进展'],
  ['pref-outer-border', '全屏外边框', 'outerBorder', true, '终端外围圆角边框'],
  ['pref-show-session-id', '顶栏显示会话短 #ID', 'showSessionId', true, '控制顶栏是否显示短会话 ID'],
  ['pref-show-branch', '顶栏显示目录与分支', 'showBranch', true, '控制顶栏是否显示工作目录与 Git 分支'],
  ['pref-show-sparkline', '显示速率盲文微图', 'showSparkline', true, '在运行遥测旁显示输出速率走势'],
  ['pref-ascii-art', 'ASCII 装饰', 'asciiArt', true, '主菜单与空会话的鲸鱼娘 ASCII 图'],
  ['pref-bell-pending', '待审批/提问响铃', 'bellOnPending', true, '收到审批或提问时响铃'],
  ['pref-bell-turn-end', '回合结束响铃', 'bellOnTurnEnd', false, '回复完成时响铃'],
]

const backItem = () => ({ id: 'back', label: LABELS.back, action: { type: 'back' } })
const subItem = (id, label, submenu, badge, description, extra) =>
  ({ id, label, submenu, badge, description, ...extra })

const activeThemeName = config => {
  const t = config?.theme
  if (typeof t === 'string') return t
  if (t && typeof t === 'object') return t.preset ?? t.name ?? 'midnight'
  return 'midnight'
}

function buildOptionSubmenu(id, title, options, currentId, itemPrefix, actionType) {
  return {
    id,
    title,
    items: [
      ...options.map(opt => ({
        id: itemPrefix + opt.id,
        label: (currentId === opt.id ? '✓ ' : '  ') + opt.label,
        badge: currentId === opt.id ? LABELS.current : '',
        description: opt.desc,
        action: { type: actionType, value: opt.id },
      })),
      backItem(),
    ],
  }
}

function buildRootMenu({ connected, connStatus, recent, sessions, workspaces, daemonStatus, themeNow, cwd }) {
  const recentBadge = connected
    ? (recent ? clipFlat(recent.title || recent.id, 24) : LABELS.noneText)
    : LABELS.notConnected
  const recentDesc = connected
    ? (recent
      ? `${recent.id.replace(/^session-/, '').slice(0, 8)} · ${shortAge(recent.updatedAt)} · ${recent.cwd || cwd}`
      : LABELS.noRecentSessions)
    : (connStatus?.hint || LABELS.needHost)

  const serveBadge = daemonStatus?.running ? `pid ${daemonStatus.pid}` : LABELS.daemonNotRunning
  const hasWorkspaces = workspaces.length > 0

  return {
    id: 'root',
    title: LABELS.rootTitle,
    items: [
      {
        id: 'resume-recent',
        label: LABELS.resumeRecent,
        badge: recentBadge,
        shortcut: '1',
        disabled: !connected || !recent,
        description: recentDesc,
        action: { type: 'resume-recent' },
      },
      {
        id: 'new-session',
        label: LABELS.newSession,
        badge: connected && hasWorkspaces ? LABELS.newSessionBadge(workspaces.length) : 'n',
        shortcut: '2',
        disabled: !connected,
        description: connected
          ? (hasWorkspaces ? LABELS.chooseWorkspaceOrDir : (cwd || LABELS.currentCwd))
          : LABELS.needHost,
        ...(connected && hasWorkspaces
          ? { submenu: 'new-workspace' }
          : { action: { type: 'prompt-new' } }),
      },
      {
        id: 'menu-sessions',
        label: LABELS.sessionsTitle,
        submenu: 'sessions',
        badge: connected ? `${connStatus.totalCount ?? sessions.length} ▸` : '▸',
        shortcut: '3',
        description: LABELS.sessionsDesc,
      },
      {
        id: 'menu-host',
        label: LABELS.hostTitle,
        submenu: 'host',
        badge: connected ? LABELS.connectedBadge : LABELS.notConnectedBadge,
        shortcut: '4',
        description: LABELS.hostDesc,
      },
      {
        id: 'menu-serve',
        label: LABELS.serveTitle,
        submenu: 'serve',
        badge: serveBadge + ' ▸',
        shortcut: '5',
        description: LABELS.serveDesc,
      },
      {
        id: 'menu-prefs',
        label: LABELS.prefsTitle,
        submenu: 'prefs',
        badge: themeNow + ' ▸',
        shortcut: '6',
        description: LABELS.prefsDesc,
      },
      {
        id: 'run-doctor',
        label: LABELS.doctorTitle,
        badge: 'd',
        shortcut: '7',
        description: LABELS.doctorDesc,
        action: { type: 'doctor' },
      },
      {
        id: 'quit',
        label: LABELS.quit,
        badge: 'q',
        shortcut: '8',
        action: { type: 'quit' },
      },
    ],
  }
}

function buildSessionsMenu({ connected, sessions, workspaces, cwd }) {
  return {
    id: 'sessions',
    title: LABELS.sessionsTitle,
    items: [
      {
        id: 'pick-session',
        label: LABELS.searchSessions,
        badge: connected ? `${sessions.length}` : LABELS.notConnected,
        disabled: !connected,
        description: LABELS.searchSessionsDesc,
        action: { type: 'picker' },
      },
      {
        id: 'new-in-workspace',
        label: LABELS.newInWorkspace,
        submenu: 'new-workspace',
        badge: connected ? `${workspaces.length} ▸` : LABELS.notConnected,
        disabled: !connected,
        description: LABELS.newInWorkspaceDesc,
      },
      {
        id: 'new-prompt',
        label: LABELS.newPrompt,
        badge: LABELS.currentCwd,
        disabled: !connected,
        description: cwd || LABELS.currentCwd,
        action: { type: 'prompt-new' },
      },
      {
        id: 'new-blank',
        label: LABELS.newBlank,
        badge: LABELS.currentCwd,
        disabled: !connected,
        description: cwd || LABELS.currentCwd,
        action: { type: 'create-blank' },
      },
      {
        id: 'new-cwd',
        label: LABELS.newCwd,
        badge: LABELS.badgePath,
        disabled: !connected,
        description: LABELS.inputDirPath,
        action: { type: 'prompt-cwd' },
      },
      {
        id: 'split-open',
        label: LABELS.splitOpen,
        submenu: 'split-first',
        badge: connected && sessions.length >= 2 ? LABELS.splitPickTwo : LABELS.splitNeedTwo,
        disabled: !connected || sessions.length < 2,
        description: LABELS.splitOpenDesc,
      },
      {
        id: 'open-id',
        label: LABELS.openId,
        badge: LABELS.badgeIdPrefix,
        disabled: !connected,
        description: LABELS.inputIdPrefix,
        action: { type: 'prompt-id' },
      },
      backItem(),
    ],
  }
}

function buildNewWorkspaceMenu({ workspaces, cwd }) {
  const wsItems = workspaces.map((ws, idx) => {
    const isHere = Boolean(cwd && normPath(ws.path) === normPath(cwd))
    return {
      id: 'new-ws-' + ws.workspaceId,
      label: (isHere ? '● ' : '  ') + (ws.title || shortCwd(ws.path)),
      badge: `${ws.shortPath || shortCwd(ws.path)} · ${ws.sessionCount ?? 0}`,
      shortcut: idx < 9 ? String(idx + 1) : undefined,
      description: ws.path,
      action: { type: 'prompt-new', workspace: ws },
    }
  })
  wsItems.push(
    {
      id: 'new-ws-current-cwd',
      label: LABELS.newInCwd,
      badge: cwd ? shortCwd(cwd) : '.',
      description: cwd || '.',
      action: { type: 'prompt-new', targetCwd: cwd },
    },
    {
      id: 'new-ws-custom-cwd',
      label: LABELS.newCustomCwd,
      badge: LABELS.badgePath,
      description: LABELS.inputPathForBlank,
      action: { type: 'prompt-cwd' },
    },
    {
      id: 'new-ws-register',
      label: LABELS.registerWorkspace,
      badge: 'workspace',
      description: LABELS.registerWorkspaceDesc,
      action: { type: 'prompt-register-workspace' },
    },
    backItem(),
  )
  return {
    id: 'new-workspace',
    title: LABELS.chooseWorkspaceTitle,
    items: wsItems,
  }
}

function buildSplitMenu(menuId, { sessions, connStatus, splitFirst }) {
  const isSecond = menuId === 'split-second'
  const headerTitle = isSecond
    ? LABELS.splitSecondTitle(cleanInline(splitFirst?.title || splitFirst?.id).slice(0, 14))
    : LABELS.splitFirstTitle
  const { entries, hiddenSubagents } = buildSessionIndex(sessions)
  const hiddenBits = []
  if (hiddenSubagents > 0) hiddenBits.push(LABELS.hiddenSubagents(hiddenSubagents))
  if (connStatus?.archiveKnown === false) hiddenBits.push(LABELS.archiveUnreadable)
  const hiddenNote = hiddenBits.length > 0 ? '（' + hiddenBits.join(' · ') + '）' : ''
  const candidateItems = sortSessions(entries)
    .filter(s => !isSecond || s.id !== splitFirst?.id)
    .map(s => ({
      id: 'split-' + s.id,
      label: (s.running ? '● ' : '  ') + (s.title || s.id),
      badge: [shortCwd(s.cwd), shortAge(s.updatedAt)].filter(Boolean).join(' · '),
      description: LABELS.sessionDesc(s.id),
      action: isSecond
        ? { type: 'open-split', firstId: splitFirst.id, secondId: s.id }
        : { type: 'choose-split-first', session: s },
    }))
  candidateItems.push(backItem())
  return {
    id: menuId,
    title: headerTitle + hiddenNote,
    items: candidateItems,
  }
}

function buildHostMenu({ connStatus, config }) {
  return {
    id: 'host',
    title: LABELS.hostTitle,
    items: [
      {
        id: 'host-reprobe',
        label: LABELS.reprobe,
        badge: 'r',
        description: LABELS.reprobeDesc,
        action: { type: 'reprobe' },
      },
      {
        id: 'host-refresh',
        label: LABELS.refresh,
        badge: cleanInline(connStatus?.base || ''),
        description: LABELS.refreshDesc,
        action: { type: 'refresh' },
      },
      {
        id: 'host-switch',
        label: LABELS.hostSwitchTitle,
        submenu: 'host-select',
        badge: `${(config.hosts?.length ?? 0) + 1} ▸`,
        description: LABELS.hostSwitchDesc,
      },
      {
        id: 'host-manual',
        label: LABELS.manualBase,
        badge: 'URL',
        description: LABELS.manualBaseDesc,
        action: { type: 'prompt-base' },
      },
      {
        id: 'host-boot',
        label: LABELS.bootHost,
        submenu: 'host-boot',
        badge: '▸',
        description: LABELS.bootHostDesc,
      },
      {
        id: 'host-where',
        label: LABELS.whereTitle,
        description: LABELS.whereDesc,
        action: { type: 'where' },
      },
      backItem(),
    ],
  }
}

function buildHostSelectMenu({ connStatus, config }) {
  const hosts = Array.isArray(config.hosts) ? config.hosts : []
  const defaultUrl = config.base || 'http://127.0.0.1:3080'
  return {
    id: 'host-select',
    title: LABELS.hostSwitchTitle,
    items: [
      {
        id: 'switch-default',
        label: (connStatus?.base === defaultUrl ? '✓ ' : '  ') + 'default',
        badge: defaultUrl,
        description: `base = ${defaultUrl}`,
        action: { type: 'switch-host', name: 'default' },
      },
      ...hosts.map(h => {
        const target = h.base || defaultUrl
        const isCurrent = connStatus?.base === target && String(connStatus?.sourceLabel || '').includes(h.name)
        const tags = [h.ssh ? `ssh:${h.ssh}` : null, target].filter(Boolean).join(' · ')
        return {
          id: 'switch-' + h.name,
          label: (isCurrent ? '✓ ' : '  ') + h.name,
          badge: tags,
          description: target,
          action: { type: 'switch-host', name: h.name },
        }
      }),
      backItem(),
    ],
  }
}

function buildHostBootMenu() {
  return {
    id: 'host-boot',
    title: LABELS.bootHost,
    items: [
      ...['web', 'headless', 'default'].map(profile => ({
        id: `boot-${profile}`,
        label: profile,
        badge: '3080',
        description: `dsh --profile ${profile} --port 3080 --no-open`,
        action: { type: 'boot-host', profile, port: 3080 },
      })),
      {
        id: 'boot-custom',
        label: LABELS.bootCustom,
        badge: LABELS.badgeInput,
        description: LABELS.bootCustomDesc,
        action: { type: 'prompt-boot' },
      },
      backItem(),
    ],
  }
}

function buildServeMenu({ connected, daemonStatus }) {
  const running = Boolean(daemonStatus?.running)
  return {
    id: 'serve',
    title: LABELS.serveTitle,
    items: [
      {
        id: 'serve-status',
        label: LABELS.serveStatus,
        badge: running ? `pid ${daemonStatus.pid}` : LABELS.daemonNotRunning,
        description: LABELS.serveStatusDesc,
        action: { type: 'serve-status' },
      },
      ...[5, 10].map(recent => ({
        id: `serve-start-${recent}`,
        label: LABELS.serveStartLabel(recent),
        badge: `--recent ${recent}`,
        disabled: !connected || running,
        description: running
          ? LABELS.serveAlreadyRunning
          : (connected ? LABELS.serveStartDesc(recent) : LABELS.needHost),
        action: { type: 'serve-start', recent },
      })),
      {
        id: 'serve-stop',
        label: LABELS.serveStop,
        badge: running ? 'stop' : LABELS.daemonNotRunning,
        disabled: !running && !daemonStatus?.hasPidFile,
        description: LABELS.serveStopDesc,
        action: { type: 'serve-stop' },
      },
      {
        id: 'cache-list',
        label: LABELS.cacheTitle,
        badge: '~/.dsh-trail/cache',
        description: LABELS.cacheDesc,
        action: { type: 'cache-view' },
      },
      backItem(),
    ],
  }
}

function buildPrefsMenu({ config, themeNow, artPackNow, contrastLabel, layoutNow, processStyleNow, systemDetailNow }) {
  const orientLabel = config?.orientation === 'horizontal' ? LABELS.orientHorizontal : LABELS.orientVertical
  const splitLabel = config?.splitKeys === 'alt' ? 'alt' : 'tmux (Ctrl+B)'
  return {
    id: 'prefs',
    title: LABELS.prefsTitle,
    items: [
      subItem('pref-theme', LABELS.prefsThemeTitle, 'prefs-theme', themeNow + ' ▸', LABELS.themeDesc),
      subItem('pref-art-pack', LABELS.prefsArtPackTitle, 'prefs-art-pack', artPackNow + ' ▸', 'default / engineering / atelier'),
      {
        id: 'pref-contrast',
        label: LABELS.contrast,
        badge: contrastLabel,
        description: LABELS.contrastDesc,
        action: { type: 'toggle-pref', key: 'contrast' },
      },
      subItem('pref-status-bar-layout', LABELS.prefsLayoutTitle, 'prefs-layout', layoutNow + ' ▸', LABELS.layoutDesc),
      subItem('pref-process-style', LABELS.prefsProcessStyleTitle, 'prefs-process-style', processStyleNow + ' ▸', LABELS.processStyleDesc),
      subItem('pref-system-detail', LABELS.prefsSystemDetailTitle, 'prefs-system-detail', systemDetailNow + ' ▸', LABELS.systemDetailDesc),
      {
        id: 'pref-orientation',
        label: LABELS.orientation,
        badge: orientLabel,
        description: LABELS.orientationDesc,
        action: { type: 'toggle-pref', key: 'orientation' },
      },
      {
        id: 'pref-split-keys',
        label: LABELS.splitKeys,
        badge: splitLabel,
        description: LABELS.splitKeysDesc,
        action: { type: 'toggle-pref', key: 'splitKeys' },
      },
      ...PREF_BOOL_TOGGLES.map(([id, label, key, defaultOn, description]) => ({
        id,
        label,
        badge: (defaultOn ? config?.[key] === false : config?.[key] !== true) ? LABELS.off : LABELS.on,
        description,
        action: { type: 'toggle-pref', key },
      })),
      {
        id: 'pref-save-config',
        label: LABELS.saveConfig,
        badge: LABELS.badgeWrite,
        description: LABELS.saveConfigDesc,
        action: { type: 'save-prefs' },
      },
      {
        id: 'pref-init-config',
        label: LABELS.initConfig,
        badge: '3080',
        description: LABELS.initConfigDesc,
        action: { type: 'init-config' },
      },
      backItem(),
    ],
  }
}

/** Build the menu page model for the given menuId and Home state context. */
export function buildMenuPage(menuId, ctx) {
  const { connStatus = {}, config = {}, daemonStatus = null, splitFirst = null, cwd = '' } = ctx
  const connected = connStatus?.status === 'connected'
  const recent = connStatus?.recentSession ?? null
  const sessions = Array.isArray(connStatus?.sessions) ? connStatus.sessions : []
  const workspaces = Array.isArray(connStatus?.workspaces) ? connStatus.workspaces : []
  const themeNow = activeThemeName(config)
  const artPackNow = normalizeArtPack(config?.artPack)
  const contrastNow = normalizeContrast(config?.contrast)
  const contrastLabel = CONTRAST_OPTIONS.find(opt => opt.id === contrastNow)?.label ?? LABELS.contrastFallback
  const layoutNow = normalizeStatusBarLayout(config?.statusBarLayout)
  const processStyleNow = normalizeProcessStyle(config?.processStyle)
  const systemDetailNow = config?.details?.system ?? 'collapsed'

  const state = {
    connected, connStatus, config, daemonStatus, splitFirst, cwd, recent, sessions,
    workspaces, themeNow, artPackNow, contrastLabel, layoutNow, processStyleNow, systemDetailNow,
  }

  const optionPages = {
    'prefs-theme': [LABELS.prefsThemeTitle, THEME_OPTIONS, themeNow, 'theme-', 'set-theme'],
    'prefs-art-pack': [LABELS.prefsArtPackTitle, ART_PACK_OPTIONS, artPackNow, 'art-pack-', 'set-art-pack'],
    'prefs-layout': [LABELS.prefsLayoutTitle, STATUS_BAR_LAYOUT_OPTIONS, layoutNow, 'layout-', 'set-status-bar-layout'],
    'prefs-process-style': [LABELS.prefsProcessStyleTitle, PROCESS_STYLE_OPTIONS, processStyleNow, 'process-style-', 'set-process-style'],
    'prefs-system-detail': [LABELS.prefsSystemDetailTitle, SYSTEM_DETAIL_OPTIONS, systemDetailNow, 'sysdetail-', 'set-system-detail'],
  }
  if (optionPages[menuId]) {
    return buildOptionSubmenu(menuId, ...optionPages[menuId])
  }

  const builders = {
    root: () => buildRootMenu(state),
    sessions: () => buildSessionsMenu(state),
    'new-workspace': () => buildNewWorkspaceMenu(state),
    'split-first': () => buildSplitMenu(menuId, state),
    'split-second': () => buildSplitMenu(menuId, state),
    host: () => buildHostMenu(state),
    'host-select': () => buildHostSelectMenu(state),
    'host-boot': () => buildHostBootMenu(),
    serve: () => buildServeMenu(state),
    prefs: () => buildPrefsMenu(state),
  }
  return (builders[menuId] ?? builders.root)()
}

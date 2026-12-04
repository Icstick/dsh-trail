// Multi-level Home menu page definitions and option constants for dsh-trail.
import { shortAge, shortCwd } from '../render/text.mjs'
import { cleanInline, normPath } from '../render/text-utils.mjs'
import { clipFlat } from '../ui/width.mjs'
import { ART_PACK_OPTIONS, normalizeArtPack } from '../ui/art-pack.mjs'
import { normalizeStatusBarLayout, normalizeProcessStyle, normalizeContrast } from '../config.mjs'
import { buildSessionIndex, sortSessions } from '../ui/session-index.mjs'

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

const backItem = () => ({ id: 'back', label: '◂ 返回', action: { type: 'back' } })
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
        badge: currentId === opt.id ? '当前' : '',
        description: opt.desc,
        action: { type: actionType, value: opt.id },
      })),
      backItem(),
    ],
  }
}

function buildRootMenu({ connected, connStatus, recent, sessions, workspaces, daemonStatus, themeNow, cwd }) {
  const recentBadge = connected
    ? (recent ? clipFlat(recent.title || recent.id, 24) : '无')
    : '未连接'
  const recentDesc = connected
    ? (recent
      ? `${recent.id.replace(/^session-/, '').slice(0, 8)} · ${shortAge(recent.updatedAt)} · ${recent.cwd || cwd}`
      : '暂无会话')
    : (connStatus?.hint || '需先连接 Host')

  const serveBadge = daemonStatus?.running ? `pid ${daemonStatus.pid}` : '未运行'
  const hasWorkspaces = workspaces.length > 0

  return {
    id: 'root',
    title: '主菜单',
    items: [
      {
        id: 'resume-recent',
        label: '继续最近会话',
        badge: recentBadge,
        shortcut: '1',
        disabled: !connected || !recent,
        description: recentDesc,
        action: { type: 'resume-recent' },
      },
      {
        id: 'new-session',
        label: '新建对话…',
        badge: connected && hasWorkspaces ? `${workspaces.length} 工作区 · n` : 'n',
        shortcut: '2',
        disabled: !connected,
        description: connected
          ? (hasWorkspaces ? '选择工作区或目录' : (cwd || '当前目录'))
          : '需先连接 Host',
        ...(connected && hasWorkspaces
          ? { submenu: 'new-workspace' }
          : { action: { type: 'prompt-new' } }),
      },
      {
        id: 'menu-sessions',
        label: '会话',
        submenu: 'sessions',
        badge: connected ? `${connStatus.totalCount ?? sessions.length} ▸` : '▸',
        shortcut: '3',
        description: '搜索、分屏、按目录或 ID 打开',
      },
      {
        id: 'menu-host',
        label: '连接与 Host',
        submenu: 'host',
        badge: connected ? '已连接 ▸' : '未连接 ▸',
        shortcut: '4',
        description: '扫描端口 (r)、切节点、手动连接或启动 Host',
      },
      {
        id: 'menu-serve',
        label: '后台缓存 (serve)',
        submenu: 'serve',
        badge: serveBadge + ' ▸',
        shortcut: '5',
        description: '启停后台缓存，查看本地缓存',
      },
      {
        id: 'menu-prefs',
        label: '偏好设置',
        submenu: 'prefs',
        badge: themeNow + ' ▸',
        shortcut: '6',
        description: '主题、分屏、边框与响铃',
      },
      {
        id: 'run-doctor',
        label: '环境检查 (doctor)',
        badge: 'd',
        shortcut: '7',
        description: '检查环境、配置、凭据与连接',
        action: { type: 'doctor' },
      },
      {
        id: 'quit',
        label: '退出',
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
    title: '会话',
    items: [
      {
        id: 'pick-session',
        label: '搜索会话',
        badge: connected ? `${sessions.length}` : '未连接',
        disabled: !connected,
        description: '关键词过滤并打开',
        action: { type: 'picker' },
      },
      {
        id: 'new-in-workspace',
        label: '按工作区新建…',
        submenu: 'new-workspace',
        badge: connected ? `${workspaces.length} ▸` : '未连接',
        disabled: !connected,
        description: '从工作区或自定义目录新建',
      },
      {
        id: 'new-prompt',
        label: '新建并发送…',
        badge: '当前目录',
        disabled: !connected,
        description: cwd || '当前目录',
        action: { type: 'prompt-new' },
      },
      {
        id: 'new-blank',
        label: '新建空白会话',
        badge: '当前目录',
        disabled: !connected,
        description: cwd || '当前目录',
        action: { type: 'create-blank' },
      },
      {
        id: 'new-cwd',
        label: '指定目录新建…',
        badge: '路径',
        disabled: !connected,
        description: '输入目录路径',
        action: { type: 'prompt-cwd' },
      },
      {
        id: 'split-open',
        label: '双格分屏',
        submenu: 'split-first',
        badge: connected && sessions.length >= 2 ? '选两格 ▸' : '需 >=2 会话',
        disabled: !connected || sessions.length < 2,
        description: '选两个会话分屏打开',
      },
      {
        id: 'open-id',
        label: '按 ID 打开…',
        badge: 'ID / 前缀',
        disabled: !connected,
        description: '输入会话 ID 或唯一前缀',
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
      label: '在当前目录新建…',
      badge: cwd ? shortCwd(cwd) : '.',
      description: cwd || '.',
      action: { type: 'prompt-new', targetCwd: cwd },
    },
    {
      id: 'new-ws-custom-cwd',
      label: '指定其他目录…',
      badge: '路径',
      description: '输入路径创建空白会话',
      action: { type: 'prompt-cwd' },
    },
    {
      id: 'new-ws-register',
      label: '+ 注册新工作区…',
      badge: 'workspace',
      description: '注册目录并新建会话',
      action: { type: 'prompt-register-workspace' },
    },
    backItem(),
  )
  return {
    id: 'new-workspace',
    title: '选择工作区',
    items: wsItems,
  }
}

function buildSplitMenu(menuId, { sessions, connStatus, splitFirst }) {
  const isSecond = menuId === 'split-second'
  const headerTitle = isSecond
    ? `选择第 2 格（已选 ${cleanInline(splitFirst?.title || splitFirst?.id).slice(0, 14)}）`
    : '选择第 1 格会话'
  const { entries, hiddenSubagents } = buildSessionIndex(sessions)
  const hiddenBits = []
  if (hiddenSubagents > 0) hiddenBits.push('已隐藏 ' + hiddenSubagents + ' 条子代理')
  if (connStatus?.archiveKnown === false) hiddenBits.push('归档集未读到')
  const hiddenNote = hiddenBits.length > 0 ? '（' + hiddenBits.join(' · ') + '）' : ''
  const candidateItems = sortSessions(entries)
    .filter(s => !isSecond || s.id !== splitFirst?.id)
    .map(s => ({
      id: 'split-' + s.id,
      label: (s.running ? '● ' : '  ') + (s.title || s.id),
      badge: [shortCwd(s.cwd), shortAge(s.updatedAt)].filter(Boolean).join(' · '),
      description: `会话 ${s.id}`,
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
    title: '连接与 Host',
    items: [
      {
        id: 'host-reprobe',
        label: '扫描本机端口',
        badge: 'r',
        description: '扫描 3080 / 2830 / 19387 / 38080 及本机监听端口',
        action: { type: 'reprobe' },
      },
      {
        id: 'host-refresh',
        label: '刷新状态',
        badge: cleanInline(connStatus?.base || ''),
        description: '重新校验凭据与会话',
        action: { type: 'refresh' },
      },
      {
        id: 'host-switch',
        label: '切换节点',
        submenu: 'host-select',
        badge: `${(config.hosts?.length ?? 0) + 1} ▸`,
        description: 'config.toml 中的 [[hosts]]',
      },
      {
        id: 'host-manual',
        label: '手动输入地址…',
        badge: 'URL',
        description: '回环或 HTTPS 地址',
        action: { type: 'prompt-base' },
      },
      {
        id: 'host-boot',
        label: '启动本地 Host',
        submenu: 'host-boot',
        badge: '▸',
        description: '后台启动 dsh 并连接',
      },
      {
        id: 'host-where',
        label: '路径与配置 (where)',
        description: '配置、凭据与缓存路径',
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
    title: '切换节点',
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
    title: '启动本地 Host',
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
        label: '自定义 profile[:port]…',
        badge: '输入',
        description: '例如 web:3080',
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
    title: '后台缓存 (serve)',
    items: [
      {
        id: 'serve-status',
        label: '状态与日志',
        badge: running ? `pid ${daemonStatus.pid}` : '未运行',
        description: '查看进程状态与 serve.log 末尾',
        action: { type: 'serve-status' },
      },
      ...[5, 10].map(recent => ({
        id: `serve-start-${recent}`,
        label: `启动（最近 ${recent} 个会话）`,
        badge: `--recent ${recent}`,
        disabled: !connected || running,
        description: running
          ? '已有实例在运行'
          : (connected ? `后台缓存最近 ${recent} 个会话` : '需先连接 Host'),
        action: { type: 'serve-start', recent },
      })),
      {
        id: 'serve-stop',
        label: '停止后台进程',
        badge: running ? 'stop' : '未运行',
        disabled: !running && !daemonStatus?.hasPidFile,
        description: '停止 serve 或清理旧 pid',
        action: { type: 'serve-stop' },
      },
      {
        id: 'cache-list',
        label: '本地缓存 (cache)',
        badge: '~/.dsh-trail/cache',
        description: '查看缓存大小、帧数与更新时间',
        action: { type: 'cache-view' },
      },
      backItem(),
    ],
  }
}

function buildPrefsMenu({ config, themeNow, artPackNow, contrastLabel, layoutNow, processStyleNow, systemDetailNow }) {
  const orientLabel = config?.orientation === 'horizontal' ? 'horizontal (上下)' : 'vertical (左右)'
  const splitLabel = config?.splitKeys === 'alt' ? 'alt' : 'tmux (Ctrl+B)'
  return {
    id: 'prefs',
    title: '偏好设置',
    items: [
      subItem('pref-theme', '主题配色', 'prefs-theme', themeNow + ' ▸', '6 套内置配色'),
      subItem('pref-art-pack', '视觉风格', 'prefs-art-pack', artPackNow + ' ▸', 'default / engineering / atelier'),
      {
        id: 'pref-contrast',
        label: '对比度',
        badge: contrastLabel,
        description: '0.9 柔和 / 1.0 标准（默认）/ 1.15 高对比（Enter 循环切换）',
        action: { type: 'toggle-pref', key: 'contrast' },
      },
      subItem('pref-status-bar-layout', '顶栏布局', 'prefs-layout', layoutNow + ' ▸', 'C 单行静态身份 / B 双层工作台'),
      subItem('pref-process-style', '过程事件风格', 'prefs-process-style', processStyleNow + ' ▸', '1 左轨 / 2 聚合树（默认）/ 3 微胶囊'),
      subItem('pref-system-detail', '后台消息显示', 'prefs-system-detail', systemDetailNow + ' ▸', '[work-state] / [acp:observation] 折叠方式'),
      {
        id: 'pref-orientation',
        label: '分屏方向',
        badge: orientLabel,
        description: '左右并排 / 上下堆叠',
        action: { type: 'toggle-pref', key: 'orientation' },
      },
      {
        id: 'pref-split-keys',
        label: '分屏前缀键',
        badge: splitLabel,
        description: 'Ctrl+B 前缀或 Alt 键',
        action: { type: 'toggle-pref', key: 'splitKeys' },
      },
      ...PREF_BOOL_TOGGLES.map(([id, label, key, defaultOn, description]) => ({
        id,
        label,
        badge: (defaultOn ? config?.[key] === false : config?.[key] !== true) ? '关' : '开',
        description,
        action: { type: 'toggle-pref', key },
      })),
      {
        id: 'pref-save-config',
        label: '保存到 config.toml',
        badge: '写入',
        description: '写入 ~/.dsh-trail/config.toml',
        action: { type: 'save-prefs' },
      },
      {
        id: 'pref-init-config',
        label: '生成默认配置 (init)',
        badge: '3080',
        description: '仅在文件不存在时创建',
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
  const contrastLabel = CONTRAST_OPTIONS.find(opt => opt.id === contrastNow)?.label ?? '1.0 · 标准（默认）'
  const layoutNow = normalizeStatusBarLayout(config?.statusBarLayout)
  const processStyleNow = normalizeProcessStyle(config?.processStyle)
  const systemDetailNow = config?.details?.system ?? 'collapsed'

  const state = {
    connected, connStatus, config, daemonStatus, splitFirst, cwd, recent, sessions,
    workspaces, themeNow, artPackNow, contrastLabel, layoutNow, processStyleNow, systemDetailNow,
  }

  const optionPages = {
    'prefs-theme': ['主题配色', THEME_OPTIONS, themeNow, 'theme-', 'set-theme'],
    'prefs-art-pack': ['视觉风格', ART_PACK_OPTIONS, artPackNow, 'art-pack-', 'set-art-pack'],
    'prefs-layout': ['顶栏布局', STATUS_BAR_LAYOUT_OPTIONS, layoutNow, 'layout-', 'set-status-bar-layout'],
    'prefs-process-style': ['过程事件风格', PROCESS_STYLE_OPTIONS, processStyleNow, 'process-style-', 'set-process-style'],
    'prefs-system-detail': ['后台消息显示', SYSTEM_DETAIL_OPTIONS, systemDetailNow, 'sysdetail-', 'set-system-detail'],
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

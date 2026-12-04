// Scheme A Multi-Level Menu model & card layout helpers for dsh-trail Home.
// Uses strictly 1-cell safe box/status glyphs (no bare emoji symbols).
import { shortAge, shortCwd } from '../render/text.mjs'
import { cleanInline, normPath } from '../render/text-utils.mjs'
import { visibleWidth, clipFlat, padTo, wrap } from '../ui/width.mjs'
import { renderHomeBanner } from '../ui/ascii-art.mjs'
import { ART_PACK_OPTIONS, artPackOf, normalizeArtPack } from '../ui/art-pack.mjs'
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

const activeThemeName = config => {
  const t = config?.theme
  if (typeof t === 'string') return t
  if (t && typeof t === 'object') return t.preset ?? t.name ?? 'midnight'
  return 'midnight'
}

export function buildMenuPage(menuId, ctx) {
  const {
    connStatus = {},
    config = {},
    daemonStatus = null,
    splitFirst = null,
    cwd = '',
  } = ctx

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

  if (menuId === 'root') {
    const recentBadge = connected
      ? (recent ? clipFlat(recent.title || recent.id, 24) : '无')
      : '未连接'
    const recentDesc = connected
      ? (recent
        ? `${recent.id.replace(/^session-/, '').slice(0, 8)} · ${shortAge(recent.updatedAt)} · ${recent.cwd || cwd}`
        : '暂无会话')
      : (connStatus?.hint || '需先连接 Host')

    const serveBadge = daemonStatus?.running
      ? `pid ${daemonStatus.pid}`
      : '未运行'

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

  if (menuId === 'sessions') {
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
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'new-workspace') {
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
      {
        id: 'back',
        label: '◂ 返回',
        action: { type: 'back' },
      },
    )
    return {
      id: 'new-workspace',
      title: '选择工作区',
      items: wsItems,
    }
  }

  if (menuId === 'split-first' || menuId === 'split-second') {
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
    candidateItems.push({
      id: 'back',
      label: '◂ 返回',
      action: { type: 'back' },
    })
    return {
      id: menuId,
      title: headerTitle + hiddenNote,
      items: candidateItems,
    }
  }

  if (menuId === 'host') {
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
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'host-select') {
    const hosts = Array.isArray(config.hosts) ? config.hosts : []
    const defaultUrl = config.base || 'http://127.0.0.1:3080'
    const list = [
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
      {
        id: 'back',
        label: '◂ 返回',
        action: { type: 'back' },
      },
    ]
    return {
      id: 'host-select',
      title: '切换节点',
      items: list,
    }
  }

  if (menuId === 'host-boot') {
    return {
      id: 'host-boot',
      title: '启动本地 Host',
      items: [
        {
          id: 'boot-web',
          label: 'web',
          badge: '3080',
          description: 'dsh --profile web --port 3080 --no-open',
          action: { type: 'boot-host', profile: 'web', port: 3080 },
        },
        {
          id: 'boot-headless',
          label: 'headless',
          badge: '3080',
          description: 'dsh --profile headless --port 3080 --no-open',
          action: { type: 'boot-host', profile: 'headless', port: 3080 },
        },
        {
          id: 'boot-default',
          label: 'default',
          badge: '3080',
          description: 'dsh --profile default --port 3080 --no-open',
          action: { type: 'boot-host', profile: 'default', port: 3080 },
        },
        {
          id: 'boot-custom',
          label: '自定义 profile[:port]…',
          badge: '输入',
          description: '例如 web:3080',
          action: { type: 'prompt-boot' },
        },
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'serve') {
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
        {
          id: 'serve-start-5',
          label: '启动（最近 5 个会话）',
          badge: '--recent 5',
          disabled: !connected || running,
          description: running
            ? '已有实例在运行'
            : (connected ? '后台缓存最近 5 个会话' : '需先连接 Host'),
          action: { type: 'serve-start', recent: 5 },
        },
        {
          id: 'serve-start-10',
          label: '启动（最近 10 个会话）',
          badge: '--recent 10',
          disabled: !connected || running,
          description: running
            ? '已有实例在运行'
            : (connected ? '后台缓存最近 10 个会话' : '需先连接 Host'),
          action: { type: 'serve-start', recent: 10 },
        },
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
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs') {
    const orientLabel = config?.orientation === 'horizontal' ? 'horizontal (上下)' : 'vertical (左右)'
    const splitLabel = config?.splitKeys === 'alt' ? 'alt' : 'tmux (Ctrl+B)'
    return {
      id: 'prefs',
      title: '偏好设置',
      items: [
        {
          id: 'pref-theme',
          label: '主题配色',
          submenu: 'prefs-theme',
          badge: themeNow + ' ▸',
          description: '6 套内置配色',
        },
        {
          id: 'pref-art-pack',
          label: '视觉风格',
          submenu: 'prefs-art-pack',
          badge: artPackNow + ' ▸',
          description: 'default / engineering / atelier',
        },
        {
          id: 'pref-contrast',
          label: '对比度',
          badge: contrastLabel,
          description: '0.9 柔和 / 1.0 标准（默认）/ 1.15 高对比（Enter 循环切换）',
          action: { type: 'toggle-pref', key: 'contrast' },
        },
        {
          id: 'pref-status-bar-layout',
          label: '顶栏布局',
          submenu: 'prefs-layout',
          badge: layoutNow + ' ▸',
          description: 'C 单行静态身份 / B 双层工作台',
        },
        {
          id: 'pref-process-style',
          label: '过程事件风格',
          submenu: 'prefs-process-style',
          badge: processStyleNow + ' ▸',
          description: '1 左轨 / 2 聚合树（默认）/ 3 微胶囊',
        },
        {
          id: 'pref-system-detail',
          label: '后台消息显示',
          submenu: 'prefs-system-detail',
          badge: systemDetailNow + ' ▸',
          description: '[work-state] / [acp:observation] 折叠方式',
        },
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
        {
          id: 'pref-syntax',
          label: '代码语法高亮',
          badge: config?.syntaxHighlight === false ? '关' : '开',
          description: '代码块关键字着色',
          action: { type: 'toggle-pref', key: 'syntaxHighlight' },
        },
        {
          id: 'pref-code-prefix',
          label: '代码块左侧竖线',
          badge: config?.codeBlockPrefix === false ? '关' : '开',
          description: '关闭后方便直接鼠标框选复制',
          action: { type: 'toggle-pref', key: 'codeBlockPrefix' },
        },
        {
          id: 'pref-sidepanel-work',
          label: '侧栏 [work-state] 摘要',
          badge: config?.sidepanelWorkState === false ? '关' : '开',
          description: '>=120 列时在右侧栏显示进展',
          action: { type: 'toggle-pref', key: 'sidepanelWorkState' },
        },
        {
          id: 'pref-outer-border',
          label: '全屏外边框',
          badge: config?.outerBorder === false ? '关' : '开',
          description: '终端外围圆角边框',
          action: { type: 'toggle-pref', key: 'outerBorder' },
        },
        {
          id: 'pref-show-session-id',
          label: '顶栏显示会话短 #ID',
          badge: config?.showSessionId === false ? '关' : '开',
          description: '控制顶栏是否显示短会话 ID',
          action: { type: 'toggle-pref', key: 'showSessionId' },
        },
        {
          id: 'pref-show-branch',
          label: '顶栏显示目录与分支',
          badge: config?.showBranch === false ? '关' : '开',
          description: '控制顶栏是否显示工作目录与 Git 分支',
          action: { type: 'toggle-pref', key: 'showBranch' },
        },
        {
          id: 'pref-show-sparkline',
          label: '显示速率盲文微图',
          badge: config?.showSparkline === false ? '关' : '开',
          description: '在运行遥测旁显示输出速率走势',
          action: { type: 'toggle-pref', key: 'showSparkline' },
        },
        {
          id: 'pref-ascii-art',
          label: 'ASCII 装饰',
          badge: config?.asciiArt === false ? '关' : '开',
          description: '主菜单与空会话的鲸鱼娘 ASCII 图',
          action: { type: 'toggle-pref', key: 'asciiArt' },
        },
        {
          id: 'pref-bell-pending',
          label: '待审批/提问响铃',
          badge: config?.bellOnPending === false ? '关' : '开',
          description: '收到审批或提问时响铃',
          action: { type: 'toggle-pref', key: 'bellOnPending' },
        },
        {
          id: 'pref-bell-turn-end',
          label: '回合结束响铃',
          badge: config?.bellOnTurnEnd === true ? '开' : '关',
          description: '回复完成时响铃',
          action: { type: 'toggle-pref', key: 'bellOnTurnEnd' },
        },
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
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs-theme') {
    return {
      id: 'prefs-theme',
      title: '主题配色',
      items: [
        ...THEME_OPTIONS.map(opt => ({
          id: 'theme-' + opt.id,
          label: (themeNow === opt.id ? '✓ ' : '  ') + opt.label,
          badge: themeNow === opt.id ? '当前' : '',
          description: opt.desc,
          action: { type: 'set-theme', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs-art-pack') {
    return {
      id: 'prefs-art-pack',
      title: '视觉风格',
      items: [
        ...ART_PACK_OPTIONS.map(opt => ({
          id: 'art-pack-' + opt.id,
          label: (artPackNow === opt.id ? '✓ ' : '  ') + opt.label,
          badge: artPackNow === opt.id ? '当前' : '',
          description: opt.desc,
          action: { type: 'set-art-pack', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs-layout') {
    return {
      id: 'prefs-layout',
      title: '顶栏布局',
      items: [
        ...STATUS_BAR_LAYOUT_OPTIONS.map(opt => ({
          id: 'layout-' + opt.id,
          label: (layoutNow === opt.id ? '✓ ' : '  ') + opt.label,
          badge: layoutNow === opt.id ? '当前' : '',
          description: opt.desc,
          action: { type: 'set-status-bar-layout', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs-process-style') {
    return {
      id: 'prefs-process-style',
      title: '过程事件风格',
      items: [
        ...PROCESS_STYLE_OPTIONS.map(opt => ({
          id: 'process-style-' + opt.id,
          label: (processStyleNow === opt.id ? '✓ ' : '  ') + opt.label,
          badge: processStyleNow === opt.id ? '当前' : '',
          description: opt.desc,
          action: { type: 'set-process-style', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs-system-detail') {
    return {
      id: 'prefs-system-detail',
      title: '后台消息显示',
      items: [
        ...SYSTEM_DETAIL_OPTIONS.map(opt => ({
          id: 'sysdetail-' + opt.id,
          label: (systemDetailNow === opt.id ? '✓ ' : '  ') + opt.label,
          badge: systemDetailNow === opt.id ? '当前' : '',
          description: opt.desc,
          action: { type: 'set-system-detail', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回',
          action: { type: 'back' },
        },
      ],
    }
  }

  return buildMenuPage('root', ctx)
}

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
  const accentCol = pal.accent || pal.heading || pal.bold || ''
  const borderCol = pal.borderFocus || pal.accent || pal.border || ''
  const okCol = pal.success || pal.accent || ''
  const warnCol = pal.warning || pal.tool || ''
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
  const statusLines = []
  if (busyText) {
    statusLines.push(paint(accentCol, clipFlat('\u25cc ' + busyText, inner)))
  } else if (st.status === 'connected') {
    const line1 = `\u25cf 已连接  ${cleanInline(st.base)}  [${cleanInline(st.sourceLabel || '已连接')}]`
    statusLines.push(paint(okCol, clipFlat(line1, inner)))
    if (!short) {
      const recentInfo = st.recentSession
        ? ` · 最近：${cleanInline(st.recentSession.title || st.recentSession.id)}`
        : ''
      const line2 = `  ${st.totalCount ?? 0} 个会话（${st.runningCount ?? 0} 运行中）${recentInfo}`
      statusLines.push(paint(dimCol, clipFlat(line2, inner)))
    }
  } else if (st.status === 'auth_failed') {
    statusLines.push(paint(warnCol, clipFlat(`\u25d0 未鉴权  ${cleanInline(st.base)}  [${cleanInline(st.error || '401')}]`, inner)))
    if (!short && st.hint) {
      statusLines.push(paint(dimCol, clipFlat('  ' + st.hint, inner)))
    }
  } else {
    statusLines.push(paint(errCol, clipFlat(`\u25cb 未连接  ${cleanInline(st.base)}  [${cleanInline(st.error || '未找到 Host')}]`, inner)))
    if (!short && st.hint) {
      statusLines.push(paint(dimCol, clipFlat('  ' + st.hint, inner)))
    }
  }

  let cardLines = []
  let cursorRow = null
  let cursorColumn = null
  let statusBarText = ''

  if (mode === 'input' && inputState) {
    const promptHeader = paint(accentCol, clipFlat(inputState.title || '请输入', inner))
    const helpLine = paint(dimCol, clipFlat(inputState.help || 'Enter 提交 · Esc 返回', inner))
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
      innerLines.push(paint(dimCol, clipFlat(`  @引用 ${start + 1}-${start + shownComps.length}/${compList.length}（↑↓ 选 · Tab/Enter 补全 · Esc 关）`, inner)))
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
      ? '↑↓ 选 · Tab/Enter 补全 · Esc 关补全'
      : (inputState.allowBlank ? 'Enter 提交/空回车建空白 · Esc 返回' : 'Enter 提交 · Esc 返回')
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
    cardLines = [...Array(top).fill(''), ...card]
    const midCardOffset = innerLines.indexOf(inputMidRow) + 1 // +1 for outer card top border
    const boxMidIndex = top + midCardOffset
    const visibleStart = Math.max(0, cardLines.length - bodyRows)
    cursorRow = Math.max(1, (boxMidIndex - visibleStart) + 1)
    cursorColumn = leftPadCols + 5 + win.cursorCols
    statusBarText = `${cleanInline(st.base)} · Enter 提交 · Ctrl+U 清空 · Esc 返回`
    return { lines: cardLines, cursorRow, cursorColumn, statusBarText, clampedScroll: 0, inputInner }
  }

  if (mode === 'viewer' && viewerState) {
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
      ? `${clampedScroll + 1}-${Math.min(wrapped.length, clampedScroll + slice.length)}/${wrapped.length} 行`
      : `${wrapped.length} 行`

    const innerLines = short
      ? [paint(accentCol, clipFlat(`${viewerState.title || '详情'}  (${posTag})`, inner)), ...slice]
      : [
          ...statusLines,
          { divider: true },
          paint(accentCol, clipFlat(`${viewerState.title || '详情'}  (${posTag})`, inner)),
          ...slice,
        ]
    if (notice?.text) {
      innerLines.push(paint(notice.isError ? errCol : okCol, clipFlat(notice.text, inner)))
    }
    const card = buildRoundedCard({
      title: headerTitle,
      badge: headerBadge,
      hint: viewerState.hint || '↑↓/PgUp/PgDn 滚动 · Esc 返回',
      innerLines,
      boxWidth,
      leftPad,
      pal,
      reset,
    })
    const top = Math.max(0, Math.floor((bodyRows - card.length) / 2))
    cardLines = [...Array(top).fill(''), ...card]
    statusBarText = `${cleanInline(st.base)} · ${viewerState.hint || '↑↓ 滚动 · Esc 返回'}`
    return { lines: cardLines, cursorRow: 1, cursorColumn: 1, statusBarText, clampedScroll, inputInner: inner }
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
    ? '↑↓ 选 · Enter 确认 · r 扫描 · n 新建 · d 检查 · Esc 返回'
    : '↑↓ · Enter · r 扫描 · n 新建 · Esc'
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
  cardLines = bannerLines.length > 0
    ? [...Array(top).fill(''), ...bannerLines, '', ...card]
    : [...Array(top).fill(''), ...card]
  statusBarText = `${st.status === 'connected' ? '\u25cf' : (st.status === 'auth_failed' ? '\u25d0' : '\u25cb')} ${cleanInline(st.base)} · ${breadcrumb.join(' ▸ ')}`

  return {
    lines: cardLines,
    cursorRow: Math.min(rows - 2, Math.max(1, top + bannerCost + 2)),
    cursorColumn: Math.min(columns, leftPadCols + 3),
    statusBarText,
    clampedScroll,
    inputInner: inner,
  }
}

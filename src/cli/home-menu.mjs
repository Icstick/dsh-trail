// Scheme A Multi-Level Menu model & card layout helpers for dsh-trail Home.
// Uses strictly 1-cell safe box/status glyphs (no bare emoji symbols).
import { shortAge, shortCwd } from '../render/text.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { visibleWidth, clipFlat, padTo, wrap } from '../ui/width.mjs'
import { renderHomeBanner } from '../ui/ascii-art.mjs'

export const THEME_OPTIONS = [
  { id: 'midnight', label: 'midnight', desc: '深蓝夜幕与青色强调（默认）' },
  { id: 'nord-mist', label: 'nord-mist', desc: '北欧冷雾低对比柔和配色' },
  { id: 'catppuccin-mocha', label: 'catppuccin-mocha', desc: '暖调莫卡深色配色' },
  { id: 'paper-light', label: 'paper-light', desc: '日光浅底深墨护眼配色' },
  { id: 'violet-frost', label: 'violet-frost', desc: '冷白紫韵高对比浅色主题' },
  { id: 'mono', label: 'mono', desc: '无色阶纯字重与反色高对比' },
]

export const SYSTEM_DETAIL_OPTIONS = [
  { id: 'collapsed', label: 'collapsed（单行折叠）', desc: '将 [work-state] / [acp:observation] 压成单行提示' },
  { id: 'hidden', label: 'hidden（完全隐藏）', desc: '会话主视图隐藏后台注入事件' },
  { id: 'full', label: 'full（完整展开）', desc: '原样展示完整后台系统注入内容' },
]

const cleanInline = value =>
  stripTerminalControls(String(value ?? ''), { preserveNewlines: false }).replace(/\s+/gu, ' ').trim()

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
  const systemDetailNow = config?.details?.system ?? 'collapsed'

  const normPath = p => String(p ?? '').replace(/[\\/]+$/u, '').toLowerCase()

  if (menuId === 'root') {
    const recentBadge = connected
      ? (recent ? clipFlat(recent.title || recent.id, 24) : '暂无会话')
      : '未挂钩 Host'
    const recentDesc = connected
      ? (recent
        ? `打开最近会话 ${recent.id.replace(/^session-/, '').slice(0, 8)} · ${shortAge(recent.updatedAt)} · ${recent.cwd || cwd}`
        : '当前 Host 上还没有可恢复的活动会话')
      : (connStatus?.hint || '需先成功挂钩一个运行中的 DSH Host 才可恢复会话')

    const serveBadge = daemonStatus?.running
      ? `运行中 pid ${daemonStatus.pid}`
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
          badge: connected && hasWorkspaces ? `${workspaces.length} 个工作区 · n` : '快捷键 n',
          shortcut: '2',
          disabled: !connected,
          description: connected
            ? (hasWorkspaces
              ? `从 ${workspaces.length} 个工作区或自定义目录创建新会话（支持 @ 引用文件/目录）`
              : `输入首句并立即在 ${cwd || '当前目录'} 创建会话（支持 @ 引用文件/目录）`)
            : '请先挂钩 Host 后再创建新会话',
          ...(connected && hasWorkspaces
            ? { submenu: 'new-workspace' }
            : { action: { type: 'prompt-new' } }),
        },
        {
          id: 'menu-sessions',
          label: '会话工作台',
          submenu: 'sessions',
          badge: connected ? `${connStatus.totalCount ?? sessions.length} 个会话 ▸` : '▸',
          shortcut: '3',
          description: '浏览搜索会话、双格并排分屏、指定目录新建或按 ID 直达',
        },
        {
          id: 'menu-host',
          label: '连接与 Host 挂钩',
          submenu: 'host',
          badge: connected ? '已连接 ▸' : '未就绪 ▸',
          shortcut: '4',
          description: '自动扫描本机端口 (r)、切换节点、手动输地址或启动本地 Host',
        },
        {
          id: 'menu-serve',
          label: '常驻缓存守护 (serve)',
          submenu: 'serve',
          badge: serveBadge + ' ▸',
          shortcut: '5',
          description: '查看/启停后台缓存守护与查看 ~/.dsh-trail/cache 帧缓存',
        },
        {
          id: 'menu-prefs',
          label: '界面与偏好设置',
          submenu: 'prefs',
          badge: themeNow + ' ▸',
          shortcut: '6',
          description: '实时切换 6 套主题配色、后台消息折叠、分屏布局与写入默认配置',
        },
        {
          id: 'run-doctor',
          label: '环境与连接自检 (doctor)',
          badge: '快捷键 d',
          shortcut: '7',
          description: '5 域只读诊断：运行时 / 配置 / 凭据 / 工具链 / Host 连通闭环',
          action: { type: 'doctor' },
        },
        {
          id: 'quit',
          label: '退出程序',
          badge: '快捷键 q',
          shortcut: '8',
          description: '安全还原终端状态并退出 dsh-trail',
          action: { type: 'quit' },
        },
      ],
    }
  }

  if (menuId === 'sessions') {
    return {
      id: 'sessions',
      title: '会话工作台',
      items: [
        {
          id: 'pick-session',
          label: '浏览与搜索全部会话',
          badge: connected ? `${sessions.length} 项` : '需挂钩',
          disabled: !connected,
          description: '打开交互式全屏会话选择器，支持关键词实时过滤并接管会话',
          action: { type: 'picker' },
        },
        {
          id: 'new-in-workspace',
          label: '按工作区新建会话…',
          submenu: 'new-workspace',
          badge: connected ? `${workspaces.length} 个工作区 ▸` : '需挂钩',
          disabled: !connected,
          description: '从已注册的 DSH 工作区、当前目录或自定义路径新建会话',
        },
        {
          id: 'new-prompt',
          label: '新建带首句的对话…',
          badge: '输入首句',
          disabled: !connected,
          description: '在当前工作目录创建新会话并直接发送第一条消息',
          action: { type: 'prompt-new' },
        },
        {
          id: 'new-blank',
          label: '直接新建空白会话',
          badge: '当前目录',
          disabled: !connected,
          description: `不预填消息，直接打开位于 ${cwd || '当前目录'} 的空会话`,
          action: { type: 'create-blank' },
        },
        {
          id: 'new-cwd',
          label: '指定工作目录新建会话…',
          badge: '自定义 cwd',
          disabled: !connected,
          description: '输入目标工作目录路径并创建新会话',
          action: { type: 'prompt-cwd' },
        },
        {
          id: 'split-open',
          label: '双窗格并排打开会话',
          submenu: 'split-first',
          badge: connected && sessions.length >= 2 ? '选择两格 ▸' : '需 >=2 会话',
          disabled: !connected || sessions.length < 2,
          description: '依次挑选左/右（或上/下）两个会话以分屏模式打开',
        },
        {
          id: 'open-id',
          label: '按会话 ID 直接打开…',
          badge: '精确/前缀',
          disabled: !connected,
          description: '输入完整 sessionId 或唯一短前缀并直连打开',
          action: { type: 'prompt-id' },
        },
        {
          id: 'back',
          label: '◂ 返回主菜单',
          description: '也可以随时按 Esc / ← / Backspace 返回上级菜单',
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
        badge: `${ws.shortPath || shortCwd(ws.path)} · ${ws.sessionCount ?? 0} 会话`,
        shortcut: idx < 9 ? String(idx + 1) : undefined,
        description: `工作区目录：${ws.path}（选中后输入首句，或直接按 Enter 建空白会话）`,
        action: { type: 'prompt-new', workspace: ws },
      }
    })
    wsItems.push(
      {
        id: 'new-ws-current-cwd',
        label: '在当前终端目录新建…',
        badge: cwd ? shortCwd(cwd) : '.',
        description: `在当前目录 ${cwd || '.'} 创建会话（若已注册工作区会自动归入）`,
        action: { type: 'prompt-new', targetCwd: cwd },
      },
      {
        id: 'new-ws-custom-cwd',
        label: '指定自定义目录路径…',
        badge: '输入路径',
        description: '手动输入任意工作目录路径并直接打开空白会话',
        action: { type: 'prompt-cwd' },
      },
      {
        id: 'new-ws-register',
        label: '+ 注册新工作区并新建…',
        badge: 'workspace/create',
        description: '把新目录登记为 DSH 工作区并立即在其中发起对话',
        action: { type: 'prompt-register-workspace' },
      },
      {
        id: 'back',
        label: '◂ 返回上级',
        description: '返回上级菜单',
        action: { type: 'back' },
      },
    )
    return {
      id: 'new-workspace',
      title: '选择工作区新建会话',
      items: wsItems,
    }
  }

  if (menuId === 'split-first' || menuId === 'split-second') {
    const isSecond = menuId === 'split-second'
    const headerTitle = isSecond
      ? `选择第 2 格（已选 ${cleanInline(splitFirst?.title || splitFirst?.id).slice(0, 14)}）`
      : '选择第 1 格会话'
    const candidateItems = sessions
      .filter(s => !isSecond || s.id !== splitFirst?.id)
      .slice(0, 24)
      .map(s => ({
        id: 'split-' + s.id,
        label: (s.running ? '● ' : '  ') + (s.title || s.id),
        badge: [s.cwd, shortAge(s.updatedAt)].filter(Boolean).join(' · '),
        description: `会话 ${s.id}`,
        action: isSecond
          ? { type: 'open-split', firstId: splitFirst.id, secondId: s.id }
          : { type: 'choose-split-first', session: s },
      }))
    candidateItems.push({
      id: 'back',
      label: '◂ 返回上级',
      description: '取消分屏选择',
      action: { type: 'back' },
    })
    return {
      id: menuId,
      title: headerTitle,
      items: candidateItems,
    }
  }

  if (menuId === 'host') {
    return {
      id: 'host',
      title: '连接与 Host 挂钩',
      items: [
        {
          id: 'host-reprobe',
          label: '自动扫描并挂钩本机 DSH 端口',
          badge: '快捷键 r',
          description: '按 3080 / 2830 / 19387 / 38080 与本机 node/dsh 监听端口自动发现',
          action: { type: 'reprobe' },
        },
        {
          id: 'host-refresh',
          label: '刷新当前 Host 连接状态',
          badge: cleanInline(connStatus?.base || ''),
          description: '重新加载本机凭据并向当前 Host 发起 session/list 校验',
          action: { type: 'refresh' },
        },
        {
          id: 'host-switch',
          label: '切换配置的 Host 节点',
          submenu: 'host-select',
          badge: `${(config.hosts?.length ?? 0) + 1} 项 ▸`,
          description: '在 config.toml 的默认地址与 [[hosts]] 节点间切换（含 SSH 隧道）',
        },
        {
          id: 'host-manual',
          label: '手动输入 Host 地址挂钩…',
          badge: 'URL/端口',
          description: '输入临时回环地址或已放行的 HTTPS 地址进行挂钩',
          action: { type: 'prompt-base' },
        },
        {
          id: 'host-boot',
          label: '启动本地 DSH Host (--boot)',
          submenu: 'host-boot',
          badge: 'headless / web ▸',
          description: '当本机没有已开启的 DSH Host 时，直接在后台拉起实例并接入',
        },
        {
          id: 'host-where',
          label: '查看当前连接与路径详情 (where)',
          badge: '只读摘要',
          description: '查看配置路径、凭据路径、缓存目录与活跃 Host 详情',
          action: { type: 'where' },
        },
        {
          id: 'back',
          label: '◂ 返回主菜单',
          description: '返回主菜单',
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
        label: (connStatus?.base === defaultUrl ? '✓ ' : '  ') + 'default（默认直连）',
        badge: defaultUrl,
        description: `使用配置根字段 base = ${defaultUrl}`,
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
          description: `切换到 [[hosts]] "${h.name}"（${target}）`,
          action: { type: 'switch-host', name: h.name },
        }
      }),
      {
        id: 'back',
        label: '◂ 返回连接菜单',
        description: '返回连接与 Host 挂钩菜单',
        action: { type: 'back' },
      },
    ]
    return {
      id: 'host-select',
      title: '切换 Host 节点',
      items: list,
    }
  }

  if (menuId === 'host-boot') {
    return {
      id: 'host-boot',
      title: '启动本地 DSH Host',
      items: [
        {
          id: 'boot-web',
          label: '启动 Web 模式并自动换取令牌',
          badge: 'web · 3080',
          description: '执行 dsh --profile web --port 3080 --no-open 并自动换取会话 cookie',
          action: { type: 'boot-host', profile: 'web', port: 3080 },
        },
        {
          id: 'boot-headless',
          label: '启动 Headless 后台模式',
          badge: 'headless · 3080',
          description: '执行 dsh --profile headless --port 3080 --no-open 并自动挂钩',
          action: { type: 'boot-host', profile: 'headless', port: 3080 },
        },
        {
          id: 'boot-default',
          label: '启动默认 Profile',
          badge: 'default · 3080',
          description: '执行 dsh --profile default --port 3080 --no-open',
          action: { type: 'boot-host', profile: 'default', port: 3080 },
        },
        {
          id: 'boot-custom',
          label: '自定义 Profile 与端口…',
          badge: 'profile[:port]',
          description: '输入 profile 或 profile:端口（如 web:3080）并启动接入',
          action: { type: 'prompt-boot' },
        },
        {
          id: 'back',
          label: '◂ 返回连接菜单',
          description: '返回连接与 Host 挂钩菜单',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'serve') {
    const running = Boolean(daemonStatus?.running)
    return {
      id: 'serve',
      title: '常驻缓存守护',
      items: [
        {
          id: 'serve-status',
          label: '查看守护状态与最近日志',
          badge: running ? `pid ${daemonStatus.pid}` : '未运行',
          description: '查看当前 serve.pid / 控制通道握手状态与 serve.log 末尾摘要',
          action: { type: 'serve-status' },
        },
        {
          id: 'serve-start-5',
          label: '后台启动守护（跟随最近 5 个会话）',
          badge: '--recent 5 --detach',
          disabled: !connected || running,
          description: running
            ? '已有 serve 在运行，请先停止当前实例'
            : (connected ? '启动常驻 cache 守护，断流不丢帧' : '需先挂钩 Host 后才可启动守护'),
          action: { type: 'serve-start', recent: 5 },
        },
        {
          id: 'serve-start-10',
          label: '后台启动守护（跟随最近 10 个会话）',
          badge: '--recent 10 --detach',
          disabled: !connected || running,
          description: running
            ? '已有 serve 在运行，请先停止当前实例'
            : (connected ? '扩大常驻跟流窗口至最近 10 个非子代理会话' : '需先挂钩 Host 后才可启动守护'),
          action: { type: 'serve-start', recent: 10 },
        },
        {
          id: 'serve-stop',
          label: '停止后台守护进程',
          badge: running ? '安全停机' : '无运行中实例',
          disabled: !running && !daemonStatus?.hasPidFile,
          description: '通过控制端点 nonce 握手或清理陈旧 serve.pid 停机',
          action: { type: 'serve-stop' },
        },
        {
          id: 'cache-list',
          label: '浏览本地帧缓存清单 (cache)',
          badge: '~/.dsh-trail/cache',
          description: '查看每份缓存会话大小、总帧数、末帧类型与最近更新时间',
          action: { type: 'cache-view' },
        },
        {
          id: 'back',
          label: '◂ 返回主菜单',
          description: '返回主菜单',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs') {
    const orientLabel = config?.orientation === 'horizontal' ? 'horizontal（上下堆叠）' : 'vertical（左右并排）'
    const splitLabel = config?.splitKeys === 'alt' ? 'alt' : 'tmux（Ctrl+B）'
    return {
      id: 'prefs',
      title: '界面与偏好设置',
      items: [
        {
          id: 'pref-theme',
          label: '主题配色预设',
          submenu: 'prefs-theme',
          badge: themeNow + ' ▸',
          description: '实时切换 6 套内置色彩预设并立刻刷新界面效果',
        },
        {
          id: 'pref-system-detail',
          label: '后台系统消息显示档位',
          submenu: 'prefs-system-detail',
          badge: systemDetailNow + ' ▸',
          description: '调节 [work-state] 与 [acp:observation] 在主视图中的折叠策略',
        },
        {
          id: 'pref-orientation',
          label: '切换默认分屏方向',
          badge: orientLabel,
          description: '在本轮会话中切换左右并排（vertical）或上下堆叠（horizontal）',
          action: { type: 'toggle-pref', key: 'orientation' },
        },
        {
          id: 'pref-split-keys',
          label: '切换分屏前缀键模式',
          badge: splitLabel,
          description: '在 tmux（Ctrl+B）前缀与 Alt 快捷键方案之间切换',
          action: { type: 'toggle-pref', key: 'splitKeys' },
        },
        {
          id: 'pref-syntax',
          label: '代码块语法高亮',
          badge: config?.syntaxHighlight === false ? '关' : '开',
          description: '开关可选模块 src/ui/syntax.mjs 的多语言关键字着色',
          action: { type: 'toggle-pref', key: 'syntaxHighlight' },
        },
        {
          id: 'pref-code-prefix',
          label: '代码块左侧柔和竖轨',
          badge: config?.codeBlockPrefix === false ? '关（零前缀）' : '开',
          description: '关闭后代码块完全无前缀，方便终端直接鼠标框选复制',
          action: { type: 'toggle-pref', key: 'codeBlockPrefix' },
        },
        {
          id: 'pref-sidepanel-work',
          label: '宽屏右侧栏 [work-state] 摘要',
          badge: config?.sidepanelWorkState === false ? '关' : '开',
          description: '控制 >=120 列终端右侧信息栏是否显示后台进展摘要',
          action: { type: 'toggle-pref', key: 'sidepanelWorkState' },
        },
        {
          id: 'pref-outer-border',
          label: '全屏 TUI 外边框',
          badge: config?.outerBorder === false ? '关' : '开',
          description: '为工作台、选择器与会话视图绘制全屏圆角外框',
          action: { type: 'toggle-pref', key: 'outerBorder' },
        },
        {
          id: 'pref-ascii-art',
          label: 'ASCII-Art 欢迎装饰',
          badge: config?.asciiArt === false ? '关' : '开',
          description: '在主菜单与空白会话欢迎页显示猫猫 ASCII-Art 徽标',
          action: { type: 'toggle-pref', key: 'asciiArt' },
        },
        {
          id: 'pref-bell-pending',
          label: '待审批/提问终端响铃',
          badge: config?.bellOnPending === false ? '关' : '开',
          description: '收到 Host 审批或提问卡片时发出终端响铃提示',
          action: { type: 'toggle-pref', key: 'bellOnPending' },
        },
        {
          id: 'pref-bell-turn-end',
          label: '回合结束终端响铃',
          badge: config?.bellOnTurnEnd === true ? '开' : '关',
          description: '在 Agent 回合结束时发出终端响铃提示（分屏并行推荐开启）',
          action: { type: 'toggle-pref', key: 'bellOnTurnEnd' },
        },
        {
          id: 'pref-save-config',
          label: '保存当前偏好到 config.toml',
          badge: '持久化写入',
          description: '将主题、布局、外框、响铃与系统消息档位安全写回 ~/.dsh-trail/config.toml',
          action: { type: 'save-prefs' },
        },
        {
          id: 'pref-init-config',
          label: '生成默认配置文件 (init)',
          badge: '端口 3080',
          description: '若 ~/.dsh-trail/config.toml 尚不存在则写入通用模板（不会覆盖现有配置）',
          action: { type: 'init-config' },
        },
        {
          id: 'back',
          label: '◂ 返回主菜单',
          description: '返回主菜单',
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
          badge: themeNow === opt.id ? '当前' : '应用',
          description: opt.desc,
          action: { type: 'set-theme', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回偏好设置',
          description: '返回界面与偏好设置',
          action: { type: 'back' },
        },
      ],
    }
  }

  if (menuId === 'prefs-system-detail') {
    return {
      id: 'prefs-system-detail',
      title: '后台系统消息显示',
      items: [
        ...SYSTEM_DETAIL_OPTIONS.map(opt => ({
          id: 'sysdetail-' + opt.id,
          label: (systemDetailNow === opt.id ? '✓ ' : '  ') + opt.label,
          badge: systemDetailNow === opt.id ? '当前' : '应用',
          description: opt.desc,
          action: { type: 'set-system-detail', value: opt.id },
        })),
        {
          id: 'back',
          label: '◂ 返回偏好设置',
          description: '返回界面与偏好设置',
          action: { type: 'back' },
        },
      ],
    }
  }

  return buildMenuPage('root', ctx)
}

function buildRoundedCard({ title, badge, hint, innerLines, boxWidth, leftPad, pal, reset }) {
  const paint = (col, s) => (col && reset ? col + s + reset : s)
  const borderCol = pal.borderFocus || pal.accent || pal.border || ''
  const titleCol = pal.heading || pal.accent || pal.bold || ''
  const dimCol = pal.dim || ''
  const innerTop = Math.max(2, boxWidth - 2)
  const innerW = Math.max(1, boxWidth - 4)

  const cleanTitle = cleanInline(title)
  const cleanBadge = cleanInline(badge)
  const cleanHint = cleanInline(hint)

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
        + paint(borderCol, '\u256d\u2500 ')
        + paint(titleCol, titleStr)
        + paint(borderCol, ' ' + '\u2500'.repeat(gap) + ' ')
        + paint(dimCol, badgeStr)
        + paint(borderCol, ' \u2500\u256e')
    }
  }
  if (!topLine && cleanTitle && innerTop >= 6) {
    const titleStr = clipFlat(cleanTitle, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(titleStr))
    topLine = leftPad
      + paint(borderCol, '\u256d\u2500 ')
      + paint(titleCol, titleStr)
      + paint(borderCol, ' ' + '\u2500'.repeat(fill) + '\u256e')
  }
  if (!topLine) {
    topLine = leftPad + paint(borderCol, '\u256d' + '\u2500'.repeat(innerTop) + '\u256e')
  }

  let bottomLine
  if (cleanHint && innerTop >= 8) {
    const hintStr = clipFlat(cleanHint, innerTop - 4)
    const fill = Math.max(1, innerTop - 3 - visibleWidth(hintStr))
    bottomLine = leftPad
      + paint(borderCol, '\u2570\u2500 ')
      + paint(dimCol, hintStr)
      + paint(borderCol, ' ' + '\u2500'.repeat(fill) + '\u256f')
  } else {
    bottomLine = leftPad + paint(borderCol, '\u2570' + '\u2500'.repeat(innerTop) + '\u256f')
  }

  const out = [topLine]
  for (const row of innerLines) {
    if (row?.divider) {
      out.push(leftPad + paint(borderCol, '\u251c' + '\u2500'.repeat(innerTop) + '\u2524'))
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

  const headerTitle = `dsh-trail v${version || '0.2.0'}`
  const headerBadge = breadcrumb.join(' ▸ ')

  // Status capsule lines (2 lines on normal screens, 1 line on short screens)
  const short = rows < 14
  const st = connStatus ?? { status: 'disconnected', base: 'http://127.0.0.1:3080' }
  const statusLines = []
  if (busyText) {
    statusLines.push(paint(accentCol, clipFlat('\u25cc ' + busyText, inner)))
  } else if (st.status === 'connected') {
    const line1 = `\u25cf 已挂钩  ${cleanInline(st.base)}  [${cleanInline(st.sourceLabel || '已连接')}]`
    statusLines.push(paint(okCol, clipFlat(line1, inner)))
    if (!short) {
      const recentInfo = st.recentSession
        ? ` · 最近：${cleanInline(st.recentSession.title || st.recentSession.id)}`
        : ''
      const line2 = `  活动会话 ${st.totalCount ?? 0} 个（${st.runningCount ?? 0} 个运行中）${recentInfo}`
      statusLines.push(paint(dimCol, clipFlat(line2, inner)))
    }
  } else if (st.status === 'auth_failed') {
    statusLines.push(paint(warnCol, clipFlat(`\u25d0 待鉴权  ${cleanInline(st.base)}  [${cleanInline(st.error || '401')}]`, inner)))
    if (!short && st.hint) {
      statusLines.push(paint(dimCol, clipFlat('  ' + st.hint, inner)))
    }
  } else {
    statusLines.push(paint(errCol, clipFlat(`\u25cb 未挂钩  ${cleanInline(st.base)}  [${cleanInline(st.error || '未发现 Host')}]`, inner)))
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
      innerLines.push(paint(dimCol, clipFlat(`  @引用 ${start + 1}-${start + shownComps.length}/${compList.length}（↑↓ 选 · Tab/Enter 展开或插入 · Esc 关）`, inner)))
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
  const fullBanner = showBanner ? renderHomeBanner(columns, pal, { asciiArt: true, compact }) : []
  const spareBeforeBanner = bodyRows - (showStatusInCard ? statusLines.length + 1 : 0) - (showDescInCard ? 2 : 0) - (showNotice ? 1 : 0) - 2 - items.length
  const bannerLines = fullBanner.length > 0 && spareBeforeBanner >= fullBanner.length + 1
    ? fullBanner
    : (showBanner && spareBeforeBanner >= 3
      ? renderHomeBanner(columns, pal, { asciiArt: true, compact: true })
      : [])
  const bannerCost = bannerLines.length > 0 ? bannerLines.length + 1 : 0
  const maxMenuRows = Math.max(1, bodyRows - 2 - fixedInnerRows - bannerCost)

  let clampedScroll = Math.max(0, scrollOffset)
  if (sel < clampedScroll) clampedScroll = sel
  if (sel >= clampedScroll + maxMenuRows) clampedScroll = sel - maxMenuRows + 1
  const maxOff = Math.max(0, items.length - maxMenuRows)
  clampedScroll = Math.max(0, Math.min(maxOff, clampedScroll))
  const visibleItems = items.slice(clampedScroll, clampedScroll + maxMenuRows)

  const menuRows = visibleItems.map((item, offset) => {
    const absIdx = clampedScroll + offset
    const isSel = absIdx === sel
    const arrow = isSel ? '\u25b8 ' : '  '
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

  const cardHint = bodyRows >= 16
    ? '↑↓ 选择 · Enter 确认 · r 扫描 · n 新建 · d 自检 · Esc 返回'
    : '↑↓ 选择 · Enter · r 扫描 · Esc'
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

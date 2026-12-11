// Slash command `/sidebar` (alias `/drawer`) for controlling the wide-screen
// sidepanel workbench drawer (`status` / `monitor` / `files` / `git` / `next` / `focus` / `close`).
import { notifyNote } from './cmd-helpers.mjs'
import { breakpoint } from './responsive.mjs'
import { drawerTabLabel } from './sidepanel-drawer.mjs'
import { defineLabels } from '../i18n.mjs'

const LABELS = defineLabels('cmdSidebar', {
  usageSidebar: '用法：/sidebar [status|monitor|files|git|next|focus|close]',
  unsupported: '当前视图不支持侧边栏抽屉',
  narrowScreen: '当前终端宽度不足 120 列，未显示侧边栏',
  splitActive: '分屏模式下未显示侧边栏（可用 Ctrl+B z 切回单窗格）',
  panelOpen: '请先关闭当前全屏面板后再使用侧边栏抽屉',
  closed: '已关闭侧边栏抽屉',
  unfocused: '已退出侧边栏焦点，回到输入框',
  switchedStatus: '侧边栏已切换至：进展',
  focusedTab: label => '侧边栏已聚焦：' + label + '（1-4 切页 · Esc 返回输入）',
})

const VALID_SUBS = new Set(['', 'status', 'monitor', 'files', 'git', 'next', 'focus', 'close'])

function resolveUnavailableReason(ctx, drawer) {
  const fromDrawer = typeof drawer?.checkAvailability === 'function' ? drawer.checkAvailability() : null
  if (fromDrawer && fromDrawer.ok === false) {
    return fromDrawer.reason ?? 'unavailable'
  }
  if (ctx?.panes?.activePanel) return 'panel'
  if (ctx?.panes?.split) return 'split'
  if (typeof ctx?.getWidth === 'function') {
    const rawW = Number(ctx.getWidth())
    if (Number.isFinite(rawW) && rawW > 0) {
      const borderOn = Boolean(ctx?.appearance?.outerBorder) && rawW >= 30
      const effectiveW = borderOn ? rawW - 2 : rawW
      if (breakpoint(effectiveW) !== 'wide') return 'narrow'
    }
  }
  return null
}

function unavailableMessage(reason) {
  if (reason === 'narrow') return LABELS.narrowScreen
  if (reason === 'split') return LABELS.splitActive
  if (reason === 'panel') return LABELS.panelOpen
  return LABELS.unsupported
}

/**
 * Execute `/sidebar` or `/drawer` command when matched.
 * @returns {Promise<boolean>}
 */
export async function runSidebar(text, ctx) {
  const isDrawerAlias = text === '/drawer' || text.startsWith('/drawer ')
  const isSidebarCmd = text === '/sidebar' || text.startsWith('/sidebar ')
  if (!isSidebarCmd && !isDrawerAlias) return false

  const notify = ctx?.notifyNote ?? notifyNote
  const rawArg = isDrawerAlias ? text.slice(7).trim() : text.slice(8).trim()
  const arg = rawArg.toLowerCase()

  if (!VALID_SUBS.has(arg)) {
    notify(ctx, LABELS.usageSidebar, { level: 'warn' })
    ctx?.redraw?.()
    return true
  }

  const drawer = ctx?.ui?.drawer
  if (!drawer) {
    notify(ctx, LABELS.unsupported, { level: 'warn' })
    ctx?.redraw?.()
    return true
  }

  if (arg === 'close') {
    drawer.close()
    notify(ctx, LABELS.closed, { level: 'info' })
    ctx?.redraw?.()
    return true
  }

  const unavailable = resolveUnavailableReason(ctx, drawer)
  if (unavailable) {
    notify(ctx, unavailableMessage(unavailable), { level: 'warn' })
    ctx?.redraw?.()
    return true
  }

  if (arg === '') {
    if (drawer.focused) {
      drawer.unfocus()
      notify(ctx, LABELS.unfocused, { level: 'info' })
    } else {
      drawer.focus()
      notify(ctx, LABELS.focusedTab(drawerTabLabel(drawer.tab)), { level: 'info' })
    }
  } else if (arg === 'focus') {
    drawer.focus()
    notify(ctx, LABELS.focusedTab(drawerTabLabel(drawer.tab)), { level: 'info' })
  } else if (arg === 'status') {
    drawer.setTab('status', { focus: false })
    notify(ctx, LABELS.switchedStatus, { level: 'info' })
  } else if (arg === 'monitor' || arg === 'files' || arg === 'git') {
    drawer.setTab(arg, { focus: true })
    notify(ctx, LABELS.focusedTab(drawerTabLabel(arg)), { level: 'info' })
  } else if (arg === 'next') {
    drawer.nextTab({ focus: true })
    notify(ctx, LABELS.focusedTab(drawerTabLabel(drawer.tab)), { level: 'info' })
  }

  ctx?.redraw?.()
  return true
}

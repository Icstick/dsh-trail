// Helpers shared by the CLI entry points.

export const titleOf = item => {
  const raw = item.projections?.values?.title
  const text = typeof raw === 'string' ? raw : (raw?.title ?? raw?.text ?? '')
  return text || '(untitled)'
}

export const shortAge = timestamp => {
  if (!timestamp) return ''
  const minutes = Math.floor((Date.now() - timestamp) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时'
  return Math.floor(hours / 24) + ' 天'
}

// Reusable in-memory prompt & command history controller with draft preservation.
export function createPromptHistory({ max = 100 } = {}) {
  const items = []
  let index = -1
  let draft = ''

  const record = text => {
    const val = String(text ?? '').trim()
    if (!val) return
    if (items[items.length - 1] !== val) {
      items.push(val)
      if (items.length > max) items.shift()
    }
    index = -1
    draft = ''
  }

  const prev = currentInput => {
    if (items.length === 0) return null
    if (index === -1) {
      draft = String(currentInput ?? '')
      index = items.length - 1
    } else if (index > 0) {
      index -= 1
    } else {
      return null
    }
    return items[index]
  }

  const next = () => {
    if (index === -1) return null
    if (index < items.length - 1) {
      index += 1
      return items[index]
    }
    index = -1
    return draft
  }

  const entries = () => items.slice()

  return { record, prev, next, entries }
}

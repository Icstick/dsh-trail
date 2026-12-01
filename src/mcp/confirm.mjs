// Security boundary and interactive confirmation (MCP elicitation/create) for write tools.
import { stripTerminalControls } from '../render/sanitize.mjs'
import { clip } from '../render/text-utils.mjs'

export const READ_ONLY_TOOLS = new Set([
  'list_sessions',
  'read_session',
  'list_pending',
  'export_markdown',
  'doctor',
])

export const WRITE_TOOLS = new Set([
  'create_session',
  'send_prompt',
  'answer_pending',
])

export function isWriteTool(toolName) {
  return WRITE_TOOLS.has(toolName)
}

function cleanSingleLine(value, max = 120) {
  const clean = stripTerminalControls(String(value ?? ''), { preserveNewlines: false })
  return clip(clean, max)
}

export function buildWriteSummary(toolName, args = {}) {
  switch (toolName) {
    case 'create_session': {
      if (args.workspaceId) {
        return `Create new DSH session in workspace "${cleanSingleLine(args.workspaceId, 80)}"`
      }
      if (args.cwd) {
        return `Create new DSH session in cwd "${cleanSingleLine(args.cwd, 100)}"`
      }
      return 'Create new DSH session in default working directory'
    }
    case 'send_prompt': {
      const sid = cleanSingleLine(args.sessionId ?? '', 64)
      const mode = cleanSingleLine(args.mode ?? 'queue', 16)
      const preview = cleanSingleLine(args.text ?? '', 120)
      const waitSuffix = args.wait ? ' [wait=true]' : ''
      return `Send prompt (${mode}${waitSuffix}) to session "${sid}": "${preview}"`
    }
    case 'answer_pending': {
      const sid = cleanSingleLine(args.sessionId ?? '', 64)
      const reqId = cleanSingleLine(args.requestId ?? '', 64)
      if (args.decision) {
        return `Answer pending approval "${reqId}" on session "${sid}" with decision "${cleanSingleLine(args.decision, 32)}"`
      }
      if (Array.isArray(args.answers)) {
        return `Answer pending question "${reqId}" on session "${sid}" (${args.answers.length} answer item(s))`
      }
      if (args.kind === 'next') {
        return `Defer pending request "${reqId}" on session "${sid}" (kind="next")`
      }
      return `Answer pending request "${reqId}" on session "${sid}"`
    }
    default:
      return `Execute write tool "${cleanSingleLine(toolName, 64)}"`
  }
}

function denialWithConfigHint(toolName, reason) {
  return (
    `Write tool "${toolName}" denied: ${reason}. `
    + 'Server is running in read-only mode. Set mcpPermission = "allow-prompt-and-readwrite" '
    + 'in ~/.dsh-trail/config.toml (or DSH_TRAIL_CONFIG / --config) to allow write operations without confirmation.'
  )
}

export async function authorizeWriteTool({
  toolName,
  args = {},
  mcpPermission = 'read-only',
  clientCapabilities = {},
  requestElicitation,
  confirmWrite,
  elicitationTimeoutMs = 30_000,
  signal,
} = {}) {
  if (!isWriteTool(toolName)) {
    return { allowed: true, via: 'read-only' }
  }

  if (mcpPermission === 'allow-prompt-and-readwrite') {
    return { allowed: true, via: 'config' }
  }

  const summary = buildWriteSummary(toolName, args)

  if (typeof confirmWrite === 'function') {
    let hookRes
    try {
      hookRes = await confirmWrite({ toolName, args, summary, signal })
    } catch (err) {
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        return {
          allowed: false,
          code: 'ERR_WRITE_DENIED_CANCELLED',
          message: denialWithConfigHint(toolName, 'write confirmation was aborted'),
          summary,
        }
      }
      return {
        allowed: false,
        code: 'ERR_WRITE_DENIED_ELICITATION_ERROR',
        message: denialWithConfigHint(toolName, 'confirmation failed: ' + (err?.message ?? String(err))),
        summary,
      }
    }
    if (hookRes === true || hookRes?.approved === true) {
      return { allowed: true, via: 'hook', summary }
    }
    return {
      allowed: false,
      code: 'ERR_WRITE_DENIED_DECLINED',
      message: denialWithConfigHint(toolName, 'write confirmation was declined'),
      summary,
    }
  }

  const supportsElicitation = Boolean(
    clientCapabilities
    && typeof clientCapabilities.elicitation === 'object'
    && clientCapabilities.elicitation !== null,
  )

  if (!supportsElicitation || typeof requestElicitation !== 'function') {
    return {
      allowed: false,
      code: 'ERR_WRITE_DENIED_NO_ELICITATION',
      message: denialWithConfigHint(
        toolName,
        'client does not advertise MCP elicitation capability',
      ),
      summary,
    }
  }

  let res
  try {
    res = await requestElicitation({
      message: summary,
      requestedSchema: {
        type: 'object',
        properties: {
          approved: {
            type: 'boolean',
            title: 'Approve write operation',
            description: 'Approve executing ' + toolName + ' on dsh-trail',
            default: false,
          },
        },
        required: ['approved'],
      },
    }, {
      timeoutMs: elicitationTimeoutMs,
      signal,
    })
  } catch (err) {
    if (err?.code === 'ERR_ELICITATION_TIMEOUT') {
      return {
        allowed: false,
        code: 'ERR_WRITE_DENIED_TIMEOUT',
        message: denialWithConfigHint(toolName, 'interactive confirmation timed out'),
        summary,
      }
    }
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
      return {
        allowed: false,
        code: 'ERR_WRITE_DENIED_CANCELLED',
        message: denialWithConfigHint(toolName, 'interactive confirmation was aborted'),
        summary,
      }
    }
    if (err?.code === -32601 || /unsupported|method not found/i.test(String(err?.message ?? ''))) {
      return {
        allowed: false,
        code: 'ERR_WRITE_DENIED_NO_ELICITATION',
        message: denialWithConfigHint(
          toolName,
          'client rejected elicitation/create (' + (err?.message ?? 'unsupported') + ')',
        ),
        summary,
      }
    }
    return {
      allowed: false,
      code: 'ERR_WRITE_DENIED_ELICITATION_ERROR',
      message: denialWithConfigHint(toolName, 'elicitation failed: ' + (err?.message ?? String(err))),
      summary,
    }
  }

  if (res?.action === 'accept' && res?.content?.approved === true) {
    return { allowed: true, via: 'elicitation', summary }
  }
  if (res?.action === 'accept') {
    return {
      allowed: false,
      code: 'ERR_WRITE_DENIED_UNCHECKED',
      message: denialWithConfigHint(toolName, 'confirmation was submitted without approved=true'),
      summary,
    }
  }
  if (res?.action === 'cancel') {
    return {
      allowed: false,
      code: 'ERR_WRITE_DENIED_CANCELLED',
      message: denialWithConfigHint(toolName, 'user cancelled interactive confirmation'),
      summary,
    }
  }
  return {
    allowed: false,
    code: 'ERR_WRITE_DENIED_DECLINED',
    message: denialWithConfigHint(toolName, 'user declined interactive confirmation'),
    summary,
  }
}

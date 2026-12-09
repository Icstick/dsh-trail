// Security boundary and interactive confirmation (MCP elicitation/create) for write tools.
import { WRITE_TOOLS, buildWriteSummary, isWriteTool } from './tools.mjs'

export { WRITE_TOOLS, buildWriteSummary, isWriteTool }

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
    if (err?.code === 'ERR_ELICITATION_TIMEOUT' || err?.code === 'ERR_REQUEST_TIMEOUT') {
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

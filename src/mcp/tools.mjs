// MCP tool specs, JSON Schema-driven validator, annotations, write summaries, and handlers.
import { runDoctor as defaultRunDoctor } from '../cli/doctor.mjs'
import { stripTerminalControls } from '../render/sanitize.mjs'
import { titleOf } from '../render/text.mjs'
import { cleanInline, clip } from '../render/text-utils.mjs'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function makeTaggedError(message, code, extra = {}) {
  const err = new Error(message)
  err.code = code
  return Object.assign(err, extra)
}

function cleanSingleLine(value, max = 120) {
  const clean = stripTerminalControls(String(value ?? ''), { preserveNewlines: false })
  return clip(clean, max)
}

function validateAgainstSchema(value, schema, label) {
  if (!schema || typeof schema !== 'object') return value

  if (schema.type === 'object') {
    if (!isPlainObject(value)) {
      throw makeTaggedError(`${label} must be an object`, 'ERR_INVALID_ARGUMENTS')
    }
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {}
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(props, key)) {
          throw makeTaggedError(`${label}: unexpected argument "${key}"`, 'ERR_INVALID_ARGUMENTS')
        }
      }
    }
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          throw makeTaggedError(`${label}.${reqKey} is required`, 'ERR_INVALID_ARGUMENTS')
        }
      }
    }
    const out = {}
    for (const [key, propSchema] of Object.entries(props)) {
      const propVal = value[key]
      if (propVal !== undefined) {
        out[key] = validateAgainstSchema(propVal, propSchema, `${label}.${key}`)
      } else if (Object.hasOwn(propSchema, 'default')) {
        out[key] = propSchema.default
      }
    }
    return out
  }

  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') {
      throw makeTaggedError(`${label} must be a boolean`, 'ERR_INVALID_ARGUMENTS')
    }
    return value
  }

  if (schema.type === 'integer') {
    if (!Number.isInteger(value)) {
      throw makeTaggedError(`${label} must be an integer`, 'ERR_INVALID_ARGUMENTS')
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      throw makeTaggedError(`${label} must be >= ${schema.minimum}`, 'ERR_INVALID_ARGUMENTS')
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      throw makeTaggedError(`${label} must be <= ${schema.maximum}`, 'ERR_INVALID_ARGUMENTS')
    }
    return value
  }

  if (schema.type === 'string') {
    if (typeof value !== 'string') {
      throw makeTaggedError(`${label} must be a string`, 'ERR_INVALID_ARGUMENTS')
    }
    if (schema.minLength !== undefined) {
      if (value.trim().length === 0 || value.length < schema.minLength) {
        throw makeTaggedError(`${label} must be a non-empty string`, 'ERR_INVALID_ARGUMENTS')
      }
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
      throw makeTaggedError(
        `${label} must be one of: ${schema.enum.join(', ')}`,
        'ERR_INVALID_ARGUMENTS',
      )
    }
    return value
  }

  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      throw makeTaggedError(`${label} must be an array`, 'ERR_INVALID_ARGUMENTS')
    }
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      throw makeTaggedError(`${label} must have at least ${schema.minItems} item(s)`, 'ERR_INVALID_ARGUMENTS')
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      throw makeTaggedError(`${label} must have at most ${schema.maxItems} item(s)`, 'ERR_INVALID_ARGUMENTS')
    }
    if (schema.items) {
      return value.map((item, idx) => validateAgainstSchema(item, schema.items, `${label}[${idx}]`))
    }
    return [...value]
  }

  return value
}

export function jsonContent(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  }
}

export function textContent(text) {
  return {
    content: [{ type: 'text', text: String(text ?? '') }],
  }
}

export function toolErrorResult(message, code = 'ERR_TOOL_FAILED', toolName, extra = {}) {
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        error: String(message ?? 'Unknown error'),
        code: String(code ?? 'ERR_TOOL_FAILED'),
        ...(toolName ? { tool: toolName } : {}),
        ...extra,
      }, null, 2),
    }],
    isError: true,
  }
}

/**
 * A timeout signal that keeps the process alive until it fires.
 *
 * AbortSignal.timeout() unrefs its timer on purpose, which is right for a guard
 * nobody awaits and wrong for one that is the only thing a caller is waiting on:
 * a pending promise is not a handle, so with nothing else ref'd the process exits
 * before the timeout can fire (node --test reports that as cancelledByParent).
 * This guard exists precisely to be waited for, so its timer is ref'd; callers
 * must clear() it or it outlives the call.
 */
function linkTimeoutSignal(signal, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Timed out after ${timeoutMs}ms`, 'TimeoutError'))
  }, timeoutMs)
  const timeoutSignal = controller.signal
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  return { timeoutSignal, combinedSignal, clear: () => clearTimeout(timer) }
}

const TOOL_SPECS = [
  {
    name: 'list_sessions',
    description: 'List DSH sessions from the connected Host (read-only).',
    requiresConnection: true,
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeSubagents: {
          type: 'boolean',
          default: false,
          description: 'Include subagent sessions in results (default false).',
        },
      },
    },
    async execute(args, { client, signal }) {
      const items = await client.listSessions({
        includeSubagents: args.includeSubagents,
        signal,
      })
      const sessions = items.map(item => ({
        sessionId: cleanInline(item?.sessionId ?? ''),
        title: titleOf(item),
        running: Boolean(item?.running),
        cwd: item?.cwd ? cleanInline(item.cwd) : null,
        origin: item?.origin ?? null,
        updatedAt: item?.updatedAt ?? null,
      }))
      return jsonContent({
        base: client.base ?? null,
        count: sessions.length,
        sessions,
      })
    },
  },
  {
    name: 'read_session',
    description: 'Read a snapshot or older page of events from a DSH session (read-only).',
    requiresConnection: true,
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        maxMessages: {
          type: 'integer',
          minimum: 1,
          maximum: 2000,
          default: 50,
          description: 'Maximum events to return (default 50).',
        },
        beforeSeq: {
          type: 'integer',
          minimum: 0,
          description: 'Fetch older events with seq < beforeSeq via session/page.',
        },
        includeTools: {
          type: 'boolean',
          default: true,
          description: 'Include tool/call and tool/ptc-dispatch events (default true).',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: 60000,
          default: 10000,
          description: 'Snapshot read timeout in ms (default 10000).',
        },
      },
    },
    async execute(args, { client, signal }) {
      const { sessionId, maxMessages, beforeSeq, includeTools, timeoutMs } = args
      const filterEvents = events => (
        includeTools
          ? events
          : events.filter(ev => !String(ev?.type ?? '').startsWith('tool/'))
      )

      const { timeoutSignal, combinedSignal, clear } = linkTimeoutSignal(signal, timeoutMs)
      // clear() in the finally below is what stops the ref'd timer from keeping
      // the process alive after this call is done.
      try {
        if (beforeSeq !== undefined) {
          let page
          try {
            page = await client.rpc('session/page', {
              request: {
                address: { kind: 'session', sessionId },
                beforeSeq,
                maxMessages,
              },
            }, combinedSignal)
          } catch (err) {
            if (timeoutSignal.aborted && !signal?.aborted) {
              throw makeTaggedError(
                `Timed out reading page on session "${sessionId}" after ${timeoutMs}ms`,
                'ERR_READ_TIMEOUT',
              )
            }
            throw err
          }
          const rawRecords = Array.isArray(page?.records) ? page.records : []
          const events = filterEvents(
            rawRecords
              .map(rec => (isPlainObject(rec) && 'event' in rec ? rec.event : rec))
              .filter(isPlainObject),
          )
          return jsonContent({
            sessionId,
            mode: 'page',
            beforeSeq,
            hasMore: Boolean(page?.hasMore),
            count: events.length,
            events,
          })
        }

        let snapshot = null
        try {
          // A read is a question about the session as it is now. Through the
          // daemon cache the first snapshot is whatever was last written there --
          // often just a header -- so the live stream is the only one that answers
          // it. (replay:false is enforced by the client, not best-effort.)
          for await (const frame of client.watchSession(sessionId, {
            maxMessages,
            assistantStream: true,
            includeSnapshot: true,
            replay: false,
            signal: combinedSignal,
          })) {
            if (frame?.kind === 'snapshot') {
              snapshot = frame
              break
            }
          }
        } catch (err) {
          if (timeoutSignal.aborted && !signal?.aborted) {
            throw makeTaggedError(
              `Timed out waiting for snapshot on session "${sessionId}" after ${timeoutMs}ms`,
              'ERR_READ_TIMEOUT',
            )
          }
          throw err
        }

        if (!snapshot) {
          if (timeoutSignal.aborted && !signal?.aborted) {
            throw makeTaggedError(
              `Timed out waiting for snapshot on session "${sessionId}" after ${timeoutMs}ms`,
              'ERR_READ_TIMEOUT',
            )
          }
          throw makeTaggedError('no snapshot received for ' + sessionId, 'ERR_NO_SNAPSHOT')
        }

        let sessionState = null
        try {
          sessionState = await client.rpc('session/state', { request: { sessionId } }, combinedSignal)
        } catch {}

        const rawTitle = snapshot.projections?.title ?? snapshot.header?.title ?? null
        const title = rawTitle != null
          ? cleanInline(typeof rawTitle === 'string' ? rawTitle : (rawTitle?.title ?? rawTitle?.text ?? ''), null)
          : null
        const cwd = snapshot.header?.cwd ? cleanInline(snapshot.header.cwd, null) : null
        const events = filterEvents(Array.isArray(snapshot.events) ? snapshot.events : [])

        return jsonContent({
          sessionId,
          mode: 'snapshot',
          title,
          cwd,
          cursor: snapshot.cursor ?? null,
          hasMore: Boolean(snapshot.hasMore),
          ...(sessionState ? {
            running: Boolean(sessionState.running),
            queueLength: Array.isArray(sessionState.queue) ? sessionState.queue.length : 0,
            pendingCount: Array.isArray(sessionState.pendingInput) ? sessionState.pendingInput.length : 0,
          } : {}),
          projections: snapshot.projections ?? null,
          count: events.length,
          events,
        })
      } finally {
        clear()
      }
    },
  },
  {
    name: 'list_pending',
    description: 'List pending approval or question requests for a DSH session (read-only).',
    requiresConnection: true,
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        includeState: {
          type: 'boolean',
          default: true,
          description: 'Query session/state pendingInput (default true).',
        },
        includeStream: {
          type: 'boolean',
          default: true,
          description: 'Include $events stream pending items (default true).',
        },
        settleMs: {
          type: 'integer',
          minimum: 0,
          maximum: 10000,
          default: 50,
          description: 'Time in ms to wait for $events waterfall settlement (default 50).',
        },
      },
    },
    async execute(args, { client, signal }) {
      const items = await client.listPending(args.sessionId, {
        includeState: args.includeState,
        includeStream: args.includeStream,
        settleMs: args.settleMs,
        signal,
      })
      return jsonContent({
        sessionId: args.sessionId,
        count: items.length,
        items,
      })
    },
  },
  {
    name: 'export_markdown',
    description: 'Export a DSH session transcript as Markdown (read-only).',
    requiresConnection: true,
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        includeTools: {
          type: 'boolean',
          default: false,
          description: 'Include tool calls/results in Markdown output (default false).',
        },
        maxMessages: {
          type: 'integer',
          minimum: 1,
          maximum: 5000,
          default: 2000,
          description: 'Maximum messages to include in export (default 2000).',
        },
      },
    },
    async execute(args, { client, signal }) {
      const { timeoutSignal, combinedSignal, clear } = linkTimeoutSignal(signal, 15000)
      // clear() in the finally below is what stops the ref'd timer from keeping
      // the process (and its test runner) alive for up to 15s after this call.
      try {
        const md = await client.exportMarkdown(args.sessionId, {
          includeTools: args.includeTools,
          maxMessages: args.maxMessages,
          signal: combinedSignal,
        })
        return textContent(md)
      } catch (err) {
        if (timeoutSignal.aborted && !signal?.aborted) {
          throw makeTaggedError(
            `Timed out exporting session "${args.sessionId}" after 15000ms`,
            'ERR_EXPORT_TIMEOUT',
          )
        }
        throw err
      } finally {
        clear()
      }
    },
  },
  {
    name: 'doctor',
    description: 'Run dsh-trail diagnostics for config, credentials, tunnel, and Host reachability (read-only, works offline).',
    requiresConnection: false,
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        host: { type: 'string', minLength: 1, description: 'Check a specific [[hosts]] entry by name.' },
        allHosts: { type: 'boolean', default: false, description: 'Check all configured [[hosts]] entries.' },
        verbose: { type: 'boolean', default: false, description: 'Include verbose diagnostic details.' },
      },
    },
    async execute(args, { doctorDeps, runDoctor }) {
      const docRunner = typeof runDoctor === 'function' ? runDoctor : defaultRunDoctor
      const argv = ['--json']
      if (args.verbose) argv.push('--verbose')
      if (args.allHosts) argv.push('--all-hosts')
      const effectiveHost = args.host ?? doctorDeps?.hostName
      if (effectiveHost && !args.allHosts) argv.push('--host', effectiveHost)
      if (doctorDeps?.cookieFileFlag) argv.push('--cookie-file', doctorDeps.cookieFileFlag)
      if (doctorDeps?.cacheDirFlag) argv.push('--cache-dir', doctorDeps.cacheDirFlag)

      const memStdout = {
        isTTY: false,
        columns: 100,
        rows: 30,
        write() { return true },
      }
      const res = await docRunner(argv, {
        ...(doctorDeps ?? {}),
        stdout: memStdout,
      })
      return jsonContent({
        exitCode: res?.exitCode ?? 1,
        ...(res?.report ?? {}),
      })
    },
  },
  {
    name: 'create_session',
    description: 'Create a new DSH session (write operation; requires confirmation in read-only mode).',
    requiresConnection: true,
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cwd: { type: 'string', minLength: 1, description: 'Working directory for the new session.' },
        workspaceId: { type: 'string', minLength: 1, description: 'Workspace ID for the new session.' },
      },
    },
    validateHook(args) {
      if (args.cwd !== undefined && args.workspaceId !== undefined) {
        throw makeTaggedError(
          'create_session cannot specify both cwd and workspaceId',
          'ERR_INVALID_ARGUMENTS',
        )
      }
      return args
    },
    writeSummary(args = {}) {
      if (args.workspaceId) {
        return `Create new DSH session in workspace "${cleanSingleLine(args.workspaceId, 80)}"`
      }
      if (args.cwd) {
        return `Create new DSH session in cwd "${cleanSingleLine(args.cwd, 100)}"`
      }
      return 'Create new DSH session in default working directory'
    },
    async execute(args, { client, signal }) {
      const created = await client.createSession({
        ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
        ...(args.workspaceId !== undefined ? { workspaceId: args.workspaceId } : {}),
        signal,
      })
      return jsonContent({
        ok: true,
        ...(isPlainObject(created) ? created : { result: created }),
      })
    },
  },
  {
    name: 'send_prompt',
    description: 'Send a prompt to a DSH session, optionally waiting for turn completion (write operation; requires confirmation in read-only mode).',
    requiresConnection: true,
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'text'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        text: { type: 'string', minLength: 1, description: 'Prompt text to send.' },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'],
          default: 'queue',
          description: 'Delivery mode ("queue" or "steer", default "queue").',
        },
        wait: {
          type: 'boolean',
          default: false,
          description: 'Wait for turn completion via promptAndWait (default false).',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: 600000,
          description: 'Timeout in ms when wait=true (default 30000).',
        },
        cancelOnTimeout: {
          type: 'boolean',
          default: false,
          description: 'Cancel the running turn if wait=true times out (default false).',
        },
        pendingBehavior: {
          type: 'string',
          enum: ['return', 'reject'],
          default: 'return',
          description: 'Behavior if a pending request occurs while wait=true (default "return").',
        },
      },
    },
    writeSummary(args = {}) {
      const sid = cleanSingleLine(args.sessionId ?? '', 64)
      const mode = cleanSingleLine(args.mode ?? 'queue', 16)
      const preview = cleanSingleLine(args.text ?? '', 120)
      const waitSuffix = args.wait ? ' [wait=true]' : ''
      return `Send prompt (${mode}${waitSuffix}) to session "${sid}": "${preview}"`
    },
    async execute(args, { client, signal }) {
      if (args.wait) {
        const turnResult = await client.promptAndWait(args.sessionId, args.text, {
          mode: args.mode,
          timeoutMs: args.timeoutMs ?? 30000,
          cancelOnTimeout: args.cancelOnTimeout,
          pendingBehavior: args.pendingBehavior,
          signal,
        })
        return jsonContent({
          waited: true,
          mode: args.mode,
          ...(isPlainObject(turnResult) ? turnResult : { result: turnResult }),
        })
      }
      const receipt = await client.sendPrompt(args.sessionId, args.text, {
        mode: args.mode,
        signal,
      })
      return jsonContent({
        waited: false,
        sessionId: args.sessionId,
        mode: args.mode,
        ...(isPlainObject(receipt) ? receipt : { receipt }),
      })
    },
  },
  {
    name: 'answer_pending',
    description: 'Respond to a pending approval or question request on a DSH session (write operation; requires confirmation in read-only mode).',
    requiresConnection: true,
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'requestId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        requestId: { type: 'string', minLength: 1, description: 'Pending request/event ID.' },
        decision: {
          type: 'string',
          enum: ['allowed-once', 'rejected'],
          description: 'Approval decision ("allowed-once" or "rejected").',
        },
        answers: {
          type: 'array',
          minItems: 1,
          description: 'Question answers array.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'selected'],
            properties: {
              id: { type: 'string', minLength: 1 },
              selected: {
                type: 'array',
                minItems: 1,
                items: { type: 'string' },
              },
            },
          },
        },
        kind: {
          type: 'string',
          enum: ['next'],
          description: 'Set to "next" to defer/advance a pending request.',
        },
        clientId: {
          type: 'string',
          minLength: 1,
          description: 'Optional explicit $events clientId.',
        },
      },
    },
    validateHook(args) {
      const providedCount = ['decision', 'answers', 'kind'].filter(k => args[k] !== undefined).length
      if (providedCount !== 1) {
        throw makeTaggedError(
          'answer_pending requires exactly one of: decision, answers, or kind',
          'ERR_INVALID_ARGUMENTS',
        )
      }
      return args
    },
    writeSummary(args = {}) {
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
    },
    async execute(args, { client, signal }) {
      let payload
      if (args.decision !== undefined) payload = { decision: args.decision }
      else if (args.answers !== undefined) payload = { answers: args.answers }
      else payload = { kind: 'next' }

      const res = await client.respondPending(args.sessionId, args.requestId, payload, {
        ...(args.clientId !== undefined ? { clientId: args.clientId } : {}),
        signal,
      })
      return jsonContent(res)
    },
  },
]

const TOOLS_BY_NAME = new Map(TOOL_SPECS.map(spec => [spec.name, spec]))

export const WRITE_TOOLS = new Set(
  TOOL_SPECS.filter(spec => spec.annotations?.readOnlyHint === false).map(spec => spec.name),
)

export function isWriteTool(toolName) {
  return WRITE_TOOLS.has(toolName)
}

export function buildWriteSummary(toolName, args = {}) {
  const tool = TOOLS_BY_NAME.get(toolName)
  if (typeof tool?.writeSummary === 'function') {
    return tool.writeSummary(args)
  }
  return `Execute write tool "${cleanSingleLine(toolName, 64)}"`
}

export const TOOL_DEFINITIONS = TOOL_SPECS.map(({ name, description, inputSchema, annotations }) => ({
  name,
  description,
  inputSchema,
  annotations,
}))

export function getTool(name) {
  return TOOLS_BY_NAME.get(name)
}

export function validateToolArgs(name, rawArgs = {}) {
  const tool = TOOLS_BY_NAME.get(name)
  if (!tool) {
    throw makeTaggedError('Unknown tool: ' + name, 'ERR_UNKNOWN_TOOL')
  }
  if (!isPlainObject(rawArgs)) {
    throw makeTaggedError('Tool arguments must be an object', 'ERR_INVALID_ARGUMENTS')
  }
  const validated = validateAgainstSchema(rawArgs, tool.inputSchema, name)
  return typeof tool.validateHook === 'function' ? tool.validateHook(validated) : validated
}

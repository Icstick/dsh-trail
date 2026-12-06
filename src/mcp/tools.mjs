// MCP tool schemas, runtime argument validation, and SDK/Doctor handlers for dsh-trail.
import { runDoctor as defaultRunDoctor } from '../cli/doctor.mjs'
import { titleOf } from '../render/text.mjs'
import { cleanInline } from '../render/text-utils.mjs'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function makeTaggedError(message, code, extra = {}) {
  const err = new Error(message)
  err.code = code
  return Object.assign(err, extra)
}

function assertAllowedKeys(obj, allowed, toolName) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw makeTaggedError(
        `${toolName}: unexpected argument "${key}"`,
        'ERR_INVALID_ARGUMENTS',
      )
    }
  }
}

function assertNonEmptyString(val, label) {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw makeTaggedError(`${label} must be a non-empty string`, 'ERR_INVALID_ARGUMENTS')
  }
  return val
}

function assertBooleanOpt(val, fallback, label) {
  if (val === undefined) return fallback
  if (typeof val !== 'boolean') {
    throw makeTaggedError(`${label} must be a boolean`, 'ERR_INVALID_ARGUMENTS')
  }
  return val
}

function assertIntRangeOpt(val, fallback, min, max, label) {
  if (val === undefined) return fallback
  if (!Number.isInteger(val) || val < min || val > max) {
    throw makeTaggedError(
      `${label} must be an integer between ${min} and ${max}`,
      'ERR_INVALID_ARGUMENTS',
    )
  }
  return val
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
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeSubagents: {
          type: 'boolean',
          description: 'Include subagent sessions in results (default false).',
        },
      },
    },
    validate(raw) {
      assertAllowedKeys(raw, ['includeSubagents'], 'list_sessions')
      return {
        includeSubagents: assertBooleanOpt(raw.includeSubagents, false, 'list_sessions.includeSubagents'),
      }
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
          description: 'Maximum events to return (default 50).',
        },
        beforeSeq: {
          type: 'integer',
          minimum: 0,
          description: 'Fetch older events with seq < beforeSeq via session/page.',
        },
        includeTools: {
          type: 'boolean',
          description: 'Include tool/call and tool/ptc-dispatch events (default true).',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: 60000,
          description: 'Snapshot read timeout in ms (default 10000).',
        },
      },
    },
    validate(raw) {
      assertAllowedKeys(
        raw,
        ['sessionId', 'maxMessages', 'beforeSeq', 'includeTools', 'timeoutMs'],
        'read_session',
      )
      const sessionId = assertNonEmptyString(raw.sessionId, 'read_session.sessionId')
      const maxMessages = assertIntRangeOpt(raw.maxMessages, 50, 1, 2000, 'read_session.maxMessages')
      const beforeSeq = raw.beforeSeq === undefined
        ? undefined
        : assertIntRangeOpt(raw.beforeSeq, 0, 0, Number.MAX_SAFE_INTEGER, 'read_session.beforeSeq')
      const includeTools = assertBooleanOpt(raw.includeTools, true, 'read_session.includeTools')
      const timeoutMs = assertIntRangeOpt(raw.timeoutMs, 10000, 100, 60000, 'read_session.timeoutMs')
      return { sessionId, maxMessages, beforeSeq, includeTools, timeoutMs }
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
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        includeState: {
          type: 'boolean',
          description: 'Query session/state pendingInput (default true).',
        },
        includeStream: {
          type: 'boolean',
          description: 'Include $events stream pending items (default true).',
        },
        settleMs: {
          type: 'integer',
          minimum: 0,
          maximum: 10000,
          description: 'Time in ms to wait for $events waterfall settlement (default 50).',
        },
      },
    },
    validate(raw) {
      assertAllowedKeys(raw, ['sessionId', 'includeState', 'includeStream', 'settleMs'], 'list_pending')
      return {
        sessionId: assertNonEmptyString(raw.sessionId, 'list_pending.sessionId'),
        includeState: assertBooleanOpt(raw.includeState, true, 'list_pending.includeState'),
        includeStream: assertBooleanOpt(raw.includeStream, true, 'list_pending.includeStream'),
        settleMs: assertIntRangeOpt(raw.settleMs, 50, 0, 10000, 'list_pending.settleMs'),
      }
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
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string', minLength: 1, description: 'Target session ID.' },
        includeTools: {
          type: 'boolean',
          description: 'Include tool calls/results in Markdown output (default false).',
        },
        maxMessages: {
          type: 'integer',
          minimum: 1,
          maximum: 5000,
          description: 'Maximum messages to include in export (default 2000).',
        },
      },
    },
    validate(raw) {
      assertAllowedKeys(raw, ['sessionId', 'includeTools', 'maxMessages'], 'export_markdown')
      return {
        sessionId: assertNonEmptyString(raw.sessionId, 'export_markdown.sessionId'),
        includeTools: assertBooleanOpt(raw.includeTools, false, 'export_markdown.includeTools'),
        maxMessages: assertIntRangeOpt(raw.maxMessages, 2000, 1, 5000, 'export_markdown.maxMessages'),
      }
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
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        host: { type: 'string', minLength: 1, description: 'Check a specific [[hosts]] entry by name.' },
        allHosts: { type: 'boolean', description: 'Check all configured [[hosts]] entries.' },
        verbose: { type: 'boolean', description: 'Include verbose diagnostic details.' },
      },
    },
    validate(raw) {
      assertAllowedKeys(raw, ['host', 'allHosts', 'verbose'], 'doctor')
      const host = raw.host === undefined ? undefined : assertNonEmptyString(raw.host, 'doctor.host')
      const allHosts = assertBooleanOpt(raw.allHosts, false, 'doctor.allHosts')
      const verbose = assertBooleanOpt(raw.verbose, false, 'doctor.verbose')
      return { host, allHosts, verbose }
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
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cwd: { type: 'string', minLength: 1, description: 'Working directory for the new session.' },
        workspaceId: { type: 'string', minLength: 1, description: 'Workspace ID for the new session.' },
      },
    },
    validate(raw) {
      assertAllowedKeys(raw, ['cwd', 'workspaceId'], 'create_session')
      const cwd = raw.cwd === undefined ? undefined : assertNonEmptyString(raw.cwd, 'create_session.cwd')
      const workspaceId = raw.workspaceId === undefined
        ? undefined
        : assertNonEmptyString(raw.workspaceId, 'create_session.workspaceId')
      if (cwd !== undefined && workspaceId !== undefined) {
        throw makeTaggedError(
          'create_session cannot specify both cwd and workspaceId',
          'ERR_INVALID_ARGUMENTS',
        )
      }
      return { cwd, workspaceId }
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
          description: 'Delivery mode ("queue" or "steer", default "queue").',
        },
        wait: {
          type: 'boolean',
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
          description: 'Cancel the running turn if wait=true times out (default false).',
        },
        pendingBehavior: {
          type: 'string',
          enum: ['return', 'reject'],
          description: 'Behavior if a pending request occurs while wait=true (default "return").',
        },
      },
    },
    validate(raw) {
      assertAllowedKeys(
        raw,
        ['sessionId', 'text', 'mode', 'wait', 'timeoutMs', 'cancelOnTimeout', 'pendingBehavior'],
        'send_prompt',
      )
      const sessionId = assertNonEmptyString(raw.sessionId, 'send_prompt.sessionId')
      const text = assertNonEmptyString(raw.text, 'send_prompt.text')
      const mode = raw.mode === undefined ? 'queue' : raw.mode
      if (mode !== 'queue' && mode !== 'steer') {
        throw makeTaggedError('send_prompt.mode must be "queue" or "steer"', 'ERR_INVALID_ARGUMENTS')
      }
      const wait = assertBooleanOpt(raw.wait, false, 'send_prompt.wait')
      const timeoutMs = raw.timeoutMs === undefined
        ? undefined
        : assertIntRangeOpt(raw.timeoutMs, 30000, 100, 600000, 'send_prompt.timeoutMs')
      const cancelOnTimeout = assertBooleanOpt(raw.cancelOnTimeout, false, 'send_prompt.cancelOnTimeout')
      const pendingBehavior = raw.pendingBehavior === undefined ? 'return' : raw.pendingBehavior
      if (pendingBehavior !== 'return' && pendingBehavior !== 'reject') {
        throw makeTaggedError(
          'send_prompt.pendingBehavior must be "return" or "reject"',
          'ERR_INVALID_ARGUMENTS',
        )
      }
      return { sessionId, text, mode, wait, timeoutMs, cancelOnTimeout, pendingBehavior }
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
    validate(raw) {
      assertAllowedKeys(
        raw,
        ['sessionId', 'requestId', 'decision', 'answers', 'kind', 'clientId'],
        'answer_pending',
      )
      const sessionId = assertNonEmptyString(raw.sessionId, 'answer_pending.sessionId')
      const requestId = assertNonEmptyString(raw.requestId, 'answer_pending.requestId')
      const clientId = raw.clientId === undefined
        ? undefined
        : assertNonEmptyString(raw.clientId, 'answer_pending.clientId')

      const provided = [
        raw.decision !== undefined ? 'decision' : null,
        raw.answers !== undefined ? 'answers' : null,
        raw.kind !== undefined ? 'kind' : null,
      ].filter(Boolean)

      if (provided.length !== 1) {
        throw makeTaggedError(
          'answer_pending requires exactly one of: decision, answers, or kind',
          'ERR_INVALID_ARGUMENTS',
        )
      }

      if (raw.decision !== undefined) {
        if (raw.decision !== 'allowed-once' && raw.decision !== 'rejected') {
          throw makeTaggedError(
            'answer_pending.decision must be "allowed-once" or "rejected"',
            'ERR_INVALID_ARGUMENTS',
          )
        }
        return { sessionId, requestId, decision: raw.decision, clientId }
      }

      if (raw.kind !== undefined) {
        if (raw.kind !== 'next') {
          throw makeTaggedError('answer_pending.kind must be "next"', 'ERR_INVALID_ARGUMENTS')
        }
        return { sessionId, requestId, kind: 'next', clientId }
      }

      if (!Array.isArray(raw.answers) || raw.answers.length === 0) {
        throw makeTaggedError('answer_pending.answers must be a non-empty array', 'ERR_INVALID_ARGUMENTS')
      }
      const answers = raw.answers.map((entry, idx) => {
        if (!isPlainObject(entry)) {
          throw makeTaggedError(`answer_pending.answers[${idx}] must be an object`, 'ERR_INVALID_ARGUMENTS')
        }
        assertAllowedKeys(entry, ['id', 'selected'], `answer_pending.answers[${idx}]`)
        const id = assertNonEmptyString(entry.id, `answer_pending.answers[${idx}].id`)
        if (
          !Array.isArray(entry.selected)
          || entry.selected.length === 0
          || !entry.selected.every(v => typeof v === 'string')
        ) {
          throw makeTaggedError(
            `answer_pending.answers[${idx}].selected must be a non-empty string array`,
            'ERR_INVALID_ARGUMENTS',
          )
        }
        return { id, selected: [...entry.selected] }
      })
      return { sessionId, requestId, answers, clientId }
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

export const TOOL_DEFINITIONS = TOOL_SPECS.map(({ name, description, inputSchema }) => ({
  name,
  description,
  inputSchema,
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
  return tool.validate(rawArgs)
}

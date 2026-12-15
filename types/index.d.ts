import type { Readable, Writable } from 'node:stream'

// ============================================================================
// Configuration & Host Discovery
// ============================================================================

export type SplitKeysMode = 'tmux' | 'alt'
export type SplitOrientation = 'vertical' | 'horizontal'
export type McpPermission = 'read-only' | 'allow-prompt-and-readwrite'
export type NotifyProtocol = 'auto' | 'osc9' | 'osc777' | 'both' | 'off'
export type ColorCapability = 'none' | 'basic16' | 'ansi256' | 'truecolor'
export type ColorMode =
  | 'auto'
  | ColorCapability
  | '24bit'
  | '256'
  | '16'
  | 'off'
  | 'false'

export type ThemePresetName =
  | 'default'
  | 'dark'
  | 'light'
  | 'mono'
  | 'midnight'
  | 'nord-mist'
  | 'catppuccin-mocha'
  | 'paper-light'
  | 'violet-frost'

/** "auto" asks the terminal for its background at startup (see config.mjs validateTheme). */
export type ThemeName = ThemePresetName | 'auto'

export type ArtPackName =
  | 'default'
  | 'engineering'
  | 'atelier'

export type ContrastLevel = 0.9 | 1 | 1.15

export type StatusBarLayout = 'B' | 'C'
export type ProcessStyle = 1 | 2 | 3
export type LocaleName = 'zh-CN' | 'en'

export interface ThemeOverride {
  preset?: ThemePresetName
  name?: ThemePresetName
  [role: string]: string | undefined
}

export type ThemeInput = ThemeName | ThemeOverride

export type DetailCategory =
  | 'reasoning'
  | 'toolCall'
  | 'toolResult'
  | 'error'
  | 'attachment'
  | 'subagent'
  | 'system'
  | 'job'
  | 'approval'

export type DetailsMap = Partial<Record<DetailCategory, string>>
export type KeybindingMap = Record<string, string | false | null>

export interface HostEntry {
  name?: string
  base?: string
  authority?: string
  cookie_file?: string
  ssh?: string
  ssh_local_port?: number
  ssh_remote_port?: number
  allow_insecure?: boolean
}

export interface ResolvedHostEntry extends HostEntry {
  name?: string
  base: string
  allow_insecure: boolean
}

export interface TrailConfig {
  hosts: ResolvedHostEntry[]
  base: string
  splitKeys: SplitKeysMode
  orientation: SplitOrientation
  theme: ThemeInput
  artPack: ArtPackName
  contrast?: ContrastLevel
  statusBarLayout: StatusBarLayout
  processStyle: ProcessStyle
  showSessionId: boolean
  showBranch: boolean
  showSparkline: boolean
  colorMode: 'auto' | ColorCapability
  syntaxHighlight: boolean
  codeBlockPrefix: boolean
  sidepanelWorkState: boolean
  outerBorder: boolean
  asciiArt: boolean
  bellOnPending: boolean
  bellOnTurnEnd: boolean
  notifyOnBlur?: boolean
  restoreWorkspace?: boolean
  notifyTurnThresholdMs?: number
  notifyProtocol?: NotifyProtocol
  mcpPermission?: McpPermission
  locale?: LocaleName
  details: DetailsMap
  keybindings: KeybindingMap
}

export interface UserPreferences {
  theme?: ThemeInput
  artPack?: ArtPackName
  contrast?: ContrastLevel
  statusBarLayout?: StatusBarLayout
  processStyle?: ProcessStyle
  showSessionId?: boolean
  showBranch?: boolean
  showSparkline?: boolean
  orientation?: SplitOrientation
  splitKeys?: SplitKeysMode
  syntaxHighlight?: boolean
  codeBlockPrefix?: boolean
  sidepanelWorkState?: boolean
  outerBorder?: boolean
  asciiArt?: boolean
  bellOnPending?: boolean
  bellOnTurnEnd?: boolean
  locale?: LocaleName
  details?: {
    system?: string
    [category: string]: string | undefined
  }
}

export interface ProbeHostOptions {
  scan?: boolean
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
  signal?: AbortSignal
}

export interface ConnectOptions {
  signal?: AbortSignal
}

// ============================================================================
// Transport, RPC, Streaming & Connection Management
// ============================================================================

export type RpcClient = <T = unknown>(
  method: string,
  args?: unknown,
  signal?: AbortSignal,
) => Promise<T>

export interface RpcOptions {
  base: string
  cookie?: string | null
  authority?: string
  allowInsecure?: boolean
  onWarning?: ((message: string) => void) | null
  timeoutMs?: number
  maxResponseBytes?: number
}

export interface OpenStreamOptions {
  base: string
  cookie?: string | null
  authority?: string
  allowInsecure?: boolean
  onWarning?: ((message: string) => void) | null
  endpoint: string
  args?: unknown
  signal?: AbortSignal
  maxPayload?: number
  maxInbox?: number
  pingIntervalMs?: number
}

export interface FollowSessionOptions {
  base: string
  cookie?: string | null
  authority?: string
  allowInsecure?: boolean
  onWarning?: ((message: string) => void) | null
  sessionId: string
  maxMessages?: number
  assistantStream?: boolean
  throughSeq?: number | null
  signal?: AbortSignal
  maxPayload?: number
  maxInbox?: number
  pingIntervalMs?: number
}

export type ConnectionStatusState = 'connected' | 'disconnected' | 'auth_failed'

export interface SessionSummary {
  sessionId: string
  origin?: string
  cwd?: string
  workspaceId?: string
  running?: boolean
  createdAt?: number
  updatedAt?: number
  projections?: Record<string, unknown>
  [key: string]: unknown
}

export interface WorkspaceSummary {
  workspaceId?: string
  id?: string
  cwd?: string
  name?: string
  [key: string]: unknown
}

export interface ConnectionStatus {
  state?: ConnectionStatusState | string
  status?: ConnectionStatusState | string
  base?: string
  authority?: string | null
  sourceLabel?: string
  cookieSource?: string
  credentialError?: string | null
  sessions?: SessionSummary[]
  workspaces?: WorkspaceSummary[]
  error?: string | null
  [key: string]: unknown
}

export interface ConnectionManagerOptions {
  config?: Partial<TrailConfig>
  hostEntry?: HostEntry
  hostName?: string
  base?: string
  baseFromEnv?: string | boolean
  explicitProbe?: boolean
  cookieFile?: string
  cookieFromEnv?: string
  cacheRoot?: string
  bootProfile?: string
  bootPort?: number
  bootCommand?: string
  bootTimeoutMs?: number
  allowUnauthenticated?: boolean
  env?: Record<string, string | undefined>
  onWarning?: (message: string) => void
  onStdout?: (message: string) => void
  deps?: Record<string, unknown>
}

export interface ConnectionManager {
  init(options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus | void>
  cleanup?(): void | Promise<void>
  close?(): void | Promise<void>
  checkStatus(options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus>
  reprobe?(options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus>
  refresh?(options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus>
  switchHost?(hostName: string, options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus>
  connectCustomBase?(base: string, options?: Record<string, unknown>): Promise<ConnectionStatus>
  bootLocalHost?(options?: Record<string, unknown>): Promise<ConnectionStatus>
  getStatus?(): ConnectionStatus | null
  readonly base: string | undefined
  readonly authority: string | null | undefined
  readonly cookie?: string | null
  readonly allowInsecure?: boolean
  readonly sourceLabel?: string
  readonly hostEntry?: HostEntry
  readonly cookieFile?: string
  readonly credentialPath?: string | null
  rpc: RpcClient
  followSession: (options: FollowSessionOptions) => AsyncIterable<SessionStreamFrame>
  openStream?: (options: OpenStreamOptions) => AsyncIterable<Record<string, unknown>>
  replayFollow?: (options: FollowSessionOptions) => AsyncIterable<SessionStreamFrame>
}

// ============================================================================
// Session Store, Pending Queue & Markdown Export
// ============================================================================

export interface SessionHeader {
  id?: string
  title?: string
  cwd?: string
  version?: number
  [key: string]: unknown
}

export interface SessionProjections {
  title?: string | { title?: string; text?: string }
  values?: Record<string, unknown>
  [key: string]: unknown
}

export interface SessionEvent {
  type: string
  seq?: number
  time?: number
  data?: Record<string, unknown>
  [key: string]: unknown
}

export interface SessionSnapshotFrame {
  type: 'snapshot'
  header?: SessionHeader | null
  projections?: SessionProjections | null
  cursor?: number
  hasMore?: boolean
  records?: Array<{ event?: SessionEvent } | SessionEvent>
  assistantStream?: boolean
  [key: string]: unknown
}

export interface SessionEventFrame {
  type: 'event'
  event: SessionEvent
  seq?: number
  [key: string]: unknown
}

export interface SessionAssistantStreamFrame {
  type: 'assistant-stream'
  seq?: number
  frame: {
    type?: 'start' | 'chunk' | 'end' | string
    attemptId?: string
    turn?: number
    step?: number
    chunk?: {
      type?: 'text-delta' | 'reasoning-delta' | string
      text?: string
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  [key: string]: unknown
}

export type SessionStreamFrame =
  | SessionSnapshotFrame
  | SessionEventFrame
  | SessionAssistantStreamFrame
  | { type: string; seq?: number; [key: string]: unknown }

export interface StreamingEntry {
  attemptId: string
  turn?: number
  step?: number
  text: string
  reasoning: string
  done: boolean
  startedAt?: number | null
  updatedAt?: number | null
  endedAt?: number | null
  streamChars?: number
}

export interface IngestOutcome {
  kind: 'snapshot' | 'event' | 'duplicate' | 'assistant-stream' | 'unknown'
  added?: number
  total?: number
  trimmed?: number[]
  event?: SessionEvent
  inner?: Record<string, unknown>
  entry?: StreamingEntry
  frame?: unknown
}

export interface CreateSessionStateOptions {
  maxEvents?: number
  maxStreaming?: number
  maxStreamChars?: number
  now?: () => number
}

export interface SessionState {
  readonly events: SessionEvent[]
  readonly openCursor: number
  readonly header: SessionHeader | null
  readonly projections: SessionProjections | null
  readonly cursor: number
  readonly hasMore: boolean
  readonly streaming: Map<string, StreamingEntry>
  setHasMore(value: boolean): void
  trimIfNeeded(options?: { scroll?: number; maxEvents?: number }): number[]
  prepend(records: Iterable<SessionEvent>): number
  ingest(frame: SessionStreamFrame, options?: { canTrim?: boolean; maxEvents?: number }): IngestOutcome
}

export interface PendingQuestionOption {
  label: string
  description?: string
  [key: string]: unknown
}

export interface PendingQuestion {
  id: string
  question: string
  options?: PendingQuestionOption[]
  [key: string]: unknown
}

export interface WaterfallFrame {
  type?: 'waterfall' | string
  eventId: string
  agentId: string
  event: string
  request?: {
    toolName?: string
    callId?: string
    reason?: string
    displayReason?: { zh?: string; en?: string }
    questions?: PendingQuestion[]
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface PendingItem {
  eventId: string
  agentId: string
  event: string
  questions: PendingQuestion[]
  request: Record<string, unknown>
  selected: Set<string>
  answered: boolean
}

export interface PendingQueue {
  readonly items: PendingItem[]
  readonly first: PendingItem | undefined
  add(frame: WaterfallFrame): boolean
  remove(eventId: string): boolean
  clear(): number
}

export interface FormatSessionMarkdownOptions {
  sessionId?: string
  includeTools?: boolean
  exportedAt?: Date | string
}

// ============================================================================
// High-Level SDK Client (`createClient`) & M1 Interfaces
// ============================================================================

export interface CreateClientOptions extends ConnectionManagerOptions {
  connectionManager?: ConnectionManager | null
}

export interface ListSessionsOptions {
  includeSubagents?: boolean
  signal?: AbortSignal
}

export interface CreateSessionOptions {
  cwd?: string
  workspaceId?: string | null
  signal?: AbortSignal
}

export interface SendPromptOptions {
  mode?: 'queue' | 'steer'
  requestId?: string
  signal?: AbortSignal
}

export interface CancelSessionOptions {
  signal?: AbortSignal
}

export interface FollowSessionClientOptions {
  maxMessages?: number
  throughSeq?: number | null
  assistantStream?: boolean
  /**
   * Default true: replay the daemon cache before the live stream. Pass false for
   * a one-shot read — it needs the connection to expose `followSession`; a
   * connection with only `replayFollow` throws ERR_REPLAY_UNAVAILABLE instead of
   * silently replaying.
   */
  replay?: boolean
  signal?: AbortSignal
}

export type PendingKind = 'approval' | 'question'

export interface PendingRequest {
  requestId: string
  eventId: string
  sessionId: string
  kind: PendingKind
  event: string
  toolName?: string
  callId?: string
  reason?: string
  questions?: PendingQuestion[]
  request: Record<string, unknown>
  source: 'events' | 'state'
}

export interface ListPendingOptions {
  includeState?: boolean
  includeStream?: boolean
  settleMs?: number
  watchMs?: number
  signal?: AbortSignal
}

export type ApprovalDecision = 'allowed-once' | 'rejected'

export interface QuestionAnswerItem {
  id: string
  selected: string[]
}

export type PendingResponseInput =
  | ApprovalDecision
  | { decision: ApprovalDecision }
  | { answers: QuestionAnswerItem[] }
  | { kind: 'next' }

export interface RespondPendingOptions {
  clientId?: string
  signal?: AbortSignal
}

export type PendingOutcome =
  | { kind: 'result'; value: ApprovalDecision | { answers: QuestionAnswerItem[] } }
  | { kind: 'next' }

export interface RespondPendingResult {
  ok: true
  sessionId: string
  requestId: string
  clientId: string
  outcome: PendingOutcome
  result: unknown
}

export type PromptAndWaitPendingBehavior = 'reject' | 'return' | 'callback'

export interface PromptAndWaitPendingHelpers {
  respond: (response: PendingResponseInput) => Promise<RespondPendingResult>
  cancel: () => Promise<unknown>
  signal: AbortSignal
}

export interface PromptAndWaitOptions {
  mode?: 'queue' | 'steer'
  requestId?: string
  timeoutMs?: number | null
  signal?: AbortSignal
  maxMessages?: number
  assistantStream?: boolean
  snapshotFallbackMs?: number
  pendingBehavior?: PromptAndWaitPendingBehavior
  onPending?: (
    pending: PendingRequest,
    helpers: PromptAndWaitPendingHelpers,
  ) => Promise<PendingResponseInput | void> | PendingResponseInput | void
  cancelOnTimeout?: boolean
  cancelOnAbort?: boolean
}

export type PromptAndWaitStatus =
  | 'completed'
  | 'error'
  | 'cancelled'
  | 'pending'
  | 'timed_out'

export interface PromptTurnStats {
  events: number
  toolCalls: number
  steps: number
  deltas: number
  durationMs: number
}

export interface PromptAndWaitResult {
  sessionId: string
  requestId: string
  status: PromptAndWaitStatus
  text: string
  reasoning: string
  turn: number | Record<string, unknown> | null
  seq: number | null
  stats: PromptTurnStats
  pending?: PendingRequest
  error?: string
}

export interface WatchSessionOptions {
  maxMessages?: number
  throughSeq?: number | null
  assistantStream?: boolean
  includeSnapshot?: boolean
  /** Same contract as FollowSessionClientOptions.replay; default true. */
  replay?: boolean
  signal?: AbortSignal
}

export interface SessionWatchSnapshotEvent {
  kind: 'snapshot'
  type: 'snapshot'
  sessionId: string
  seq: number | null
  cursor: number
  hasMore: boolean
  header: SessionHeader | null
  projections: SessionProjections | null
  events: SessionEvent[]
  raw: SessionStreamFrame
}

export interface SessionWatchLocalEvent {
  kind: 'event'
  type: string
  sessionId: string
  seq: number | null
  time: number | null
  data: Record<string, unknown>
  event: SessionEvent
  raw: SessionStreamFrame
}

export interface SessionWatchAssistantStreamEvent {
  kind: 'assistant-stream'
  type: string
  sessionId: string
  seq: number | null
  attemptId: string | null
  turn: number | null
  step: number | null
  streamType: string | null
  chunk: Record<string, unknown> | null
  textDelta: string
  reasoningDelta: string
  frame: Record<string, unknown>
  raw: SessionStreamFrame
}

export interface SessionWatchUnknownEvent {
  kind: 'unknown'
  type: string
  sessionId: string
  seq: number | null
  raw: SessionStreamFrame
}

export type SessionWatchEvent =
  | SessionWatchSnapshotEvent
  | SessionWatchLocalEvent
  | SessionWatchAssistantStreamEvent
  | SessionWatchUnknownEvent

export interface ExportMarkdownOptions {
  includeTools?: boolean
  maxMessages?: number
  exportedAt?: Date | string
  signal?: AbortSignal
}

export interface TrailClient {
  readonly base: string | undefined
  readonly authority: string | null | undefined
  connect(options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus>
  status(options?: ConnectOptions | AbortSignal): Promise<ConnectionStatus>
  rpc: RpcClient
  listSessions(options?: ListSessionsOptions): Promise<SessionSummary[]>
  createSession(options?: CreateSessionOptions): Promise<Record<string, unknown>>
  sendPrompt(sessionId: string, text: string, options?: SendPromptOptions): Promise<Record<string, unknown>>
  cancelSession(sessionId: string, options?: CancelSessionOptions | AbortSignal): Promise<Record<string, unknown>>
  followSession(sessionId: string, options?: FollowSessionClientOptions): AsyncIterable<SessionStreamFrame>
  watchSession(sessionId: string, options?: WatchSessionOptions): AsyncGenerator<SessionWatchEvent, void, undefined>
  listPending(sessionId: string, options?: ListPendingOptions): Promise<PendingRequest[]>
  respondPending(
    sessionId: string,
    requestId: string,
    response: PendingResponseInput,
    options?: RespondPendingOptions,
  ): Promise<RespondPendingResult>
  promptAndWait(sessionId: string, text: string, options?: PromptAndWaitOptions): Promise<PromptAndWaitResult>
  exportMarkdown(sessionId: string, options?: ExportMarkdownOptions): Promise<string>
  close(): Promise<void>
}

// ============================================================================
// Daemon, Cache, UI & Doctor Types
// ============================================================================

export interface ServeOptions {
  sessions: string[]
  follow: (options: {
    sessionId: string
    maxMessages?: number
    throughSeq?: number | null
    signal?: AbortSignal
  }) => AsyncIterable<SessionStreamFrame>
  root: string
  signal?: AbortSignal
  log?: (message: string) => void
  maxMessages?: number
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  compactOnStart?: boolean
  onDone?: (summary: ServeDoneSummary) => void
}

export interface ServeRelayResult {
  sessionId?: string
  gaveUp?: boolean
  [key: string]: unknown
}

export interface ServeDoneSummary {
  allGaveUp: boolean
  anyGaveUp: boolean
  results: ServeRelayResult[]
}

export interface ServeController {
  relays: Array<{ start(): void; stop(): void; done: Promise<ServeRelayResult> }>
  stop(): void
  done: Promise<ServeDoneSummary>
}

export interface CachedFrameEntry {
  type: string
  at?: number
  frame: SessionStreamFrame
  [key: string]: unknown
}

export interface ReadCacheResult {
  frames: CachedFrameEntry[]
  bad: number
  missing: boolean
}

export interface CacheDigest {
  first: number
  last: number
  age: number
  frames: number
  turns: number
  tools: number
  failures: number
}

export interface ReplayFramesResult {
  frames: CachedFrameEntry[]
  bad: number
  missing: boolean
  cursor: number | null
}

export interface ServeStatusReport {
  running: boolean
  hasPidFile: boolean
  pid: number | null
  sessions: string[]
  lines: string[]
}

export interface StopServeResult {
  ok: boolean
  message: string
}

export interface OpenSessionOptions {
  sessionId: string
  secondId?: string
  initialPrompt?: string
  BASE: string
  cookie?: string | null
  authority?: string
  rpc: RpcClient
  config?: Partial<TrailConfig>
  followSession: (options: FollowSessionOptions) => AsyncIterable<SessionStreamFrame>
  openStream: (options: OpenStreamOptions) => AsyncIterable<Record<string, unknown>>
  digest?: string | null
  syntaxHighlight?: boolean
  codeBlockPrefix?: boolean
  sidepanelWorkState?: boolean
  outerBorder?: boolean
  asciiArt?: boolean
  artPack?: ArtPackName
  contrast?: ContrastLevel
  statusBarLayout?: StatusBarLayout
  processStyle?: ProcessStyle
  showSessionId?: boolean
  showBranch?: boolean
  showSparkline?: boolean
  isLocalHost?: boolean
  bellOnPending?: boolean
  bellOnTurnEnd?: boolean
  notifyOnBlur?: boolean
  notifyTurnThresholdMs?: number
  notifyProtocol?: NotifyProtocol
  colorMode?: ColorMode
  env?: Record<string, string | undefined>
  stream?: Writable
  input?: Readable
}

export interface ThemeInstance {
  name: ThemeName
  artPack: ArtPackName
  contrast: ContrastLevel
  capability: ColorCapability
  values: Record<string, string>
  tokens: Record<ColorCapability, Record<string, string>>
  overrides: Record<string, string>
  paint(key: string, text: string): string
}

export interface CreateThemeOptions {
  artPack?: ArtPackName
  contrast?: ContrastLevel
  colorMode?: ColorMode
  capability?: ColorCapability
  env?: Record<string, string | undefined>
  stream?: Writable
}

export type ThemeOptions = CreateThemeOptions

export interface KeymapMatch {
  action: string
  context: string
}

export interface KeymapDescription extends KeymapMatch {
  key: string
}

export interface Keymap {
  resolve(key: string, context?: string): KeymapMatch | null
  spec(action: string): string | null
  label(action: string): string
  describe(context: string): KeymapDescription[]
}

export interface DetailsController {
  readonly values: Record<DetailCategory, string>
  get(category: DetailCategory): string | undefined
  set(category: DetailCategory, level: string): string | null
  describe(): string
}

export interface PromptHistory {
  record(text: string): void
  prev(currentInput?: string): string | null
  next(): string | null
  entries(): string[]
}

export interface DoctorCheck {
  id: string
  category: string
  status: 'ok' | 'warn' | 'fail'
  message: string
  hint?: string
  detail?: string
}

export interface DoctorReport {
  version: string
  runtime: {
    mode: string
    node: string
    platform: string
    arch: string
  }
  targetHost: {
    name: string
    base: string
    viaSsh: boolean
  } | null
  summary: {
    status: 'ok' | 'warn' | 'fail'
    ok: number
    warn: number
    fail: number
  }
  checks: DoctorCheck[]
}

export interface RunDoctorResult {
  exitCode: number
  report: DoctorReport
}

// ============================================================================
// Public Function Exports (`src/api.mjs`)
// ============================================================================

export function createClient(options?: CreateClientOptions): TrailClient
export function loadConfig(filePath?: string): TrailConfig
export function parseConfigText(text: string, filePath?: string): TrailConfig
export function validateConfig(parsed: Record<string, unknown>): TrailConfig
export function resolveHost(config: TrailConfig, name?: string): ResolvedHostEntry
export function saveUserPreferences(prefs?: UserPreferences, filePath?: string): string
export function probeHost(candidates?: string[], options?: ProbeHostOptions): Promise<string | null>
export function sampleConfig(): string
export function createConnectionManager(options?: ConnectionManagerOptions): ConnectionManager
export function createRpc(options: RpcOptions): RpcClient
export function createRpc(
  base: string,
  cookie?: string | null,
  options?: Omit<RpcOptions, 'base' | 'cookie'>,
): RpcClient
export function openStream(options: OpenStreamOptions): AsyncGenerator<Record<string, unknown>, void, undefined>
export function followSession(options: FollowSessionOptions): AsyncGenerator<SessionStreamFrame, void, undefined>
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void>
export function createSessionState(options?: CreateSessionStateOptions): SessionState
export function createPending(options?: { maxItems?: number }): PendingQueue
export function formatSessionMarkdown(state: SessionState, options?: FormatSessionMarkdownOptions): string
export function serve(options: ServeOptions): ServeController
export function readCache(file: string): ReadCacheResult
export function cacheDigest(file: string, now?: number): CacheDigest | null
export function digestLine(digest: CacheDigest | null, now?: number): string | null
export function withReplay(options: {
  follow: (options: FollowSessionOptions) => AsyncIterable<SessionStreamFrame>
  cacheRoot: string
}): (options: FollowSessionOptions) => AsyncGenerator<SessionStreamFrame, void, undefined>
export function readReplayFrames(file: string): ReplayFramesResult
export function inspectServeStatus(cacheRoot: string): Promise<ServeStatusReport>
export function stopServeProcess(cacheRoot: string): Promise<StopServeResult>
export function openSession(options: OpenSessionOptions): Promise<{ action?: string } | void>
export function createTheme(overrides?: ThemeInput, options?: CreateThemeOptions): ThemeInstance
export function createKeymap(overrides?: KeybindingMap): Keymap
export function createDetails(initial?: DetailsMap): DetailsController
export function createPromptHistory(options?: { max?: number }): PromptHistory
export function runDoctor(
  argv?: string[] | Record<string, unknown>,
  deps?: Record<string, unknown>,
): Promise<RunDoctorResult>

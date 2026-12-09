// Types for `dsh-trail/core`: the headless client on its own.
//
// The declarations live in index.d.ts next to everything else; this entry points
// at the subset that the core bundle actually carries, so a consumer of
// `dsh-trail/core` is not promised the daemon and the TUI by accident.
//
// Every name below must exist in index.d.ts. `npm run check:types` (tsc
// --noEmit) fails the build otherwise.
export {
  createClient,
  type CreateClientOptions,
  type ConnectOptions,
  type TrailClient,
  type PromptAndWaitOptions,
  type PromptAndWaitResult,
  type PromptAndWaitPendingBehavior,
  type PromptAndWaitStatus,
  type PromptTurnStats,
  type WatchSessionOptions,
  type SessionWatchEvent,
  type SessionSummary,
  type WorkspaceSummary,
  type SessionHeader,
  type ConnectionStatus,
  type ConnectionManager,
  type PendingRequest,
  type ListPendingOptions,
  type RespondPendingOptions,
  type RespondPendingResult,
  type ExportMarkdownOptions,
} from './index.js'

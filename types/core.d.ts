// Types for `dsh-trail/core`: the headless client on its own.
//
// The declarations live in index.d.ts next to everything else; this entry points
// at the subset that the core bundle actually carries, so a consumer of
// `dsh-trail/core` is not promised the daemon and the TUI by accident.
export {
  createClient,
  type CreateClientOptions,
  type TrailClient,
  type TrailClientResult,
  type PromptAndWaitOptions,
  type PendingBehavior,
  type WatchSessionOptions,
  type WatchFrame,
  type SessionSummary,
  type WorkspaceSummary,
  type SessionHeader,
  type ConnectionStatus,
  type ConnectionManager,
  type PendingItem,
} from './index.js'

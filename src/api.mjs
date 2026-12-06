// The full programmatic surface: the headless client plus the config, connection,
// daemon, UI and CLI entry points, so a caller can drive any part of the product.
// Consumers that only want the client should import `dsh-trail/core` instead —
// this entry deliberately brings the whole TUI with it.
//
// Every import here is re-exported below. An import that is not is dead weight:
// it pulls a module into this entry's static graph while offering the caller
// nothing, and the bundle cannot drop it as cheaply as code that was never
// imported.
import {
  loadConfig,
  parseConfigText,
  validateConfig,
  resolveHost,
  saveUserPreferences,
  probeHost,
  sampleConfig,
} from './config.mjs'
import { createConnectionManager } from './connect/attach.mjs'
import { createRpc } from './connect/rpc.mjs'
import { openStream, followSession } from './connect/stream.mjs'
import { abortableSleep } from './connect/sleep.mjs'
import { createSessionState } from './session/store.mjs'
import { createPending } from './session/pending.mjs'
import { formatSessionMarkdown } from './ui/export-md.mjs'
import { serve } from './daemon/serve.mjs'
import { readCache } from './daemon/cache.mjs'
import { cacheDigest, digestLine } from './daemon/digest.mjs'
import { withReplay, readReplayFrames } from './daemon/replay.mjs'
import { inspectServeStatus, stopServeProcess } from './daemon/control.mjs'
import { openSession } from './ui/session-view.mjs'
import { createTheme } from './ui/theme.mjs'
import { createKeymap } from './ui/keymap.mjs'
import { createDetails } from './ui/detail.mjs'
import { createPromptHistory } from './ui/prompt-history.mjs'
import { runDoctor } from './cli/doctor.mjs'

export {
  loadConfig,
  parseConfigText,
  validateConfig,
  resolveHost,
  saveUserPreferences,
  probeHost,
  sampleConfig,
  createConnectionManager,
  createRpc,
  openStream,
  followSession,
  abortableSleep,
  createSessionState,
  createPending,
  formatSessionMarkdown,
  serve,
  readCache,
  cacheDigest,
  digestLine,
  withReplay,
  readReplayFrames,
  inspectServeStatus,
  stopServeProcess,
  openSession,
  createTheme,
  createKeymap,
  createDetails,
  createPromptHistory,
  runDoctor,
}

export { createClient } from './core/client.mjs'

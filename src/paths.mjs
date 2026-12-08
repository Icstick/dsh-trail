// Where dsh-trail keeps its state. A leaf on purpose: config.mjs, the connect
// layer and the daemon all need these paths, and putting them in config.mjs made
// every one of them pull the whole config surface (and its UI enums) in.
//
// Functions, not constants: config.mjs re-derives its exported CONFIG_* on every
// module load, and the test suite busts that cache with a query string to check
// that the environment is honoured. A module-level constant here would be frozen
// by the first import and silently stop tracking the environment.
import os from 'node:os'
import path from 'node:path'

export function configDir() {
  return path.join(os.homedir(), '.dsh-trail')
}

/**
 * DSH_TRAIL_CONFIG overrides the file, for tests and for several setups side by
 * side. The old DSH_TUI_CONFIG name is still honoured so existing setups and
 * scripts keep working.
 */
export function configFile() {
  return process.env.DSH_TRAIL_CONFIG
    ?? process.env.DSH_TUI_CONFIG
    ?? path.join(configDir(), 'config.toml')
}

/**
 * Where `serve` keeps the frame cache, one file per Session. Overridable so a
 * test (and a second setup) never writes into the reader's own cache.
 */
export function cacheDir() {
  return process.env.DSH_TRAIL_CACHE ?? path.join(configDir(), 'cache')
}

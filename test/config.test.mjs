import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'

// config.mjs reads the environment at import time, so each case imports a fresh
// copy by busting the module cache with a query string.
const load = async () => {
  const url = new URL('../src/config.mjs', import.meta.url)
  url.search = '?t=' + Math.random()
  return import(url.href)
}

test('the default config path lives under ~/.dsh-trail', async () => {
  delete process.env.DSH_TRAIL_CONFIG
  delete process.env.DSH_TUI_CONFIG
  const config = await load()
  assert.equal(config.CONFIG_DIR, path.join(os.homedir(), '.dsh-trail'))
  assert.equal(config.CONFIG_FILE, path.join(os.homedir(), '.dsh-trail', 'config.toml'))
})

test('DSH_TRAIL_CONFIG overrides the file', async () => {
  process.env.DSH_TRAIL_CONFIG = 'C:\\tmp\\custom.toml'
  delete process.env.DSH_TUI_CONFIG
  const config = await load()
  assert.equal(config.CONFIG_FILE, 'C:\\tmp\\custom.toml')
  delete process.env.DSH_TRAIL_CONFIG
})

test('the legacy DSH_TUI_CONFIG name is still honoured', async () => {
  delete process.env.DSH_TRAIL_CONFIG
  process.env.DSH_TUI_CONFIG = 'C:\\tmp\\legacy.toml'
  const config = await load()
  assert.equal(config.CONFIG_FILE, 'C:\\tmp\\legacy.toml')
  delete process.env.DSH_TUI_CONFIG
})

test('the new name wins when both are set', async () => {
  process.env.DSH_TRAIL_CONFIG = 'C:\\tmp\\new.toml'
  process.env.DSH_TUI_CONFIG = 'C:\\tmp\\old.toml'
  const config = await load()
  assert.equal(config.CONFIG_FILE, 'C:\\tmp\\new.toml')
  delete process.env.DSH_TRAIL_CONFIG
  delete process.env.DSH_TUI_CONFIG
})

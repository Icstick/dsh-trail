import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-theme-'))
const file = path.join(dir, 'config.toml')
fs.writeFileSync(file, 'base = "http://127.0.0.1:7624"\ntheme = "light"\n')
process.env.DSH_TRAIL_CONFIG = file
const { loadConfig } = await import('../src/config.mjs')
const config = loadConfig()
console.log('config.theme:', JSON.stringify(config.theme), '| type:', typeof config.theme)
const { createTheme } = await import('../src/ui/theme.mjs')
console.log('resolved assistant:', createTheme(config.theme).values.assistant)
fs.rmSync(dir, { recursive: true, force: true })
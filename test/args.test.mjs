// Direct unit tests for src/cli/args.mjs: value flags, boolean flags, positionals,
// `--` separator, error boundaries, and formatUsage control-char sanitization.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  VALUE_FLAGS,
  BOOLEAN_FLAGS,
  KNOWN_COMMANDS,
  parseArgs,
  formatUsage,
} from '../src/cli/args.mjs'

test('VALUE_FLAGS, BOOLEAN_FLAGS, and KNOWN_COMMANDS cover expected CLI surface', () => {
  for (const flag of [
    '--config', '--host', '--boot', '--boot-port', '--boot-command', '--boot-timeout',
    '--cookie-file', '--cache-dir', '--max-messages', '--recent', '--session', '--out', '--format',
  ]) {
    assert.equal(VALUE_FLAGS.has(flag), true, `missing VALUE_FLAG ${flag}`)
  }

  for (const flag of [
    '--help', '-h', '--version', '-v', '--probe', '--force', '--status', '--stop',
    '--detach', '--json', '--verbose', '--all-hosts', '--all', '--steer', '--tools',
  ]) {
    assert.equal(BOOLEAN_FLAGS.has(flag), true, `missing BOOLEAN_FLAG ${flag}`)
  }

  for (const cmd of [
    'list', 'tail', 'copy', 'export', 'send', 'open', 'resume',
    'serve', 'cache', 'where', 'init', 'doctor', 'mcp',
  ]) {
    assert.equal(KNOWN_COMMANDS.has(cmd), true, `missing KNOWN_COMMAND ${cmd}`)
  }
})

test('parseArgs parses all value flags with space-separated and = syntax', () => {
  const spaceSample = [
    '--config', '/tmp/cfg.toml',
    '--host', 'prod',
    '--boot', 'work',
    '--boot-port', '13975',
    '--boot-command', '/usr/local/bin/dsh',
    '--boot-timeout', '45',
    '--cookie-file', '/tmp/cookie.txt',
    '--cache-dir', '/tmp/cache',
    '--max-messages', '120',
    '--recent', '3',
    '--session', 's1',
    '--session', 's2',
    '--out', '/tmp/out.json',
    '--format', 'json',
  ]
  const parsedSpace = parseArgs(spaceSample)
  assert.equal(parsedSpace.flag('--config'), '/tmp/cfg.toml')
  assert.equal(parsedSpace.flag('--host'), 'prod')
  assert.equal(parsedSpace.flag('--boot'), 'work')
  assert.equal(parsedSpace.flag('--boot-port'), '13975')
  assert.equal(parsedSpace.flag('--boot-command'), '/usr/local/bin/dsh')
  assert.equal(parsedSpace.flag('--boot-timeout'), '45')
  assert.equal(parsedSpace.flag('--cookie-file'), '/tmp/cookie.txt')
  assert.equal(parsedSpace.flag('--cache-dir'), '/tmp/cache')
  assert.equal(parsedSpace.flag('--max-messages'), '120')
  assert.equal(parsedSpace.flag('--recent'), '3')
  assert.equal(parsedSpace.flag('--session'), 's2')
  assert.deepEqual(parsedSpace.flags('--session'), ['s1', 's2'])
  assert.equal(parsedSpace.flag('--out'), '/tmp/out.json')
  assert.equal(parsedSpace.flag('--format'), 'json')
  assert.deepEqual(parsedSpace.flags('--missing'), [])
  assert.equal(parsedSpace.flag('--missing'), undefined)

  const eqSample = [
    '--config=a.toml',
    '--host=alpha',
    '--boot=dev',
    '--boot-port=3080',
    '--boot-command=dsh.exe',
    '--boot-timeout=15',
    '--cookie-file=c.txt',
    '--cache-dir=cache',
    '--max-messages=50',
    '--recent=2',
    '--session=x1',
    '--session=x2',
    '--out=dump.md',
    '--format=md',
  ]
  const parsedEq = parseArgs(eqSample)
  assert.equal(parsedEq.flag('--config'), 'a.toml')
  assert.equal(parsedEq.flag('--host'), 'alpha')
  assert.equal(parsedEq.flag('--boot'), 'dev')
  assert.equal(parsedEq.flag('--boot-port'), '3080')
  assert.equal(parsedEq.flag('--boot-command'), 'dsh.exe')
  assert.equal(parsedEq.flag('--boot-timeout'), '15')
  assert.equal(parsedEq.flag('--cookie-file'), 'c.txt')
  assert.equal(parsedEq.flag('--cache-dir'), 'cache')
  assert.equal(parsedEq.flag('--max-messages'), '50')
  assert.equal(parsedEq.flag('--recent'), '2')
  assert.equal(parsedEq.flag('--session'), 'x2')
  assert.deepEqual(parsedEq.flags('--session'), ['x1', 'x2'])
  assert.equal(parsedEq.flag('--out'), 'dump.md')
  assert.equal(parsedEq.flag('--format'), 'md')
})

test('parseArgs parses all boolean flags, mixed positionals, and -- literal boundary', () => {
  const allBools = [...BOOLEAN_FLAGS]
  const parsedBools = parseArgs(allBools)
  for (const b of allBools) {
    assert.equal(parsedBools.hasFlag(b), true, `expected hasFlag(${b})`)
  }
  assert.equal(parsedBools.hasFlag('--not-set'), false)

  const mixed = parseArgs([
    '--host', 'remote',
    'send',
    'sess-1',
    '--steer',
    'hello world',
    '--json',
    '--',
    '--help',
    '--format=bad',
    '-x',
  ])
  assert.equal(mixed.flag('--host'), 'remote')
  assert.equal(mixed.hasFlag('--steer'), true)
  assert.equal(mixed.hasFlag('--json'), true)
  assert.equal(mixed.hasFlag('--help'), false)
  assert.deepEqual(mixed.positional, ['send', 'sess-1', 'hello world', '--help', '--format=bad', '-x'])
})

test('parseArgs rejects missing values, boolean assignments, and unknown options', () => {
  assert.throws(() => parseArgs(['--host']), /参数 --host 缺少值/)
  assert.throws(() => parseArgs(['--format=']), /参数 --format 缺少值/)
  assert.throws(() => parseArgs(['--config', '--json']), /参数 --config 缺少值（收到 --json）/)
  assert.throws(() => parseArgs(['--boot', '--host']), /参数 --boot 缺少值（收到 --host）/)
  assert.throws(() => parseArgs(['--out', '--']), /参数 --out 缺少值（收到 --）/)

  assert.throws(() => parseArgs(['--json=true']), /布尔参数 --json 不接受赋值/)
  assert.throws(() => parseArgs(['--probe=1']), /布尔参数 --probe 不接受赋值/)

  assert.throws(() => parseArgs(['--unknown-flag']), /未知参数：--unknown-flag/)
  assert.throws(() => parseArgs(['--unknown=val']), /未知参数：--unknown/)
  assert.throws(() => parseArgs(['-z']), /未知参数：-z/)
})

test('formatUsage includes version, key options/commands, and sanitizes baseDisplay', () => {
  const lines = formatUsage('0.5.6', 'http://127.0.0.1:3080\x1b[31m\x1b]2;pwn\x07\nnext')
  assert.equal(lines[0], 'dsh-trail 0.5.6 — DSH 终端客户端')
  const joined = lines.join('\n')
  assert.match(joined, /--format <md\|html\|json>/)
  assert.match(joined, /--cookie-file <path>/)
  assert.match(joined, /--boot <profile>/)
  assert.match(joined, /dsh-trail mcp/)

  const last = lines[lines.length - 1]
  assert.equal(last.includes('\x1b'), false)
  assert.equal(last.includes('\x07'), false)
  assert.equal(last.includes('\n'), false)
  assert.match(last, /^当前 Host：http:\/\/127\.0\.0\.1:3080/)
})

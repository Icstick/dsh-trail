// Defensive YAML parsing, key zeroing, cookie-file validation, and POSIX
// permission warning tests for credentials.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac } from 'node:crypto'
import { signCookie, signCookieFromFile } from '../src/connect/credentials.mjs'

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trail-cred-'))
}

test('UT-SEC-14: signCookie parses scoped browser-session secret and produces verifiable HMAC cookie', async t => {
  const dir = makeTempDir()
  const prev = process.env.DSH_HOME
  t.after(() => {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.env.DSH_HOME = dir

  const rawSecret = Buffer.alloc(32, 0xab)
  const token = b64url(rawSecret)
  const credPath = path.join(dir, '.credentials.yaml')

  for (const yamlText of [
    `browser-session:\n  secret: ${token}\n`,
    `browser-session:\r\n  nested:\r\n    secret: wrong\r\n  secret: "${token}" # inline comment\r\n`,
    `browser-session:\n  secret: '${token}'\n`,
  ]) {
    fs.writeFileSync(credPath, yamlText, 'utf8')
    const cookie = signCookie('127.0.0.1:2830', 1, { platform: 'win32' })
    const [nameVal, rest] = cookie.split('=')
    assert.match(nameVal, /^dsh-auth-/)
    const [ver, body, sig] = rest.split('.')
    assert.equal(ver, 'v1')
    const expectedSig = b64url(createHmac('sha256', rawSecret).update(body).digest())
    assert.equal(sig, expectedSig)
  }
})

test('UT-SEC-14: signCookie rejects cross-section secret leakage and short secrets', async t => {
  const dir = makeTempDir()
  const prev = process.env.DSH_HOME
  t.after(() => {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.env.DSH_HOME = dir
  const credPath = path.join(dir, '.credentials.yaml')

  const validToken = b64url(Buffer.alloc(32, 0x22))
  const otherToken = b64url(Buffer.alloc(32, 0x99))

  // Real DSH block YAML & flow-mapping YAML formats (under records.client-connection/browser-session)
  for (const dshYaml of [
    `version: 1\nrecords:\n  client-connection/browser-session:\n    kind: browser-session\n    payload:\n      version: 1\n      secret: ${validToken}\n`,
    `version: 1\nrecords:\n  {\n    client-connection/browser-session:\n      {\n        kind: browser-session,\n        payload: { version: 1, secret: ${validToken} }\n      },\n    client-remote-connection/browser-session:\n      {\n        kind: browser-session,\n        payload: { version: 1, secret: ${otherToken} }\n      }\n  }\n`,
  ]) {
    fs.writeFileSync(credPath, dshYaml, 'utf8')
    const cookie = signCookie('127.0.0.1:3080', 1, { platform: 'win32' })
    const [, rest] = cookie.split('=')
    const [, body, sig] = rest.split('.')
    const expectedSig = b64url(createHmac('sha256', Buffer.alloc(32, 0x22)).update(body).digest())
    assert.equal(sig, expectedSig)
  }

  fs.writeFileSync(
    credPath,
    `records:\n  {\n    client-connection/browser-session:\n      {\n        kind: browser-session\n      },\n    client-remote-connection/browser-session:\n      {\n        kind: browser-session,\n        payload: { version: 1, secret: ${otherToken} }\n      }\n  }\n`,
    'utf8',
  )
  assert.throws(
    () => signCookie('127.0.0.1:3080', 1, { platform: 'win32' }),
    /no client-connection\/browser-session secret/,
  )

  fs.writeFileSync(
    credPath,
    `browser-session:\n  cookie-name: dsh-auth\nother-section:\n  secret: ${validToken}\n`,
    'utf8',
  )
  assert.throws(
    () => signCookie('127.0.0.1:2830', 1, { platform: 'win32' }),
    /no client-connection\/browser-session secret/,
  )

  const shortToken = b64url(Buffer.alloc(8, 0x33))
  fs.writeFileSync(credPath, `browser-session:\n  secret: ${shortToken}\n`, 'utf8')
  assert.throws(
    () => signCookie('127.0.0.1:2830', 1, { platform: 'win32' }),
    /too short/,
  )
})

test('UT-SEC-14: signCookieFromFile rejects empty files and control characters, and warns on permissive POSIX modes', async t => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const goodFile = path.join(dir, 'good.cookie')
  fs.writeFileSync(goodFile, 'dsh-auth-test=v1.abc.def\r\n', 'utf8')
  assert.equal(signCookieFromFile(goodFile, { platform: 'win32' }), 'dsh-auth-test=v1.abc.def')

  const emptyFile = path.join(dir, 'empty.cookie')
  fs.writeFileSync(emptyFile, '   \r\n\t  ', 'utf8')
  assert.throws(() => signCookieFromFile(emptyFile, { platform: 'win32' }), /empty/)

  for (const badContent of ['a=1\nb=2', 'a=1\rb=2', 'a=1\x00b=2', 'a=1\tb=2']) {
    const badFile = path.join(dir, 'bad.cookie')
    fs.writeFileSync(badFile, badContent, 'utf8')
    assert.throws(() => signCookieFromFile(badFile, { platform: 'win32' }), /control characters/)
  }

  const warnings = []
  signCookieFromFile(goodFile, {
    platform: 'linux',
    statSync: () => ({ mode: 0o100644 }),
    onWarning: msg => warnings.push(msg),
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /644.*0600/)

  const quietWarnings = []
  signCookieFromFile(goodFile, {
    platform: 'linux',
    statSync: () => ({ mode: 0o100600 }),
    onWarning: msg => quietWarnings.push(msg),
  })
  assert.equal(quietWarnings.length, 0)

  const prevHome = process.env.DSH_HOME
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  })
  process.env.DSH_HOME = dir
  fs.writeFileSync(path.join(dir, '.credentials.yaml'), `browser-session:\n  secret: ${b64url(Buffer.alloc(32, 0x44))}\n`, 'utf8')
  const signWarnings = []
  signCookie('127.0.0.1:2830', 1, {
    platform: 'linux',
    statSync: () => ({ mode: 0o100644 }),
    onWarning: msg => signWarnings.push(msg),
  })
  assert.equal(signWarnings.length, 1)
  assert.match(signWarnings[0], /644.*0600/)
})

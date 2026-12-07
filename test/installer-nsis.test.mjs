import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The Windows installer writes HKCU\Environment\Path and has to keep the
// value's registry type; these assertions guard the pieces that make that
// possible. They live here rather than in prod-dist.test.mjs so a change to
// the installer does not collide with unrelated work on that file.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NSI = path.join(ROOT, 'deploy', 'windows', 'dsh-trail.nsi')

const readCode = () => {
  const raw = fs.readFileSync(NSI, 'utf8')
  assert.equal(raw.includes('\r\n'), false, 'dsh-trail.nsi must use LF line endings')
  return raw
    .split('\n')
    .filter(line => { const t = line.trim(); return t !== '' && t.startsWith(';') === false })
    .join('\n')
}

test('NSIS reads HKCU\\Environment\\Path through the subkey, not the HKCU root', () => {
  const nsi = readCode()
  // A probe against the HKCU root returns ERROR_FILE_NOT_FOUND every time, the
  // value type is never established, and PATH is then silently left alone: the
  // installer would appear to succeed while changing nothing.
  //
  // Two shapes satisfy this: RegGetValueW with an explicit "Environment" subkey,
  // or RegOpenKeyExW followed by RegQueryValueExW on the opened handle. The
  // assertion pins the subkey, not the API — rewriting the probe from one shape
  // to the other must not turn this test red.
  const viaGetValue = nsi.includes('ADVAPI32::RegGetValueW(p $R0, t "Environment", t "Path"')
  const viaOpenKey = nsi.includes('ADVAPI32::RegOpenKeyExW(p $R0, t $9, i 0, i 0x20019, *p .R7) i .R8')
  assert.ok(viaGetValue || viaOpenKey, 'the type probe must go through the Environment subkey, not the HKCU root')
  assert.equal(
    /ADVAPI32::RegGetValueW\(p \$R0, p 0,/u.test(nsi),
    false,
    'must not ask RegGetValueW for Path straight off the HKCU root',
  )
  if (viaOpenKey) {
    assert.ok(
      nsi.includes('ADVAPI32::RegQueryValueExW(p $R7,'),
      'the type probe must query Path through the opened Environment key',
    )
    assert.ok(nsi.includes('ADVAPI32::RegCloseKey(p $R7)'), 'the opened key has to be closed')
  }
})

test('NSIS System::Call results land in NSIS variables, not plugin registers', () => {
  const nsi = readCode()
  // r0..r3 are System plugin registers; $R0..$R3 are NSIS variables. Mixing
  // them makes the return code land somewhere the script never reads, so every
  // branch silently takes the wrong arm.
  assert.equal(
    /\*[ipt]0?\.?r[0-9]/u.test(nsi),
    false,
    'System::Call must write results into NSIS variables ($R0..), not plugin registers (r0..)',
  )
})

test('NSIS tests PATH membership as a whole segment', () => {
  const nsi = readCode()
  // A plain substring test also matches "...\\dsh-trail-old": the installer
  // would report the entry as present while the real one is missing.
  assert.ok(
    nsi.includes('StrCpy $1 ";$7;"') && nsi.includes('StrCpy $2 ";$INSTDIR;"'),
    'PATH membership must be a whole-segment match',
  )
})

test('NSIS never rewrites PATH with a type it did not prove', () => {
  const nsi = readCode()
  assert.equal(/ReadRegExpandStr/u.test(nsi), false, 'ReadRegExpandStr would write an expanded PATH back')
  assert.match(
    nsi,
    /\$\{If\} \$R9 == \$\{DSHTRAIL_REG_EXPAND_SZ\}\n\s+WriteRegExpandStr HKCU "Environment" "Path"/u,
    'install must keep REG_EXPAND_SZ',
  )
  assert.match(
    nsi,
    /\$\{If\} \$R6 == \$\{DSHTRAIL_REG_EXPAND_SZ\}\n\s+WriteRegExpandStr HKCU "Environment" "Path"/u,
    'uninstall must keep REG_EXPAND_SZ',
  )
})

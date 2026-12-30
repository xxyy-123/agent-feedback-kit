'use strict'

// Negative controls only. Work on disposable copies, never edit the checkout.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-mutants-'))
const scripts = 'skills/context-guard/scripts'
const mutants = [
  ['hook.cjs', ' || state.hold)', ')', 'unexpected reminder'],
  ['guard.cjs', '      delete state.hold\n      state.changes.push({ op: \'verify\', ids: targets.map(t => t.id), mode: \'manual\', at })', '      state.changes.push({ op: \'verify\', ids: targets.map(t => t.id), mode: \'manual\', at })', 'restore'],
  ['guard.cjs', 'state.status === \'open\' && requirements.length > 0 && pending.length === 0', 'state.status === \'open\' && pending.length === 0', 'audit'],
  ['guard.cjs', '    current.evidence = \'\'', '    current.evidence = current.evidence', 'restore'],
]
try {
  fs.cpSync(__dirname, path.join(base, 'tests/properties'), { recursive: true })
  for (const [file, needle, replacement, expected] of mutants) {
    fs.cpSync(path.join(__dirname, '../..', scripts), path.join(base, scripts), { recursive: true })
    const dst = path.join(base, scripts, file)
    const src = fs.readFileSync(dst, 'utf8')
    assert.equal(src.split(needle).length, 2, 'Update mutation site: ' + needle)
    fs.writeFileSync(dst, src.replace(needle, replacement))
    const result = spawnSync(process.execPath, ['tests/properties/check.cjs'], {
      cwd: base, encoding: 'utf8', timeout: 60000, windowsHide: true,
    })
    assert.equal(result.status, 1, result.error?.message || 'Surviving mutant: ' + needle)
    assert.ok(result.stderr.includes('AssertionError') && result.stderr.includes(expected), result.stderr)
    const trace = result.stderr.split(/\r?\n/).find(line => line.startsWith('Seed '))
    console.log(needle.split('\n')[0], '->', expected, trace || 'after init')
  }
} finally {
  fs.rmSync(base, { recursive: true, force: true })
}

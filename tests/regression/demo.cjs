'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const script = path.resolve(__dirname, '../../skills/failure-review/scripts/review.cjs')

function fixture() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'guard-测试 project-'))
  const write = (file, content) => fs.writeFileSync(path.join(dir, file), content)
  const target = 'paging retains filters'
  const testFile = 'paging.test.cjs'
  const source = 'paging.cjs'
  const checks = `const test = require('node:test')
const assert = require('node:assert/strict')
const page = require('./paging.cjs')
test('page changes', () => assert.equal(page({}, 2).page, 2))
test('paging retains filters', () => assert.equal(page({ paid: true }, 2).paid, true))
`
  const fix = () => write(source, 'module.exports = (filters, page) => ({ ...filters, page })')
  write(source, 'module.exports = (filters, page) => ({ page })')
  write(testFile, checks)
  write('other.test.cjs', "require('node:test')('neighbor', () => {})")
  function invoke(success, ...args) {
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: dir, encoding: 'utf8', env, timeout: 30000, windowsHide: true,
    })
    assert.equal(r.status, success ? 0 : 1, [r.error, r.stdout, r.stderr].join('\n'))
    return success ? JSON.parse(r.stdout) : r.stderr
  }
  return {
    dir, write, target, testFile, source, checks, fix, invoke,
    red: (success = true) => invoke(success, 'red', 'pagination', testFile, target, source),
    green: (success = true) => invoke(success, 'green', 'pagination', testFile),
    suite: (success = true) => invoke(success, 'suite', 'pagination', '--discover'),
    audit: (success = true) => invoke(success, 'audit', 'pagination'),
    clean: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

if (require.main === module) {
  const f = fixture()
  try {
    console.log('1. Run against the broken implementation', f.red())
    f.fix()
    console.log('2. Rerun the unchanged test after the fix', f.green())
    console.log('3. Discover and run the local suite', f.suite())
    console.log('4. Check evidence and file freshness', f.audit())
    f.write(f.source, 'module.exports = () => ({})')
    console.log('5. Source drift rejected:', f.audit(false).trim())
  } finally { f.clean() }
}
module.exports = fixture

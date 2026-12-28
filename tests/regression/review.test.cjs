'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const fixture = require('./demo.cjs')

function scenario(title, run) {
  test(title, () => {
    const f = fixture()
    try { run(f) } finally { f.clean() }
  })
}

scenario('plan reuses an existing test and the same test detects a real recurrence', f => {
  const plan = f.invoke(true, 'plan', 'behavior', 'repeat', f.target, f.testFile, './' + f.testFile)
  assert.equal(plan.route, 'unit-test')
  assert.equal(plan.action, 'review-existing')
  assert.deepEqual(plan.matches, [{ file: f.testFile, line: 5 }])
  assert.equal(fs.existsSync(path.join(f.dir, 'work')), false)
  const broken = fs.readFileSync(path.join(f.dir, f.source), 'utf8')
  f.red()
  f.fix()
  f.green()
  f.suite()
  assert.equal(f.audit().ok, true)
  f.write(f.source, broken)
  const again = f.invoke(true, 'red', 'recur', f.testFile, f.target, f.source)
  assert.equal(again.outcome, 'assertion')
  assert.equal(again.controls, 1)
  assert.equal(fs.readFileSync(path.join(f.dir, f.testFile), 'utf8'), f.checks)
})

scenario('plan distinguishes a one-off, an unknown scope and a missing check', f => {
  const ask = (...args) => f.invoke(true, 'plan', ...args)
  assert.deepEqual(ask('behavior', 'once', 'currency', 'missing'), {
    action: 'task-only', route: null, key: 'currency',
  })
  assert.equal(ask('contract', 'repeat', 'currency').action, 'inspect')
  for (const [kind, route] of Object.entries({
    type: 'type-check', static: 'lint', contract: 'contract-test', operation: 'hook', build: 'ci',
  })) {
    const result = ask(kind, 'repeat', 'currency', '--empty')
    assert.equal(result.route, route)
    assert.equal(result.action, 'candidate')
  }
  assert.equal(ask('convention', 'repeat', 'currency', f.testFile).action, 'manual-review')
  f.write('lint.txt', 'use-order.page-legacy\nuse-orderXpage')
  assert.equal(ask('static', 'repeat', 'use-order.page', 'lint.txt').action, 'candidate')
  f.write('lint.txt', 'use-order.page\n')
  assert.equal(ask('static', 'repeat', 'use-order.page', 'lint.txt').action, 'review-existing')
  assert.match(f.invoke(false, 'plan', 'build', 'repeat', 'key', '../outside'), /inside/)
  assert.match(f.invoke(false, 'plan', 'bad', 'repeat', 'key'), /review.cjs plan/)
  assert.equal(fs.existsSync(path.join(f.dir, 'work')), false)
})

scenario('red, unchanged test, green, discovery and stale implementation', f => {
  assert.equal(f.red().outcome, 'assertion')
  assert.match(f.audit(false), /Missing evidence: green/)
  assert.match(f.green(false), /Production source unchanged/)
  f.fix()
  assert.equal(f.green().outcome, 'pass')
  assert.match(f.audit(false), /Missing evidence: suite/)
  assert.equal(f.suite().passed, 3)
  assert.equal(f.audit().ok, true)
  f.write(f.source, 'module.exports = () => ({})')
  assert.match(f.audit(false), /Stale evidence/)
})

scenario('module errors, unrelated exceptions, skip and todo are not evidence of the bug', f => {
  for (const body of [
    "require('./missing.cjs')",
    f.checks.replace('assert.equal(page({ paid: true }, 2).paid, true)', "require('./missing.cjs')"),
    f.checks.replace("test('paging", "test.skip('paging"),
    f.checks.replace("test('paging", "test.todo('paging"),
    f.checks.replace("test('page changes'", "test.skip('page changes'"),
    f.checks.replace('page({}, 2).page, 2', 'page({}, 2).page, 3'),
  ]) {
    f.write(f.testFile, body)
    f.red(false)
    assert.equal(fs.existsSync(path.join(f.dir, 'work/failure-review/pagination/red.json')), false)
  }
  f.write(f.testFile, f.checks)
  f.fix()
  assert.match(f.red(false), /Expected only/)
})

scenario('rejects test edits, absent suite coverage and stale neighboring checks', f => {
  f.red()
  f.fix()
  f.write(f.testFile, f.checks + '// weakened assertion')
  assert.match(f.green(false), /Stale evidence/)
  f.write(f.testFile, f.checks)
  f.green()
  assert.match(f.invoke(false, 'suite', 'pagination', 'other.test.cjs'), /omits/)
  f.write('other.test.cjs', "require('node:test')('neighbor', () => {throw new Error('broken')})")
  assert.match(f.suite(false), /Expected all/)
  f.write('other.test.cjs', "require('node:test')('neighbor', () => {})")
  f.invoke(true, 'suite', 'pagination', f.testFile, 'other.test.cjs')
  assert.equal(f.audit().mode, 'files')
  f.write('other.test.cjs', '')
  assert.match(f.audit(false), /Stale evidence/)
})

scenario('rejects invalid case ID, overwritten and mismatched receipts', f => {
  assert.match(f.invoke(false, 'red', '../escape', f.testFile, f.target, f.source), /case ID/)
  const { receipt } = f.red()
  assert.match(f.red(false), /already exists/)
  f.fix()
  f.green()
  f.suite()
  const red = JSON.parse(fs.readFileSync(path.join(f.dir, receipt)))
  red.time = 'changed'
  f.write(receipt, JSON.stringify(red))
  assert.match(f.audit(false), /Mismatched/)
})

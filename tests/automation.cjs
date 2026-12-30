'use strict'

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execute, coverage } = require('../skills/context-guard/scripts/guard.cjs')
const { handle } = require('../skills/context-guard/scripts/hook.cjs')
const fixture = require('./regression/demo.cjs')
const f = fixture()
const cwd = process.cwd()
const saved = process.env.AFK_AUTO_INIT
const file = path.join(f.dir, 'work/tasks/guard-a/intent.json')
const op = (cmd, ...args) => execute(cmd, file, args)
const event = (hook_event_name, prompt) => handle({ hook_event_name, session_id: 'a', cwd: f.dir, prompt, source: 'compact' })
const prompt = text => event('UserPromptSubmit', text).hookSpecificOutput?.additionalContext
const read = () => fs.readFileSync(file, 'utf8')

try {
  process.chdir(f.dir)
  delete process.env.AFK_AUTO_INIT
  assert.deepEqual(coverage([{ text: 'limit=23, unpaid=false' }], ['paid', 'limit', 'currency']), { ok: false, missing: ['paid', 'currency'] })
  assert.deepEqual(coverage([{ text: 'paid=null, limit=17' }], ['paid', 'limit']), { ok: true, missing: [] })
  assert.throws(() => coverage([], ['secret=value']), /identifiers/)

  // Without a task file and without AFK_AUTO_INIT=1, hook is completely silent (zero noise).
  const task = '实现分页并测试，必须保留筛选 PRIVATE'
  assert.equal(prompt(task), undefined)
  assert.ok(!fs.existsSync(file))

  // With opt-in AFK_AUTO_INIT=1, short questions and read-only prompts stay silent; complex task auto-inits.
  process.env.AFK_AUTO_INIT = '1'
  assert.equal(prompt('什么是分页？'), undefined)
  assert.equal(prompt('Why is this slow?'), undefined)
  assert.equal(prompt('只读分析测试并保留兼容性'), undefined)
  assert.ok(!fs.existsSync(file))
  assert.match(prompt(task), /记录为空/)
  assert.ok(!read().includes('PRIVATE'))
  assert.equal(op('audit').ok, false)

  op('add', 'R1', '翻页保留筛选')
  op('progress', '已查页码', '检查筛选')
  const old = read()
  assert.match(prompt('保留 paid=null 并修改 limit'), /coverage/)
  assert.match(prompt('为什么不取消筛选？'), /追问/)
  assert.match(prompt('为什么不用组件库？现在只将 limit 改为 23，其他约束保留。'), /追问与变更/)
  assert.match(prompt('把 limit 改为 23。为什么不用组件库？'), /追问与变更/)
  assert.match(prompt('Why no library? Change only limit to 23.'), /追问与变更/)
  assert.match(prompt('改为仅保留付款筛选'), /replace/)
  assert.match(event('SessionStart').hookSpecificOutput.additionalContext, /已压缩恢复[\s\S]*已查页码[\s\S]*检查筛选/)
  assert.equal(read(), old)

  assert.throws(() => op('verify-review', 'R1', '../bad'), /Invalid review/)
  assert.throws(() => op('verify-review', 'R1', 'pagination'))
  assert.equal(read(), old)
  f.red()
  f.fix()
  f.green()
  f.suite()
  const receipt = 'work/failure-review/pagination/red.json'
  const bytes = fs.readFileSync(receipt)
  f.write(receipt, '{}')
  assert.throws(() => op('verify-review', 'R1', 'pagination'), /Review audit failed/)
  f.write(receipt, bytes)
  op('hold', '方案讨论')
  op('verify-review', 'R1', 'pagination')
  assert.equal(op('restore').hold, undefined)
  assert.equal(op('audit').ok, true)
  assert.deepEqual(event('Stop'), {})
  const verified = read()
  assert.throws(() => op('verify', 'R1', 'detached check note'), /reopen/)
  for (const name of [receipt, f.source, f.testFile, 'other.test.cjs']) {
    const previous = fs.readFileSync(name)
    fs.appendFileSync(name, '\n')
    assert.deepEqual(op('audit').pending, ['R1'])
    assert.equal(op('restore').requirements[0].stale, true)
    assert.ok(event('Stop').systemMessage)
    assert.match(prompt('继续'), /回归证据已变化/)
    assert.equal(read(), verified)
    f.write(name, previous)
    assert.equal(op('audit').ok, true)
  }
  op('reopen', 'R1', '改由人工验收')
  assert.equal(op('restore').requirements[0].review, undefined)
  assert.equal(op('audit').ok, false)
  console.log('Guard v2 activation, clarification, recovery, receipt audit and drift checks passed')
} finally {
  if (saved === undefined) delete process.env.AFK_AUTO_INIT
  else process.env.AFK_AUTO_INIT = saved
  process.chdir(cwd)
  f.clean()
}

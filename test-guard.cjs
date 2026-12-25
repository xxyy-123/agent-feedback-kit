'use strict'

// node test-guard.cjs --long runs 100 progress updates in independent processes.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const cli = path.join(__dirname, 'skills/context-guard/scripts/guard.cjs')
const {load} = require(cli)
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'))
const file = path.join(root, '订单 测试.json')
const turns = process.argv.includes('--long') ? 100 : 3

function run(expected, command, ...args) {
  const result = spawnSync(process.execPath, [cli, command, file, ...args], {
    cwd: root, encoding: 'utf8', timeout: 15000
  })
  if (result.error) throw result.error
  assert.equal(result.status, expected, [command, ...args, result.stderr, result.stdout].join(' '))
  return result.stdout
}
function rejectUnchanged(...args) {
  const before = fs.readFileSync(file)
  run(2, ...args)
  assert.deepEqual(fs.readFileSync(file), before)
}
const item = id => load(file).requirements.find(r => r.id === id)
const requirement = '禁止修改数据库结构，保留 API v1 的 /orders 路径。'
const revised = '只允许修改索引，保留 API v1 的 /orders 路径。'
try {
  run(0, 'init')
  run(1, 'audit')
  run(0, 'add', 'R1', requirement, '用户第 1 轮')
  rejectUnchanged('init')
  rejectUnchanged('add', 'R1', '覆盖旧要求')
  run(0, 'add', 'R2', '保留旧版导出')
  for (let turn = 1; turn <= turns; turn++) {
    run(0, 'progress', '已完成步骤 ' + turn, '核对步骤 ' + (turn + 1))
    const restored = load(file)
    assert.equal(restored.progress, '已完成步骤 ' + turn)
    assert.equal(restored.next, '核对步骤 ' + (turn + 1))
    const first = restored.requirements.find(r => r.id === 'R1')
    assert.equal(first.status, 'active')
    assert.equal(first.text, requirement)
    assert.equal(first.source, '用户第 1 轮')
  }
  assert.ok(run(0, 'restore').includes(requirement))
  run(1, 'audit')
  rejectUnchanged('verify', 'R1', ' ')
  run(0, 'verify', 'R1', '接口契约和结构对比通过')
  run(1, 'audit')
  run(0, 'verify', 'R2', '导出用例通过')
  run(0, 'audit')
  rejectUnchanged('replace', 'R1', 'R2', revised)
  run(0, 'replace', 'R1', 'R3', revised, '用户纠正')
  assert.equal(item('R1').status, 'superseded')
  assert.equal(item('R1').text, requirement)
  assert.equal(item('R3').status, 'active')
  assert.equal(item('R3').text, revised)
  assert.equal(item('R3').source, '用户纠正')
  assert.ok(!item('R3').evidence)
  run(1, 'audit')
  run(0, 'revoke', 'R2', '用户撤销导出要求')
  assert.equal(item('R2').status, 'revoked')
  run(0, 'verify', 'R3', '已核对索引')
  run(0, 'audit')
  run(0, 'reopen', 'R3', '索引发生后续修改')
  assert.ok(!item('R3').evidence)
  run(1, 'audit')
  const restored = JSON.parse(run(0, 'restore'))
  assert.deepEqual(restored.requirements.map(r => r.id), ['R3'])
  assert.equal(restored.requirements[0].text, revised)
  assert.deepEqual(restored.pending, ['R3'])
  rejectUnchanged('verify', 'R2', '撤销后不可继续验收')
  rejectUnchanged('verify', 'R1', '原需求已经被替代')
  const saved = fs.readFileSync(file)
  const edited = JSON.parse(saved)
  edited.requirements.find(r => r.id === 'R3').evidence = '跳过正常验收'
  fs.writeFileSync(file, JSON.stringify(edited))
  rejectUnchanged('audit')
  fs.writeFileSync(file, saved)
  run(0, 'verify', 'R3', '索引和契约已复核')
  run(0, 'audit')
  run(0, 'hold', '讨论阶段暂不交付代码')
  assert.equal(JSON.parse(run(0, 'restore')).hold, '讨论阶段暂不交付代码')
  run(0, 'resume')
  assert.equal(JSON.parse(run(0, 'restore')).hold, undefined)
  run(0, 'hold', '再次暂停')
  run(0, 'verify', 'R3', '核验后自动解除暂停')
  assert.equal(JSON.parse(run(0, 'restore')).hold, undefined)
  run(0, 'revoke', 'R3', '任务取消')
  run(1, 'audit')
  fs.writeFileSync(file, '{')
  rejectUnchanged('audit')
  rejectUnchanged('add', 'R4', '不能覆盖损坏状态')
  console.log('Context Guard passed:', turns, 'updates, reloads, revisions and evidence checks')
} finally {
  fs.rmSync(root, {recursive: true, force: true})
}

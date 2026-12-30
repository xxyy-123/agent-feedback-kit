'use strict'

// node test-guard.cjs --long runs 100 progress updates in independent processes.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const cli = path.join(__dirname, 'skills/context-guard/scripts/guard.cjs')
const { load } = require(cli)
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'))
const file = path.join(root, '订单 测试.json')
const turns = process.argv.includes('--long') ? 100 : 3

function run(expected, command, ...args) {
  const result = spawnSync(process.execPath, [cli, command, file, ...args], {
    cwd: root, encoding: 'utf8', timeout: 15000,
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
  run(0, 'init', '订单接口改造')
  run(1, 'audit')
  run(0, 'add', 'R1', requirement, '用户第 1 轮')
  rejectUnchanged('init')
  rejectUnchanged('add', 'R1', '覆盖旧要求')
  run(0, 'add', 'R2', '保留旧版导出')
  run(0, 'reject', '重写为 GraphQL', '会破坏既有客户端')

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
  assert.ok(run(0, 'restore').includes('重写为 GraphQL'))
  run(1, 'audit')

  // Hollow and future-tense evidence must be rejected without modifying file.
  for (const hollow of [' ', 'ok', 'done', '已检查', '已完成', '将在回复中验证', 'abc']) {
    rejectUnchanged('verify', 'R1', hollow)
  }
  // Failing command must not verify.
  rejectUnchanged('verify', 'R1', '--cmd', 'node -e "process.exit(1)"')

  // Real passing --cmd writes hard receipt.
  run(0, 'verify', 'R1', '--cmd', 'node -e "console.log(200)"', '--note', '接口契约和结构对比通过')
  assert.equal(item('R1').check.exitCode, 0)
  run(1, 'audit')
  run(0, 'verify', 'R2', '导出用例 export.test.cjs 全部通过')
  const auditRes = JSON.parse(run(0, 'audit'))
  assert.equal(auditRes.ok, true)
  assert.equal(auditRes.hardVerified, 1)
  assert.equal(auditRes.manualVerified, 1)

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
  run(0, 'verify', 'R3', '已核对索引迁移脚本与契约文件')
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

  // Unverified task cannot close without --force.
  run(1, 'close', '提前结项')
  run(0, 'verify', 'R3', '索引和契约已在本地复核通过')
  run(0, 'audit')

  // Close archives snapshot and prevents further mutations on closed task.
  const closed = JSON.parse(run(0, 'close', '首期验收完成'))
  assert.equal(closed.closed, true)
  assert.ok(fs.existsSync(path.join(root, closed.archivedTo)))
  assert.match(closed.handoffHint, /自动化测试/)
  rejectUnchanged('add', 'R4', '结项后不可追加')
  run(1, 'audit')

  // Batch save on a closed file starts a clean new open task and warns when > 8 active rules.
  const rules9 = Array.from({ length: 9 }, (_, i) => ({ id: 'N' + (i + 1), text: '红线条目 ' + (i + 1) }))
  const batch = JSON.parse(run(0, 'save', JSON.stringify({ goal: '二期', rules: rules9, next: '逐项验证' })))
  assert.equal(batch.active, 9)
  assert.match(batch.warning, /建议 ≤ 8 条/)

  // Force close abandons an unfinished task cleanly.
  const forced = JSON.parse(run(0, 'close', '取消二期', '--force'))
  assert.equal(forced.closed, true)

  fs.writeFileSync(file, '{')
  rejectUnchanged('audit')
  rejectUnchanged('add', 'R4', '不能覆盖损坏状态')
  console.log('Context Guard v2 passed:', turns, 'updates, batch save, --cmd checks, hollow-evidence gate and close/archive')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

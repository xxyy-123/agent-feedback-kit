'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'guard-demo-'))
const file = path.join(root, 'intent.json')

function run(op, expected, ...args) {
  const r = require('node:child_process').spawnSync(
    process.execPath,
    [path.join(__dirname, 'skills/context-guard/scripts/guard.cjs'), op, file, ...args],
    { encoding: 'utf8' },
  )
  assert.equal(r.status, expected, r.stderr + r.stdout)
  return JSON.parse(r.stdout)
}

try {
  run('save', 0, JSON.stringify({
    goal: '订单页改造',
    rules: [
      { id: 'R1', text: '不要改数据库', source: '第一轮' },
      { id: 'R2', text: '不要用组件库', source: '第一轮' },
    ],
    rejected: [{ option: '直接重写表结构', reason: '影响线上读库' }],
    next: '实现表格并验收',
  }))
  console.log('离线示例 · 单次 save 批量建档，未调用模型。')
  const initial = run('restore', 0).requirements
  assert.deepEqual(initial.map(r => r.id), ['R1', 'R2'])
  run('replace', 0, 'R2', 'R3', '只允许现成的表格组件，其他组件自己写', '用户纠正')
  run('verify', 0, 'R3', '--cmd', 'node -e "console.log(123)"', '--note', '命令检查通过')
  const active = run('restore', 0).requirements
  assert.deepEqual(active.map(r => r.id), ['R1', 'R3'])
  const result = run('audit', 1)
  assert.deepEqual(result.pending, ['R1'])
  run('verify', 0, 'R1', 'git diff 确认未触及 schema 目录')
  const closed = run('close', 0, '演示结项')
  assert.equal(closed.closed, true)
  console.log('已结项归档:', closed.archivedTo)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

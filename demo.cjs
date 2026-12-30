'use strict'
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'feedback-demo-'))
const file = path.join(dir, 'task.json')
const guard = path.join(__dirname, 'skills/context-guard/scripts/guard.cjs')

function run(args, code = 0, input = '') {
  const result = spawnSync(process.execPath, args, { cwd: __dirname, input, encoding: 'utf8' })
  assert.equal(result.status, code, result.stderr)
  return result.stdout.trim()
}

try {
  const payload = JSON.stringify({
    goal: '订单列表加分页且保留原筛选',
    rules: [
      { id: 'R1', text: '分页切换时保留筛选条件' },
      { id: 'R2', text: '窄屏不出现横向溢出' },
    ],
    rejected: [{ option: '前端硬截断全量数据', reason: '超 5000 条会卡死' }],
    progress: '已完成分页接口',
    next: '核验窄屏布局',
  })
  console.log('1 / 一次建档', run([guard, 'save', file, payload]))
  console.log('2 / 交付前校验', run([guard, 'audit', file], 1))
  const event = JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact' })
  const context = JSON.parse(run(['feedback.cjs', 'hook', file], 0, event))
  console.log('3 / 模拟压缩恢复\n' + context.hookSpecificOutput.additionalContext)
  run([guard, 'verify', file, 'R1', '--cmd', 'node -e "process.exit(0)"', '--note', '分页筛选断言通过'])
  run([guard, 'verify', file, 'R2', '390px 视口检查 scrollWidth === innerWidth'])
  console.log('4 / 验收后结项归档', run([guard, 'close', file, '演示完成']))
  for (const [id, outcome] of [['A', 'reject'], ['A', 'pass'], ['B', 'change'], ['B', 'pass']])
    run(['feedback.cjs', 'record', dir, id, outcome], 0, '分页回归')
  const stats = JSON.parse(run(['feedback.cjs', 'stats', dir]))
  assert.equal(stats.firstPassPercent, 50)
  console.log('5 / 模拟首次验收', stats.passed + '/' + stats.reviewed, '通过，返工后通过不算首过')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

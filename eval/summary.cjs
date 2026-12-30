'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'summary-'))
const kit = path.resolve(__dirname, '..')
const event = { cwd: root, session_id: 'demo', hook_event_name: 'SessionStart', source: 'compact' }
const file = path.join(root, 'work/tasks/guard-demo/intent.json')
const marker = '禁止修改数据库'

function run(script, args) {
  return JSON.parse(require('node:child_process').execFileSync(
    process.execPath,
    [path.join(kit, script), ...args],
    { input: JSON.stringify(event), encoding: 'utf8' },
  ))
}
function guard(op, ...args) { return run('skills/context-guard/scripts/guard.cjs', [op, file, ...args]) }

try {
  for (const size of [50, 400, 1000, 2000]) {
    const prefix = '甲'.repeat(size)
    for (const split of [true, false]) {
      if (fs.existsSync(file)) fs.unlinkSync(file)
      const rules = split
        ? [{ id: 'A', text: prefix }, { id: 'B', text: marker }]
        : [{ id: 'A', text: prefix + marker }]
      guard('save', JSON.stringify({ goal: '压缩恢复边界测量', rules }))
      const current = run('skills/context-guard/scripts/hook.cjs', []).hookSpecificOutput.additionalContext
      const full = guard('restore').requirements.some(r => r.text.includes(marker))
      assert.ok(full)
      assert.equal(current.includes(marker), split || size < 1100)
      console.log({ size, split, current: current.includes(marker), full })
    }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

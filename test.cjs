process.chdir(__dirname)
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kit-'))
const file = path.join(temp, '中文 空格', 'task.json')
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }))

const guard = 'skills/context-guard/scripts/guard.cjs'
let count = 0
function runGuard(expected, ...args) {
  const r = spawnSync(process.execPath, [guard, ...args], { encoding: 'utf8' })
  assert.equal(r.status, expected, r.stderr + r.stdout)
  count++
  return r.stdout.trim() ? JSON.parse(r.stdout) : null
}

// 1. Unified v2 batch save, rejected options, --cmd hard verify, hollow-evidence gate, and close/archive.
const saved = runGuard(0, 'save', file, JSON.stringify({
  goal: '分页改造',
  rules: [{ id: 'A1', text: '保留筛选条件' }],
  rejected: [{ option: '直接全量拉取', reason: '超时风险' }],
  progress: '已实现',
  next: '验收',
}))
assert.equal(saved.active, 1)
runGuard(1, 'audit', file)
runGuard(1, 'close', file, '未验不能结项')
runGuard(2, 'verify', file, 'A1', '已检查')
runGuard(2, 'verify', file, 'A1', '将在回复中说明')
runGuard(2, 'verify', file, 'A1', '--cmd', 'node -e "process.exit(1)"')
runGuard(0, 'verify', file, 'A1', '--cmd', 'node -e "console.log(42)"', '--note', 'node test passed')
assert.equal(runGuard(0, 'audit', file).hardVerified, 1)
const closed = runGuard(0, 'close', file, '全部验收通过')
assert.equal(closed.closed, true)
assert.ok(fs.existsSync(path.join(path.dirname(file), closed.archivedTo)))
console.log(count, 'checks passed')

// 2. Unified 2-skill installation across Codex, DSH and Claude Code (no context-checkpoint).
const project = path.dirname(file)
function install(host, expected) {
  const result = spawnSync(process.execPath, ['install.cjs', host, project], { encoding: 'utf8' })
  assert.equal(result.status, expected, result.stderr)
}
for (const host of ['codex', 'dsh', 'claude', 'claude']) {
  install(host, 0)
  const base = path.join(project, host === 'claude' ? '.claude' : '.agents', 'skills')
  for (const entry of [
    'context-guard/SKILL.md',
    'context-guard/scripts/guard.cjs',
    'context-guard/scripts/hook.cjs',
    'failure-review/SKILL.md',
    'failure-review/scripts/review.cjs',
  ]) {
    assert.deepEqual(fs.readFileSync(path.join(base, entry)), fs.readFileSync(path.join('skills', entry)))
  }
  assert.equal(fs.existsSync(path.join(base, 'context-checkpoint')), false)
}
const local = path.join(project, '.agents/skills/failure-review/SKILL.md')
fs.writeFileSync(local, 'local edits')
install('dsh', 1)
assert.equal(fs.readFileSync(local, 'utf8'), 'local edits')
install('unknown', 1)
console.log('Installation, repeat install and conflict checks passed')

// 3. Feedback hook (open/closed) + review metrics + privacy.
function feedback(args, input = '') {
  const r = spawnSync(process.execPath, ['feedback.cjs', ...args], { input, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}
const hook = (event, active = false) => feedback(['hook', file], JSON.stringify({ hook_event_name: event, stop_hook_active: active, source: 'compact' }))
// Closed task emits zero hook noise.
assert.deepEqual(hook('SessionStart'), {})
assert.deepEqual(hook('Stop'), {})
// Starting a fresh open task on the same path works cleanly.
runGuard(0, 'save', file, JSON.stringify({
  goal: '二期验证',
  rules: [{ id: 'B1', text: '验证窄屏翻页' }],
  progress: '历史'.repeat(2500),
  next: '检查布局',
}))
const summary = hook('SessionStart').hookSpecificOutput.additionalContext
assert.ok(summary.includes('验证窄屏翻页'))
assert.ok(summary.length <= 2400)
assert.equal(hook('Stop').decision, 'block')
assert.deepEqual(hook('Stop', true), {})
runGuard(0, 'verify', file, 'B1', 'Playwright 390px 视口断言通过')
assert.deepEqual(hook('Stop'), {})
fs.writeFileSync(file, '{')
assert.ok(hook('SessionStart').systemMessage)

const stats = () => feedback(['stats', project])
assert.equal(stats().firstPassPercent, null)
const review = (id, outcome, text) => feedback(['record', project, id, outcome], text)
review('a', 'change')
review('a', 'pass')
assert.equal(review('b', 'reject', '回归 PRIVATE').category, 'regression')
review('b', 'pass')
assert.deepEqual(stats(), { reviewed: 2, passed: 1, rejected: 1, firstPassPercent: 50, reasons: { regression: 1 } })
assert.equal(review('c', 'reject', '回归，漏测').category, 'unknown')
assert.ok(!fs.readFileSync(path.join(project, 'reviews.jsonl'), 'utf8').includes('PRIVATE'))
console.log('Recovery, Stop, review metrics and privacy checks passed')

const preview = spawnSync(process.execPath, ['install.cjs', 'claude', path.dirname(project), '--dry-run'])
assert.equal(preview.status, 0)
assert.ok(!fs.existsSync(path.join(path.dirname(project), '.claude')))
console.log('Long checkpoints and read-only previews passed')

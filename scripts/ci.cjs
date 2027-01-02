'use strict'
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const runNpm = (args) =>
  process.platform === 'win32'
    ? [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', ...args]]
    : ['npm', args]
const steps = [
  [process.execPath, ['--test', 'skills/context-guard/tests/handoff.test.cjs']],
  [process.execPath, ['test.cjs']],
  [process.execPath, ['tests/cli.cjs']],
  [process.execPath, ['tests/automation.cjs']],
  [process.execPath, ['eval/matrix.cjs', '--test']],
  [process.execPath, ['eval/report-matrix.cjs']],
  [process.execPath, ['eval/chart.cjs']],
  [process.execPath, ['tests/properties/check.cjs']],
  [process.execPath, ['tests/properties/v2-invariants.cjs']],
  [process.execPath, ['tests/properties/mutations.cjs']],
  [process.execPath, ['--test', 'tests/regression/review.test.cjs']],
  [process.execPath, ['tests/regression/demo.cjs']],
  [process.execPath, ['eval/recurrence.cjs', '--self-test']],
  [process.execPath, ['eval/replay.cjs']],
  runNpm(['--prefix', 'adapters/dsh', 'test']),
  runNpm(['--prefix', 'adapters/antigravity', 'test']),
  [process.execPath, ['demo.cjs']],
  [process.execPath, ['scripts/docs.cjs']],
  [process.execPath, ['test-guard.cjs', '--long']],
  [process.execPath, ['test-guard-hooks.cjs']],
  [process.execPath, ['demo-guard.cjs']],
  [process.execPath, ['eval/test.cjs']],
  [process.execPath, ['eval/summary.cjs']],
]

for (const [cmd, args] of steps) {
  console.log(`\n=== ${path.basename(cmd)} ${args.join(' ')} ===`)
  const res = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' })
  if (res.error) throw res.error
  if (res.status !== 0) process.exit(res.status || 1)
}
console.log(`\nAll ${steps.length} CI checks passed on ${process.platform} (${process.version})`)

'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')

const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'guard-test-'))
const run = (args, input) => execFileSync(process.execPath, args, {
  input, encoding: 'utf8', env: { ...process.env, CODEX_HOME: root },
})

try {
  run([path.join(__dirname, 'guard-setup.cjs')])
  const config = require(path.join(root, 'hooks.json'))
  const scripts = path.join(root, 'skills/context-guard/scripts')
  const file = path.join(root, 'work/tasks/guard-alpha/intent.json')

  function hook(name, id = 'alpha', extra = {}) {
    assert.ok(config.hooks[name])
    return JSON.parse(run(
      [path.join(scripts, 'hook.cjs')],
      JSON.stringify({ session_id: id, cwd: root, hook_event_name: name, source: 'compact', prompt: 'PRIVATE', ...extra }),
    ))
  }
  const op = (cmd, ...args) => run([path.join(scripts, 'guard.cjs'), cmd, file, ...args])

  // 1. Silent when no task file exists (zero context noise!).
  assert.deepEqual(hook('UserPromptSubmit'), {})
  assert.deepEqual(hook('SessionStart'), {})
  assert.deepEqual(hook('Stop'), {})
  assert.ok(!fs.existsSync(file))

  // 2. Single batch save creates task with goal, rules, rejected, progress, next.
  op('save', JSON.stringify({
    goal: '订单模块重构',
    rules: [
      { id: 'R1', text: '不要改数据库' },
      { id: 'R2', text: '禁止使用组件库' },
    ],
    rejected: [{ option: '引入重型 UI 框架', reason: '包体积超限' }],
    progress: '历史'.repeat(5000),
    next: '窄屏验收',
  }))
  op('verify', 'R1', 'git diff 确认未修改数据库迁移文件')
  op('replace', 'R2', 'R3', '仅允许引入表格组件')

  // 3. PreCompact announces active rules + rejected options.
  assert.match(hook('PreCompact').systemMessage, /2 条有效红线与 1 条已否决方案/)

  // 4. SessionStart (compaction/new session) delivers full recovery including rejected options, capped compactly.
  const startText = hook('SessionStart').hookSpecificOutput.additionalContext
  assert.ok(startText.includes('不要改数据库'))
  assert.ok(startText.includes('仅允许引入表格组件'))
  assert.ok(!startText.includes('禁止使用组件库'))
  assert.ok(startText.includes('引入重型 UI 框架'))
  assert.ok(startText.includes('窄屏验收'))
  assert.ok(startText.length <= 1700)

  // 5. Normal UserPromptSubmit emits ultra-compact pointer (~<=220 chars), NOT full rule dump!
  const turnText = hook('UserPromptSubmit', 'alpha', { prompt: '继续下一步' }).hookSpecificOutput.additionalContext
  assert.ok(turnText.includes('[context-guard]'))
  assert.ok(turnText.includes('红线 2 条(待验 1 条)'))
  assert.ok(turnText.length < 240, 'normal turn pointer should stay ultra-compact, got ' + turnText.length)
  assert.ok(!turnText.includes('PRIVATE'))

  // 6. Session isolation + Stop reports exact pending rule ID.
  assert.deepEqual(hook('SessionStart', 'other'), {})
  assert.match(hook('Stop').systemMessage, /R3/)

  // 7. Verify R3 + close archives task -> ALL hooks go 100% silent ({}).
  op('verify', 'R3', '--cmd', 'node -e "process.exit(0)"', '--note', '依赖检查通过')
  assert.deepEqual(hook('Stop'), {})
  op('close', '任务完成')
  assert.deepEqual(hook('UserPromptSubmit'), {})
  assert.deepEqual(hook('SessionStart'), {})
  assert.deepEqual(hook('PreCompact'), {})
  assert.deepEqual(hook('Stop'), {})

  // 8. v2.1 cross-session auto-discovery for unique open work/tasks/<name>/task.json.
  const handoffFile = path.join(root, 'work/tasks/handoff/task.json')
  const hop = (cmd, ...args) => run([path.join(scripts, 'guard.cjs'), cmd, handoffFile, ...args])
  hop('save', JSON.stringify({
    goal: '跨会话交接验证',
    rules: [{ id: 'H1', text: '使用 opt-answer-reveal' }],
    rejected: [{ option: 'globalThis.__quizCache', reason: '污染状态' }],
    next: '补齐 render.js',
  }))
  const discovered = hook('SessionStart', 'brand-new-session').hookSpecificOutput.additionalContext
  assert.ok(discovered.includes('跨会话发现唯一未结项交接任务'))
  assert.ok(discovered.includes('opt-answer-reveal'))
  assert.ok(discovered.includes('globalThis.__quizCache'))

  // Multiple open handoff tasks produce disambiguation hint (no merge).
  const secondHandoff = path.join(root, 'work/tasks/second/task.json')
  run([path.join(scripts, 'guard.cjs'), 'save', secondHandoff, JSON.stringify({
    goal: '第二个交接任务',
    rules: [{ id: 'S1', text: '保留兼容' }],
  })])
  const multi = hook('SessionStart', 'brand-new-session').hookSpecificOutput.additionalContext
  assert.ok(multi.includes('发现 2 个未结项交接任务'))
  assert.ok(multi.includes('handoff') && multi.includes('second'))

  // Closing both silences SessionStart / UserPromptSubmit / Stop completely.
  hop('close', 'done', '--cmd', 'node -e "process.exit(0)"')
  // Only second remains -> auto-discovered cleanly again.
  const singleAgain = hook('SessionStart', 'brand-new-session').hookSpecificOutput.additionalContext
  assert.ok(singleAgain.includes('第二个交接任务'))
  run([path.join(scripts, 'guard.cjs'), 'close', secondHandoff, 'done', '--cmd', 'node -e "process.exit(0)"'])
  assert.deepEqual(hook('SessionStart', 'brand-new-session'), {})
  assert.deepEqual(hook('UserPromptSubmit', 'brand-new-session'), {})
  assert.deepEqual(hook('Stop', 'brand-new-session'), {})

  console.log('Hook v2.1 scenarios passed')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

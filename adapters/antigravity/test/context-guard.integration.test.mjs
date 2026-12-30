import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { installPlugin } from '../bin/install.mjs'
import {
  diagnosticLines,
  makeTempEnv,
  runHookCli,
} from './helpers.mjs'

function runGuard(guardScript, args, cwd, expectedStatus = 0) {
  const res = spawnSync(process.execPath, [guardScript, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(res.status, expectedStatus, `guard ${args[0]} failed: ${res.stderr}`)
  return res.stdout
}

test('end-to-end with installed plugin and real Context Guard guard.cjs + hook.cjs', () => {
  const ctx = makeTempEnv('afk-agy-e2e-')
  try {
    const installed = installPlugin({
      antigravityHome: ctx.antigravityHome,
      periodicSteps: 3,
      env: ctx.env,
      home: ctx.root,
    })
    const runnerPath = join(installed.pluginDir, 'adapter', 'hook-runner.mjs')
    const guardScript = join(installed.pluginDir, 'skills', 'context-guard', 'scripts', 'guard.cjs')

    const sessionId = 'e2e-session-001'
    const intentFile = join(ctx.project, 'work', 'tasks', `guard-${sessionId}`, 'intent.json')
    const r1 = '保留真实需求：禁止修改数据库表结构'
    const r2 = '旧限制：禁止使用表格组件'

    runGuard(guardScript, ['init', intentFile], ctx.project)
    runGuard(guardScript, ['add', intentFile, 'r1', r1, '第1轮用户要求'], ctx.project)
    runGuard(guardScript, ['add', intentFile, 'r2', r2, '第1轮用户要求'], ctx.project)

    const base = {
      conversationId: sessionId,
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, sessionId),
    }

    // 1. SessionStart restores both active requirements.
    const start = runHookCli({ ...base, hookEventName: 'SessionStart' }, { env: ctx.env, runnerPath })
    assert.equal(start.status, 0)
    const startText = start.json.injectSteps[0].systemMessage.systemMessage
    assert.match(startText, /有效 2 条，待验 2 条/)
    assert.ok(startText.includes(r1))
    assert.ok(startText.includes(r2))

    // 1.5 While in planning/hold phase, Stop skips continuation without latching.
    runGuard(guardScript, ['hold', intentFile, '先只讨论方案，暂不交付代码'], ctx.project)
    const stopHeld = runHookCli({
      ...base,
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, runnerPath })
    assert.equal(stopHeld.status, 0)
    assert.deepEqual(stopHeld.json, {})
    runGuard(guardScript, ['resume', intentFile], ctx.project)

    // 2. First Stop sees 2 unverified items and returns decision: continue; second Stop breaks loop.
    const stop1 = runHookCli({
      ...base,
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, runnerPath })
    assert.equal(stop1.status, 0)
    assert.equal(stop1.json.decision, 'continue')
    assert.match(stop1.json.reason, /当前会话仍有 2 条红线未验收/)

    const stop2 = runHookCli({
      ...base,
      hookEventName: 'Stop',
      executionNum: 2,
      continuationActive: true,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, runnerPath })
    assert.equal(stop2.status, 0)
    assert.deepEqual(stop2.json, {})

    // 3. Periodic check: calls 1 & 2 are silent, call 3 triggers periodic restore.
    assert.deepEqual(
      runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 1, initialNumSteps: 4 }, { env: ctx.env, runnerPath }).json,
      {},
    )
    assert.deepEqual(
      runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 2, initialNumSteps: 6 }, { env: ctx.env, runnerPath }).json,
      {},
    )
    const periodic1 = runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 3, initialNumSteps: 8 }, { env: ctx.env, runnerPath })
    assert.equal(periodic1.status, 0)
    const p1Text = periodic1.json.injectSteps[0].systemMessage.systemMessage
    assert.match(p1Text, /UserPromptSubmit \(periodic check\)/)
    assert.match(p1Text, /红线 2 条\(待验 2 条\)/)
    assert.ok(p1Text.includes('r1'))
    assert.ok(p1Text.includes('r2'))

    // Immediate next call is silent.
    assert.deepEqual(
      runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 4, initialNumSteps: 10 }, { env: ctx.env, runnerPath }).json,
      {},
    )

    // 4. Verify r1 and revoke r2 -> next periodic check omits r2 completely.
    runGuard(guardScript, ['verify', intentFile, 'r1', 'git diff confirmed no schema edits'], ctx.project)
    runGuard(guardScript, ['revoke', intentFile, 'r2', 'user allowed table component'], ctx.project)

    assert.deepEqual(
      runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 5, initialNumSteps: 12 }, { env: ctx.env, runnerPath }).json,
      {},
    )
    const periodic2 = runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 6, initialNumSteps: 14 }, { env: ctx.env, runnerPath })
    const p2Text = periodic2.json.injectSteps[0].systemMessage.systemMessage
    assert.match(p2Text, /红线 1 条\(待验 0 条\)/)
    assert.ok(!p2Text.includes(r2), 'revoked requirement text must not be injected')
    assert.ok(!p2Text.includes('"r2"'), 'revoked requirement id must not be injected')

    // 5. New turn + Stop now allows stop because 0 pending items remain.
    runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 16, lastUserInput: 'done?' }, { env: ctx.env, runnerPath })
    const stopClean = runHookCli({
      ...base,
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, runnerPath })
    assert.deepEqual(stopClean.json, {})

    // 6. Another session in the same project is strictly isolated.
    const otherId = 'e2e-session-002'
    const otherBase = {
      conversationId: otherId,
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, otherId),
    }
    const otherStart = runHookCli({ ...otherBase, hookEventName: 'SessionStart' }, { env: ctx.env, runnerPath })
    assert.deepEqual(otherStart.json, {})
    const otherTurn = runHookCli({ ...otherBase, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 1, lastUserInput: 'hello' }, { env: ctx.env, runnerPath })
    assert.deepEqual(otherTurn.json, {})
    assert.equal(existsSync(join(ctx.project, 'work', 'tasks', `guard-${otherId}`, 'intent.json')), false)

    // 7. Diagnostics never contain requirement text.
    const rawDiag = readFileSync(join(ctx.antigravityHome, 'agent-feedback-kit', 'diagnostics.jsonl'), 'utf8')
    assert.ok(!rawDiag.includes(r1))
    assert.ok(!rawDiag.includes(r2))
    const diags = diagnosticLines(ctx.antigravityHome)
    assert.ok(diags.some((d) => d.phase === 'periodic' && d.everyModelSteps === 3 && d.modelSteps === 3))
    assert.ok(diags.some((d) => d.hookEvent === 'Stop' && d.stop_hook_active === false))
    assert.ok(diags.some((d) => d.hookEvent === 'Stop' && d.stop_hook_active === true))

    // 8. Real guard.cjs audit passes with 1 active verified rule, and close silences hooks.
    const audit = JSON.parse(runGuard(guardScript, ['audit', intentFile], ctx.project, 0))
    assert.deepEqual(audit, { ok: true, status: 'open', active: 1, pending: [], hardVerified: 0, manualVerified: 1 })
    const closed = JSON.parse(runGuard(guardScript, ['close', intentFile, 'e2e done'], ctx.project, 0))
    assert.equal(closed.closed, true)
    const afterClose = runHookCli({ ...base, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 20, lastUserInput: 'new topic' }, { env: ctx.env, runnerPath })
    assert.deepEqual(afterClose.json, {})

    // 9. Cross-session auto-discovery of unique open work/tasks/handoff/task.json on SessionStart.
    const handoffFile = join(ctx.project, 'work', 'tasks', 'handoff', 'task.json')
    runGuard(guardScript, ['save', handoffFile, JSON.stringify({
      goal: 'cross-session handoff',
      rules: [{ id: 'H1', text: 'use opt-answer-reveal' }],
      rejected: [{ option: 'globalThis.__quizCache', reason: 'mutates global state' }],
    })], ctx.project)
    const freshId = 'e2e-session-003'
    const freshBase = {
      conversationId: freshId,
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, freshId),
    }
    const discoveredStart = runHookCli({ ...freshBase, hookEventName: 'SessionStart' }, { env: ctx.env, runnerPath })
    assert.equal(discoveredStart.status, 0)
    const discoveredText = discoveredStart.json.injectSteps[0].systemMessage.systemMessage
    assert.ok(discoveredText.includes('跨会话发现唯一未结项交接任务'))
    assert.ok(discoveredText.includes('opt-answer-reveal'))
    assert.ok(discoveredText.includes('globalThis.__quizCache'))
    runGuard(guardScript, ['close', handoffFile, 'done', '--cmd', 'node -e "process.exit(0)"'], ctx.project)
    const afterHandoffClose = runHookCli({ ...freshBase, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 2, lastUserInput: 'next' }, { env: ctx.env, runnerPath })
    assert.deepEqual(afterHandoffClose.json, {})
  } finally {
    ctx.cleanup()
  }
})

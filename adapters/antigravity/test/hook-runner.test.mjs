import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { handleAntigravityHook } from '../hook-runner.mjs'
import {
  diagnosticLines,
  makeTempEnv,
  runHookCli,
  writeAdapterConfig,
  writeMockScript,
} from './helpers.mjs'

test('SessionStart and PreInvocation(0) map to strict Antigravity injectSteps and dedupe repeats', async () => {
  const ctx = makeTempEnv('afk-agy-runner-')
  try {
    const script = writeMockScript(ctx.root, 'hook.cjs', `
      const fs = require('node:fs')
      const input = JSON.parse(fs.readFileSync(0, 'utf8'))
      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: input.hook_event_name,
          additionalContext: 'event=' + input.hook_event_name + ',prompt=' + (input.prompt || '')
        }
      }))
    `)
    writeAdapterConfig(ctx.antigravityHome, { authorizedScripts: [script] })

    const base = {
      conversationId: 'conv-uuid-001',
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, 'conv-uuid-001'),
    }

    const start1 = await handleAntigravityHook({ ...base, hookEventName: 'SessionStart' }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(Object.keys(start1), ['injectSteps'])
    assert.match(start1.injectSteps[0].systemMessage.systemMessage, /\[agent-feedback-kit hook output: SessionStart\]/)
    assert.match(start1.injectSteps[0].systemMessage.systemMessage, /event=SessionStart/)

    // Duplicate SessionStart is deduped.
    const start2 = await handleAntigravityHook({ ...base, hookEventName: 'SessionStart' }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(start2, {})

    // Turn 1 start (invocationNum: 0)
    const turn1 = await handleAntigravityHook({
      ...base,
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      initialNumSteps: 2,
      lastUserInput: 'do not modify db',
    }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(Object.keys(turn1), ['injectSteps'])
    assert.match(turn1.injectSteps[0].systemMessage.systemMessage, /event=UserPromptSubmit,prompt=do not modify db/)

    // Exact same step re-invoked is deduped.
    const turn1Dup = await handleAntigravityHook({
      ...base,
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      initialNumSteps: 2,
      lastUserInput: 'do not modify db',
    }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(turn1Dup, {})

    // Turn 2 with new initialNumSteps runs again.
    const turn2 = await handleAntigravityHook({
      ...base,
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      initialNumSteps: 8,
      lastUserInput: 'next request',
    }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(Object.keys(turn2), ['injectSteps'])
    assert.match(turn2.injectSteps[0].systemMessage.systemMessage, /prompt=next request/)
  } finally {
    ctx.cleanup()
  }
})

test('Stop enforces anti-loop via continuationActive, executionNum, adapter latch, and terminationReason', async () => {
  const ctx = makeTempEnv('afk-agy-stop-')
  try {
    // Deliberately stubborn script that ignores stop_hook_active.
    const script = writeMockScript(ctx.root, 'stubborn-stop.cjs', `
      const fs = require('node:fs')
      const input = JSON.parse(fs.readFileSync(0, 'utf8'))
      if (input.hook_event_name === 'Stop') {
        console.log(JSON.stringify({ systemMessage: 'pending items (active=' + input.stop_hook_active + ')' }))
      } else {
        console.log('{}')
      }
    `)
    writeAdapterConfig(ctx.antigravityHome, { authorizedScripts: [script] })

    const base = {
      conversationId: 'conv-stop-1',
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, 'conv-stop-1'),
    }

    // Non-continuable termination reasons never force continue.
    for (const reason of ['UNKNOWN_REASON', 'USER_CANCELED', 'ERROR', 'MAX_INVOCATIONS', 'MAX_TOKEN_BUDGET_EXCEEDED']) {
      const skipped = await handleAntigravityHook({
        ...base,
        hookEventName: 'Stop',
        executionNum: 1,
        continuationActive: false,
        terminationReason: reason,
      }, { env: ctx.env, home: ctx.root })
      assert.deepEqual(skipped, {}, `should skip Stop for ${reason}`)
    }

    // First normal Stop continues once.
    const first = await handleAntigravityHook({
      ...base,
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, home: ctx.root })
    assert.equal(first.decision, 'continue')
    assert.match(first.reason, /pending items \(active=false\)/)

    // Second Stop in the same turn is blocked by adapter latch even if host didn't set continuationActive.
    const second = await handleAntigravityHook({
      ...base,
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(second, {})

    // New user turn clears stopLatched.
    await handleAntigravityHook({
      ...base,
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      initialNumSteps: 10,
      lastUserInput: 'new turn',
    }, { env: ctx.env, home: ctx.root })

    // If host sets continuationActive: true, adapter allows stop.
    const hostActive = await handleAntigravityHook({
      ...base,
      hookEventName: 'Stop',
      executionNum: 2,
      continuationActive: true,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, home: ctx.root })
    assert.deepEqual(hostActive, {})

    // Fresh normal Stop in the new turn can continue once again.
    const fresh = await handleAntigravityHook({
      ...base,
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }, { env: ctx.env, home: ctx.root })
    assert.equal(fresh.decision, 'continue')
  } finally {
    ctx.cleanup()
  }
})

test('CLI fails open with {} and exit 0 on malformed stdin or disabled config', () => {
  const ctx = makeTempEnv('afk-agy-cli-failopen-')
  try {
    const badStdin = runHookCli(null, { env: ctx.env, rawInput: '{not-valid-json' })
    assert.equal(badStdin.status, 0)
    assert.deepEqual(badStdin.json, {})

    writeAdapterConfig(ctx.antigravityHome, { enabled: false, authorizedScripts: [] })
    const disabled = runHookCli({
      conversationId: 'c1',
      hookEventName: 'SessionStart',
      cwd: ctx.project,
    }, { env: ctx.env })
    assert.equal(disabled.status, 0)
    assert.deepEqual(disabled.json, {})
    const diags = diagnosticLines(ctx.antigravityHome)
    assert.ok(diags.some((d) => d.status === 'disabled'))
  } finally {
    ctx.cleanup()
  }
})

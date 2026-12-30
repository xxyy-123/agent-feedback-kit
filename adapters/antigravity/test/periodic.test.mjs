import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { handleAntigravityHook } from '../hook-runner.mjs'
import {
  diagnosticLines,
  makeTempEnv,
  writeAdapterConfig,
  writeMockScript,
} from './helpers.mjs'

function makeRecorderScript(ctx) {
  return writeMockScript(ctx.root, 'periodic-hook.cjs', `
    const fs = require('node:fs')
    const input = JSON.parse(fs.readFileSync(0, 'utf8'))
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: input.hook_event_name,
        additionalContext: 'periodic=' + Boolean(input.periodic) + ',prompt=' + JSON.stringify(input.prompt)
      }
    }))
  `)
}

test('default periodic interval is disabled (0) and opt-in 15 fires at 15 and 30', async () => {
  const ctx = makeTempEnv('afk-agy-periodic-15-')
  try {
    const script = makeRecorderScript(ctx)
    writeAdapterConfig(ctx.antigravityHome, { authorizedScripts: [script] })
    const base = {
      conversationId: 'conv-p15',
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, 'conv-p15'),
      hookEventName: 'PreInvocation',
    }

    for (let inv = 1; inv <= 20; inv += 1) {
      assert.deepEqual(
        await handleAntigravityHook({ ...base, invocationNum: inv, initialNumSteps: inv * 2 }, { env: ctx.env, home: ctx.root }),
        {},
      )
    }

    writeAdapterConfig(ctx.antigravityHome, { authorizedScripts: [script], periodicCheckSteps: 15 })
    const firedAt = []
    for (let inv = 1; inv <= 30; inv += 1) {
      const res = await handleAntigravityHook({
        ...base,
        conversationId: 'conv-p15-optin',
        artifactDirectoryPath: join(ctx.artifacts, 'conv-p15-optin'),
        invocationNum: inv,
        initialNumSteps: inv * 2,
      }, { env: ctx.env, home: ctx.root })
      if (res.injectSteps) {
        firedAt.push(inv)
        assert.match(res.injectSteps[0].systemMessage.systemMessage, /UserPromptSubmit \(periodic check\)/)
        assert.match(res.injectSteps[0].systemMessage.systemMessage, /periodic=true,prompt=""/)
      }
    }
    assert.deepEqual(firedAt, [15, 30])
  } finally {
    ctx.cleanup()
  }
})

test('custom periodicCheckSteps works, turn-start resets counter, and 0 disables periodic checks', async () => {
  const ctx = makeTempEnv('afk-agy-periodic-custom-')
  try {
    const script = makeRecorderScript(ctx)
    writeAdapterConfig(ctx.antigravityHome, {
      authorizedScripts: [script],
      periodicCheckSteps: 3,
    })
    const base = {
      conversationId: 'conv-p3',
      cwd: ctx.project,
      artifactDirectoryPath: join(ctx.artifacts, 'conv-p3'),
      hookEventName: 'PreInvocation',
    }

    // 2 calls -> no periodic injection yet.
    assert.deepEqual(await handleAntigravityHook({ ...base, invocationNum: 1, initialNumSteps: 3 }, { env: ctx.env, home: ctx.root }), {})
    assert.deepEqual(await handleAntigravityHook({ ...base, invocationNum: 2, initialNumSteps: 5 }, { env: ctx.env, home: ctx.root }), {})

    // New user turn resets counter back to 0.
    const turn = await handleAntigravityHook({
      ...base,
      invocationNum: 0,
      initialNumSteps: 7,
      lastUserInput: 'reset me',
    }, { env: ctx.env, home: ctx.root })
    assert.ok(turn.injectSteps)

    // Need 3 fresh model calls to trigger periodic check.
    assert.deepEqual(await handleAntigravityHook({ ...base, invocationNum: 1, initialNumSteps: 9 }, { env: ctx.env, home: ctx.root }), {})
    assert.deepEqual(await handleAntigravityHook({ ...base, invocationNum: 2, initialNumSteps: 11 }, { env: ctx.env, home: ctx.root }), {})
    const p3 = await handleAntigravityHook({ ...base, invocationNum: 3, initialNumSteps: 13 }, { env: ctx.env, home: ctx.root })
    assert.ok(p3.injectSteps)

    // Duplicate of exact same (initialNumSteps, invocationNum) is deduped.
    assert.deepEqual(await handleAntigravityHook({ ...base, invocationNum: 3, initialNumSteps: 13 }, { env: ctx.env, home: ctx.root }), {})

    // Disable periodic checks (0) -> never fires on invocationNum > 0.
    writeAdapterConfig(ctx.antigravityHome, {
      authorizedScripts: [script],
      periodicCheckSteps: 0,
    })
    for (let inv = 4; inv <= 10; inv += 1) {
      assert.deepEqual(
        await handleAntigravityHook({ ...base, invocationNum: inv, initialNumSteps: inv * 3 }, { env: ctx.env, home: ctx.root }),
        {},
      )
    }

    const diags = diagnosticLines(ctx.antigravityHome).filter((d) => d.phase === 'periodic' && d.status === 'ok')
    assert.equal(diags.length, 1)
    assert.equal(diags[0].everyModelSteps, 3)
    assert.equal(diags[0].modelSteps, 3)
  } finally {
    ctx.cleanup()
  }
})

test('periodic checks count events, including nonconsecutive indices, without counting immediate duplicates', async () => {
  const ctx = makeTempEnv()
  try {
    const base = {
      hookEventName: 'PreInvocation', conversationId: 'events', cwd: ctx.project,
      artifactDirectoryPath: ctx.artifacts,
    }
    const invoke = (invocationNum, initialNumSteps) => handleAntigravityHook({
      ...base, invocationNum, initialNumSteps,
    }, { env: ctx.env, home: ctx.root })
    const config = { periodicCheckSteps: 3, authorizedScripts: [makeRecorderScript(ctx)] }
    writeAdapterConfig(ctx.antigravityHome, { authorizedScripts: [] })
    assert.deepEqual(await invoke(0, 0), {})
    writeAdapterConfig(ctx.antigravityHome, config)
    assert.ok((await invoke(0, 0)).injectSteps)
    assert.deepEqual(await invoke(3, 5), {})
    assert.deepEqual(await invoke(3, 5), {})
    assert.deepEqual(await invoke(7, 13), {})
    assert.ok((await invoke(1, 14)).injectSteps)
    assert.deepEqual(await invoke(1, 14), {})
    assert.deepEqual(await invoke(8), {})
    assert.deepEqual(await invoke(11), {})
    assert.ok((await invoke(25)).injectSteps)
  } finally { ctx.cleanup() }
})

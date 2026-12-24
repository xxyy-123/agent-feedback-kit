import { rm } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_PERIODIC_CHECK_STEPS,
  executeHooks,
  parseHookOutput,
  resolveSettings,
} from '../bridge.mjs'
import { makeTempEnv, writeAdapterConfig, writeMockScript } from './helpers.mjs'

test('resolveSettings defaults to unconfigured and never reads Codex or DSH configs', () => {
  const ctx = makeTempEnv('afk-agy-bridge-')
  try {
    const settings = resolveSettings({ env: ctx.env, home: ctx.root })
    assert.equal(settings.enabled, true)
    assert.equal(settings.periodicCheckSteps, DEFAULT_PERIODIC_CHECK_STEPS)
    assert.deepEqual(settings.authorizedScripts, [])
    assert.deepEqual(settings.configProblems, [])
  } finally {
    ctx.cleanup()
  }
})

test('resolveSettings resolves relative paths, deduplicates, and reports invalid config safely', () => {
  const ctx = makeTempEnv('afk-agy-bridge-cfg-')
  try {
    writeAdapterConfig(ctx.antigravityHome, {
      enabled: true,
      periodicCheckSteps: 7,
      authorizedScripts: [
        'scripts/a.cjs',
        './scripts/a.cjs',
        join(ctx.antigravityHome, 'scripts', 'a.cjs'),
      ],
    })
    const settings = resolveSettings({ env: ctx.env, home: ctx.root })
    assert.equal(settings.periodicCheckSteps, 7)
    assert.equal(settings.authorizedScripts.length, 1)
    assert.equal(settings.authorizedScripts[0], join(ctx.antigravityHome, 'scripts', 'a.cjs'))
    assert.deepEqual(settings.configProblems, [])

    writeAdapterConfig(ctx.antigravityHome, {
      periodicCheckSteps: -3,
      authorizedScripts: 'not-an-array',
    })
    const bad = resolveSettings({ env: ctx.env, home: ctx.root })
    assert.equal(bad.periodicCheckSteps, DEFAULT_PERIODIC_CHECK_STEPS)
    assert.deepEqual(bad.authorizedScripts, [])
    assert.equal(bad.configProblems.length, 2)
  } finally {
    ctx.cleanup()
  }
})

test('executeHooks passes exact stdin/env/cwd and extracts Codex-style outputs', async () => {
  const ctx = makeTempEnv('afk-agy-bridge-exec-')
  try {
    const script = writeMockScript(ctx.root, 'echo.cjs', `
      const fs = require('node:fs')
      const input = JSON.parse(fs.readFileSync(0, 'utf8'))
      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: input.hook_event_name,
          additionalContext: 'ctx:' + input.session_id + ':' + process.env.ANTIGRAVITY_AGENT_FEEDBACK_KIT + ':' + process.cwd()
        }
      }))
    `)
    writeAdapterConfig(ctx.antigravityHome, { authorizedScripts: [script] })
    const settings = resolveSettings({ env: ctx.env, home: ctx.root })
    const res = await executeHooks('UserPromptSubmit', {
      session_id: 's1',
      cwd: ctx.project,
      hook_event_name: 'UserPromptSubmit',
      prompt: 'hi',
    }, settings)

    assert.equal(res.status, 'ok')
    assert.equal(res.ran, 1)
    assert.equal(res.texts.length, 1)
    const prefix = 'ctx:s1:1:'
    assert.ok(res.texts[0].startsWith(prefix))
    assert.equal(realpathSync.native(res.texts[0].slice(prefix.length)), realpathSync.native(ctx.project))
  } finally {
    ctx.cleanup()
  }
})

test('executeHooks fails open on missing script, non-zero exit, bad JSON, oversized stdout, and timeout', async () => {
  const ctx = makeTempEnv('afk-agy-bridge-fail-')
  try {
    const missing = join(ctx.root, 'does-not-exist.cjs')
    const failExit = writeMockScript(ctx.root, 'fail.cjs', 'process.exit(3)')
    const badJson = writeMockScript(ctx.root, 'bad.cjs', 'console.log("not json")')
    const huge = writeMockScript(ctx.root, 'huge.cjs', 'process.stdout.write("x".repeat(4096))')
    const slow = writeMockScript(ctx.root, 'slow.cjs', 'setTimeout(() => console.log("{}"), 5000)')
    const good = writeMockScript(ctx.root, 'good.cjs', 'console.log(JSON.stringify({ systemMessage: "survived" }))')

    writeAdapterConfig(ctx.antigravityHome, {
      authorizedScripts: [missing, failExit, badJson, huge, slow, good],
      defaultTimeoutSec: 1,
      maxOutputBytes: 1024,
    })
    const settings = resolveSettings({ env: ctx.env, home: ctx.root })
    const res = await executeHooks('SessionStart', {
      session_id: 's1',
      cwd: ctx.project,
      hook_event_name: 'SessionStart',
    }, settings)

    assert.equal(res.status, 'ok')
    assert.equal(res.ran, 6)
    assert.deepEqual(res.texts, ['survived'])
    assert.equal(res.diagnostics.filter((d) => d.error).length, 5)
    assert.equal(res.diagnostics[4].timedOut, true)
  } finally {
    await rm(ctx.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('parseHookOutput accepts trailing JSON line and rejects non-objects', () => {
  assert.deepEqual(parseHookOutput('debug line\n{"systemMessage":"ok"}'), { systemMessage: 'ok' })
  assert.equal(parseHookOutput('   '), null)
  assert.throws(() => parseHookOutput('["array"]'))
})

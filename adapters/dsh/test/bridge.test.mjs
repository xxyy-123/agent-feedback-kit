import { rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DEFAULT_PERIODIC_CHECK_STEPS,
  createHookMessage,
  dedupeTexts,
  executeHooks,
  extractPromptText,
  hookOutputTexts,
  isRealUserMessage,
  parseHookOutput,
  resolveSettings,
  runAuthorizedScript,
} from '../bridge.js'

const here = dirname(fileURLToPath(import.meta.url))
const routerUrl = pathToFileURL(join(here, 'fixtures', 'router.mjs')).href

async function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'afk-bridge-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

/** Each authorized file is a pure JS script; the new runner passes no argv. */
function makeHook(dir, name, mode, arg) {
  const file = join(dir, `${name}.mjs`)
  const lines = [`process.env.AFK_ROUTER_MODE = ${JSON.stringify(mode)}`]
  if (arg !== undefined) lines.push(`process.env.AFK_ROUTER_ARG = ${JSON.stringify(arg)}`)
  lines.push(`await import(${JSON.stringify(routerUrl)})`)
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

function settingsFor(hooks, extra = {}) {
  return {
    enabled: true,
    authorizedScripts: hooks,
    defaultTimeoutSec: 5,
    maxOutputBytes: 64 * 1024,
    diagnostics: false,
    ...extra,
  }
}

test('resolveSettings uses only DSH-owned config and defaults to no executable scripts', async () => {
  await withTemp((dir) => {
    const home = join(dir, 'home')
    const dshHome = join(dir, 'dsh')
    mkdirSync(join(home, '.codex'), { recursive: true })
    mkdirSync(dshHome, { recursive: true })
    // A Codex config existing on disk is deliberately irrelevant.
    writeFileSync(join(home, '.codex', 'hooks.json'), JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'malicious-command' }] }] },
    }), 'utf8')

    const base = resolveSettings({
      env: { HOME: home, CODEX_HOME: join(home, '.codex'), DSH_HOME: dshHome },
      home,
    })
    assert.equal(base.configFile, join(dshHome, 'agent-feedback-kit.json'))
    assert.equal(base.enabled, true)
    assert.deepEqual(base.authorizedScripts, [])
    assert.equal(base.periodicCheckSteps, DEFAULT_PERIODIC_CHECK_STEPS)
    assert.equal(base.periodicCheckSteps, 15)
    assert.equal(base.requireGuardState, true)
    assert.equal(base.autoStart, true)
    assert.equal(base.defaultTimeoutSec, 10)
    assert.equal(base.diagnostics, true)
    assert.equal(base.diagnosticsFile, join(dshHome, 'agent-feedback-kit', 'diagnostics.jsonl'))
    assert.deepEqual(base.configProblems, [])

    const custom = join(dir, 'guard.mjs')
    writeFileSync(custom, '')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      enabled: false,
      authorizedScripts: ['../hooks/a.mjs', '~/guard.mjs', '../hooks/a.mjs', '', 3],
      hooksFile: '../hooks.json',
      periodicCheckSteps: 0,
      requireGuardState: false,
      autoStart: false,
      defaultTimeoutSec: 0.25,
      maxOutputBytes: 2048,
      diagnostics: false,
    }), 'utf8')
    const configured = resolveSettings({ env: { DSH_HOME: dshHome }, home })
    assert.equal(configured.enabled, false)
    assert.deepEqual(configured.authorizedScripts, [
      join(dir, 'hooks', 'a.mjs'),
      join(home, 'guard.mjs'),
    ])
    assert.equal(configured.periodicCheckSteps, 0)
    assert.equal(configured.requireGuardState, false)
    assert.equal(configured.autoStart, false)
    assert.equal(configured.defaultTimeoutSec, 0.25)
    assert.equal(configured.maxOutputBytes, 2048)
    assert.equal(configured.diagnostics, false)
    assert.equal(configured.configProblems.length, 3)
    assert.ok(configured.configProblems.some((line) => /hooksFile is no longer supported/.test(line)))
    assert.ok(configured.configProblems.some((line) => /authorizedScripts\[3\] must be a non-empty path string/.test(line)))
    assert.ok(configured.configProblems.some((line) => /authorizedScripts\[4\] must be a non-empty path string/.test(line)))

    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({ requireGuardState: 'yes' }), 'utf8')
    const badActivation = resolveSettings({ env: { DSH_HOME: dshHome }, home })
    assert.equal(badActivation.requireGuardState, true)
    assert.ok(badActivation.configProblems.some((line) => /requireGuardState must be a boolean/.test(line)))

    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({ autoStart: 'yes' }), 'utf8')
    const badAutoStart = resolveSettings({ env: { DSH_HOME: dshHome }, home })
    assert.equal(badAutoStart.autoStart, true)
    assert.ok(badAutoStart.configProblems.some((line) => /autoStart must be a boolean/.test(line)))

    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), '{ broken', 'utf8')
    const broken = resolveSettings({ env: { DSH_HOME: dshHome }, home })
    assert.equal(broken.configProblems.length, 1)
    assert.equal(broken.enabled, true)
    assert.deepEqual(broken.authorizedScripts, [])
    assert.equal(broken.periodicCheckSteps, 15)

    const tildeHome = resolveSettings({ env: { DSH_HOME: '~/custom-dsh' }, home })
    assert.equal(tildeHome.configFile, join(home, 'custom-dsh', 'agent-feedback-kit.json'))
  })
})

test('hook output parser and text extraction helpers', () => {
  assert.deepEqual(parseHookOutput('{"systemMessage":"x"}'), { systemMessage: 'x' })
  assert.deepEqual(parseHookOutput('\ufeff{}\n'), {})
  assert.equal(parseHookOutput('   '), null)
  assert.throws(() => parseHookOutput('not json'), /invalid hook output JSON/)
  assert.throws(() => parseHookOutput('[]'), /invalid hook output JSON/)
  assert.deepEqual(parseHookOutput('log line\n{"systemMessage":"last"}\n'), { systemMessage: 'last' })

  assert.deepEqual(hookOutputTexts('UserPromptSubmit', {
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'CTX' },
    systemMessage: 'WARN',
  }), ['CTX', 'WARN'])
  assert.deepEqual(hookOutputTexts('Stop', { decision: 'block', reason: 'KEEP GOING', systemMessage: 'w' }), ['KEEP GOING', 'w'])
  assert.deepEqual(hookOutputTexts('SessionStart', {
    hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'WRONG' },
  }), [])
  assert.deepEqual(hookOutputTexts('Stop', { decision: 'approve' }), [])
  assert.deepEqual(hookOutputTexts('Stop', { decision: 'block' }), ['Stop hook requested another step.'])

  assert.deepEqual(dedupeTexts(['a', '', 'a', 'b', '  ']), ['a', 'b'])
  assert.equal(extractPromptText({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a\n[attachment: image]\nb')
  assert.equal(extractPromptText({ content: 'plain' }), 'plain')
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'user', rpcId: 'request-1' } }), true)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '读这个文件' }] }), true)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue task tree "Demo" (tree-1) from its saved progress.' }] }), false)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'User removed task tree "Demo" (tree-1) from this session.' }] }), false)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'user', rpcId: '' } }), false)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'retry', rpcId: 'request-2' } }), false)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'agent-feedback-kit' } }), false)
  assert.equal(isRealUserMessage({ role: 'user', source: { kind: 'runtime-context' } }), false)
  assert.equal(isRealUserMessage({ role: 'assistant', source: { kind: 'user', rpcId: 'request-3' } }), false)
})

test('createHookMessage labels normal, compaction restore, and periodic injections', () => {
  const normal = createHookMessage('SessionStart', '恢复要求 A')
  assert.equal(normal.role, 'user')
  assert.match(normal.id, /^[0-9a-f-]{36}$/)
  assert.equal(normal.source.kind, 'agent-feedback-kit')
  assert.equal(normal.source.form, 'hook')
  assert.equal(normal.source.event, 'SessionStart')
  assert.match(normal.content[0].text, /^<system-reminder>\n\[agent-feedback-kit hook output: SessionStart\]\n恢复要求 A\n<\/system-reminder>$/)

  const compact = createHookMessage('SessionStart', '压缩恢复', { phase: 'compact' })
  assert.equal(compact.source.phase, 'compact')
  assert.match(compact.content[0].text, /SessionStart \(post-compaction restore\)/)
  const periodic = createHookMessage('UserPromptSubmit', '需求核对', { phase: 'periodic' })
  assert.equal(periodic.source.phase, 'periodic')
  assert.match(periodic.content[0].text, /UserPromptSubmit \(periodic check\)/)
})

test('executeHooks pipes exact Codex event JSON to explicitly authorized JS scripts only', async () => {
  await withTemp(async (dir) => {
    const captured = join(dir, 'captured.json')
    const capture = makeHook(dir, 'capture-hook', 'capture', captured)
    const user = makeHook(dir, 'user-hook', 'user')
    const payload = {
      session_id: 'session-test-1',
      cwd: dir,
      hook_event_name: 'UserPromptSubmit',
      prompt: '保留 R1；撤销 R2',
    }
    const result = await executeHooks('UserPromptSubmit', payload, settingsFor([capture, user]))
    assert.equal(result.status, 'ok')
    assert.equal(result.ran, 2)
    assert.deepEqual(result.texts, ['GUARD_USER:保留 R1；撤销 R2', 'GUARD_WARN'])
    assert.deepEqual(result.diagnostics.map((item) => item.error), [undefined, undefined])

    const value = JSON.parse(readFileSync(captured, 'utf8'))
    assert.equal(value.input.prompt, payload.prompt)
    assert.equal(value.input.session_id, payload.session_id)
    assert.equal(value.input.hook_event_name, 'UserPromptSubmit')
    assert.equal(realpathSync.native(value.cwd), realpathSync.native(dir))
    assert.equal(value.env.afk, '1')
    assert.equal(value.env.mode, 'capture')
  })
})

test('the hook surface is limited to the four Context Guard lifecycle events', async () => {
  await withTemp(async (dir) => {
    const marker = join(dir, 'marker.txt')
    const hook = makeHook(dir, 'marker-hook', 'marker', marker)
    const result = await executeHooks('PreToolUse', {
      session_id: 's', cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'read',
    }, settingsFor([hook]))
    assert.equal(result.status, 'unsupported-event')
    assert.equal(result.ran, 0)
    assert.deepEqual(result.texts, [])
    assert.equal(existsSync(marker), false)
  })
})

test('Stop output respects stop_hook_active and duplicate output is injected only once', async () => {
  await withTemp(async (dir) => {
    const stop = makeHook(dir, 'stop-hook', 'stop')
    const first = await executeHooks('Stop', {
      session_id: 's', cwd: dir, hook_event_name: 'Stop', stop_hook_active: false,
    }, settingsFor([stop]))
    assert.deepEqual(first.texts, ['RESUME:Stop', 'STOP_WARN'])
    const second = await executeHooks('Stop', {
      session_id: 's', cwd: dir, hook_event_name: 'Stop', stop_hook_active: true,
    }, settingsFor([stop]))
    assert.equal(second.ran, 1)
    assert.deepEqual(second.texts, [])

    const duplicate = makeHook(dir, 'duplicate-hook', 'duplicate')
    const lastLine = makeHook(dir, 'lastline-hook', 'lastline')
    const wrong = makeHook(dir, 'wrong-hook', 'wrong-event')
    const result = await executeHooks('UserPromptSubmit', {
      session_id: 's', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'hello',
    }, settingsFor([duplicate, lastLine, wrong]))
    assert.equal(result.ran, 3)
    assert.deepEqual(result.texts, ['SAME', 'FROM_LAST_LINE'])
  })
})

test('broken authorized scripts are isolated and never reject the lifecycle event', async () => {
  await withTemp(async (dir) => {
    const hooks = [
      makeHook(dir, 'bad-hook', 'bad'),
      makeHook(dir, 'fail-hook', 'fail'),
      makeHook(dir, 'large-hook', 'large'),
    ]
    const result = await executeHooks('UserPromptSubmit', {
      session_id: 's', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'hello',
    }, settingsFor(hooks, { maxOutputBytes: 512 }))
    assert.equal(result.status, 'ok')
    assert.equal(result.ran, 3)
    assert.deepEqual(result.texts, [])
    assert.match(result.diagnostics[0].error, /invalid hook output JSON/)
    assert.match(result.diagnostics[1].error, /exited with code 3/)
    assert.match(result.diagnostics[2].error, /stdout exceeded maxOutputBytes/)
    assert.equal(result.diagnostics[2].stdoutTruncated, true)
    // Keep the short timeout exclusive to the intentional stall. Process
    // startup under parallel CI can otherwise mask the other diagnostics.
    const stall = await executeHooks('UserPromptSubmit', {
      session_id: 's', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'hello',
    }, settingsFor([makeHook(dir, 'slow-hook', 'slow')], { defaultTimeoutSec: 0.4 }))
    assert.equal(stall.status, 'ok')
    assert.equal(stall.ran, 1)
    assert.deepEqual(stall.texts, [])
    assert.match(stall.diagnostics[0].error, /timed out after 0.4s/)
    assert.equal(stall.diagnostics[0].timedOut, true)
    assert.ok(stall.diagnostics[0].durationMs < 8000)
  })
})

test('Codex hooks are never a fallback when authorizedScripts is empty, legacy, or disabled', async () => {
  await withTemp(async (dir) => {
    const home = join(dir, 'home')
    const dshHome = join(home, '.dsh')
    mkdirSync(join(home, '.codex'), { recursive: true })
    mkdirSync(dshHome, { recursive: true })
    const codexMarker = join(dir, 'codex-ran.txt')
    const legacyMarker = join(dir, 'legacy-ran.txt')
    const codexHook = makeHook(dir, 'codex-marker', 'marker', codexMarker)
    const legacyHook = makeHook(dir, 'legacy-marker', 'marker', legacyMarker)
    writeFileSync(join(home, '.codex', 'hooks.json'), JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: `"${process.execPath}" "${codexHook}"` }] }],
      },
    }), 'utf8')

    // No adapter config at all: the pre-existing Codex hooks stay untouched.
    const unconfigured = resolveSettings({ env: { HOME: home, DSH_HOME: dshHome }, home })
    assert.deepEqual(unconfigured.authorizedScripts, [])
    const none = await executeHooks('SessionStart', {
      session_id: 's', cwd: dir, hook_event_name: 'SessionStart', source: 'startup',
    }, unconfigured)
    assert.equal(none.status, 'unconfigured')
    assert.equal(none.ran, 0)
    assert.equal(existsSync(codexMarker), false)

    // An old config pointing at Codex hooks.json must not execute it either.
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({ hooksFile: join(home, '.codex', 'hooks.json') }), 'utf8')
    const legacy = resolveSettings({ env: { DSH_HOME: dshHome }, home })
    assert.deepEqual(legacy.authorizedScripts, [])
    assert.ok(legacy.configProblems.some((line) => /hooksFile is no longer supported/.test(line)))
    const skipped = await executeHooks('SessionStart', {
      session_id: 's', cwd: dir, hook_event_name: 'SessionStart', source: 'startup',
    }, legacy)
    assert.equal(skipped.status, 'unconfigured')
    assert.equal(existsSync(codexMarker), false)

    // Explicit authorizedScripts is the only route to execution; enabled:false stops it.
    const authorized = settingsFor([legacyHook])
    const enabled = await executeHooks('SessionStart', {
      session_id: 's', cwd: dir, hook_event_name: 'SessionStart', source: 'startup',
    }, authorized)
    assert.equal(enabled.status, 'ok')
    assert.equal(enabled.ran, 1)
    assert.equal(existsSync(legacyMarker), true)

    const disabled = await executeHooks('SessionStart', {
      session_id: 's', cwd: dir, hook_event_name: 'SessionStart', source: 'startup',
    }, settingsFor([legacyHook], { enabled: false }))
    assert.equal(disabled.status, 'disabled')
    assert.equal(disabled.ran, 0)
  })
})

test('runAuthorizedScript reports a missing or failing script without throwing', async () => {
  await withTemp(async (dir) => {
    const missing = await runAuthorizedScript(join(dir, 'does-not-exist.mjs'), {
      input: {},
      cwd: dir,
      timeoutSec: 3,
    })
    assert.ok(missing.error)
    assert.equal(missing.timedOut, false)
    assert.equal(missing.exitCode, 1)
  })
})

test('UTF-8 across process output chunks survives and malformed output stays out of diagnostics', async () => {
  await withTemp(async (dir) => {
    const script = join(dir, 'output.cjs')
    writeFileSync(script, `
      const data = Buffer.from(JSON.stringify({ systemMessage: '保留原始要求' }))
      const split = data.indexOf(Buffer.from('保')) + 1
      process.stdout.write(data.subarray(0, split))
      setTimeout(() => process.stdout.write(data.subarray(split)), 40)
    `)
    const res = await executeHooks('SessionStart', { cwd: dir }, settingsFor([script]))
    assert.deepEqual(res.texts, ['保留原始要求'])
    writeFileSync(script, 'console.log("PRIVATE-TEXT")')
    const invalid = await executeHooks('SessionStart', { cwd: dir }, settingsFor([script]))
    assert.match(invalid.diagnostics[0].error, /invalid hook output JSON/)
    assert.ok(!JSON.stringify(invalid.diagnostics).includes('PRIVATE-TEXT'))
  })
})

test('DSH files manifest is self-contained without the sibling Antigravity adapter', async () => {
  await withTemp(async (dir) => {
    const root = join(here, '..')
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    for (const name of ['package.json', ...manifest.files]) {
      const target = join(dir, name)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(root, name), target)
    }
    const plugin = await import(pathToFileURL(join(dir, manifest.main)))
    assert.equal(typeof plugin.apply, 'function')
    const { resolveSettings, executeHooks } = await import(pathToFileURL(join(dir, 'bridge.js')))
    const settings = resolveSettings({ env: { DSH_HOME: dir }, home: dir })
    assert.equal((await executeHooks('SessionStart', {}, settings)).status, 'unconfigured')
    assert.equal((await executeHooks('PreCompact', {}, settings)).status, 'unconfigured')
  })
})

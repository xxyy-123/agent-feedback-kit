import { readFileSync as readManifest } from 'node:fs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply, name, VERSION } from '../host.js'
import {
  diagnosticLines,
  fakeAgent,
  makeContext,
  makeHook,
  pluginMessage,
  runtimeMessage,
  userMessage,
  waitFor,
  withDshHome,
} from './helpers.mjs'

function setupProject() {
  const root = mkdtempSync(join(tmpdir(), 'afk-plugin-'))
  const dshHome = join(root, 'dsh-home')
  const project = join(root, 'project')
  const hooks = join(root, 'hooks')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(hooks, { recursive: true })
  return { root, dshHome, project, hooks }
}

function writeConfig(dshHome, value) {
  writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify(value), 'utf8')
}

test('DSH adapter maps lifecycle events, restores compaction, and guards Stop loops', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeConfig(dshHome, {
      authorizedScripts: [hook],
      defaultTimeoutSec: 5,
      periodicCheckSteps: 0,
      requireGuardState: false,
    })

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      assert.equal(name, 'agent-feedback-kit')
      assert.equal(VERSION, JSON.parse(readManifest(new URL('../package.json', import.meta.url), 'utf8')).version)
      assert.ok(harness.logs.info.some((line) => line.includes('agent-feedback-kit adapter loaded (authorized scripts: 1, periodic check: 0 steps)')))

      const created = harness.handlers.get('agent/created')[0]
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const signal = new AbortController().signal

      // 1. Startup guidance is queued without waking the agent.
      const agent = fakeAgent('agent-1', project)
      await created({ agent, source: 'startup', signal })
      assert.equal(agent.injected.length, 1)
      assert.equal(agent.injected[0].source.kind, 'agent-feedback-kit')
      assert.equal(agent.injected[0].source.event, 'SessionStart')
      assert.match(agent.injected[0].content[0].text, /SESSION:startup:agent-1/)
      assert.equal(agent.steered.length, 0)

      // 2. pre-step: only real user messages trigger UserPromptSubmit.
      const originalMessages = [
        userMessage('u1', '长期要求：R1；已撤销：R2'),
        runtimeMessage('runtime-1', 'environment snapshot'),
        pluginMessage(),
      ]
      const stepOne = await preStep(
        { agent, messages: originalMessages, turn: 1, step: 1, signal },
        async () => ({ kind: 'enter', messages: originalMessages }),
      )
      assert.equal(stepOne.kind, 'enter')
      assert.deepEqual(stepOne.messages.slice(0, 3), originalMessages)
      assert.equal(stepOne.messages.length, 4)
      assert.equal(stepOne.messages[3].source.kind, 'agent-feedback-kit')
      assert.equal(stepOne.messages[3].source.event, 'UserPromptSubmit')
      assert.match(stepOne.messages[3].content[0].text, /GUARD_USER:长期要求：R1；已撤销：R2/)
      assert.match(stepOne.messages[3].content[0].text, /GUARD_WARN/)
      assert.equal(agent.injected.length, 1)
      assert.equal(agent.steered.length, 0)

      // Tool/runtime/plugin messages on later steps must not re-trigger it.
      for (let index = 0; index < 3; index += 1) {
        const laterMessages = [pluginMessage(), runtimeMessage(`runtime-${index}`, 'later')]
        const later = await preStep(
          { agent, messages: [], turn: 1, step: 2 + index, signal },
          async () => ({ kind: 'enter', messages: laterMessages }),
        )
        assert.equal(later.messages.length, laterMessages.length)
        assert.deepEqual(later.messages, laterMessages)
      }
      let diagnostics = diagnosticLines(dshHome)
      assert.equal(diagnostics.filter((line) => line.hookEvent === 'UserPromptSubmit').length, 1)
      assert.equal(diagnostics.filter((line) => line.event === 'plugin/loaded' && line.version === VERSION).length, 1)
      const loaded = diagnostics.find((line) => line.event === 'plugin/loaded')
      assert.equal(loaded.authorizedScripts, 1)
      assert.equal(loaded.periodicCheckSteps, 0)

      // 3. Stop: first reminder steers/resumes one step; repeated calls in the
      // same turn are suppressed even if a third-party hook ignores the flag.
      await stopping({ agent, turn: 1, signal })
      assert.equal(agent.steered.length, 1)
      assert.equal(agent.steered[0].source.event, 'Stop')
      assert.match(agent.steered[0].content[0].text, /RESUME:Stop/)
      assert.match(agent.steered[0].content[0].text, /STOP_WARN/)
      await stopping({ agent, turn: 1, signal })
      assert.equal(agent.steered.length, 1)
      await stopping({ agent, turn: 2, signal })
      assert.equal(agent.steered.length, 2)
      diagnostics = diagnosticLines(dshHome)
      assert.ok(diagnostics.some((line) => line.hookEvent === 'Stop' && line.stop_hook_active === true))

      // A user follow-up clears the prior Stop state for the new turn.
      const followup = [userMessage('u2', '下一步')]
      await preStep(
        { agent, messages: followup, turn: 3, step: 1, signal },
        async () => ({ kind: 'enter', messages: followup }),
      )
      await stopping({ agent, turn: 3, signal })
      assert.equal(agent.steered.length, 3)
      await stopping({ agent, turn: 3, signal })
      assert.equal(agent.steered.length, 3)

      // 4. Automatic compaction (inside agent/pre-step) delivers PreCompact
      // guidance + SessionStart(compact) restoration on the next model call.
      sessionEvent(agent.session, {
        type: 'compaction/start',
        data: { compactionId: 'auto-1', turn: 3 },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end',
        data: { compactionId: 'auto-1', turn: 3 },
      })
      const postCompactionMessages = [runtimeMessage('runtime-post', 'compacted context')]
      const compacted = await preStep(
        { agent, messages: postCompactionMessages, turn: 3, step: 2, signal },
        async () => ({ kind: 'enter', messages: postCompactionMessages }),
      )
      assert.equal(compacted.messages.length, 2)
      const restored = compacted.messages[1]
      assert.equal(restored.source.kind, 'agent-feedback-kit')
      assert.equal(restored.source.event, 'SessionStart')
      assert.equal(restored.source.phase, 'compact')
      assert.match(restored.content[0].text, /PRECOMPACT:auto:PreCompact/)
      assert.match(restored.content[0].text, /SESSION:compact:agent-1/)
      assert.equal(agent.injected.length, 1, 'inline delivery should not use the manual timer path')

      // 5. Manual compaction (no in-flight pre-step) flushes to inject(), which
      // does not wake; the restored reminder waits for the next model call.
      sessionEvent(agent.session, {
        type: 'compaction/start',
        data: { compactionId: 'manual-1', turn: null },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end',
        data: { compactionId: 'manual-1', turn: null },
      })
      await waitFor(() => agent.injected.length === 2)
      const manualRestore = agent.injected[1]
      assert.equal(manualRestore.source.kind, 'agent-feedback-kit')
      assert.equal(manualRestore.source.event, 'SessionStart')
      assert.equal(manualRestore.source.phase, 'compact')
      assert.match(manualRestore.content[0].text, /PRECOMPACT:manual:PreCompact/)
      assert.match(manualRestore.content[0].text, /SESSION:compact:agent-1/)

      // 6. A failed compaction must not inject a restoration reminder.
      sessionEvent(agent.session, {
        type: 'compaction/start',
        data: { compactionId: 'failed-1', turn: 3 },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end',
        data: { compactionId: 'failed-1', turn: 3, error: { message: 'summary failed' } },
      })
      await waitFor(() => diagnosticLines(dshHome).filter((line) => line.hookEvent === 'PreCompact').length >= 3)
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      const afterFailure = await preStep(
        { agent, messages: [], turn: 3, step: 3, signal },
        async () => ({ kind: 'enter', messages: [runtimeMessage('r-fail', 'still here')] }),
      )
      assert.equal(afterFailure.messages.length, 1)
      assert.equal(afterFailure.messages[0].source.kind, 'runtime-context')
      assert.equal(agent.injected.length, 2)

      // 7. No prompt bodies in diagnostics, but hook runs and failures are logged.
      const rawDiagnostics = readFileSync(join(dshHome, 'agent-feedback-kit', 'diagnostics.jsonl'), 'utf8')
      assert.ok(!rawDiagnostics.includes('长期要求'))
      diagnostics = diagnosticLines(dshHome)
      assert.ok(diagnostics.some((line) => line.hookEvent === 'SessionStart' && line.source === 'compact'))
      assert.ok(diagnostics.some((line) => line.hookEvent === 'PreCompact' && line.trigger === 'manual'))
      assert.ok(diagnostics.some((line) => line.event === 'compaction/end' && line.status === 'failed'))

      // 8. enabled:false stops all hooks, including SessionStart injection.
      writeConfig(dshHome, { enabled: false, authorizedScripts: [hook] })
      const disabledMessages = [userMessage('u-disabled', '不应触发')]
      const disabledStep = await preStep(
        { agent, messages: disabledMessages, turn: 4, step: 1, signal },
        async () => ({ kind: 'enter', messages: disabledMessages }),
      )
      assert.equal(disabledStep.messages.length, 1)
      assert.equal(disabledStep.messages[0], disabledMessages[0])
      const secondAgent = fakeAgent('agent-2', project)
      await created({ agent: secondAgent, source: 'startup', signal })
      assert.equal(secondAgent.injected.length, 0)
      await stopping({ agent: secondAgent, turn: 1, signal })
      assert.equal(secondAgent.steered.length, 0)

      harness.handlers.get('agent/disposed')[0]({ agent })
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('hook failures fail open, aborted signals skip execution, and rejected steps stay rejected', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const bad = makeHook(hooks, 'bad', 'bad')
    const fail = makeHook(hooks, 'fail', 'fail')
    const markerFile = join(root, 'marker.txt')
    const marker = makeHook(hooks, 'marker', 'marker', markerFile)
    writeConfig(dshHome, {
      authorizedScripts: [bad, fail],
      defaultTimeoutSec: 2,
      periodicCheckSteps: 0,
      requireGuardState: false,
    })

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('agent-failure', project)

      await created({ agent, source: 'startup', signal: new AbortController().signal })
      assert.equal(agent.injected.length, 0)
      const messages = [userMessage('u', '继续')]
      const unchanged = await preStep(
        { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
        async () => ({ kind: 'enter', messages }),
      )
      assert.deepEqual(unchanged.messages, messages)
      assert.ok(harness.logs.warn.some((line) => line.startsWith('agent-feedback-kit: SessionStart: ')))
      assert.ok(harness.logs.warn.some((line) => line.startsWith('agent-feedback-kit: UserPromptSubmit: ')))

      const rejected = await preStep(
        { agent, messages: [], turn: 1, step: 2, signal: new AbortController().signal },
        async () => ({ kind: 'reject' }),
      )
      assert.deepEqual(rejected, { kind: 'reject' })

      // Aborted work must not even start the authorized child process.
      writeConfig(dshHome, { authorizedScripts: [marker], periodicCheckSteps: 0, requireGuardState: false })
      const abortedController = new AbortController()
      abortedController.abort()
      const abortedAgent = fakeAgent('agent-aborted', project)
      await created({ agent: abortedAgent, source: 'startup', signal: abortedController.signal })
      assert.equal(abortedAgent.injected.length, 0)
      const abortedDecision = await preStep(
        { agent: abortedAgent, messages, turn: 1, step: 1, signal: abortedController.signal },
        async () => ({ kind: 'enter', messages }),
      )
      assert.deepEqual(abortedDecision.messages, messages)
      assert.equal(existsSync(markerFile), false)

      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

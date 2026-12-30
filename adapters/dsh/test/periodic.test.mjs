import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../host.js'
import {
  diagnosticLines,
  fakeAgent,
  makeContext,
  makeHook,
  runtimeMessage,
  userMessage,
  withDshHome,
} from './helpers.mjs'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'afk-periodic-'))
  const dshHome = join(root, 'dsh-home')
  const project = join(root, 'project')
  const hooks = join(root, 'hooks')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(hooks, { recursive: true })
  const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
  return { root, dshHome, project, hook }
}

function writeConfig(dshHome, hook, extra = {}) {
  writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
    authorizedScripts: [hook],
    defaultTimeoutSec: 5,
    requireGuardState: false,
    ...extra,
  }), 'utf8')
}

async function enter(preStep, agent, step, promptMessages = []) {
  const messages = promptMessages.length ? promptMessages : [runtimeMessage(`runtime-${step}`, 'tool continuation')]
  return preStep(
    { agent, messages, turn: 1, step, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages }),
  )
}

function assertPeriodic(message, present) {
  if (!present) {
    assert.notEqual(message?.source?.phase, 'periodic', 'must not inject a periodic check on this step')
    return
  }
  assert.equal(message.source.kind, 'agent-feedback-kit')
  assert.equal(message.source.event, 'UserPromptSubmit')
  assert.equal(message.source.phase, 'periodic')
  assert.match(message.content[0].text, /PERIODIC_CHECK/)
}

test('default periodic requirement check is disabled (0) and opt-in interval fires at configured steps', async () => {
  const { root, dshHome, project, hook } = setup()
  try {
    writeConfig(dshHome, hook)
    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('session-default-off', project)
      await harness.handlers.get('agent/created')[0]({
        agent, source: 'startup', signal: new AbortController().signal,
      })
      for (let step = 1; step <= 20; step += 1) {
        const decision = await enter(preStep, agent, step)
        assert.equal(decision.messages.length, 1, 'default periodicCheckSteps=0 stays silent')
      }
      const loaded = diagnosticLines(dshHome).find((line) => line.event === 'plugin/loaded')
      assert.equal(loaded.periodicCheckSteps, 0)
    })

    writeConfig(dshHome, hook, { periodicCheckSteps: 15 })
    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('session-default', project)
      await harness.handlers.get('agent/created')[0]({
        agent, source: 'startup', signal: new AbortController().signal,
      })
      assert.equal(agent.injected.length, 1)

      let step = 1
      const initial = await enter(preStep, agent, step, [userMessage('u-initial', '长期要求')])
      assert.equal(initial.messages.length, 2)
      assert.match(initial.messages[1].content[0].text, /GUARD_USER:长期要求/)
      assertPeriodic(initial.messages[1], false)

      // Fourteen subsequent model steps still do not trigger the check.
      for (let count = 1; count <= 14; count += 1) {
        step += 1
        const decision = await enter(preStep, agent, step)
        assert.equal(decision.messages.length, 1, `step ${step} must not inject before threshold`)
        assertPeriodic(decision.messages[0], false)
      }
      // The 15th model step since the last check is the single injection point.
      step += 1
      const fifteenth = await enter(preStep, agent, step)
      assert.equal(fifteenth.messages.length, 2)
      assertPeriodic(fifteenth.messages[1], true)
      assert.doesNotMatch(fifteenth.messages[1].content[0].text, /GUARD_USER/)

      // Immediately following steps are silent again; no full requirements per tool call.
      for (let count = 1; count <= 14; count += 1) {
        step += 1
        const decision = await enter(preStep, agent, step)
        assert.equal(decision.messages.length, 1, 'interval restarts after a periodic injection')
        assertPeriodic(decision.messages[0], false)
      }
      // A second full interval triggers again, so this is not a one-shot.
      step += 1
      const second = await enter(preStep, agent, step)
      assert.equal(second.messages.length, 2)
      assertPeriodic(second.messages[1], true)

      const diagnostics = diagnosticLines(dshHome)
      const periodic = diagnostics.filter((line) => line.phase === 'periodic')
      assert.equal(periodic.length, 2)
      for (const line of periodic) {
        assert.equal(line.hookEvent, 'UserPromptSubmit')
        assert.equal(line.status, 'ok')
        assert.equal(line.everyModelSteps, 15)
        assert.equal(line.modelSteps, 15)
        assert.equal(line.texts, 1)
      }
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('periodic interval is configurable and resets after a real user message or native compaction restore', async () => {
  const { root, dshHome, project, hook } = setup()
  try {
    writeConfig(dshHome, hook, { periodicCheckSteps: 3 })
    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const agent = fakeAgent('session-three', project)
      await created({ agent, source: 'startup', signal: new AbortController().signal })
      assert.equal(agent.injected.length, 1)

      let step = 0
      for (let count = 1; count <= 2; count += 1) {
        step += 1
        const decision = await enter(preStep, agent, step)
        assert.equal(decision.messages.length, 1)
      }
      step += 1
      const first = await enter(preStep, agent, step)
      assert.equal(first.messages.length, 2)
      assertPeriodic(first.messages[1], true)

      // Two more counted steps, then a real user prompt on the would-be third:
      // the prompt check wins, resets the interval, and is not doubled.
      for (let count = 1; count <= 2; count += 1) {
        step += 1
        assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      }
      step += 1
      const prompted = await enter(preStep, agent, step, [userMessage('u-reset', '新要求')])
      assert.equal(prompted.messages.length, 2)
      assert.match(prompted.messages[1].content[0].text, /GUARD_USER:新要求/)
      assertPeriodic(prompted.messages[1], false)
      assert.equal(prompted.messages[1].source.phase, undefined)

      // Native compaction restoration is another full requirements injection,
      // so it also resets the periodic counter instead of stacking a second one.
      for (let count = 1; count <= 2; count += 1) {
        step += 1
        assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      }
      sessionEvent(agent.session, { type: 'compaction/start', data: { compactionId: 'p-1', turn: 1 } })
      sessionEvent(agent.session, { type: 'compaction/end', data: { compactionId: 'p-1', turn: 1 } })
      step += 1
      const restored = await enter(preStep, agent, step)
      assert.equal(restored.messages.length, 2)
      const restoreMessage = restored.messages[1]
      assert.equal(restoreMessage.source.phase, 'compact')
      assert.match(restoreMessage.content[0].text, /PRECOMPACT:auto:PreCompact/)
      assert.match(restoreMessage.content[0].text, /SESSION:compact:session-three/)
      assertPeriodic(restoreMessage, false)

      for (let count = 1; count <= 2; count += 1) {
        step += 1
        assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      }
      step += 1
      const afterReset = await enter(preStep, agent, step)
      assert.equal(afterReset.messages.length, 2)
      assertPeriodic(afterReset.messages[1], true)
      assert.equal(afterReset.messages[1].source.phase, 'periodic')

      // The periodic UserPromptSubmit branch is still the real Stop lifecycle:
      // the adapter doesn't fabricate a user message or break Stop guarding.
      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)
      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)

      const diagnostics = diagnosticLines(dshHome)
      assert.equal(diagnostics.filter((line) => line.phase === 'periodic').length, 2)
      const stop = diagnostics.find((line) => line.hookEvent === 'Stop' && line.stop_hook_active === false)
      assert.equal(stop.phase, undefined)
      assert.equal(stop.texts, 2)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('periodicCheckSteps: 0 disables the fallback while preserving normal prompt checks', async () => {
  const { root, dshHome, project, hook } = setup()
  try {
    writeConfig(dshHome, hook, { periodicCheckSteps: 0 })
    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('session-off', project)
      await harness.handlers.get('agent/created')[0]({
        agent, source: 'startup', signal: new AbortController().signal,
      })
      for (let step = 1; step <= 20; step += 1) {
        const decision = await enter(preStep, agent, step)
        assert.equal(decision.messages.length, 1)
      }
      const prompted = await enter(preStep, agent, 21, [userMessage('u-on', '真实输入')])
      assert.equal(prompted.messages.length, 2)
      assert.match(prompted.messages[1].content[0].text, /GUARD_USER:真实输入/)
      assertPeriodic(prompted.messages[1], false)
      const diagnostics = diagnosticLines(dshHome)
      assert.equal(diagnostics.filter((line) => line.phase === 'periodic').length, 0)
      assert.equal(diagnostics.find((line) => line.event === 'plugin/loaded').periodicCheckSteps, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

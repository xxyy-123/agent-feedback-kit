import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { apply } from '../host.js'
import {
  diagnosticLines,
  fakeAgent,
  makeContext,
  makeHook,
  runtimeMessage,
  userMessage,
  waitFor,
  withDshHome,
} from './helpers.mjs'

function setupProject() {
  const root = mkdtempSync(join(tmpdir(), 'afk-on-demand-'))
  const dshHome = join(root, 'dsh-home')
  const project = join(root, 'project')
  const hooks = join(root, 'hooks')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(hooks, { recursive: true })
  return { root, dshHome, project, hooks }
}

function recordFile(project, sessionId) {
  return join(project, 'work', 'tasks', `guard-${sessionId}`, 'intent.json')
}

function activate(project, sessionId) {
  const file = recordFile(project, sessionId)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '{}', 'utf8')
  return file
}

async function preStep(handler, agent, messages, step, turn = 1) {
  return handler(
    { agent, messages, turn, step, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages }),
  )
}

test('default on-demand activation is silent without a guard record and stops when it is removed', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 3,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const step = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const agent = fakeAgent('idle-session', project)

      await created({ agent, source: 'startup', signal: new AbortController().signal })
      assert.equal(agent.injected.length, 0, 'no startup hook before Context Guard is active')
      const first = userMessage('u-1', '普通短问答')
      const firstDecision = await preStep(step, agent, [first], 1)
      assert.deepEqual(firstDecision.messages, [first])
      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 0)
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'hook').length, 0)

      // Creating this session's real record is the opt-in boundary.
      activate(project, 'idle-session')
      const activePrompt = userMessage('u-2', '继续长任务')
      const activeDecision = await preStep(step, agent, [activePrompt], 2)
      assert.equal(activeDecision.messages.length, 2)
      assert.equal(activeDecision.messages[1].source.kind, 'agent-feedback-kit')
      assert.match(activeDecision.messages[1].content[0].text, /GUARD_USER:继续长任务/)

      // The normal 3-step interval still applies once the record exists.
      for (let count = 1; count <= 2; count += 1) {
        const quiet = await preStep(step, agent, [runtimeMessage(`runtime-${count}`, 'work')], 2 + count)
        assert.equal(quiet.messages.length, 1)
      }
      const periodic = await preStep(step, agent, [runtimeMessage('runtime-3', 'work')], 5)
      assert.equal(periodic.messages.length, 2)
      assert.equal(periodic.messages[1].source.phase, 'periodic')
      assert.match(periodic.messages[1].content[0].text, /PERIODIC_CHECK/)

      await stopping({ agent, turn: 2, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)
      const hookRuns = diagnosticLines(dshHome).filter((line) => line.event === 'hook').length

      // A finished or abandoned record stops future injection immediately.
      // No cache or old requirement is retained by the adapter.
      rmSync(dirname(recordFile(project, 'idle-session')), { recursive: true, force: true })
      const afterRemoval = await preStep(step, agent, [runtimeMessage('runtime-after', 'ordinary work')], 6)
      assert.equal(afterRemoval.messages.length, 1)
      assert.equal(afterRemoval.messages[0].source.kind, 'runtime-context')
      await stopping({ agent, turn: 3, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'hook').length, hookRuns)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a subagent cannot activate hooks from its parent session record', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 2,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'parent-session')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const step = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const subagent = fakeAgent('parent-session', project, 'subagent')

      await created({ agent: subagent, source: 'subagent', signal: new AbortController().signal })
      assert.equal(subagent.injected.length, 0)
      for (let index = 1; index <= 3; index += 1) {
        const messages = [userMessage(`u-sub-${index}`, '子任务')]
        const decision = await preStep(step, subagent, messages, index)
        assert.deepEqual(decision.messages, messages)
      }
      await stopping({ agent: subagent, turn: 1, signal: new AbortController().signal })
      assert.equal(subagent.steered.length, 0)
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'hook').length, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('removing a guard record drops a pending native compaction restoration', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'compacting-session')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const agent = fakeAgent('compacting-session', project)

      await preStep(step, agent, [runtimeMessage('before-compact', 'work')], 1)
      assert.equal(agent.injected.length, 0)

      // End of native compaction queues PreCompact + SessionStart(compact)
      // guidance. The guard record is then removed before that automatic
      // delivery can be claimed by the next model step.
      sessionEvent(agent.session, {
        type: 'compaction/start', data: { compactionId: 'removed-guard', turn: 1 },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end', data: { compactionId: 'removed-guard', turn: 1 },
      })
      rmSync(dirname(recordFile(project, 'compacting-session')), { recursive: true, force: true })

      const afterRemoval = [runtimeMessage('after-removal', 'ordinary work')]
      const inactive = await preStep(step, agent, afterRemoval, 2)
      assert.deepEqual(inactive.messages, afterRemoval)
      assert.equal(agent.injected.length, 0)

      // Recreating a record later must not resurrect the previous guard's
      // already-computed compaction output.
      activate(project, 'compacting-session')
      const afterReactivate = await preStep(step, agent, afterRemoval, 3)
      assert.deepEqual(afterReactivate.messages, afterRemoval)
      assert.equal(agent.injected.length, 0)

      // Let both already-started hook children exit before removing the
      // temporary cwd (Windows cannot delete a directory they still use).
      await waitFor(() => {
        const hooks = diagnosticLines(dshHome).filter((line) => line.event === 'hook')
        return hooks.some((line) => line.hookEvent === 'PreCompact')
          && hooks.some((line) => line.hookEvent === 'SessionStart' && line.source === 'compact')
      })
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

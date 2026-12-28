import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

function activate(project, sessionId, content = '{}') {
  const file = recordFile(project, sessionId)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
  return file
}

async function preStep(handler, agent, messages, step, turn = 1) {
  return handler(
    { agent, messages, turn, step, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages }),
  )
}

test('autoStart:false preserves manual opt-in, silence without a record, and immediate stop on removal', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 3,
      defaultTimeoutSec: 5,
      autoStart: false,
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

test('default auto-start creates a normal record only after two tool continuations and checks the first prompt once', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('auto-start-session', project)
      const original = '任务：修复导出\\n限制：\\n1. 禁止写生产数据；\\n2. 保留原始审计日志。'

      // The first answer is a plain model call. Do not take on a record for
      // a prompt that may be a one-message question.
      const first = userMessage('u-1', original)
      const firstDecision = await preStep(step, agent, [first], 1)
      assert.equal(firstDecision.messages.length, 1)
      assert.equal(existsSync(recordFile(project, 'auto-start-session')), false)
      assert.equal(
        diagnosticLines(dshHome).filter((line) => line.event === 'hook' || line.event === 'guard/auto-start').length,
        0,
      )

      // One tool continuation is still allowed to be a short lookup. It must
      // not create a record or add a hook call.
      const continuation1 = runtimeMessage('runtime-1', 'tool output')
      const firstContinuation = await preStep(step, agent, [continuation1], 2)
      assert.deepEqual(firstContinuation.messages, [continuation1])
      assert.equal(existsSync(recordFile(project, 'auto-start-session')), false)
      assert.equal(
        diagnosticLines(dshHome).filter((line) => line.event === 'hook' || line.event === 'guard/auto-start').length,
        0,
      )

      // After the second tool continuation the task is under way. A normal
      // Context Guard record starts from the untouched first prompt and the
      // real hook reviews that prompt once.
      const continuation2 = runtimeMessage('runtime-2', 'more tool output')
      const secondDecision = await preStep(step, agent, [continuation2], 3)
      assert.equal(secondDecision.messages.length, 2)
      const activation = secondDecision.messages[1]
      assert.equal(activation.source.kind, 'agent-feedback-kit')
      assert.equal(activation.source.event, 'UserPromptSubmit')
      assert.equal(activation.source.phase, 'auto-start')
      assert.ok(activation.content[0].text.includes(`GUARD_USER:${original}`))

      const file = recordFile(project, 'auto-start-session')
      const record = JSON.parse(readFileSync(file, 'utf8'))
      assert.equal(record.version, 1)
      assert.deepEqual(record.requirements, [{
        id: 'initial-request',
        text: original,
        source: 'user prompt (auto-start)',
        status: 'active',
        evidence: '',
      }])
      assert.equal(record.history.length, 2)
      assert.deepEqual(record.history.map((entry) => entry.op), ['init', 'add'])
      assert.equal(record.history[1].args[1], original)
      assert.match(record.history[0].at, /^\d{4}-\d\d-\d\dT/)
      assert.match(record.history[1].at, /^\d{4}-\d\d-\d\dT/)

      // No periodic check is due yet and the first prompt is not fed back a
      // second time as if it were a new user message.
      const thirdDecision = await preStep(step, agent, [runtimeMessage('runtime-3', 'more work')], 4)
      assert.equal(thirdDecision.messages.length, 1)
      assert.equal(agent.injected.length, 0)

      const diagnostics = diagnosticLines(dshHome)
      assert.equal(diagnostics.filter((line) => line.event === 'guard/auto-start').length, 1)
      assert.equal(diagnostics.filter((line) => line.event === 'guard/auto-start' && line.status === 'created').length, 1)
      const autoHooks = diagnostics.filter((line) => line.event === 'hook' && line.phase === 'auto-start')
      assert.equal(autoHooks.length, 1)
      assert.equal(autoHooks[0].status, 'ok')
      assert.equal(autoHooks[0].hookEvent, 'UserPromptSubmit')
      assert.equal(autoHooks[0].ran, 1)
      assert.equal(diagnostics.filter((line) => line.phase === 'periodic').length, 0)
      const rawDiagnostics = readFileSync(join(dshHome, 'agent-feedback-kit', 'diagnostics.jsonl'), 'utf8')
      assert.ok(!rawDiagnostics.includes(original), 'diagnostics must not contain the requirement text')
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auto-start is per root session, never resurrects a removed record without a new prompt, and a new prompt can re-arm it', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const firstAgent = fakeAgent('first-auto-session', project)
      const firstPrompt = userMessage('u-first', '第一条会话的原始任务：只允许读取')
      await preStep(step, firstAgent, [firstPrompt], 1)
      const firstContinuation = await preStep(step, firstAgent, [runtimeMessage('r-0', 'short lookup')], 2)
      assert.equal(firstContinuation.messages.length, 1)
      const started = await preStep(step, firstAgent, [runtimeMessage('r-1', 'tool output')], 3)
      assert.equal(started.messages.length, 2)
      const firstFile = recordFile(project, 'first-auto-session')
      assert.equal(existsSync(firstFile), true)

      // An unrelated root session has no prompt candidate yet, so runtime
      // activity cannot pull the first session's record into it.
      const other = fakeAgent('other-auto-session', project)
      const otherDecision = await preStep(step, other, [runtimeMessage('r-other', 'work')], 1)
      assert.equal(otherDecision.messages.length, 1)
      assert.equal(existsSync(recordFile(project, 'other-auto-session')), false)

      // Removing the record is the explicit owner's off switch. Merely doing
      // more work in the same task must not silently create it again.
      rmSync(dirname(recordFile(project, 'first-auto-session')), { recursive: true, force: true })
      const afterRemoval = await preStep(step, firstAgent, [runtimeMessage('r-2', 'more work')], 4)
      assert.equal(afterRemoval.messages.length, 1)
      assert.equal(existsSync(firstFile), false)
      assert.equal(
        diagnosticLines(dshHome).filter((line) => line.event === 'guard/auto-start').length,
        1,
        'removal without a new prompt must not create another record or hook run',
      )

      // A genuinely new user prompt is a new candidate and may start a new
      // normal record after its second tool continuation.
      const nextPrompt = userMessage('u-next', '新任务：生成只读报告')
      const newPromptDecision = await preStep(step, firstAgent, [nextPrompt], 5)
      assert.equal(newPromptDecision.messages.length, 1)
      assert.equal(existsSync(firstFile), false)
      const restartedOnce = await preStep(step, firstAgent, [runtimeMessage('r-3', 'new tool output')], 6)
      assert.equal(restartedOnce.messages.length, 1)
      assert.equal(existsSync(firstFile), false)
      const restarted = await preStep(step, firstAgent, [runtimeMessage('r-4', 'new tool output')], 7)
      assert.equal(restarted.messages.length, 2)
      assert.equal(restarted.messages[1].source.phase, 'auto-start')
      assert.ok(restarted.messages[1].content[0].text.includes('新任务：生成只读报告'))
      assert.equal(JSON.parse(readFileSync(firstFile, 'utf8')).requirements[0].text, '新任务：生成只读报告')
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'guard/auto-start').length, 2)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auto-start keeps earlier prompts until a later turn does enough work', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const agent = fakeAgent('multi-turn-start-session', project)
      const prompts = [
        '任务：构建导出器。约束：保留前导零；禁止写生产数据。',
        '为什么要保留前导零？',
        '把列顺序改为 id,name，其他约束不变。',
        '请实现并测试。',
      ]

      for (const [index, text] of prompts.entries()) {
        const turn = index + 1
        const decision = await preStep(step, agent, [userMessage(`u-${turn}`, text)], 1, turn)
        assert.equal(decision.messages.length, 1)
        assert.equal(existsSync(recordFile(project, 'multi-turn-start-session')), false)
        if (turn < prompts.length) await stopping({ agent, turn, signal: new AbortController().signal })
      }

      const firstContinuation = await preStep(step, agent, [runtimeMessage('r-1', 'tool output')], 2, 4)
      assert.equal(firstContinuation.messages.length, 1)
      assert.equal(existsSync(recordFile(project, 'multi-turn-start-session')), false)

      const activated = await preStep(step, agent, [runtimeMessage('r-2', 'more output')], 3, 4)
      assert.equal(activated.messages.length, 2, JSON.stringify(diagnosticLines(dshHome)))
      const record = JSON.parse(readFileSync(recordFile(project, 'multi-turn-start-session'), 'utf8'))
      assert.equal(
        record.requirements[0].text,
        [
          `User turn 1:\n${prompts[0]}`,
          `User turn 2:\n${prompts[1]}`,
          `User turn 3:\n${prompts[2]}`,
          `User turn 4:\n${prompts[3]}`,
        ].join('\n\n'),
      )
      const injected = activated.messages[1].content[0].text
      for (const prompt of prompts) assert.ok(injected.includes(prompt))
      assert.match(injected, /initial-request 是原始用户消息摘录/)
      assert.match(injected, /不要把整段历史原样当作一条长期要求/)
      assert.match(injected, /用 replace 把 initial-request 换成其中一条，或 revoke 这个占位/)
      assert.equal(
        diagnosticLines(dshHome).filter((line) => line.event === 'guard/auto-start' && line.status === 'created').length,
        1,
      )
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a standalone FAQ stays quiet across tool steps, and a mixed instruction can start a task', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const agent = fakeAgent('one-call-session', project)
      const question = userMessage('u-one', '只回答一个问题：这个函数返回什么？')
      await preStep(step, agent, [question], 1, 1)
      await preStep(step, agent, [runtimeMessage('r-faq-1', 'lookup')], 2, 1)
      await preStep(step, agent, [runtimeMessage('r-faq-2', 'lookup')], 3, 1)
      assert.equal(existsSync(recordFile(project, 'one-call-session')), false)

      // Even if some unrelated plugin or background wake creates another
      // model step without a real user message, it is a new turn and must not
      // manufacture a task record out of the old one-call question.
      const unrelated = await preStep(step, agent, [runtimeMessage('r-bg', 'other plugin context')], 2, 2)
      assert.equal(unrelated.messages.length, 1)
      assert.equal(existsSync(recordFile(project, 'one-call-session')), false)
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'guard/auto-start').length, 0)

      // The normal Stop path also discards any unstarted candidate.
      await stopping({ agent, turn: 2, signal: new AbortController().signal })
      assert.equal(existsSync(recordFile(project, 'one-call-session')), false)
      assert.equal(agent.steered.length, 0)

      const mixed = userMessage('u-mixed', '为什么不用组件库？现在只将 limit 改为 23')
      await preStep(step, agent, [mixed], 1, 3)
      await preStep(step, agent, [runtimeMessage('m1', 'working')], 2, 3)
      await preStep(step, agent, [runtimeMessage('m2', 'working')], 3, 3)
      const saved = JSON.parse(readFileSync(recordFile(project, 'one-call-session'), 'utf8'))
      assert.equal(saved.requirements[0].text, '为什么不用组件库？现在只将 limit 改为 23')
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

test('queued adapter messages from an old guard record epoch are withdrawn or filtered', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const step = harness.handlers.get('agent/pre-step')[0]

      // A DSH inject is durable: the startup message may be claimed by the
      // next model step even if the record was recreated before that step.
      activate(project, 'recreated-session')
      const recreated = fakeAgent('recreated-session', project)
      await created({
        agent: recreated, source: 'startup', signal: new AbortController().signal,
      })
      assert.equal(recreated.inbox.nextStep.length, 1)
      rmSync(dirname(recordFile(project, 'recreated-session')), { recursive: true, force: true })
      activate(project, 'recreated-session', '{"generation":2,"new":"record"}')

      // This is what DSH's next model step would claim from its inbox. The
      // startup message carries the first record's epoch and must be filtered.
      const afterRecreate = runtimeMessage('after-recreate', 'new record epoch')
      const claimed = [...recreated.inbox.nextStep, afterRecreate]
      recreated.inbox.nextStep.length = 0
      const recreatedDecision = await preStep(step, recreated, claimed, 1)
      assert.deepEqual(recreatedDecision.messages, [afterRecreate])

      // If the deletion is observed before that claim, the durable inbox
      // entry itself is withdrawn as well, so DSH never hands it to a step.
      activate(project, 'removed-session')
      const removed = fakeAgent('removed-session', project)
      await created({
        agent: removed, source: 'startup', signal: new AbortController().signal,
      })
      // Two stale entries next to each other exercise removal from a live
      // array: splicing during a naive forward iteration skips the second.
      const secondStale = structuredClone(removed.inbox.nextStep[0])
      secondStale.id = 'second-stale-startup'
      removed.inbox.nextStep.push(secondStale)
      assert.equal(removed.inbox.nextStep.length, 2)
      rmSync(dirname(recordFile(project, 'removed-session')), { recursive: true, force: true })
      const ordinaryWork = runtimeMessage('after-removal', 'ordinary work')
      const removedDecision = await preStep(step, removed, [ordinaryWork], 1)
      assert.deepEqual(removedDecision.messages, [ordinaryWork])
      assert.equal(removed.inbox.nextStep.length, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('recreating a guard record during compaction drops the pending restoration', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'epoch-compaction')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const agent = fakeAgent('epoch-compaction', project)
      await preStep(step, agent, [runtimeMessage('before', 'work')], 1)

      sessionEvent(agent.session, {
        type: 'compaction/start', data: { compactionId: 'recreated', turn: 1 },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end', data: { compactionId: 'recreated', turn: 1 },
      })

      // Recreate without first running an inactive step. The next step starts
      // before the 30 ms flush timer and must invalidate the old pending text.
      rmSync(dirname(recordFile(project, 'epoch-compaction')), { recursive: true, force: true })
      activate(project, 'epoch-compaction', '{"generation":2,"new":"record"}')
      const after = [runtimeMessage('after', 'new record epoch')]
      const inactive = await preStep(step, agent, after, 2)
      assert.deepEqual(inactive.messages, after)
      assert.equal(agent.injected.length, 0)

      // Let the pre-compaction child finish; no delayed SessionStart output
      // may reappear for the recreated record.
      await waitFor(() => diagnosticLines(dshHome).some((line) => (
        line.event === 'hook' && line.hookEvent === 'PreCompact'
      )))
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      assert.equal(agent.injected.length, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('slow startup, Stop, and compaction hooks cannot deliver after their record is replaced', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  const markers = join(root, 'markers')
  mkdirSync(markers, { recursive: true })
  try {
    const hook = join(hooks, 'slow-lifecycle.mjs')
    writeFileSync(hook, [
      'import { writeFileSync } from "node:fs"',
      'import { join } from "node:path"',
      'let raw = ""',
      'for await (const chunk of process.stdin) raw += chunk',
      'const input = JSON.parse(raw)',
      `const markerDir = ${JSON.stringify(markers)}`,
      'const marker = input.hook_event_name === "SessionStart" && input.source === "compact" ? "sessionstart-compact" : input.hook_event_name === "SessionStart" ? "sessionstart-startup" : input.hook_event_name === "Stop" ? "stop" : input.hook_event_name',
      'writeFileSync(join(markerDir, `${marker}.started`), "", "utf8")',
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)',
      'function out(value) { process.stdout.write(`${JSON.stringify(value)}\\n`) }',
      'if (input.hook_event_name === "SessionStart") out({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `OLD_SESSION:${input.source}` } })',
      'else if (input.hook_event_name === "PreCompact") out({ systemMessage: "OLD_PRECOMPACT" })',
      'else if (input.hook_event_name === "Stop") out({ decision: "block", reason: "OLD_STOP" })',
      'else if (input.hook_event_name === "UserPromptSubmit") out({ systemMessage: "OLD_PROMPT_SUBMIT" })',
      'else out({})',
    ].join('\n'), 'utf8')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'slow-session')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const step = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const agent = fakeAgent('slow-session', project)

      // In-flight startup from record epoch #1.
      const startup = created({
        agent, source: 'startup', signal: new AbortController().signal,
      })
      await waitFor(() => existsSync(join(markers, 'sessionstart-startup.started')))
      rmSync(dirname(recordFile(project, 'slow-session')), { recursive: true, force: true })
      activate(project, 'slow-session', '{"generation":2,"new":"record"}')
      await startup
      assert.equal(agent.injected.length, 0)

      // In-flight UserPromptSubmit from record epoch #2. The user's own
      // message must survive, but the hook output generated for the replaced
      // record must not be appended after its child eventually exits.
      const user = userMessage('u-slow', 'original prompt')
      const promptRun = preStep(step, agent, [user], 1)
      await waitFor(() => existsSync(join(markers, 'UserPromptSubmit.started')))
      rmSync(dirname(recordFile(project, 'slow-session')), { recursive: true, force: true })
      activate(project, 'slow-session', '{"generation":3,"new":"record"}')
      const promptDecision = await promptRun
      assert.deepEqual(promptDecision.messages, [user])
      assert.equal(agent.steered.length, 0)

      // In-flight Stop from record epoch #3. The hook still returns "block"
      // after the user has replaced the record; the adapter must not steer.
      const stopRun = stopping({
        agent, turn: 1, signal: new AbortController().signal,
      })
      await waitFor(() => existsSync(join(markers, 'stop.started')))
      rmSync(dirname(recordFile(project, 'slow-session')), { recursive: true, force: true })
      activate(project, 'slow-session', '{"generation":4,"new":"record"}')
      await stopRun
      assert.equal(agent.steered.length, 0)
      assert.equal(agent.inbox.nextStep.length, 0)

      // In-flight native compaction restoration from record epoch #4. The
      // timer has already claimed the delivery while its SessionStart hook
      // runs, so this specifically checks the post-await epoch guard.
      sessionEvent(agent.session, {
        type: 'compaction/start', data: { compactionId: 'slow-restore', turn: 2 },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end', data: { compactionId: 'slow-restore', turn: 2 },
      })
      await waitFor(() => existsSync(join(markers, 'sessionstart-compact.started')))
      rmSync(dirname(recordFile(project, 'slow-session')), { recursive: true, force: true })
      activate(project, 'slow-session', '{"generation":5,"new":"record"}')
      await waitFor(() => diagnosticLines(dshHome).some((line) => (
        line.event === 'hook' && line.hookEvent === 'SessionStart' && line.source === 'compact'
      )))
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      assert.equal(agent.injected.length, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('disposing an agent cancels its pending compaction restoration', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'disposed-compaction')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const disposed = harness.handlers.get('agent/disposed')[0]
      const agent = fakeAgent('disposed-compaction', project)
      await preStep(step, agent, [runtimeMessage('before', 'work')], 1)

      sessionEvent(agent.session, {
        type: 'compaction/start', data: { compactionId: 'disposed', turn: 1 },
      })
      sessionEvent(agent.session, {
        type: 'compaction/end', data: { compactionId: 'disposed', turn: 1 },
      })
      disposed({ agent })

      await waitFor(() => {
        const lines = diagnosticLines(dshHome).filter((line) => line.event === 'hook')
        return lines.some((line) => line.hookEvent === 'PreCompact')
          && lines.some((line) => line.hookEvent === 'SessionStart' && line.source === 'compact')
      })
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      assert.equal(agent.injected.length, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a retracted undelivered Stop does not consume the next record epoch stop latch', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'stop-epoch')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const agent = fakeAgent('stop-epoch', project)

      await preStep(step, agent, [runtimeMessage('start', 'work')], 1)
      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)
      const firstRevision = agent.steered[0].source.recordRevision
      assert.equal(agent.inbox.nextStep.length, 1)

      // Replace the record before DSH claims the Stop message. The old
      // message is filtered from this step, and its one-continuation latch
      // must not silence the new record epoch on the same turn.
      rmSync(dirname(recordFile(project, 'stop-epoch')), { recursive: true, force: true })
      activate(project, 'stop-epoch', '{"generation":2,"new":"record"}')
      const claimed = [...agent.inbox.nextStep]
      agent.inbox.nextStep.length = 0
      const after = await preStep(step, agent, claimed, 2)
      assert.equal(after.messages.length, 0)
      assert.equal(agent.inbox.nextStep.length, 0)

      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 2)
      assert.notEqual(agent.steered[1].source.recordRevision, firstRevision)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('one pre-step claims every pending compaction delivery exactly once', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    // Delay both children past the 30 ms flush timer. Without this, a fast
    // machine can finish the first hook before the second timer fires and
    // would not exercise the claim/await race.
    const hook = join(hooks, 'slow-compaction.mjs')
    writeFileSync(hook, [
      'let raw = ""',
      'for await (const chunk of process.stdin) raw += chunk',
      'const input = JSON.parse(raw)',
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)',
      'function out(value) { process.stdout.write(`${JSON.stringify(value)}\\n`) }',
      'if (input.hook_event_name === "SessionStart") out({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "OLD_COMPACTION_RESTORE" } })',
      'else if (input.hook_event_name === "PreCompact") out({ systemMessage: "OLD_PRECOMPACT" })',
      'else out({})',
    ].join('\n'), 'utf8')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 0,
      defaultTimeoutSec: 5,
    }), 'utf8')
    activate(project, 'two-compactions')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const sessionEvent = harness.handlers.get('session/event')[0]
      const agent = fakeAgent('two-compactions', project)
      await preStep(step, agent, [runtimeMessage('initial', 'work')], 1)

      // Two pending deliveries in the same event-loop turn. While the first
      // delivery is awaited, the second timer must not also inject it.
      for (const compactionId of ['first-compaction', 'second-compaction']) {
        sessionEvent(agent.session, {
          type: 'compaction/start', data: { compactionId, turn: 1 },
        })
        sessionEvent(agent.session, {
          type: 'compaction/end', data: { compactionId, turn: 1 },
        })
      }
      const after = await preStep(step, agent, [runtimeMessage('after', 'work')], 2)
      const restored = after.messages.filter((message) => (
        message.source?.kind === 'agent-feedback-kit' && message.source.phase === 'compact'
      ))
      assert.equal(restored.length, 2, 'each compaction contributes exactly one decision message')
      assert.equal(agent.injected.length, 0, 'no claimed delivery is also injected by its timer')

      await waitFor(() => {
        const lines = diagnosticLines(dshHome).filter((line) => line.event === 'hook')
        return lines.filter((line) => line.hookEvent === 'PreCompact').length >= 2
          && lines.filter((line) => line.hookEvent === 'SessionStart' && line.source === 'compact').length >= 2
      })
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      assert.equal(agent.injected.length, 0)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auto-start preserves every admitted user message in a same-claim batch', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('batch-start-session', project)
      const first = userMessage('u-first-request', '初始要求：只读导出文件。')
      const steer = userMessage('u-steer-request', '补充要求：使用 UTF-8，保留表头。')
      const initial = await preStep(step, agent, [first, steer], 1)
      assert.deepEqual(initial.messages, [first, steer])
      assert.equal(existsSync(recordFile(project, 'batch-start-session')), false)
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'hook').length, 0)

      await preStep(step, agent, [runtimeMessage('batch-runtime-1', 'work')], 2)
      const activated = await preStep(step, agent, [runtimeMessage('batch-runtime-2', 'work')], 3)
      assert.equal(activated.messages.length, 2)
      assert.equal(activated.messages[1].source.phase, 'auto-start')
      const record = JSON.parse(readFileSync(recordFile(project, 'batch-start-session'), 'utf8'))
      assert.equal(record.requirements.length, 1)
      assert.equal(
        record.requirements[0].text,
        'User message 1:\n初始要求：只读导出文件。\n\nUser message 2:\n补充要求：使用 UTF-8，保留表头。',
      )
      const autoHooks = diagnosticLines(dshHome).filter((line) => line.event === 'hook' && line.phase === 'auto-start')
      assert.equal(autoHooks.length, 1)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('timeline user-role notices cannot arm or replace an auto-start candidate', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('synthetic-start-session', project)
      // Actual shape created by DSH's timeline plugin: role=user,
      // source.kind=user, and one of two fixed notice prefixes.
      const synthetic = {
        id: 'synthetic-user-role',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Continue task tree "Demo" (tree-1) from its saved progress. Tasks active at the checkpoint: one.' }],
      }
      const syntheticOnly = await preStep(step, agent, [runtimeMessage('syn-runtime-0', 'work'), synthetic], 1)
      assert.equal(syntheticOnly.messages.length, 2)
      assert.equal(existsSync(recordFile(project, 'synthetic-start-session')), false)
      assert.equal(diagnosticLines(dshHome).filter((line) => line.event === 'hook').length, 0)

      const original = userMessage('u-real-request', '唯一真实要求：只允许读取。')
      await preStep(step, agent, [original], 2)
      // A synthetic user-role message is just another model step, not a new
      // user request. It neither overwrites the candidate nor resets its count.
      await preStep(step, agent, [synthetic], 3)
      const activated = await preStep(step, agent, [runtimeMessage('syn-runtime-1', 'work')], 4)
      assert.equal(activated.messages.length, 2)
      assert.equal(activated.messages[1].source.phase, 'auto-start')
      const record = JSON.parse(readFileSync(recordFile(project, 'synthetic-start-session'), 'utf8'))
      assert.equal(record.requirements[0].text, '唯一真实要求：只允许读取。')
      assert.ok(!record.requirements[0].text.includes('<plugin>'))
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('headless-style real prompts without rpcId still auto-start after two continuations', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('headless-start-session', project)
      const original = userMessage('u-cli', '只读核对 NOTES.md，不修改任何文件。')
      delete original.source.rpcId
      await preStep(step, agent, [original], 1)
      await preStep(step, agent, [runtimeMessage('cli-runtime-1', 'tool output')], 2)
      assert.equal(existsSync(recordFile(project, 'headless-start-session')), false)
      const activated = await preStep(step, agent, [runtimeMessage('cli-runtime-2', 'more output')], 3)
      assert.equal(activated.messages.length, 2)
      assert.equal(activated.messages[1].source.phase, 'auto-start')
      const record = JSON.parse(readFileSync(recordFile(project, 'headless-start-session'), 'utf8'))
      assert.equal(record.requirements[0].text, original.content[0].text)
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auto-start does not create a record without a valid authorized script', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    for (const [name, scripts] of [
      ['empty', []],
      ['missing', [join(hooks, 'missing-script.mjs')]],
    ]) {
      writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
        authorizedScripts: scripts,
        periodicCheckSteps: 15,
        defaultTimeoutSec: 5,
      }), 'utf8')
      await withDshHome(dshHome, async () => {
        const harness = makeContext()
        apply(harness.ctx)
        const step = harness.handlers.get('agent/pre-step')[0]
        const agent = fakeAgent(`${name}-auth-session`, project)
        await preStep(step, agent, [userMessage(`u-${name}`, '任务：完成一个多步骤修改。')], 1)
        await preStep(step, agent, [runtimeMessage(`${name}-runtime-1`, 'work')], 2)
        const after = await preStep(step, agent, [runtimeMessage(`${name}-runtime-2`, 'work')], 3)
        assert.equal(after.messages.length, 1, `${name}: no extra message may be injected`)
        assert.equal(existsSync(recordFile(project, `${name}-auth-session`)), false)
        assert.equal(
          diagnosticLines(dshHome).filter((line) => line.event === 'hook' || line.event === 'guard/auto-start').length,
          0,
          `${name}: no hook or auto-start attempt should be recorded`,
        )
        harness.handlers.get('dispose')[0]()
      })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auto-start leaves a held guard lock untouched and does not overwrite its owner', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')
    const file = recordFile(project, 'locked-start-session')
    const lock = `${file}.lock`

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('locked-start-session', project)
      await preStep(step, agent, [userMessage('u-locked', '原始要求：不能覆盖已有记录。')], 1)
      await preStep(step, agent, [runtimeMessage('locked-runtime-1', 'work')], 2)
      mkdirSync(lock, { recursive: true })
      writeFileSync(join(lock, 'owner-marker'), 'another writer', 'utf8')
      const busy = await preStep(step, agent, [runtimeMessage('locked-runtime-2', 'work')], 3)
      assert.equal(busy.messages.length, 1)
      assert.equal(existsSync(file), false)
      assert.equal(readFileSync(join(lock, 'owner-marker'), 'utf8'), 'another writer')
      assert.equal(
        diagnosticLines(dshHome).filter((line) => line.event === 'guard/auto-start' && line.status === 'busy').length,
        1,
      )

      rmSync(lock, { recursive: true, force: true })
      // The failed attempt is not retried by background steps. Only a new
      // admitted prompt can arm a new attempt.
      await preStep(step, agent, [runtimeMessage('locked-runtime-3', 'work')], 4)
      assert.equal(existsSync(file), false)
      await preStep(step, agent, [userMessage('u-locked-next', '新任务：记录现在可用。')], 5)
      await preStep(step, agent, [runtimeMessage('locked-runtime-4', 'work')], 6)
      const created = await preStep(step, agent, [runtimeMessage('locked-runtime-5', 'work')], 7)
      assert.equal(created.messages.length, 2)
      assert.equal(created.messages[1].source.phase, 'auto-start')
      const record = JSON.parse(readFileSync(file, 'utf8'))
      assert.equal(
        record.requirements[0].text,
        'User message 1:\n原始要求：不能覆盖已有记录。\n\nUser message 2:\n新任务：记录现在可用。',
      )
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auto-start keeps a visible placeholder for non-text prompt blocks', async () => {
  const { root, dshHome, project, hooks } = setupProject()
  try {
    const hook = makeHook(hooks, 'lifecycle', 'lifecycle')
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [hook],
      periodicCheckSteps: 15,
      defaultTimeoutSec: 5,
    }), 'utf8')

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const step = harness.handlers.get('agent/pre-step')[0]
      const agent = fakeAgent('attachment-start-session', project)
      const prompt = {
        id: 'u-attachment',
        role: 'user',
        source: { kind: 'user', rpcId: 'attachment-request' },
        content: [
          { type: 'text', text: '按照截图中的表格列顺序导出。' },
          { type: 'image', data: 'not-inspected-by-this-test' },
          { type: 'text', text: '不要额外加列。' },
        ],
      }
      await preStep(step, agent, [prompt], 1)
      await preStep(step, agent, [runtimeMessage('attachment-runtime-1', 'work')], 2)
      const activated = await preStep(step, agent, [runtimeMessage('attachment-runtime-2', 'work')], 3)
      assert.equal(activated.messages.length, 2)
      const record = JSON.parse(readFileSync(recordFile(project, 'attachment-start-session'), 'utf8'))
      assert.equal(record.requirements[0].text, '按照截图中的表格列顺序导出。\n[attachment: image]\n不要额外加列。')
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('mixed delivery batch drops only stale Guard messages without mutating the original decision', async () => {
  const { root, dshHome, project } = setupProject()
  try {
    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), '{"autoStart":false}')
    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const agent = fakeAgent('idle-large', project)
      const step = harness.handlers.get('agent/pre-step')[0]
      const messages = Array.from({ length: 4096 }, (_, i) => runtimeMessage(String(i), 'work'))
      const same = await preStep(step, agent, messages, 1)
      assert.equal(same.messages, messages)
      const stale = { source: { kind: 'agent-feedback-kit', form: 'hook', recordRevision: 'obsolete', event: 'Stop' } }
      const batch = Object.freeze([...messages.slice(0, 50), stale, stale, ...messages.slice(50), stale])
      const result = await preStep(step, agent, batch, 2)
      assert.deepEqual(result.messages, messages)
      assert.equal(batch.length, messages.length + 3)
      harness.handlers.get('dispose')[0]()
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

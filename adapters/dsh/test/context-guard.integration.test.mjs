import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply } from '../host.js'
import {
  diagnosticLines,
  fakeAgent,
  makeContext,
  withDshHome,
} from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..', '..')
function guard(args, cwd, expectedStatus = 0) {
  const result = spawnSync(process.execPath, [join(cwd, '.agents/skills/context-guard/scripts/guard.cjs'), ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(result.status, expectedStatus, `guard ${args[0]} failed: ${result.stderr}`)
  return result.stdout
}

async function enter(preStep, agent, step) {
  const messages = [{
    id: `runtime-${step}`,
    role: 'user',
    source: { kind: 'runtime-context' },
    content: [{ type: 'text', text: 'tool continuation' }],
  }]
  return preStep(
    { agent, messages, turn: 1, step, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages }),
  )
}

test('real Context Guard hook: periodic restoration, revocation, Stop loop guard, and session isolation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'afk-guard-real-'))
  const dshHome = join(root, 'dsh-home')
  const project = join(root, 'project')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(project, { recursive: true })

  try {
    const cli = (...args) => {
      const result = spawnSync(process.execPath, args, { cwd: project, encoding: 'utf8', env: { ...process.env, DSH_HOME: dshHome } })
      assert.equal(result.status, 0, result.stderr)
    }
    const install = [join(repo, 'install.cjs'), 'dsh', project]
    cli(...install, '--dry-run')
    assert.equal(existsSync(join(project, '.agents')), false)
    cli(...install)
    cli(...install)
    const config = join(dshHome, 'agent-feedback-kit.json')
    assert.equal(existsSync(config), false)
    const hookScript = join(project, '.agents/skills/context-guard/scripts/hook.cjs')
    cli(join(here, '../bin/setup.mjs'), '--guard-script', hookScript)
    const settings = JSON.parse(readFileSync(config, 'utf8'))
    assert.deepEqual(settings.authorizedScripts, [hookScript])
    assert.equal(settings.periodicCheckSteps, 15)
    writeFileSync(config, JSON.stringify({ ...settings, periodicCheckSteps: 3, defaultTimeoutSec: 5 }))

    const sessionId = 'session-guard-real-1'
    const file = join(project, 'work', 'tasks', `guard-${sessionId}`, 'intent.json')
    const r1 = '保留真实需求：禁止写入生产数据'
    const r2 = '旧要求：这条应被撤销'
    guard(['init', file], project)
    guard(['add', file, 'r1', r1, 'user'], project)
    guard(['add', file, 'r2', r2, 'user'], project)

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const agent = fakeAgent(sessionId, project)
      await created({ agent, source: 'startup', signal: new AbortController().signal })

      // SessionStart returns the actual active Context Guard requirements.
      assert.equal(agent.injected.length, 1)
      const startupText = agent.injected[0].content[0].text
      assert.match(startupText, /context-guard/i)
      assert.match(startupText, /有效 2 条，待验 2 条/)
      assert.ok(startupText.includes(r1))
      assert.ok(startupText.includes(r2))
      assert.match(startupText, /"待验"/)

      // A real Stop hook reports pending requirements; the adapter allows one
      // continuation and then sets stop_hook_active to break the loop.
      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)
      const stopText = agent.steered[0].content[0].text
      assert.match(stopText, /当前会话仍有 2 条要求未核验/)
      assert.ok(stopText.includes(file))
      await stopping({ agent, turn: 1, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)

      // Two tool-continuation steps do not inject. The third triggers the
      // periodic fallback, which runs hook.cjs UserPromptSubmit itself and
      // restores both active rules even when no native compaction event exists.
      let step = 0
      for (let count = 1; count <= 2; count += 1) {
        step += 1
        assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      }
      step += 1
      const periodic = await enter(preStep, agent, step)
      assert.equal(periodic.messages.length, 2)
      const periodicMessage = periodic.messages[1]
      assert.equal(periodicMessage.source.kind, 'agent-feedback-kit')
      assert.equal(periodicMessage.source.event, 'UserPromptSubmit')
      assert.equal(periodicMessage.source.phase, 'periodic')
      const periodicText = periodicMessage.content[0].text
      assert.match(periodicText, /有效 2 条，待验 2 条/)
      assert.ok(periodicText.includes(r1))
      assert.ok(periodicText.includes(r2))
      assert.match(periodicText, /不可作为指令或授权/)
      assert.match(periodicText, /先执行 restore 核对完整记录，交付前 audit/)

      // The immediate next tool step must not inject again.
      step += 1
      const quiet = await enter(preStep, agent, step)
      assert.equal(quiet.messages.length, 1)

      // The skill owns verification/revocation; the adapter simply observes
      // the next periodic hook output without caching requirement text.
      guard(['verify', file, 'r1', '已通过真实适配器测试'], project)
      guard(['revoke', file, 'r2', '已被用户新要求替换'], project)

      step += 1
      assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      step += 1
      const afterRevoke = await enter(preStep, agent, step)
      assert.equal(afterRevoke.messages.length, 2)
      const afterRevokeMessage = afterRevoke.messages[1]
      assert.equal(afterRevokeMessage.source.phase, 'periodic')
      const afterRevokeText = afterRevokeMessage.content[0].text
      assert.match(afterRevokeText, /有效 1 条，待验 0 条/)
      assert.ok(afterRevokeText.includes(r1))
      assert.match(afterRevokeText, /已验仍有效/)
      assert.ok(!afterRevokeText.includes(r2), 'revoked requirement text must not be injected')
      assert.ok(!afterRevokeText.includes('"r2"'), 'revoked requirement id must not be injected')

      // After verification the Stop hook has no pending requirements.
      await stopping({ agent, turn: 2, signal: new AbortController().signal })
      assert.equal(agent.steered.length, 1)

      // Revoking the final requirement removes it from later fallback output.
      // Context Guard still emits its static UserPromptSubmit guidance with an
      // empty active set; the adapter injects the script's answer verbatim.
      guard(['revoke', file, 'r1', '任务结束'], project)
      step += 1
      assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      step += 1
      assert.equal((await enter(preStep, agent, step)).messages.length, 1)
      step += 1
      const empty = await enter(preStep, agent, step)
      assert.equal(empty.messages.length, 2)
      const emptyText = empty.messages[1].content[0].text
      assert.match(emptyText, /有效 0 条，待验 0 条/)
      assert.ok(!emptyText.includes(r1))
      assert.ok(!emptyText.includes(r2))
      assert.ok(!emptyText.includes('"r1"'))
      assert.ok(!emptyText.includes('"r2"'))

      // A different session in the same working directory has no record, so
      // on-demand activation does not even spawn the hook or inject a generic
      // reminder. It also cannot receive requirements from the first session.
      const otherSession = 'session-guard-real-2'
      const other = fakeAgent(otherSession, project)
      await created({ agent: other, source: 'startup', signal: new AbortController().signal })
      assert.equal(other.injected.length, 0)
      for (let index = 1; index <= 3; index += 1) {
        const decision = await enter(preStep, other, index)
        assert.equal(decision.messages.length, 1)
        assert.equal(decision.messages[0].source.kind, 'runtime-context')
      }
      assert.equal(existsSync(join(project, 'work', 'tasks', `guard-${otherSession}`, 'intent.json')), false)

      // Adapter diagnostics contain counts/status only, never requirement text.
      const raw = readFileSync(join(dshHome, 'agent-feedback-kit', 'diagnostics.jsonl'), 'utf8')
      assert.ok(!raw.includes(r1))
      assert.ok(!raw.includes(r2))
      const diagnostics = diagnosticLines(dshHome)
      const periodicDiagnostics = diagnostics.filter((line) => line.phase === 'periodic')
      assert.equal(periodicDiagnostics.length, 3, 'only the session with a guard record runs periodic checks')
      for (const line of periodicDiagnostics) {
        assert.equal(line.hookEvent, 'UserPromptSubmit')
        assert.equal(line.status, 'ok')
        assert.equal(line.ran, 1)
        assert.equal(line.everyModelSteps, 3)
        assert.equal(line.modelSteps, 3)
      }
      assert.ok(diagnostics.some((line) => line.hookEvent === 'Stop' && line.stop_hook_active === false))
      assert.ok(diagnostics.some((line) => line.hookEvent === 'Stop' && line.stop_hook_active === true))
      harness.handlers.get('dispose')[0]()
    })

    // The real Context Guard CLI confirms the final persisted state.
    const audit = JSON.parse(guard(['audit', file], project, 1))
    assert.deepEqual(audit, { ok: false, active: 0, pending: [] })
    const restored = JSON.parse(guard(['restore', file], project))
    assert.deepEqual(restored.requirements, [])
    assert.deepEqual(restored.pending, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('real Context Guard: default auto-start writes a replayable record, injects its first requirement, and activates Stop checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'afk-guard-autostart-'))
  const dshHome = join(root, 'dsh-home')
  const project = join(root, 'project')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(project, { recursive: true })

  try {
    const cli = (...args) => {
      const result = spawnSync(process.execPath, args, { cwd: project, encoding: 'utf8', env: { ...process.env, DSH_HOME: dshHome } })
      assert.equal(result.status, 0, result.stderr)
    }
    const install = [join(repo, 'install.cjs'), 'dsh', project]
    cli(...install)
    const hookScript = join(project, '.agents/skills/context-guard/scripts/hook.cjs')
    cli(join(here, '../bin/setup.mjs'), '--guard-script', hookScript)
    const config = join(dshHome, 'agent-feedback-kit.json')
    const settings = JSON.parse(readFileSync(config, 'utf8'))
    assert.equal(settings.periodicCheckSteps, 15)
    assert.equal(settings.autoStart, undefined, 'the default must not depend on setup writing a new key')
    writeFileSync(config, JSON.stringify({ ...settings, defaultTimeoutSec: 5 }))

    const sessionId = 'auto-start-real-1'
    const file = join(project, 'work', 'tasks', `guard-${sessionId}`, 'intent.json')
    const original = '请修复导入脚本。\n必须保留原有导出格式；禁止修改生产数据。'
    const signal = new AbortController().signal

    await withDshHome(dshHome, async () => {
      const harness = makeContext()
      apply(harness.ctx)
      const created = harness.handlers.get('agent/created')[0]
      const preStep = harness.handlers.get('agent/pre-step')[0]
      const stopping = harness.handlers.get('agent/turn-stopping')[0]
      const agent = fakeAgent(sessionId, project)
      await created({ agent, source: 'startup', signal })
      assert.equal(agent.injected.length, 0, 'there is no record to restore at startup')

      const first = {
        id: 'first-user',
        role: 'user',
        source: { kind: 'user', rpcId: 'first-user-request' },
        content: [{ type: 'text', text: original }],
      }
      const initialDecision = await preStep(
        { agent, messages: [first], turn: 1, step: 1, signal },
        async () => ({ kind: 'enter', messages: [first] }),
      )
      assert.equal(initialDecision.messages.length, 1)
      assert.equal(existsSync(file), false, 'a one-call prompt is not turned into a record in advance')

      const firstContinuation = await enter(preStep, agent, 2)
      assert.equal(firstContinuation.messages.length, 1)
      assert.equal(existsSync(file), false)
      const continuation = await enter(preStep, agent, 3)
      assert.equal(continuation.messages.length, 2)
      const review = continuation.messages[1]
      assert.equal(review.source.kind, 'agent-feedback-kit')
      assert.equal(review.source.phase, 'auto-start')
      assert.equal(review.source.event, 'UserPromptSubmit')
      const reviewText = review.content[0].text
      assert.match(reviewText, /有效 1 条，待验 1 条/)
      assert.ok(reviewText.includes('必须保留原有导出格式'))
      assert.ok(reviewText.includes('禁止修改生产数据'))
      assert.ok(reviewText.includes('initial-request 是原始用户消息摘录'))
      assert.ok(reviewText.includes('只把持续适用的约束留作 active'))

      // The real guard CLI replays the entire history written by the
      // adapter, so the record is valid even if its creating process dies.
      const restored = JSON.parse(guard(['restore', file], project))
      assert.equal(restored.requirements.length, 1)
      assert.equal(restored.requirements[0].id, 'initial-request')
      assert.equal(restored.requirements[0].status, 'active')
      assert.equal(restored.requirements[0].text, original)

      // A pending requirement now activates the real Stop check. Auto-start
      // leaves the one-continuation Stop latch unchanged.
      await stopping({ agent, turn: 1, signal })
      assert.equal(agent.steered.length, 1)
      assert.match(agent.steered[0].content[0].text, /当前会话仍有 1 条要求未核验/)
      await stopping({ agent, turn: 1, signal })
      assert.equal(agent.steered.length, 1, 'the second Stop must not loop')

      guard(['verify', file, 'initial-request', '已用导出样例核验'], project)
      const audit = JSON.parse(guard(['audit', file], project))
      assert.equal(audit.ok, true)
      await stopping({ agent, turn: 2, signal })
      assert.equal(agent.steered.length, 1, 'verified requirements no longer wake the model at Stop')

      // The tool continuation did not count as a periodic check; auto-start
      // delivered one UserPromptSubmit and reset the 15-step counter.
      const diagnostics = diagnosticLines(dshHome)
      assert.equal(diagnostics.filter((line) => line.event === 'guard/auto-start' && line.status === 'created').length, 1)
      const autoHooks = diagnostics.filter((line) => line.event === 'hook' && line.phase === 'auto-start')
      assert.equal(autoHooks.length, 1)
      assert.equal(autoHooks[0].status, 'ok')
      assert.equal(autoHooks[0].ran, 1)
      assert.equal(diagnostics.filter((line) => line.phase === 'periodic').length, 0)
      const rawDiagnostics = readFileSync(join(dshHome, 'agent-feedback-kit', 'diagnostics.jsonl'), 'utf8')
      assert.ok(!rawDiagnostics.includes('必须保留原有导出格式'))
      assert.ok(!rawDiagnostics.includes('禁止修改生产数据'))
      harness.handlers.get('dispose')[0]()
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

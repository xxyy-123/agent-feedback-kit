import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply } from '../host.js'
import { diagnosticLines, fakeAgent, makeContext, messageText, runtimeMessage, userMessage, withDshHome } from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const scripts = [join(here, '../../../skills/context-guard/scripts'), join(here, '../../context-guard/scripts')]
  .find(dir => existsSync(join(dir, 'guard.cjs')))
const { execute } = createRequire(import.meta.url)(join(scripts, 'guard.cjs'))

async function scenario(run) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-real-handoff-'))
  const project = join(home, 'project')
  const tasks = join(project, 'work', 'tasks')
  const sessionFile = id => join(tasks, 'guard-' + id, 'intent.json')
  const namedFile = id => join(tasks, id, 'task.json')
  const save = (file, text) => {
    mkdirSync(dirname(file), { recursive: true })
    execute('save', file, [JSON.stringify({ goal: text, rules: [{ id: 'req', text }] })])
    return file
  }
  try {
    mkdirSync(tasks, { recursive: true })
    writeFileSync(join(home, 'agent-feedback-kit.json'), JSON.stringify({
      requireGuardState: true, autoStart: true, periodicCheckSteps: 2,
      authorizedScripts: [join(scripts, 'hook.cjs')],
    }))
    await withDshHome(home, async () => {
      const { ctx, handlers } = makeContext()
      apply(ctx)
      const event = name => handlers.get(name)[0]
      const create = async (id = 'fresh', origin = 'root') => {
        const agent = fakeAgent(id, project, origin)
        await event('agent/created')({ agent, source: 'startup' })
        return agent
      }
      const step = async (agent, n, prompt = '') => {
        const messages = [...agent.inbox.nextStep.splice(0), prompt ? userMessage('msg-' + n, prompt) : runtimeMessage('rt-' + n, 'tool')]
        const decision = await event('agent/pre-step')({ agent, turn: 1, step: n, messages }, async () => ({ kind: 'enter', messages }))
        return decision.messages.map(messageText).join('\n')
      }
      try { await run({ create, step, event, save, tasks, namedFile, sessionFile, home }) }
      finally { event('dispose')() }
    })
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

test('named task reaches the first call and survives compaction, polling and Stop without auto-start', () =>
  scenario(async ({ create, step, event, save, namedFile, sessionFile, home }) => {
    const file = save(namedFile('math'), '保留文档导入中的单字母函数')
    save(sessionFile('previous'), '不得读取其他会话的私有要求')
    const agent = await create()
    assert.equal(agent.injected.length, 1)
    const start = await step(agent, 1, '接手仓库，继续实施')
    assert.match(start, /保留文档导入中的单字母函数/)
    assert.doesNotMatch(start, /不得读取其他会话/)
    assert.ok(start.includes(JSON.stringify(file)))
    await step(agent, 2)
    assert.match(await step(agent, 3), /req:保留文档导入中的单字母函数/)
    const lifecycle = event('session/event')
    for (const type of ['compaction/start', 'compaction/end']) {
      lifecycle(agent.session, { type, data: { turn: 1, compactionId: 'c1' } })
    }
    assert.match(await step(agent, 4), /保留文档导入中的单字母函数/)
    await event('agent/turn-stopping')({ agent, turn: 1 })
    assert.equal(agent.steered.length, 1)
    assert.ok(messageText(agent.steered[0]).includes(file))
    assert.equal(existsSync(sessionFile(agent.id)), false)
    assert.ok(!diagnosticLines(home).some(e => e.event === 'guard/auto-start'))
    execute('verify', file, ['req', '导入回归已验证单字母函数'])
    execute('close', file, ['测试完成'])
    assert.doesNotMatch(await step(agent, 5), /保留文档导入/)
    assert.equal((await create('later')).injected.length, 0)
  }))

test('current session intent wins and subagents remain silent', () =>
  scenario(async ({ create, save, namedFile, sessionFile }) => {
    save(namedFile('math'), '跨会话待验项')
    save(sessionFile('fresh'), '本会话私有项')
    const agent = await create()
    assert.match(messageText(agent.injected[0]), /本会话私有项/)
    assert.doesNotMatch(messageText(agent.injected[0]), /跨会话待验项/)
    assert.equal((await create('sub', 'subagent')).injected.length, 0)
  }))

test('ambiguous handoffs prompt once without leaking requirements or creating another file', () =>
  scenario(async ({ create, save, step, namedFile, sessionFile }) => {
    save(namedFile('math'), '不可混用甲')
    save(namedFile('import'), '不可混用乙')
    const agent = await create()
    const first = await step(agent, 1, '继续处理')
    assert.match(first, /2 个未结项交接任务/)
    assert.doesNotMatch(first, /不可混用/)
    await step(agent, 2)
    assert.doesNotMatch(await step(agent, 3), /不可混用|initial-request/)
    assert.equal(existsSync(sessionFile(agent.id)), false)
  }))

test('editing closed status or corrupting an archive cannot suppress the named handoff', () =>
  scenario(async ({ create, save, namedFile }) => {
    const file = save(namedFile('math'), '未验收项目')
    const data = JSON.parse(readFileSync(file, 'utf8'))
    data.status = 'closed'
    writeFileSync(file, JSON.stringify(data))
    assert.match(messageText((await create()).injected[0]), /按未结项处理/)
    mkdirSync(join(dirname(file), 'archive'))
    data.archivedTo = 'archive/bad.json'
    writeFileSync(file, JSON.stringify(data))
    writeFileSync(join(dirname(file), data.archivedTo), '{broken')
    assert.match(messageText((await create('another')).injected[0]), /按未结项处理/)
  }))

test('an active session cannot switch to a newly appearing task, including a directory link', () =>
  scenario(async ({ create, step, save, namedFile, sessionFile, home, tasks }) => {
    save(join(home, 'outside', 'task.json'), '外部记录')
    symlinkSync(join(home, 'outside'), join(tasks, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal((await create('without')).injected.length, 0)
    const file = save(namedFile('math'), '原始记录')
    const agent = await create()
    save(namedFile('other'), '另一个任务')
    const first = await step(agent, 1, '接手')
    assert.match(first, /原始记录/)
    assert.doesNotMatch(first, /另一个任务|外部记录/)
    rmSync(file)
    assert.doesNotMatch(await step(agent, 2, '继续开发'), /另一个任务|外部记录/)
    await step(agent, 3)
    await step(agent, 4)
    assert.equal(existsSync(sessionFile(agent.id)), false)
  }))

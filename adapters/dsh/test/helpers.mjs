import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const routerUrl = pathToFileURL(join(here, 'fixtures', 'router.mjs')).href

/** Build an authorized plain-JavaScript hook that routes to the test fixture. */
export function makeHook(dir, name, mode, arg) {
  const file = join(dir, `${name}.mjs`)
  const lines = [`process.env.AFK_ROUTER_MODE = ${JSON.stringify(mode)}`]
  if (arg !== undefined) lines.push(`process.env.AFK_ROUTER_ARG = ${JSON.stringify(arg)}`)
  lines.push(`await import(${JSON.stringify(routerUrl)})`)
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

export function makeContext() {
  const handlers = new Map()
  const logs = { info: [], warn: [] }
  return {
    handlers,
    logs,
    ctx: {
      on(event, handler) {
        const list = handlers.get(event) ?? []
        list.push(handler)
        handlers.set(event, list)
        return () => {}
      },
      logger: {
        info: (message) => { logs.info.push(message) },
        warn: (message) => { logs.warn.push(message) },
      },
    },
  }
}

export function fakeAgent(id, cwd, origin = 'root') {
  const inbox = {
    nextStep: [],
    nextTurn: [],
    remove(messageId) {
      for (const key of ['nextStep', 'nextTurn']) {
        const index = this[key].findIndex((message) => message.id === messageId)
        if (index >= 0) {
          this[key].splice(index, 1)
          return true
        }
      }
      return false
    },
  }
  return {
    id,
    session: { id, header: { cwd, origin } },
    injected: [],
    steered: [],
    inbox,
    inject(message) {
      this.injected.push(message)
      inbox.nextStep.push(message)
    },
    steer(message) {
      this.steered.push(message)
      inbox.nextStep.push(message)
    },
  }
}

export function userMessage(id, text) {
  return {
    id,
    role: 'user',
    // The public controller gives each admitted user prompt an rpcId. Tests
    // use the message id as that submission identity.
    source: { kind: 'user', rpcId: id },
    content: [{ type: 'text', text }],
  }
}

export function runtimeMessage(id, text) {
  return {
    id,
    role: 'user',
    source: { kind: 'runtime-context' },
    content: [{ type: 'text', text }],
  }
}

export function pluginMessage() {
  return {
    id: 'existing-plugin',
    role: 'user',
    source: { kind: 'some-other-plugin', form: 'hook' },
    content: [{ type: 'text', text: 'other plugin output' }],
  }
}

export function diagnosticLines(dshHome) {
  const file = join(dshHome, 'agent-feedback-kit', 'diagnostics.jsonl')
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

export async function waitFor(predicate, timeoutMs = 8000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20))
  }
}

export async function withDshHome(dshHome, fn) {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
}

export const messageText = (message) => message?.content?.map((part) => part.text ?? '').join('') ?? ''

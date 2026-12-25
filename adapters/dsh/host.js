import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import {
  PLUGIN_NAME,
  createHookMessage,
  dedupeTexts,
  executeHooks,
  extractPromptText,
  isRealUserMessage,
  resolveSettings,
} from './bridge.js'

export const name = PLUGIN_NAME
export const VERSION = '0.3.0'

const COMPACTION_FLUSH_DELAY_MS = 30

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function aborted(signal) {
  return signal?.aborted === true
}

/**
 * DSH adapter for agent-feedback-kit.
 *
 * It owns no requirement/checkpoint state. The existing Context Guard
 * guard.cjs/hook.cjs scripts remain the source of truth; this plugin only maps
 * DSH lifecycle events to explicitly authorized scripts and injects their text.
 */
export function apply(ctx) {
  const states = new Map()
  const compactions = new Map()
  let disposed = false

  function writeDiagnostic(entry) {
    try {
      const settings = resolveSettings()
      if (!settings.diagnostics) return
      mkdirSync(dirname(settings.diagnosticsFile), { recursive: true })
      appendFileSync(
        settings.diagnosticsFile,
        `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`,
        'utf8',
      )
    } catch {
      // Diagnostics are best-effort and must never affect the agent.
    }
  }

  function record(entry) {
    writeDiagnostic(entry)
    if (entry.level === 'warn') {
      try { ctx.logger?.warn?.(`agent-feedback-kit: ${entry.error ?? entry.status}`) } catch {}
    }
  }

  function recordHookRun(hookEvent, result, extra = {}) {
    const failures = result.diagnostics
      .map((item) => item.error)
      .filter((item) => typeof item === 'string' && item)
    const entry = {
      event: 'hook',
      hookEvent,
      status: result.status,
      ran: result.ran,
      texts: result.texts.length,
      durationMs: result.durationMs,
      ...extra,
    }
    if (failures.length) {
      entry.failures = failures
      entry.level = 'warn'
      entry.error = `${hookEvent}: ${failures[0]}`
    }
    record(entry)
  }

  function stateFor(agent) {
    const key = agent?.id ?? agent?.session?.id
    if (!key) return undefined
    let state = states.get(key)
    if (!state) {
      state = { key, agent, stopTurn: null, pendingCompactions: [], modelSteps: 0 }
      states.set(key, state)
    } else {
      state.agent = agent
    }
    return state
  }

  function sessionIdOf(agent) {
    return agent?.session?.id ?? agent?.id
  }

  function cwdOf(agent) {
    const cwd = agent?.session?.header?.cwd
    return typeof cwd === 'string' && cwd ? cwd : process.cwd()
  }

  // Context Guard's hook contract already rejects subagents (agent_id is set)
  // and resolves its record only from session_id + cwd. Mirror just enough of
  // that locator to avoid spawning the script while the session has no record.
  function hasContextGuardRecord(agent) {
    if (agent?.session?.header?.origin === 'subagent') return false
    const sessionId = sessionIdOf(agent)
    const cwd = cwdOf(agent)
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(sessionId)) return false
    if (!isAbsolute(cwd)) return false
    try {
      return existsSync(join(cwd, 'work', 'tasks', `guard-${sessionId}`, 'intent.json'))
    } catch {
      return false
    }
  }

  function hooksActive(agent, settings) {
    return settings.enabled && (
      settings.requireGuardState === false || hasContextGuardRecord(agent)
    )
  }

  // A removed guard record must not leave a delayed compaction restoration
  // queued for a later reactivation of the same session. Drop both pending
  // deliveries and in-flight compaction bookkeeping for this agent.
  function discardCompactionState(state) {
    for (const delivery of state.pendingCompactions) {
      delivery.claimed = true
      if (delivery.timer) clearTimeout(delivery.timer)
    }
    state.pendingCompactions.length = 0
    for (const [sessionId, entry] of compactions) {
      if (entry.state === state) compactions.delete(sessionId)
    }
  }

  function baseInput(agent, hookEventName) {
    const input = {
      session_id: String(sessionIdOf(agent)),
      cwd: cwdOf(agent),
      hook_event_name: hookEventName,
    }
    if (agent?.session?.header?.origin === 'subagent') input.agent_id = String(agent.id ?? sessionIdOf(agent))
    return input
  }

  function scheduleCompactionFlush(state, delivery) {
    if (delivery.claimed || disposed) return
    delivery.timer = setTimeout(async () => {
      delivery.timer = null
      if (delivery.claimed || disposed || states.get(state.key) !== state) return
      delivery.claimed = true
      const index = state.pendingCompactions.indexOf(delivery)
      if (index >= 0) state.pendingCompactions.splice(index, 1)

      let texts
      try {
        texts = await delivery.texts
      } catch (error) {
        record({ event: 'compaction/restore', status: 'error', level: 'warn', error: errorText(error) })
        return
      }
      if (!texts.length || disposed || states.get(state.key) !== state) return

      try {
        if (!hooksActive(state.agent, resolveSettings())) return
        state.agent.inject(createHookMessage('SessionStart', texts.join('\n\n'), { phase: 'compact' }))
        record({ event: 'hook', hookEvent: 'SessionStart', phase: 'compact', status: 'injected', texts: 1, wakeup: false })
      } catch (error) {
        record({ event: 'compaction/restore', status: 'error', level: 'warn', error: errorText(error) })
      }
    }, COMPACTION_FLUSH_DELAY_MS)
    delivery.timer.unref?.()
  }

  async function claimCompactionDeliveries(state) {
    const pending = state.pendingCompactions.splice(0)
    const additions = []
    for (const delivery of pending) {
      delivery.claimed = true
      if (delivery.timer) clearTimeout(delivery.timer)
      let texts
      try {
        texts = await delivery.texts
      } catch (error) {
        record({ event: 'compaction/restore', status: 'error', level: 'warn', error: errorText(error) })
        continue
      }
      const joined = texts.join('\n\n')
      if (joined) additions.push({ eventName: 'SessionStart', text: joined, meta: { phase: 'compact' } })
    }
    return additions
  }

  ctx.on('agent/created', async ({ agent, source, signal } = {}) => {
    if (!agent) return
    const state = stateFor(agent)
    if (!state) return
    state.stopTurn = null
    try {
      const settings = resolveSettings()
      if (!hooksActive(agent, settings) || aborted(signal)) return

      const input = {
        ...baseInput(agent, 'SessionStart'),
        source: typeof source === 'string' && source ? source : 'startup',
      }
      const result = await executeHooks('SessionStart', input, settings)
      recordHookRun('SessionStart', result, { source: input.source })
      if (aborted(signal) || !result.texts.length) return

      // During agent/created, inject() queues a next-step message without
      // waking the agent; it is consumed together with the first real prompt.
      agent.inject(createHookMessage('SessionStart', result.texts.join('\n\n')))
    } catch (error) {
      record({ event: 'agent/created', status: 'error', level: 'warn', error: errorText(error) })
    }
  })

  ctx.on('agent/disposed', ({ agent } = {}) => {
    const key = agent?.id ?? agent?.session?.id
    if (key) states.delete(key)
  })

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!decision || decision.kind !== 'enter' || aborted(payload?.signal)) return decision

    const agent = payload?.agent
    const state = agent ? stateFor(agent) : undefined
    if (!state) return decision

    const additions = []
    try {
      const settings = resolveSettings()
      if (!settings.enabled) return decision

      const incoming = Array.isArray(decision.messages) ? decision.messages : []
      const userMessages = incoming.filter(isRealUserMessage)
      if (userMessages.length) state.stopTurn = null

      // An idle or unrelated DSH session must not pay for a hook process on
      // every prompt. A real Context Guard record is the opt-in boundary.
      if (!hooksActive(agent, settings)) {
        state.modelSteps = 0
        state.stopTurn = null
        discardCompactionState(state)
        return decision
      }

      // Automatic compaction can finish inside next(); consume its combined
      // PreCompact guidance and restoration before the next model call.
      const compactedAdditions = await claimCompactionDeliveries(state)
      additions.push(...compactedAdditions)
      if (aborted(payload.signal)) return decision

      // Periodic requirement checking is a fallback for hosts/compression
      // engines that never expose native compaction events. Count only model
      // calls that the host actually lets enter, and only inject once per
      // configured interval. An explicit user prompt or native restoration is
      // itself a check opportunity, so neither needs a second reminder on the
      // same call; both reset the interval.
      let periodicDue = false
      let periodicCounter = 0
      if (userMessages.length || compactedAdditions.length) {
        state.modelSteps = 0
      } else if (settings.periodicCheckSteps > 0) {
        state.modelSteps += 1
        if (state.modelSteps >= settings.periodicCheckSteps) {
          periodicDue = true
          periodicCounter = state.modelSteps
          state.modelSteps = 0
        }
      } else {
        state.modelSteps = 0
      }

      // Only real user messages reach this array, and the inbox claims each
      // one once. Injected hook/runtime messages are deliberately ignored.
      for (const message of userMessages) {
        const input = {
          ...baseInput(agent, 'UserPromptSubmit'),
          prompt: extractPromptText(message),
        }
        const result = await executeHooks('UserPromptSubmit', input, settings)
        recordHookRun('UserPromptSubmit', result)
        if (aborted(payload.signal)) return decision
        if (result.texts.length) {
          additions.push({
            eventName: 'UserPromptSubmit',
            text: result.texts.join('\n\n'),
            meta: {},
          })
        }
      }

      if (periodicDue && !aborted(payload.signal)) {
        // UserPromptSubmit is Context Guard's requirement-review event. The
        // prompt is deliberately empty: this is a periodic check, not a
        // fabrication of user input. The script decides what is active, so a
        // revoked requirement is never recreated or injected by this adapter.
        const input = {
          ...baseInput(agent, 'UserPromptSubmit'),
          prompt: '',
          periodic: true,
        }
        const result = await executeHooks('UserPromptSubmit', input, settings)
        recordHookRun('UserPromptSubmit', result, {
          phase: 'periodic',
          everyModelSteps: settings.periodicCheckSteps,
          modelSteps: periodicCounter,
        })
        if (aborted(payload.signal)) return decision
        if (result.texts.length) {
          additions.push({
            eventName: 'UserPromptSubmit',
            text: result.texts.join('\n\n'),
            meta: { phase: 'periodic' },
          })
        }
      }
    } catch (error) {
      record({ event: 'agent/pre-step', status: 'error', level: 'warn', error: errorText(error) })
    }

    if (!additions.length || aborted(payload.signal)) return decision
    const messages = Array.isArray(decision.messages) ? [...decision.messages] : []
    for (const addition of additions) {
      messages.push(createHookMessage(addition.eventName, addition.text, addition.meta))
    }
    return { ...decision, messages }
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn, signal } = {}) => {
    if (!agent || aborted(signal)) return
    const state = stateFor(agent)
    if (!state) return
    try {
      const settings = resolveSettings()
      if (!hooksActive(agent, settings)) return

      const stopHookActive = state.stopTurn === turn
      const input = {
        ...baseInput(agent, 'Stop'),
        stop_hook_active: stopHookActive,
      }
      const result = await executeHooks('Stop', input, settings)
      recordHookRun('Stop', result, { stop_hook_active: input.stop_hook_active })
      if (aborted(signal) || !result.texts.length) return
      // Enforce the loop bound in the host adapter as well as passing the
      // Codex-compatible flag. A third-party hook that ignores
      // stop_hook_active must not be able to steer this turn forever.
      if (stopHookActive) return

      // DSH has no separate non-blocking reminder channel at this point:
      // both Stop decision:block reasons and systemMessage steer one more step.
      // stop_hook_active prevents the same turn from looping forever.
      state.stopTurn = turn
      agent.steer(createHookMessage('Stop', result.texts.join('\n\n')))
    } catch (error) {
      record({ event: 'agent/turn-stopping', status: 'error', level: 'warn', error: errorText(error) })
    }
  })

  ctx.on('session/event', (session, event) => {
    if (!event || (event.type !== 'compaction/start' && event.type !== 'compaction/end')) return
    if (!session?.id) return
    const state = [...states.values()].find((item) => item.agent?.session?.id === session.id)
    if (!state) return
    const data = event.data ?? {}

    try {
      if (event.type === 'compaction/start') {
        const settings = resolveSettings()
        if (!hooksActive(state.agent, settings)) return
        const input = {
          ...baseInput(state.agent, 'PreCompact'),
          trigger: data.turn === null ? 'manual' : 'auto',
          custom_instructions: '',
        }
        record({ event: 'compaction/start', status: 'observed', trigger: input.trigger, compactionId: data.compactionId })

        // Start early: this hook is our chance to persist state before DSH
        // replaces the conversation. Its guidance is delivered after success.
        const precompact = executeHooks('PreCompact', input, settings).then((result) => {
          recordHookRun('PreCompact', result, { trigger: input.trigger })
          return result.texts
        }).catch((error) => {
          record({ event: 'hook', hookEvent: 'PreCompact', status: 'error', level: 'warn', error: errorText(error) })
          return []
        })
        compactions.set(session.id, { compactionId: data.compactionId, precompact, state })
        return
      }

      const entry = compactions.get(session.id)
      if (!entry) return
      compactions.delete(session.id)
      if (data.error !== undefined && data.error !== null) {
        // Failed compaction is not followed by SessionStart(compact).
        record({ event: 'compaction/end', status: 'failed', compactionId: data.compactionId })
        return
      }
      if (entry.state !== state) return

      const settings = resolveSettings()
      if (!hooksActive(state.agent, settings)) {
        record({ event: 'compaction/end', status: 'skipped', reason: 'guard-record-absent', compactionId: data.compactionId })
        return
      }
      const restoreInput = {
        ...baseInput(state.agent, 'SessionStart'),
        source: 'compact',
      }
      const restore = executeHooks('SessionStart', restoreInput, settings).then((result) => {
        recordHookRun('SessionStart', result, { source: 'compact' })
        return result.texts
      }).catch((error) => {
        record({ event: 'hook', hookEvent: 'SessionStart', source: 'compact', status: 'error', level: 'warn', error: errorText(error) })
        return []
      })

      const texts = Promise.all([entry.precompact, restore]).then(([before, after]) => dedupeTexts([...before, ...after]))
      const delivery = { claimed: false, texts, timer: null }
      state.pendingCompactions.push(delivery)
      // Automatic compaction is claimed by the in-flight pre-step. For a
      // manual compaction (no open pre-step) inject without waking so the
      // restored requirements reach the next model call.
      scheduleCompactionFlush(state, delivery)
    } catch (error) {
      record({ event: 'session/event', status: 'error', level: 'warn', error: errorText(error) })
    }
  })

  ctx.on('dispose', () => {
    disposed = true
    for (const state of states.values()) {
      for (const delivery of state.pendingCompactions) {
        if (delivery.timer) clearTimeout(delivery.timer)
      }
    }
    states.clear()
    compactions.clear()
  })

  const boot = resolveSettings()
  writeDiagnostic({
    event: 'plugin/loaded',
    status: 'ok',
    version: VERSION,
    enabled: boot.enabled,
    requireGuardState: boot.requireGuardState,
    authorizedScripts: boot.authorizedScripts.length,
    periodicCheckSteps: boot.periodicCheckSteps,
    node: process.version,
  })
  for (const problem of boot.configProblems) {
    record({ event: 'plugin/loaded', status: 'config-problem', level: 'warn', error: problem })
  }
  try {
    ctx.logger?.info?.(
      `agent-feedback-kit adapter loaded (authorized scripts: ${boot.authorizedScripts.length}, periodic check: ${boot.periodicCheckSteps} steps)`,
    )
  } catch {}
}

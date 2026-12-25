import { createHash } from 'node:crypto'
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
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
export const VERSION = '0.4.0'

const COMPACTION_FLUSH_DELAY_MS = 30
const AUTO_START_AFTER_STEPS = 2
const AUTO_START_REQUIREMENT_ID = 'initial-request'
const AUTO_START_SOURCE = 'user prompt (auto-start)'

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
      state = {
        key,
        agent,
        stopTurn: null,
        pendingCompactions: [],
        modelSteps: 0,
        // Candidate prompt for a root-session task that has not yet used a
        // second model step. Kept in memory only; the durable copy belongs to
        // Context Guard once the task is actually under way.
        autoStartPrompt: null,
        autoStartSteps: 0,
        autoStartTurn: null,
      }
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
  //
  // The identity must represent the file at this path, not merely that a file
  // exists. Deleting and recreating guard-<session>/intent.json starts a new
  // guard epoch; a pre-step or hook that began under the old file must not
  // deliver its result into the new one. Include change/birth time and the
  // platform file identity so an in-place rewrite is also a different epoch.
  function guardRecordPath(agent) {
    if (agent?.session?.header?.origin === 'subagent') return null
    const sessionId = sessionIdOf(agent)
    const cwd = cwdOf(agent)
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(sessionId)) return null
    if (!isAbsolute(cwd)) return null
    return join(cwd, 'work', 'tasks', `guard-${sessionId}`, 'intent.json')
  }

  function guardRecordRevision(agent) {
    const path = guardRecordPath(agent)
    if (!path) return null
    try {
      const stat = statSync(path, { bigint: true })
      if (!stat.isFile()) return null
      const identity = [
        stat.dev,
        stat.ino,
        stat.size,
        stat.mtimeNs,
        stat.ctimeNs,
        stat.birthtimeNs,
      ].map(String).join(':')
      return createHash('sha256').update(identity).digest('hex').slice(0, 24)
    } catch {
      return null
    }
  }

  function hasAuthorizedScript(settings) {
    return settings.authorizedScripts.some((script) => {
      try { return statSync(script).isFile() } catch { return false }
    })
  }

  // The user messages received before activation are the only input the
  // adapter starts from. It does not extract, rewrite, or summarize actual
  // requirement text: the prompt is stored as one initial requirement, and
  // the real Context Guard hook is asked to review it once the task has used
  // at least two tool continuations. The record is a normal Context Guard
  // record that guard.cjs can restore, edit, verify, and audit.
  //
  // Use the same per-record lock as guard.cjs. Otherwise a concurrent
  // guard.cjs init could observe no file while this adapter writes directly,
  // then rename its own result over the newly created record.
  function createAutoStartRecord(agent, prompt) {
    const path = guardRecordPath(agent)
    if (!path) throw new Error('root session without a valid record path')
    const at = new Date().toISOString()
    const record = {
      version: 1,
      requirements: [{
        id: AUTO_START_REQUIREMENT_ID,
        text: prompt,
        source: AUTO_START_SOURCE,
        status: 'active',
        evidence: '',
      }],
      progress: '',
      next: '',
      history: [
        { op: 'init', args: [], at },
        { op: 'add', args: [AUTO_START_REQUIREMENT_ID, prompt, AUTO_START_SOURCE], at },
      ],
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const lock = `${path}.lock`
    const temp = join(lock, 'pending')
    try {
      mkdirSync(lock, { mode: 0o700 })
    } catch (error) {
      if (error?.code === 'EEXIST') return 'busy'
      throw error
    }
    try {
      if (lstatSync(path, { throwIfNoEntry: false })) return 'existing'
      writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      renameSync(temp, path)
      return 'created'
    } finally {
      rmSync(temp, { force: true })
      rmdirSync(lock)
    }
  }

  // The revision travels with every message this adapter hands to DSH. When
  // DSH later claims an already-injected message at pre-step, we can decide
  // from the current record whether it is still safe to show it to the model.
  // A truthy constant is deliberate for the compatibility switch: in that
  // mode active hooks have no record to identify, and opt-out behavior stays
  // unconditional.
  function activationRevision(agent, settings) {
    if (!settings.enabled) return null
    if (settings.requireGuardState === false) return 'legacy'
    return guardRecordRevision(agent)
  }

  function isAdapterHookMessage(message) {
    return message?.source?.kind === PLUGIN_NAME && message?.source?.form === 'hook'
  }

  function hasCurrentRevision(message, revision) {
    return isAdapterHookMessage(message) && message.source.recordRevision === revision
  }

  // An inactive record cannot retract a message once DSH has claimed it into
  // `decision.messages`, so remove the plugin's own stale deliveries there and
  // cancel any such delivery still waiting in the live inbox. This covers the
  // whole gap between inject() and the next model call, including deleting and
  // recreating the record before any lifecycle callback observed the gap.
  function keepCurrentDeliveries(state, decision, revision = activationRevision(state.agent, resolveSettings())) {
    const incoming = Array.isArray(decision.messages) ? decision.messages : []
    let discardedStop = false
    const kept = incoming.filter((message) => (
      !isAdapterHookMessage(message) || hasCurrentRevision(message, revision)
    ))
    for (const message of incoming) {
      if (!kept.includes(message) && isAdapterHookMessage(message) && message.source.event === 'Stop') {
        discardedStop = true
      }
    }

    for (const queue of [state.agent?.inbox?.nextStep, state.agent?.inbox?.nextTurn]) {
      // inbox.remove() splices the live queue, so iterate over a snapshot to
      // avoid skipping the next stale entry when adjacent entries are stale.
      for (const message of [...(queue ?? [])]) {
        if (!isAdapterHookMessage(message) || hasCurrentRevision(message, revision)) continue
        if (message.source.event === 'Stop') discardedStop = true
        try {
          state.agent.inbox.remove(message.id)
        } catch {
          // The message may have been claimed or the inbox may be synthetic.
          // A claimed copy is still excluded from decision.messages above.
        }
      }
    }

    // A Stop continuation that was retracted before delivery must not consume
    // the one-continuation latch of the new record epoch for the same turn.
    if (discardedStop) state.stopTurn = null
    if (kept.length === incoming.length) return decision
    return { ...decision, messages: kept }
  }

  function currentRevision(agent, expected) {
    return activationRevision(agent, resolveSettings()) === expected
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
        if (disposed || states.get(state.key) !== state || state.agent !== delivery.agent) return
        if (!currentRevision(state.agent, delivery.revision)) {
          record({
            event: 'compaction/restore',
            status: 'discarded',
            reason: 'guard-record-changed',
            phase: 'compact',
          })
          return
        }
        // The revision is checked synchronously before inject(); a record
        // removed afterwards is handled when DSH next claims this message.
        state.agent.inject(createHookMessage('SessionStart', texts.join('\n\n'), {
          phase: 'compact',
          recordRevision: delivery.revision,
        }))
        record({ event: 'hook', hookEvent: 'SessionStart', phase: 'compact', status: 'injected', texts: 1, wakeup: false })
      } catch (error) {
        record({ event: 'compaction/restore', status: 'error', level: 'warn', error: errorText(error) })
      }
    }, COMPACTION_FLUSH_DELAY_MS)
    delivery.timer.unref?.()
  }

  async function claimCompactionDeliveries(state, revision) {
    const pending = state.pendingCompactions.splice(0)
    const additions = []
    // Claim every pending delivery before the first await. Otherwise the
    // timer for a later delivery can fire while an earlier one is awaited,
    // injecting it and then letting this loop add the same text a second time.
    for (const delivery of pending) {
      delivery.claimed = true
      if (delivery.timer) clearTimeout(delivery.timer)
    }
    for (const delivery of pending) {
      if (delivery.agent !== state.agent || delivery.revision !== revision) continue
      let texts
      try {
        texts = await delivery.texts
      } catch (error) {
        record({ event: 'compaction/restore', status: 'error', level: 'warn', error: errorText(error) })
        continue
      }
      const joined = texts.join('\n\n')
      if (joined) {
        additions.push({
          eventName: 'SessionStart',
          text: joined,
          meta: { phase: 'compact', recordRevision: revision },
        })
      }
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
      const revision = activationRevision(agent, settings)
      if (revision === null || aborted(signal)) return

      const input = {
        ...baseInput(agent, 'SessionStart'),
        source: typeof source === 'string' && source ? source : 'startup',
      }
      const result = await executeHooks('SessionStart', input, settings)
      recordHookRun('SessionStart', result, { source: input.source })
      if (aborted(signal) || !result.texts.length || !currentRevision(agent, revision)) return

      // During agent/created, inject() queues a next-step message without
      // waking the agent; it is consumed together with the first real prompt.
      // The revision makes that queued delivery rejectable if the record is
      // removed or replaced before the message reaches a model call.
      agent.inject(createHookMessage('SessionStart', result.texts.join('\n\n'), {
        recordRevision: revision,
      }))
    } catch (error) {
      record({ event: 'agent/created', status: 'error', level: 'warn', error: errorText(error) })
    }
  })

  ctx.on('agent/disposed', ({ agent } = {}) => {
    const key = agent?.id ?? agent?.session?.id
    if (!key) return
    const state = states.get(key)
    if (state) discardCompactionState(state)
    states.delete(key)
  })

  ctx.on('agent/pre-step', async (payload, next) => {
    let decision = await next()
    if (!decision || decision.kind !== 'enter' || aborted(payload?.signal)) return decision

    const agent = payload?.agent
    const state = agent ? stateFor(agent) : undefined
    if (!state) return decision

    const additions = []
    let revision = null
    let activationPrompt = null
    try {
      const settings = resolveSettings()
      revision = activationRevision(agent, settings)
      // Also filter before the first await of any hook. DSH has already
      // claimed these messages; returning the decision unchanged would show
      // an inactive or replaced record's restore text to the model.
      decision = keepCurrentDeliveries(state, decision, revision)
      const incoming = Array.isArray(decision.messages) ? decision.messages : []
      const userMessages = incoming.filter(isRealUserMessage)
      if (revision === null) {
        state.modelSteps = 0
        state.stopTurn = null
        discardCompactionState(state)
        if (settings.enabled && settings.autoStart && hasAuthorizedScript(settings) && guardRecordPath(agent) !== null) {
          if (userMessages.length) {
            const prompts = userMessages.map((message) => extractPromptText(message)).filter((text) => text.trim())
            const prompt = prompts.length === 1 ? prompts[0] : prompts.map((text, index) => `User message ${index + 1}:\n${text}`).join('\n\n')
            if (typeof prompt === 'string' && prompt.trim()) {
              // Keep every admitted prompt in a multi-message batch. A steer
              // arriving in the same claim as the initial prompt must not
              // overwrite it.
              state.autoStartPrompt = prompt
              state.autoStartSteps = 0
              state.autoStartTurn = payload.turn
            } else {
              state.autoStartPrompt = null
              state.autoStartSteps = 0
              state.autoStartTurn = null
            }
          } else if (state.autoStartPrompt !== null) {
            if (state.autoStartTurn !== payload.turn) {
              // A prompt with no continuation in its own turn belongs to the
              // past. Do not let a later background/plugin step consume it.
              state.autoStartPrompt = null
              state.autoStartSteps = 0
              state.autoStartTurn = null
            } else {
              state.autoStartSteps += 1
              if (state.autoStartSteps >= AUTO_START_AFTER_STEPS) {
                const candidate = state.autoStartPrompt
                try {
                  const status = createAutoStartRecord(agent, candidate)
                  record({ event: 'guard/auto-start', status })
                  if (status !== 'busy') activationPrompt = candidate
                } catch (error) {
                  record({
                    event: 'guard/auto-start',
                    status: 'error',
                    level: 'warn',
                    error: errorText(error),
                  })
                }
                // One attempt per user prompt. A failed write does not spin on
                // later model steps; a later real prompt may try again.
                state.autoStartPrompt = null
                state.autoStartSteps = 0
                state.autoStartTurn = null
              }
            }
          }
        }
        revision = activationRevision(agent, settings)
        if (revision === null) return decision
      } else if (state.autoStartPrompt !== null) {
        // A record created by the model or another process between steps
        // already satisfies the opt-in boundary. Deliver the delayed review
        // only in the candidate's own turn; never let a one-call prompt leak
        // into a later background or plugin-driven model step.
        if (state.autoStartTurn === payload.turn) activationPrompt = state.autoStartPrompt
        state.autoStartPrompt = null
        state.autoStartSteps = 0
        state.autoStartTurn = null
        if (activationPrompt !== null) record({ event: 'guard/auto-start', status: 'existing' })
      }

      if (userMessages.length || activationPrompt !== null) state.stopTurn = null

      // An idle or unrelated DSH session must not pay for a hook process on
      // every prompt. A real Context Guard record is the opt-in boundary.
      // Automatic compaction can finish inside next(); consume its combined
      // PreCompact guidance and restoration before the next model call.
      const compactedAdditions = await claimCompactionDeliveries(state, revision)
      additions.push(...compactedAdditions)
      if (aborted(payload.signal)) return decision
      if (!currentRevision(agent, revision)) return keepCurrentDeliveries(state, decision)

      // Periodic requirement checking is a fallback for hosts/compression
      // engines that never expose native compaction events. Count only model
      // calls that the host actually lets enter, and only inject once per
      // configured interval. An explicit user prompt or native restoration is
      // itself a check opportunity, so neither needs a second reminder on the
      // same call; both reset the interval.
      let periodicDue = false
      let periodicCounter = 0
      if (userMessages.length || compactedAdditions.length || activationPrompt !== null) {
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

      // Only admitted client prompts reach this array, and the inbox claims
      // each one once. Injected hook/runtime and synthetic user-role messages
      // are deliberately ignored.
      for (const message of userMessages) {
        const input = {
          ...baseInput(agent, 'UserPromptSubmit'),
          prompt: extractPromptText(message),
        }
        const result = await executeHooks('UserPromptSubmit', input, settings)
        recordHookRun('UserPromptSubmit', result)
        if (aborted(payload.signal)) return decision
        if (!currentRevision(agent, revision)) return keepCurrentDeliveries(state, decision)
        if (result.texts.length) {
          additions.push({
            eventName: 'UserPromptSubmit',
            text: result.texts.join('\n\n'),
            meta: { recordRevision: revision },
          })
        }
      }

      if (activationPrompt !== null && !aborted(payload.signal)) {
        const input = {
          ...baseInput(agent, 'UserPromptSubmit'),
          prompt: activationPrompt,
        }
        const result = await executeHooks('UserPromptSubmit', input, settings)
        recordHookRun('UserPromptSubmit', result, { phase: 'auto-start' })
        if (aborted(payload.signal)) return decision
        if (!currentRevision(agent, revision)) return keepCurrentDeliveries(state, decision)
        if (result.texts.length) {
          additions.push({
            eventName: 'UserPromptSubmit',
            text: result.texts.join('\n\n'),
            meta: { phase: 'auto-start', recordRevision: revision },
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
        if (!currentRevision(agent, revision)) return keepCurrentDeliveries(state, decision)
        if (result.texts.length) {
          additions.push({
            eventName: 'UserPromptSubmit',
            text: result.texts.join('\n\n'),
            meta: { phase: 'periodic', recordRevision: revision },
          })
        }
      }
    } catch (error) {
      record({ event: 'agent/pre-step', status: 'error', level: 'warn', error: errorText(error) })
    }

    if (revision === null || aborted(payload.signal)) return decision
    if (!currentRevision(agent, revision)) return keepCurrentDeliveries(state, decision)
    if (!additions.length) return decision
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
    // A prompt that never reached a second model step was a one-call answer.
    // Do not retain its text as a future auto-start candidate after this turn.
    state.autoStartPrompt = null
    state.autoStartSteps = 0
    state.autoStartTurn = null
    try {
      const settings = resolveSettings()
      const revision = activationRevision(agent, settings)
      if (revision === null) return

      const stopHookActive = state.stopTurn === turn
      const input = {
        ...baseInput(agent, 'Stop'),
        stop_hook_active: stopHookActive,
      }
      const result = await executeHooks('Stop', input, settings)
      recordHookRun('Stop', result, { stop_hook_active: input.stop_hook_active })
      if (aborted(signal) || !result.texts.length || !currentRevision(agent, revision)) return
      // Enforce the loop bound in the host adapter as well as passing the
      // Codex-compatible flag. A third-party hook that ignores
      // stop_hook_active must not be able to steer this turn forever.
      if (stopHookActive) return

      // DSH has no separate non-blocking reminder channel at this point:
      // both Stop decision:block reasons and systemMessage steer one more step.
      // stop_hook_active prevents the same turn from looping forever.
      state.stopTurn = turn
      agent.steer(createHookMessage('Stop', result.texts.join('\n\n'), {
        recordRevision: revision,
      }))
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
        const revision = activationRevision(state.agent, settings)
        if (revision === null) return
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
        compactions.set(session.id, {
          compactionId: data.compactionId,
          precompact,
          state,
          agent: state.agent,
          revision,
        })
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
      const revision = activationRevision(state.agent, settings)
      if (revision === null || revision !== entry.revision || state.agent !== entry.agent) {
        record({
          event: 'compaction/end',
          status: 'skipped',
          reason: revision === null ? 'guard-record-absent' : 'guard-record-changed',
          compactionId: data.compactionId,
        })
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
      const delivery = {
        claimed: false,
        texts,
        timer: null,
        revision,
        agent: state.agent,
      }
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
    autoStart: boot.autoStart,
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

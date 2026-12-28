#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { realpathSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  errorText,
  executeHooks,
  formatReminder,
  resolveSettings,
  stripBom,
  writeDiagnostic,
} from './bridge.mjs'


export function sanitizeSessionId(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^[a-zA-Z0-9_-]{1,100}$/.test(trimmed)) return trimmed
  const hash = createHash('sha256').update(trimmed).digest('hex').slice(0, 12)
  const prefix = trimmed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'session'
  return `${prefix}_${hash}`
}

function hashText(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 16)
}

function resolveCwd(payload) {
  if (typeof payload?.cwd === 'string' && payload.cwd.trim() && isAbsolute(payload.cwd.trim())) {
    return payload.cwd.trim()
  }
  if (Array.isArray(payload?.workspacePaths)) {
    for (const candidate of payload.workspacePaths) {
      if (typeof candidate === 'string' && candidate.trim() && isAbsolute(candidate.trim())) {
        return candidate.trim()
      }
    }
  }
  return process.cwd()
}

export function resolveStateFile(payload, settings, env = process.env) {
  const sessionId = sanitizeSessionId(payload?.conversationId)
  if (
    typeof payload?.artifactDirectoryPath === 'string'
    && payload.artifactDirectoryPath.trim()
    && isAbsolute(payload.artifactDirectoryPath.trim())
  ) {
    return join(payload.artifactDirectoryPath.trim(), 'scratch', '.agent-feedback-kit-state.json')
  }
  const baseDir = env.PLUGIN_DATA?.trim()
    ? join(resolve(env.PLUGIN_DATA.trim()), 'state')
    : settings.fallbackStateDir
  return join(baseDir, `session-${sessionId || 'unknown'}.json`)
}

function defaultState(sessionId) {
  return {
    version: 1,
    sessionId,
    modelSteps: 0,
    sessionStarted: false,
    lastTurnKey: null,
    lastPeriodicKey: null,
    stopLatched: false,
  }
}

function loadState(stateFile, sessionId) {
  try {
    const parsed = JSON.parse(stripBom(readFileSync(stateFile, 'utf8')))
    if (parsed && typeof parsed === 'object' && parsed.sessionId === sessionId) {
      return {
        ...defaultState(sessionId),
        modelSteps: Number.isInteger(parsed.modelSteps) && parsed.modelSteps >= 0 ? parsed.modelSteps : 0,
        sessionStarted: Boolean(parsed.sessionStarted),
        lastTurnKey: typeof parsed.lastTurnKey === 'string' ? parsed.lastTurnKey : null,
        lastPeriodicKey: typeof parsed.lastPeriodicKey === 'string' ? parsed.lastPeriodicKey : null,
        stopLatched: Boolean(parsed.stopLatched),
      }
    }
  } catch {
    // Missing or corrupted state file recovers cleanly to default state.
  }
  return defaultState(sessionId)
}

function saveState(stateFile, state) {
  let tempFile
  try {
    tempFile = `${stateFile}.${process.pid}.${Date.now()}.tmp`
    const data = JSON.stringify(state)
    try {
      writeFileSync(tempFile, data, { mode: 0o600 })
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      mkdirSync(dirname(stateFile), { recursive: true })
      writeFileSync(tempFile, data, { mode: 0o600 })
    }
    renameSync(tempFile, stateFile)
  } catch {
    if (tempFile) {
      try { rmSync(tempFile, { force: true }) } catch {}
    }
  }
}

function makeInjectResult(text) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: text,
        },
      },
    ],
  }
}

function recordHookRun(settings, hookEvent, result, extra = {}) {
  const failures = (result.diagnostics ?? [])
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
  writeDiagnostic(settings, entry)
}

/**
 * Process one Antigravity lifecycle hook event payload and return a strict
 * Antigravity protojson-compatible response object. Never throws.
 */
export async function handleAntigravityHook(payload, { env = process.env, home } = {}) {
  let settings
  try {
    settings = resolveSettings({ env, home })
  } catch {
    return {}
  }

  try {
    for (const problem of settings.configProblems) {
      writeDiagnostic(settings, { event: 'config', status: 'config-problem', level: 'warn', error: problem })
    }

    if (!settings.enabled) {
      writeDiagnostic(settings, {
        event: 'hook',
        hookEvent: String(payload?.hookEventName ?? 'unknown'),
        status: 'disabled',
        ran: 0,
        texts: 0,
      })
      return {}
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      writeDiagnostic(settings, { event: 'hook', status: 'invalid-payload', level: 'warn' })
      return {}
    }

    const hookEventName = payload.hookEventName
    const sessionId = sanitizeSessionId(payload.conversationId)
    if (!sessionId) {
      writeDiagnostic(settings, {
        event: 'hook',
        hookEvent: String(hookEventName ?? 'unknown'),
        status: 'missing-session-id',
        level: 'warn',
      })
      return {}
    }

    // No configured script can receive this event. Avoid creating or latching
    // session state before the user grants permission.
    if (!settings.authorizedScripts.length) return {}

    const cwd = resolveCwd(payload)
    const stateFile = resolveStateFile(payload, settings, env)
    const state = loadState(stateFile, sessionId)

    if (hookEventName === 'SessionStart') {
      if (state.sessionStarted) {
        writeDiagnostic(settings, {
          event: 'hook',
          hookEvent: 'SessionStart',
          sessionId,
          status: 'deduped',
          ran: 0,
          texts: 0,
        })
        return {}
      }
      state.sessionStarted = true
      state.modelSteps = 0
      state.stopLatched = false
      saveState(stateFile, state)

      const input = {
        session_id: sessionId,
        cwd,
        hook_event_name: 'SessionStart',
        source: 'startup',
      }
      const result = await executeHooks('SessionStart', input, { ...settings, env })
      recordHookRun(settings, 'SessionStart', result, { sessionId, source: 'startup' })
      if (!result.texts.length) return {}
      return makeInjectResult(formatReminder('SessionStart', result.texts.join('\n\n')))
    }

    if (hookEventName === 'PreInvocation') {
      const invocationNum = Number.isInteger(payload.invocationNum) ? payload.invocationNum : 0
      const initialNumSteps = Number.isInteger(payload.initialNumSteps) ? payload.initialNumSteps : null

      // Turn start: first model call after a user message.
      if (invocationNum === 0) {
        const turnKey = initialNumSteps !== null
          ? `${initialNumSteps}:${hashText(payload.lastUserInput)}`
          : null

        if (turnKey && state.lastTurnKey === turnKey) {
          writeDiagnostic(settings, {
            event: 'hook',
            hookEvent: 'UserPromptSubmit',
            sessionId,
            status: 'deduped',
            ran: 0,
            texts: 0,
            invocationNum,
          })
          return {}
        }

        state.lastTurnKey = turnKey
        state.lastPeriodicKey = null
        state.modelSteps = 0
        state.stopLatched = false
        saveState(stateFile, state)

        const input = {
          session_id: sessionId,
          cwd,
          hook_event_name: 'UserPromptSubmit',
          prompt: typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '',
        }
        const result = await executeHooks('UserPromptSubmit', input, { ...settings, env })
        recordHookRun(settings, 'UserPromptSubmit', result, {
          sessionId,
          phase: 'turn-start',
          invocationNum,
        })
        if (!result.texts.length) return {}
        return makeInjectResult(formatReminder('UserPromptSubmit', result.texts.join('\n\n')))
      }

      // Subsequent model calls within a turn: periodic lightweight fallback check.
      if (settings.periodicCheckSteps <= 0) {
        if (state.modelSteps !== 0 || state.lastPeriodicKey !== null) {
          state.lastPeriodicKey = null
          state.modelSteps = 0
          saveState(stateFile, state)
        }
        return {}
      }

      const periodicKey = initialNumSteps !== null ? `${initialNumSteps}:${invocationNum}` : null
      if (periodicKey && state.lastPeriodicKey === periodicKey) {
        writeDiagnostic(settings, {
          event: 'hook',
          hookEvent: 'UserPromptSubmit',
          sessionId,
          phase: 'periodic',
          status: 'deduped',
          ran: 0,
          texts: 0,
          invocationNum,
        })
        return {}
      }

      state.modelSteps += 1
      if (state.modelSteps < settings.periodicCheckSteps) {
        if (periodicKey) state.lastPeriodicKey = periodicKey
        saveState(stateFile, state)
        return {}
      }

      const periodicCounter = state.modelSteps
      state.modelSteps = 0
      if (periodicKey) state.lastPeriodicKey = periodicKey
      saveState(stateFile, state)

      const input = {
        session_id: sessionId,
        cwd,
        hook_event_name: 'UserPromptSubmit',
        prompt: '',
        periodic: true,
      }
      const result = await executeHooks('UserPromptSubmit', input, { ...settings, env })
      recordHookRun(settings, 'UserPromptSubmit', result, {
        sessionId,
        phase: 'periodic',
        everyModelSteps: settings.periodicCheckSteps,
        modelSteps: periodicCounter,
        invocationNum,
      })
      if (!result.texts.length) return {}
      return makeInjectResult(
        formatReminder('UserPromptSubmit', result.texts.join('\n\n'), { phase: 'periodic' }),
      )
    }

    if (hookEventName === 'Stop') {
      const reason = typeof payload.terminationReason === 'string' ? payload.terminationReason : ''
      if (payload.error || (payload.terminationReason !== undefined && reason !== 'NO_TOOL_CALL')) {
        writeDiagnostic(settings, {
          event: 'hook',
          hookEvent: 'Stop',
          sessionId,
          status: 'skipped-termination-reason',
          terminationReason: reason,
          ran: 0,
          texts: 0,
        })
        return {}
      }

      const stopHookActive = Boolean(
        payload.continuationActive
        || (Number.isInteger(payload.executionNum) && payload.executionNum > 1)
        || state.stopLatched,
      )

      const input = {
        session_id: sessionId,
        cwd,
        hook_event_name: 'Stop',
        stop_hook_active: stopHookActive,
      }
      const result = await executeHooks('Stop', input, { ...settings, env })
      recordHookRun(settings, 'Stop', result, {
        sessionId,
        stop_hook_active: stopHookActive,
        terminationReason: reason || undefined,
      })

      // Enforce loop bound in adapter even if a script ignores stop_hook_active.
      if (stopHookActive || !result.texts.length) return {}

      state.stopLatched = true
      saveState(stateFile, state)
      return {
        decision: 'continue',
        reason: formatReminder('Stop', result.texts.join('\n\n')),
      }
    }

    writeDiagnostic(settings, {
      event: 'hook',
      hookEvent: String(hookEventName ?? 'unknown'),
      sessionId,
      status: 'unsupported-event',
      ran: 0,
      texts: 0,
    })
    return {}
  } catch (error) {
    writeDiagnostic(settings, {
      event: 'hook',
      status: 'error',
      level: 'warn',
      error: errorText(error),
    })
    return {}
  }
}

async function main() {
  try {
    const raw = stripBom(readFileSync(0, 'utf8')).trim()
    const payload = raw ? JSON.parse(raw) : {}
    const env = process.argv.includes('--project')
      ? { ...process.env, ANTIGRAVITY_AFK_CONFIG: '', ANTIGRAVITY_HOME: resolve(dirname(fileURLToPath(import.meta.url)), '../../..') }
      : process.env
    const response = await handleAntigravityHook(payload, { env })
    process.stdout.write(`${JSON.stringify(response)}\n`)
  } catch {
    // Strict fail-open: never break the Antigravity agent loop.
    process.stdout.write('{}\n')
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  main()
}

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const PLUGIN_NAME = 'agent-feedback-kit'
export const HOOK_EVENTS = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'PreCompact',
  'Stop',
])

export const DEFAULT_TIMEOUT_SEC = 10
export const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024
export const DEFAULT_PERIODIC_CHECK_STEPS = 15

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function expandHome(value, home) {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

function pathKey(file) {
  return process.platform === 'win32' ? file.toLowerCase() : file
}

function resolveAuthorizedScripts(raw, configFile, home, problems) {
  const result = []
  const seen = new Set()
  if (raw.authorizedScripts === undefined) return result
  if (!Array.isArray(raw.authorizedScripts)) {
    problems.push(`${configFile}: authorizedScripts must be an array of JavaScript file paths`)
    return result
  }

  raw.authorizedScripts.forEach((entry, index) => {
    if (typeof entry !== 'string' || !entry.trim()) {
      problems.push(`${configFile}: authorizedScripts[${index}] must be a non-empty path string`)
      return
    }
    const expanded = expandHome(entry.trim(), home)
    const absolute = resolve(isAbsolute(expanded) ? expanded : join(dirname(configFile), expanded))
    const key = pathKey(absolute)
    if (seen.has(key)) return
    seen.add(key)
    result.push(absolute)
  })
  return result
}

/**
 * Resolve the DSH-owned adapter settings. The config file is re-read for every
 * lifecycle event, so enable/disable and authorization changes need no restart.
 *
 * There is deliberately no fallback to Codex configuration. Only the JavaScript
 * files explicitly listed in authorizedScripts can ever be executed.
 */
export function resolveSettings({ env = process.env, home = homedir() } = {}) {
  const dshHome = expandHome(env.DSH_HOME?.trim() || join(home, '.dsh'), home)
  const configFile = join(dshHome, 'agent-feedback-kit.json')
  const configProblems = []
  let raw = {}

  try {
    const parsed = JSON.parse(stripBom(readFileSync(configFile, 'utf8')))
    if (isPlainObject(parsed)) raw = parsed
    else configProblems.push(`${configFile}: expected a JSON object`)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      configProblems.push(`${configFile}: ${errorText(error)}`)
    }
  }

  if (raw.hooksFile !== undefined) {
    configProblems.push(`${configFile}: hooksFile is no longer supported; configure authorizedScripts instead`)
  }

  let periodicCheckSteps = DEFAULT_PERIODIC_CHECK_STEPS
  if (raw.periodicCheckSteps !== undefined) {
    if (Number.isInteger(raw.periodicCheckSteps) && raw.periodicCheckSteps >= 0) {
      periodicCheckSteps = raw.periodicCheckSteps
    } else {
      configProblems.push(`${configFile}: periodicCheckSteps must be a non-negative integer`)
    }
  }

  // DSH is a long-lived workspace and normally uses one session for many
  // unrelated prompts. Do not spawn Context Guard on every prompt: in the
  // default mode it runs only after this session has created its own guard
  // record. Set false to restore the pre-0.3 always-run behavior.
  let requireGuardState = true
  if (raw.requireGuardState !== undefined) {
    if (typeof raw.requireGuardState === 'boolean') {
      requireGuardState = raw.requireGuardState
    } else {
      configProblems.push(`${configFile}: requireGuardState must be a boolean`)
    }
  }

  // A root task that needs a second model step (normally because it used a
  // tool) gets a normal Context Guard record for its initial prompt. A plain
  // one-call answer never reaches this path. Set false for strict manual opt-in.
  let autoStart = true
  if (raw.autoStart !== undefined) {
    if (typeof raw.autoStart === 'boolean') {
      autoStart = raw.autoStart
    } else {
      configProblems.push(`${configFile}: autoStart must be a boolean`)
    }
  }

  const defaultTimeoutSec = Number.isFinite(raw.defaultTimeoutSec) && raw.defaultTimeoutSec > 0
    ? raw.defaultTimeoutSec
    : DEFAULT_TIMEOUT_SEC
  const maxOutputBytes = Number.isInteger(raw.maxOutputBytes) && raw.maxOutputBytes > 0
    ? raw.maxOutputBytes
    : DEFAULT_MAX_OUTPUT_BYTES

  return {
    dshHome,
    configFile,
    authorizedScripts: resolveAuthorizedScripts(raw, configFile, home, configProblems),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    periodicCheckSteps,
    requireGuardState,
    autoStart,
    defaultTimeoutSec,
    maxOutputBytes,
    diagnostics: typeof raw.diagnostics === 'boolean' ? raw.diagnostics : true,
    diagnosticsFile: join(dshHome, PLUGIN_NAME, 'diagnostics.jsonl'),
    configProblems,
  }
}

function terminateTree(child) {
  if (!child.pid) {
    try { child.kill() } catch {}
    return
  }
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      const fallback = () => {
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill() } catch {}
        }
      }
      killer.once('error', fallback)
      killer.once('exit', code => { if (code !== 0) fallback() })
      killer.unref()
    } catch {
      try { child.kill() } catch {}
    }
  } else {
    try { child.kill('SIGTERM') } catch {}
  }
}

function captureChunk(state, chunk, limit) {
  if (state.bytes >= limit) {
    state.truncated = true
    return
  }
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
  const room = limit - state.bytes
  if (buffer.length > room) state.truncated = true
  state.text += buffer.subarray(0, room).toString('utf8')
  state.bytes += Math.min(buffer.length, room)
}

/**
 * Run one explicitly authorized JavaScript hook with the current Node runtime.
 * No shell is involved. The function never rejects because of a hook failure.
 */
export function runAuthorizedScript(scriptPath, {
  input,
  cwd,
  env = process.env,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
} = {}) {
  return new Promise((resolveResult) => {
    const startedAt = Date.now()
    const stderrLimit = Math.min(maxOutputBytes, 64 * 1024)
    const stdoutState = { text: '', bytes: 0, truncated: false }
    const stderrState = { text: '', bytes: 0, truncated: false }
    let child
    let timer
    let settled = false
    let timedOut = false

    const settle = (extra) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolveResult({
        exitCode: extra.exitCode ?? null,
        signal: extra.signal ?? null,
        timedOut,
        timeoutSec,
        stdout: stdoutState.text,
        stderr: stderrState.text,
        stdoutTruncated: stdoutState.truncated,
        stderrTruncated: stderrState.truncated,
        durationMs: Date.now() - startedAt,
        error: extra.error,
      })
    }

    try {
      const childEnv = { ...env, DSH_AGENT_FEEDBACK_KIT: '1' }
      // A DSH desktop host may itself be Electron. Its executable still runs as
      // Node for this explicitly authorized script when this flag is present.
      if (process.versions.electron && childEnv.ELECTRON_RUN_AS_NODE === undefined) {
        childEnv.ELECTRON_RUN_AS_NODE = '1'
      }
      child = spawn(process.execPath, [scriptPath], {
        cwd,
        env: childEnv,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      settle({ error: `could not start authorized script: ${errorText(error)}` })
      return
    }

    child.stdout.on('data', (chunk) => captureChunk(stdoutState, chunk, maxOutputBytes))
    child.stderr.on('data', (chunk) => captureChunk(stderrState, chunk, stderrLimit))
    child.on('error', (error) => settle({ error: `authorized script failed: ${errorText(error)}` }))
    child.on('close', (exitCode, signal) => {
      if (settled) return
      if (exitCode !== 0) {
        settle({
          exitCode,
          signal,
          error: `authorized script exited with code ${exitCode ?? 'null'}${signal ? ` (${signal})` : ''}`,
        })
      } else {
        settle({ exitCode, signal })
      }
    })

    timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      // A denied tree kill or inherited pipe must not hold the host open.
      settle({ error: `authorized script timed out after ${timeoutSec}s` })
      terminateTree(child)
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
      child.unref()
    }, Math.max(1, timeoutSec * 1000))
    timer.unref?.()

    try {
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify(input ?? {}))
    } catch (error) {
      terminateTree(child)
      settle({ error: `could not send hook input: ${errorText(error)}` })
    }
  })
}

/**
 * Codex-compatible authorized hooks print one JSON object on stdout. Accept a
 * leading log line only as a fallback when the final non-empty line is JSON.
 */
export function parseHookOutput(stdout) {
  const cleaned = stripBom(String(stdout ?? '')).trim()
  if (!cleaned) return null
  try {
    const parsed = JSON.parse(cleaned)
    if (!isPlainObject(parsed)) throw new Error('hook output must be a JSON object')
    return parsed
  } catch (first) {
    const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    if (lines.length > 1) {
      try {
        const parsed = JSON.parse(lines.at(-1))
        if (isPlainObject(parsed)) return parsed
      } catch {}
    }
    throw new Error(`invalid hook output JSON: ${errorText(first)}`)
  }
}

/**
 * Extract model-visible pieces of a hook result: additionalContext,
 * systemMessage, and the Stop hook's decision/reason continuation.
 */
export function hookOutputTexts(eventName, output) {
  if (!isPlainObject(output)) return []
  const texts = []

  if (eventName === 'Stop' && output.decision === 'block') {
    texts.push(typeof output.reason === 'string' && output.reason.trim()
      ? output.reason
      : 'Stop hook requested another step.')
  }

  const specific = output.hookSpecificOutput
  if (
    isPlainObject(specific)
    && specific.hookEventName === eventName
    && typeof specific.additionalContext === 'string'
    && specific.additionalContext.trim()
  ) {
    texts.push(specific.additionalContext)
  }

  if (typeof output.systemMessage === 'string' && output.systemMessage.trim()) {
    texts.push(output.systemMessage)
  }
  return texts
}

export function dedupeTexts(texts) {
  const seen = new Set()
  const result = []
  for (const text of texts) {
    if (typeof text !== 'string' || !text.trim() || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

/**
 * Run every explicitly authorized script for one lifecycle event. Scripts are
 * re-read from the freshly resolved settings on each call; hooks.json and other
 * Codex configuration are never consulted. Failures are isolated per script and
 * never reject this function.
 */
export async function executeHooks(eventName, payload, settings) {
  const startedAt = Date.now()
  const base = {
    event: eventName,
    status: 'ok',
    ran: 0,
    texts: [],
    diagnostics: [],
    durationMs: 0,
  }
  if (!settings || settings.enabled === false) {
    return { ...base, status: 'disabled' }
  }
  if (!HOOK_EVENTS.includes(eventName)) {
    return { ...base, status: 'unsupported-event' }
  }

  const scripts = Array.isArray(settings.authorizedScripts)
    ? settings.authorizedScripts.filter((item) => typeof item === 'string' && item.trim())
    : []
  if (!scripts.length) {
    return { ...base, status: 'unconfigured', durationMs: Date.now() - startedAt }
  }

  const rawTexts = []
  const cwd = typeof payload?.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd()
  let index = 0

  for (const scriptPath of scripts) {
    index += 1
    const result = await runAuthorizedScript(scriptPath, {
      input: payload ?? {},
      cwd,
      env: settings.env ?? process.env,
      timeoutSec: Number.isFinite(settings.defaultTimeoutSec) && settings.defaultTimeoutSec > 0
        ? settings.defaultTimeoutSec
        : DEFAULT_TIMEOUT_SEC,
      maxOutputBytes: Number.isInteger(settings.maxOutputBytes) && settings.maxOutputBytes > 0
        ? settings.maxOutputBytes
        : DEFAULT_MAX_OUTPUT_BYTES,
    })
    const diagnostic = {
      index,
      script: scriptPath,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stdoutTruncated: result.stdoutTruncated,
      stderrTruncated: result.stderrTruncated,
      durationMs: result.durationMs,
      error: result.error,
    }
    base.diagnostics.push(diagnostic)
    if (result.error) continue

    if (result.stdoutTruncated) {
      diagnostic.error = 'authorized script stdout exceeded maxOutputBytes and was truncated'
      continue
    }
    try {
      const output = parseHookOutput(result.stdout)
      if (output) rawTexts.push(...hookOutputTexts(eventName, output))
    } catch (error) {
      diagnostic.error = errorText(error)
    }
  }

  base.ran = index
  base.texts = dedupeTexts(rawTexts)
  base.durationMs = Date.now() - startedAt
  return base
}

/** Build a DSH user-role message that carries hook output to the model. */
export function createHookMessage(eventName, text, meta = {}) {
  let label = eventName
  if (meta.phase === 'compact') label = `${eventName} (post-compaction restore)`
  else if (meta.phase === 'periodic') label = `${eventName} (periodic check)`
  return {
    id: randomUUID(),
    role: 'user',
    content: [{
      type: 'text',
      text: `<system-reminder>\n[agent-feedback-kit hook output: ${label}]\n${text}\n</system-reminder>`,
    }],
    source: {
      kind: PLUGIN_NAME,
      form: 'hook',
      event: eventName,
      ...meta,
    },
  }
}

const DSH_TIMELINE_USER_PREFIXES = [
  'Continue task tree ',
  'User removed task tree ',
]

export function isRealUserMessage(message) {
  if (message?.role !== 'user' || message?.source?.kind !== 'user') return false
  // Web/controller prompts carry a non-empty rpcId. The headless CLI prompt
  // path does not add that field to the durable message, so a missing rpcId
  // alone cannot mean "not a user" (observed in a real DSH 0.3.0-rc.5 run).
  if ('rpcId' in message.source) {
    return typeof message.source.rpcId === 'string' && message.source.rpcId.length > 0
  }
  // DSH's timeline plugin creates a few user-role notices with
  // source.kind === 'user' and no rpcId. Its continuation/removal templates
  // have fixed, machine-generated prefixes; do not save those as requirements
  // or let them replace an earlier real prompt in the rpcId-less CLI path.
  // DSH's other synthetic messages use distinct source kinds and fail above.
  const text = extractPromptText(message)
  return !DSH_TIMELINE_USER_PREFIXES.some((prefix) => text.startsWith(prefix))
}

export function extractPromptText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const text = []
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') text.push(part.text)
    // The guard record can hold only text. Never drop an attachment silently:
    // leave a visible marker instead of claiming that the record contains the
    // original binary content.
    else if (typeof part?.type === 'string' && part.type) text.push(`[attachment: ${part.type}]`)
  }
  return text.join('\n')
}

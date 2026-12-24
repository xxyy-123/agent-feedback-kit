import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const PLUGIN_NAME = 'agent-feedback-kit'
export const VERSION = '0.1.1'
export const HOOK_EVENTS = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
])

export const DEFAULT_TIMEOUT_SEC = 10
export const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024
export const DEFAULT_PERIODIC_CHECK_STEPS = 15

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

export function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export function expandHome(value, home = homedir()) {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

export function pathKey(file) {
  return process.platform === 'win32' ? file.toLowerCase() : file
}

export function defaultAntigravityHome({ env = process.env, home = homedir() } = {}) {
  const configured = env.ANTIGRAVITY_HOME?.trim()
  if (configured) return resolve(expandHome(configured, home))
  return resolve(join(home, '.gemini', 'config'))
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
 * Resolve the Antigravity-owned adapter settings. The config file is re-read on
 * every lifecycle hook invocation, so enable/disable, periodicCheckSteps, and
 * script authorization changes take effect without restarting Antigravity.
 *
 * Never reads ~/.codex/hooks.json, ~/.dsh/agent-feedback-kit.json, or
 * ~/.gemini/config/config.json.
 */
export function resolveSettings({ env = process.env, home = homedir() } = {}) {
  const antigravityHome = defaultAntigravityHome({ env, home })
  const configFile = env.ANTIGRAVITY_AFK_CONFIG?.trim()
    ? resolve(expandHome(env.ANTIGRAVITY_AFK_CONFIG.trim(), home))
    : join(antigravityHome, `${PLUGIN_NAME}.json`)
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

  let periodicCheckSteps = DEFAULT_PERIODIC_CHECK_STEPS
  if (raw.periodicCheckSteps !== undefined) {
    if (Number.isInteger(raw.periodicCheckSteps) && raw.periodicCheckSteps >= 0) {
      periodicCheckSteps = raw.periodicCheckSteps
    } else {
      configProblems.push(`${configFile}: periodicCheckSteps must be a non-negative integer`)
    }
  }

  const defaultTimeoutSec = Number.isFinite(raw.defaultTimeoutSec) && raw.defaultTimeoutSec > 0
    ? raw.defaultTimeoutSec
    : DEFAULT_TIMEOUT_SEC
  const maxOutputBytes = Number.isInteger(raw.maxOutputBytes) && raw.maxOutputBytes > 0
    ? raw.maxOutputBytes
    : DEFAULT_MAX_OUTPUT_BYTES

  return {
    antigravityHome,
    configFile,
    authorizedScripts: resolveAuthorizedScripts(raw, configFile, home, configProblems),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    periodicCheckSteps,
    defaultTimeoutSec,
    maxOutputBytes,
    diagnostics: typeof raw.diagnostics === 'boolean' ? raw.diagnostics : true,
    diagnosticsFile: join(antigravityHome, PLUGIN_NAME, 'diagnostics.jsonl'),
    fallbackStateDir: join(antigravityHome, PLUGIN_NAME, 'state'),
    configProblems,
  }
}

export function writeDiagnostic(settings, entry) {
  try {
    if (!settings?.diagnostics || !settings.diagnosticsFile) return
    mkdirSync(dirname(settings.diagnosticsFile), { recursive: true })
    appendFileSync(
      settings.diagnosticsFile,
      `${JSON.stringify({ time: new Date().toISOString(), ...entry,
        error: entry.error ? 'See hook status' : undefined,
        failures: entry.failures?.length })}\n`,
      'utf8',
    )
  } catch {
    // Diagnostics are best-effort and must never affect the agent.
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
      killer.once('exit', (code) => { if (code !== 0) fallback() })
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
 * No shell is involved. Never rejects because of a hook failure.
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
      const childEnv = { ...env, ANTIGRAVITY_AGENT_FEEDBACK_KIT: '1' }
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

export function formatReminder(eventName, text, meta = {}) {
  let label = eventName
  if (meta.phase === 'periodic') label = `${eventName} (periodic check)`
  return `<system-reminder>\n[agent-feedback-kit hook output: ${label}]\n${text}\n</system-reminder>`
}

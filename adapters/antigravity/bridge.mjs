import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRuntime, readSettings, expandHome, PLUGIN_NAME } from './runtime.mjs'
export {
  PLUGIN_NAME, DEFAULT_TIMEOUT_SEC, DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_PERIODIC_CHECK_STEPS,
  parseHookOutput, hookOutputTexts, dedupeTexts,
} from './runtime.mjs'
export { stripBom, errorText, expandHome, pathKey } from './runtime.mjs'
export const VERSION = '0.2.0'
export const HOOK_EVENTS = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
])

export const { runAuthorizedScript, executeHooks } = createRuntime(HOOK_EVENTS, 'ANTIGRAVITY_AGENT_FEEDBACK_KIT')

export function defaultAntigravityHome({ env = process.env, home = homedir() } = {}) {
  const configured = env.ANTIGRAVITY_HOME?.trim()
  if (configured) return resolve(expandHome(configured, home))
  return resolve(join(home, '.gemini', 'config'))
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
  const { raw, ...settings } = readSettings(configFile, antigravityHome, home)
  return { ...settings, antigravityHome, fallbackStateDir: join(antigravityHome, PLUGIN_NAME, 'state') }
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

export function formatReminder(eventName, text, meta = {}) {
  let label = eventName
  if (meta.phase === 'periodic') label = `${eventName} (periodic check)`
  return `<system-reminder>\n[agent-feedback-kit hook output: ${label}]\n${text}\n</system-reminder>`
}

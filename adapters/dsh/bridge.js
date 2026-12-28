import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createRuntime, readSettings, expandHome, PLUGIN_NAME } from './runtime.mjs'
export {
  PLUGIN_NAME, DEFAULT_TIMEOUT_SEC, DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_PERIODIC_CHECK_STEPS,
  parseHookOutput, hookOutputTexts, dedupeTexts,
} from './runtime.mjs'
export const HOOK_EVENTS = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'PreCompact',
  'Stop',
])

export const { runAuthorizedScript, executeHooks } = createRuntime(HOOK_EVENTS, 'DSH_AGENT_FEEDBACK_KIT')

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
  const { raw, ...settings } = readSettings(configFile, dshHome, home)
  const { configProblems } = settings
  if (raw.hooksFile !== undefined) {
    configProblems.push(`${configFile}: hooksFile is no longer supported; configure authorizedScripts instead`)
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

  return { ...settings, dshHome, requireGuardState, autoStart }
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

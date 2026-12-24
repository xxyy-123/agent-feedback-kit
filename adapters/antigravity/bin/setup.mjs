#!/usr/bin/env node
import { realpathSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  DEFAULT_PERIODIC_CHECK_STEPS,
  PLUGIN_NAME,
  defaultAntigravityHome,
  expandHome,
  pathKey,
  stripBom,
} from '../bridge.mjs'

const USAGE = `Usage: node bin/setup.mjs [options]

Writes the Antigravity-owned adapter configuration
(<antigravity-home>/agent-feedback-kit.json, default ~/.gemini/config/agent-feedback-kit.json).
Never modifies ~/.gemini/config/config.json, ~/.codex/hooks.json, or ~/.dsh/.

  --guard-script <file>       Authorize a specific Context Guard hook.cjs.
                              With no settings flags, checks the installed plugin:
                                <antigravity-home>/plugins/agent-feedback-kit/skills/context-guard/scripts/hook.cjs
  --project <dir>             Configure only the project plugin
  --antigravity-home <dir>    Antigravity config root (default: $ANTIGRAVITY_HOME or ~/.gemini/config)
  --periodic-steps <int>      Periodic requirement check interval in model calls (default: 15, 0 disables)
  --enable                    Set enabled: true
  --disable                   Set enabled: false
  -h, --help                  Show this help`

function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function configure({
  antigravityHome,
  guardScript,
  periodicSteps,
  enabled,
  env = process.env,
  home = homedir(),
} = {}) {
  const root = antigravityHome
    ? resolve(expandHome(antigravityHome, home))
    : defaultAntigravityHome({ env, home })
  const configFile = join(root, `${PLUGIN_NAME}.json`)

  let script
  if (guardScript) {
    const requested = resolve(expandHome(guardScript, home))
    if (!isFile(requested)) throw new Error(`Context Guard script not found: ${requested}`)
    script = requested
  } else if (enabled === undefined && periodicSteps === undefined) {
    const candidates = [
      join(root, 'plugins', PLUGIN_NAME, 'skills', 'context-guard', 'scripts', 'hook.cjs'),
      join(root, 'skills', 'context-guard', 'scripts', 'hook.cjs'),
    ]
    script = candidates.find(isFile)
    if (!script) {
      throw new Error(
        'Context Guard hook.cjs was not found in the Antigravity plugin directory. '
        + 'Run bin/install.mjs first, or pass --guard-script <path-to-hook.cjs>.',
      )
    }
  }

  let settings = {}
  if (existsSync(configFile)) {
    const text = stripBom(readFileSync(configFile, 'utf8'))
    try {
      settings = JSON.parse(text)
    } catch (error) {
      throw new Error(`Cannot update ${configFile}: invalid JSON (${error.message})`)
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error(`Cannot update ${configFile}: expected a JSON object`)
    }
  }

  if (settings.authorizedScripts !== undefined && !Array.isArray(settings.authorizedScripts)) {
    throw new Error(`Cannot update ${configFile}: authorizedScripts must be an array`)
  }
  const existing = settings.authorizedScripts ?? []
  if (existing.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new Error(`Cannot update ${configFile}: every authorizedScripts entry must be a non-empty path string`)
  }

  const rel = script ? relative(root, script) : ''
  const stored = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.replaceAll('\\', '/') : script
  const canonical = (value) => {
    const expanded = expandHome(value.trim(), home)
    return resolve(isAbsolute(expanded) ? expanded : join(dirname(configFile), expanded))
  }

  const authorized = []
  const seen = new Set()
  for (const entry of existing) {
    const identity = pathKey(canonical(entry))
    if (seen.has(identity)) continue
    seen.add(identity)
    authorized.push(entry)
  }
  if (script && !seen.has(pathKey(resolve(script)))) authorized.push(stored)

  if (periodicSteps !== undefined) {
    if (!Number.isInteger(periodicSteps) || periodicSteps < 0) {
      throw new Error('periodicSteps must be a non-negative integer')
    }
    settings.periodicCheckSteps = periodicSteps
  } else {
    settings.periodicCheckSteps ??= DEFAULT_PERIODIC_CHECK_STEPS
  }

  if (typeof enabled === 'boolean') {
    settings.enabled = enabled
  } else {
    settings.enabled ??= true
  }
  settings.authorizedScripts = authorized

  mkdirSync(dirname(configFile), { recursive: true })
  writeFileSync(configFile, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  return { configFile, script, stored, settings }
}

function main() {
  let values
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        project: { type: 'string' },
        'antigravity-home': { type: 'string' },
        'guard-script': { type: 'string' },
        'periodic-steps': { type: 'string' },
        enable: { type: 'boolean' },
        disable: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    }))
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}\n`)
    process.exitCode = 2
    return
  }

  if (values.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  if (values.enable && values.disable) {
    process.stderr.write('Cannot specify both --enable and --disable.\n')
    process.exitCode = 2
    return
  }

  let periodicSteps
  if (values['periodic-steps'] !== undefined) {
    if (!/^\d+$/.test(values['periodic-steps'])) {
      process.stderr.write('--periodic-steps must be a non-negative integer.\n')
      process.exitCode = 2
      return
    }
    periodicSteps = Number.parseInt(values['periodic-steps'], 10)
  }

  const enabled = values.enable ? true : values.disable ? false : undefined

  try {
    const result = configure({
      antigravityHome: values.project ? join(resolve(expandHome(values.project)), '.agents') : values['antigravity-home'],
      guardScript: values['guard-script'],
      periodicSteps,
      enabled,
    })
    const interval = result.settings.periodicCheckSteps
    process.stdout.write([
      'Configured agent-feedback-kit for Antigravity.',
      `  config: ${result.configFile}`,
      `  enabled: ${result.settings.enabled}`,
      result.stored ? `  authorized script: ${result.stored}` : '  script authorizations unchanged',
      `  periodic requirement check: ${interval === 0 ? 'disabled' : `every ${interval} model calls`}`,
      'Changes apply on the next Antigravity hook invocation without restarting.',
      '',
    ].join('\n'))
  } catch (error) {
    process.stderr.write(`agent-feedback-kit setup failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  main()
}

#!/usr/bin/env node
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const USAGE = `Usage: node bin/setup.mjs [--guard-script <hook.cjs>] [--dsh-home <dir>]

Writes the adapter's DSH-owned configuration (\$DSH_HOME/agent-feedback-kit.json).
Only scripts explicitly listed in authorizedScripts are ever executed.

  --guard-script <file>  Authorize a specific Context Guard hook.cjs.
                         Without it, the DSH skill locations are checked:
                           \$DSH_HOME/skills/context-guard/scripts/hook.cjs
                           ~/.agents/skills/context-guard/scripts/hook.cjs
  --dsh-home <dir>       DSH home to configure (default: \$DSH_HOME or ~/.dsh)
  -h, --help             Show this help

Re-running setup preserves other settings and adds the script if not already
listed. Edit periodicCheckSteps in the JSON file to change the fallback interval;
0 disables periodic checks.`

function expandHome(value) {
  const home = homedir()
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function configPath(dshHome) {
  return join(dshHome, 'agent-feedback-kit.json')
}

export function configure({ dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), guardScript } = {}) {
  const home = resolve(expandHome(dshHome))
  const file = configPath(home)
  let script
  if (guardScript) {
    const requested = resolve(expandHome(guardScript))
    if (!isFile(requested)) throw new Error(`Context Guard script not found: ${requested}`)
    script = requested
  } else {
    const candidates = [
      join(home, 'skills', 'context-guard', 'scripts', 'hook.cjs'),
      join(homedir(), '.agents', 'skills', 'context-guard', 'scripts', 'hook.cjs'),
    ]
    script = candidates.find(isFile)
    if (!script) {
      throw new Error(
        'Context Guard hook.cjs was not found in the DSH skill locations. '
        + 'Install the Context Guard skill there, or pass --guard-script <path-to-hook.cjs>.',
      )
    }
  }

  let settings = {}
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    try {
      settings = JSON.parse(text)
    } catch (error) {
      throw new Error(`Cannot update ${file}: invalid JSON (${error.message})`)
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error(`Cannot update ${file}: expected a JSON object`)
    }
  }

  if (settings.authorizedScripts !== undefined && !Array.isArray(settings.authorizedScripts)) {
    throw new Error(`Cannot update ${file}: authorizedScripts must be an array`)
  }
  const existing = settings.authorizedScripts ?? []
  if (existing.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new Error(`Cannot update ${file}: every authorizedScripts entry must be a non-empty path string`)
  }

  const rel = relative(home, script)
  const stored = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.replaceAll('\\', '/') : script
  const canonical = (value) => {
    const expanded = expandHome(value.trim())
    return resolve(isAbsolute(expanded) ? expanded : join(dirname(file), expanded))
  }
  const key = (value) => (process.platform === 'win32' ? value.toLowerCase() : value)
  // Preserve the user's order and spellings, but never retain duplicate
  // authorizations (hand-edited configs may repeat a script).
  const authorized = []
  const seen = new Set()
  for (const entry of existing) {
    const identity = key(canonical(entry))
    if (seen.has(identity)) continue
    seen.add(identity)
    authorized.push(entry)
  }
  if (!seen.has(key(resolve(script)))) authorized.push(stored)

  const migrated = settings.hooksFile !== undefined
  if (migrated) delete settings.hooksFile
  settings.enabled ??= true
  settings.periodicCheckSteps ??= 15
  settings.requireGuardState ??= true
  settings.authorizedScripts = authorized

  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  return { configFile: file, script, stored, settings, migrated }
}

function main() {
  let values
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        'dsh-home': { type: 'string' },
        'guard-script': { type: 'string' },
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
  try {
    const result = configure({ dshHome: values['dsh-home'], guardScript: values['guard-script'] })
    const interval = result.settings.periodicCheckSteps
    process.stdout.write([
      'Configured agent-feedback-kit for DeepSeek Harness.',
      `  config: ${result.configFile}`,
      `  authorized script: ${result.stored}`,
      `  periodic requirement check: ${interval === 0 ? 'disabled' : `every ${interval} model steps`}`,
      result.migrated ? '  migrated: removed obsolete hooksFile setting' : null,
      'Only authorizedScripts can run. For other settings, edit the config file; changes apply on the next lifecycle event.',
      '',
    ].filter((line) => line !== null).join('\n'))
  } catch (error) {
    process.stderr.write(`agent-feedback-kit setup failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

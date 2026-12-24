#!/usr/bin/env node
import { realpathSync, existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  PLUGIN_NAME,
  defaultAntigravityHome,
  expandHome,
} from '../bridge.mjs'

const USAGE = `Usage: node bin/uninstall.mjs [options]

Removes the installed Agent Feedback Kit Antigravity plugin directory.
Never modifies ~/.gemini/config/config.json, ~/.codex/, ~/.dsh/, or project work/tasks/.

  --antigravity-home <dir>    Global Antigravity config dir (default: $ANTIGRAVITY_HOME or ~/.gemini/config)
  --project <dir>             Uninstall from <project>/.agents/plugins/agent-feedback-kit
  --purge-config              Also remove <antigravity-home>/agent-feedback-kit.json and diagnostics/state dir
  --dry-run                   Print what would be removed without deleting anything
  -h, --help                  Show this help`

export function uninstallPlugin({
  antigravityHome,
  project,
  purgeConfig = false,
  dryRun = false,
  env = process.env,
  home = homedir(),
} = {}) {
  const configRoot = project ? join(resolve(expandHome(project, home)), '.agents') : antigravityHome
    ? resolve(expandHome(antigravityHome, home))
    : defaultAntigravityHome({ env, home })

  const pluginDir = project
    ? join(resolve(expandHome(project, home)), '.agents', 'plugins', PLUGIN_NAME)
    : join(configRoot, 'plugins', PLUGIN_NAME)

  const targets = []
  if (existsSync(pluginDir)) targets.push(pluginDir)
  if (purgeConfig) {
    const configFile = join(configRoot, `${PLUGIN_NAME}.json`)
    const dataDir = join(configRoot, PLUGIN_NAME)
    if (existsSync(configFile)) targets.push(configFile)
    if (existsSync(dataDir)) targets.push(dataDir)
  }

  if (!dryRun) {
    for (const target of targets) {
      rmSync(target, { recursive: true, force: true })
    }
  }

  return { dryRun, pluginDir, configRoot, removed: targets }
}

function main() {
  let values
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        'antigravity-home': { type: 'string' },
        project: { type: 'string' },
        'purge-config': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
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
    const result = uninstallPlugin({
      antigravityHome: values['antigravity-home'],
      project: values.project,
      purgeConfig: Boolean(values['purge-config']),
      dryRun: Boolean(values['dry-run']),
    })
    if (!result.removed.length) {
      process.stdout.write(`Nothing to remove (${result.pluginDir} not found).\n`)
      return
    }
    const verb = result.dryRun ? 'Would remove' : 'Removed'
    process.stdout.write([
      `${verb}:`,
      ...result.removed.map((item) => `  ${item}`),
      '',
    ].join('\n'))
  } catch (error) {
    process.stderr.write(`agent-feedback-kit uninstall failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  main()
}

#!/usr/bin/env node
import { realpathSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  DEFAULT_PERIODIC_CHECK_STEPS,
  PLUGIN_NAME,
  VERSION,
  defaultAntigravityHome,
  expandHome,
} from '../bridge.mjs'
import { configure } from './setup.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const adapterRoot = resolve(here, '..')
const repoRoot = resolve(adapterRoot, '..', '..')

const USAGE = `Usage: node bin/install.mjs [options]

Installs Agent Feedback Kit as a native Antigravity plugin (plugin.json,
hooks.json, adapter runtime, and the 3 portable skills) and configures
<antigravity-home>/agent-feedback-kit.json.

  --antigravity-home <dir>    Global Antigravity config dir (default: $ANTIGRAVITY_HOME or ~/.gemini/config)
  --project <dir>             Install into <project>/.agents/plugins/agent-feedback-kit instead of global
  --periodic-steps <int>      Periodic check interval in model calls (default: 15, 0 disables)
  --skip-setup                Install plugin files only without writing agent-feedback-kit.json
  --force                     Overwrite existing files in the target plugin directory
  --dry-run                   Print planned files without writing anything
  -h, --help                  Show this help`

const SKILL_FILES = [
  ['context-guard', ['SKILL.md', 'agents/openai.yaml', 'scripts/guard.cjs', 'scripts/hook.cjs']],
  ['context-checkpoint', ['SKILL.md', 'agents/openai.yaml', 'scripts/state.cjs']],
  ['failure-review', ['SKILL.md', 'agents/openai.yaml', 'scripts/review.cjs']],
]

export function buildPluginManifest() {
  return {
    name: PLUGIN_NAME,
    displayName: 'Agent Feedback Kit',
    description: 'Portable agent skills and Context Guard lifecycle hooks for regression prevention, requirement tracking, and task verification.',
    version: VERSION,
    author: {
      name: 'xxyy-123',
      url: 'https://github.com/xxyy-123/agent-feedback-kit',
    },
    homepage: 'https://github.com/xxyy-123/agent-feedback-kit',
    repository: {
      type: 'git',
      url: 'https://github.com/xxyy-123/agent-feedback-kit',
    },
    suggestedPrompts: [
      'Use context-guard to track the requirements and constraints for this task and verify them before finishing',
      'Use context-checkpoint to write a verifiable handoff checkpoint for the current task',
      'Use failure-review to analyze what went wrong and record a regression prevention takeaway',
    ],
  }
}

export function buildHooksConfig(project) {
  const handler = {
    type: 'command',
    command: 'node ./adapter/hook-runner.mjs' + (project ? ' --project' : ''),
    timeout: 15,
  }
  return {
    [PLUGIN_NAME]: {
      SessionStart: [handler],
      PreInvocation: [handler],
      Stop: [handler],
    },
  }
}

function collectFiles(pluginDir, project) {
  const files = []
  const addText = (relPath, content) => {
    files.push([join(pluginDir, relPath), Buffer.from(content, 'utf8')])
  }
  const addCopy = (relPath, srcPath) => {
    files.push([join(pluginDir, relPath), readFileSync(srcPath)])
  }

  addText('plugin.json', `${JSON.stringify(buildPluginManifest(), null, 2)}\n`)
  addText('hooks.json', `${JSON.stringify(buildHooksConfig(project), null, 2)}\n`)
  addCopy('README.md', join(adapterRoot, 'README.md'))
  addCopy(join('adapter', 'runtime.mjs'), join(repoRoot, 'adapters', 'dsh', 'runtime.mjs'))
  addCopy(join('adapter', 'bridge.mjs'), join(adapterRoot, 'bridge.mjs'))
  addCopy(join('adapter', 'hook-runner.mjs'), join(adapterRoot, 'hook-runner.mjs'))

  for (const [skillName, entries] of SKILL_FILES) {
    for (const entry of entries) {
      addCopy(
        join('skills', skillName, entry),
        join(repoRoot, 'skills', skillName, entry),
      )
    }
  }
  return files
}

export function installPlugin({
  antigravityHome,
  project,
  periodicSteps,
  skipSetup = false,
  force = false,
  dryRun = false,
  env = process.env,
  home = homedir(),
} = {}) {
  const configRoot = project ? join(resolve(expandHome(project, home)), '.agents') : antigravityHome
    ? resolve(expandHome(antigravityHome, home))
    : defaultAntigravityHome({ env, home })

  let pluginDir
  if (project) {
    const projectRoot = resolve(expandHome(project, home))
    if (!existsSync(projectRoot) || !statSync(projectRoot).isDirectory()) {
      throw new Error(`Project directory does not exist: ${projectRoot}`)
    }
    pluginDir = join(projectRoot, '.agents', 'plugins', PLUGIN_NAME)
  } else {
    pluginDir = join(configRoot, 'plugins', PLUGIN_NAME)
  }

  const planned = collectFiles(pluginDir, project)
  const toWrite = []
  for (const [target, data] of planned) {
    if (existsSync(target)) {
      const existing = readFileSync(target)
      if (existing.equals(data)) continue
      if (!force) {
        throw new Error(`Refusing to overwrite modified file without --force: ${target}`)
      }
    }
    toWrite.push([target, data])
  }

  if (dryRun) {
    return {
      dryRun: true,
      pluginDir,
      configRoot,
      plannedFiles: planned.map(([file]) => file),
      writtenFiles: toWrite.map(([file]) => file),
      setupResult: null,
    }
  }

  for (const [target, data] of toWrite) {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }

  let setupResult = null
  if (!skipSetup) {
    const guardScript = join(pluginDir, 'skills', 'context-guard', 'scripts', 'hook.cjs')
    setupResult = configure({
      antigravityHome: configRoot,
      guardScript,
      periodicSteps,
      env,
      home,
    })
  }

  return {
    dryRun: false,
    pluginDir,
    configRoot,
    plannedFiles: planned.map(([file]) => file),
    writtenFiles: toWrite.map(([file]) => file),
    setupResult,
  }
}

function main() {
  let values
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        'antigravity-home': { type: 'string' },
        project: { type: 'string' },
        'periodic-steps': { type: 'string' },
        'skip-setup': { type: 'boolean' },
        force: { type: 'boolean' },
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

  let periodicSteps
  if (values['periodic-steps'] !== undefined) {
    if (!/^\d+$/.test(values['periodic-steps'])) {
      process.stderr.write('--periodic-steps must be a non-negative integer.\n')
      process.exitCode = 2
      return
    }
    periodicSteps = Number.parseInt(values['periodic-steps'], 10)
  }

  try {
    const result = installPlugin({
      antigravityHome: values['antigravity-home'],
      project: values.project,
      periodicSteps,
      skipSetup: Boolean(values['skip-setup']),
      force: Boolean(values.force),
      dryRun: Boolean(values['dry-run']),
    })
    if (result.dryRun) {
      process.stdout.write([
        `Dry run: ${result.writtenFiles.length} file(s) would be written to ${result.pluginDir}`,
        ...result.writtenFiles.map((file) => `  ${file}`),
        '',
      ].join('\n'))
      return
    }
    const lines = [
      `Installed Antigravity plugin: ${result.pluginDir}`,
      `  files written: ${result.writtenFiles.length} (total bundle files: ${result.plannedFiles.length})`,
    ]
    if (result.setupResult) {
      const interval = result.setupResult.settings.periodicCheckSteps
      lines.push(`  config: ${result.setupResult.configFile}`)
      lines.push(`  authorized script: ${result.setupResult.stored}`)
      lines.push(`  periodic requirement check: ${interval === 0 ? 'disabled' : `every ${interval} model calls`}`)
    }
    process.stdout.write(`${lines.join('\n')}\n`)
  } catch (error) {
    process.stderr.write(`agent-feedback-kit install failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  main()
}

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const ADAPTER_ROOT = join(here, '..')
export const REPO_ROOT = join(ADAPTER_ROOT, '..', '..')
export const RUNNER_PATH = join(ADAPTER_ROOT, 'hook-runner.mjs')

export function makeTempEnv(prefix = 'afk-agy-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const antigravityHome = join(root, 'antigravity-home')
  const project = join(root, 'project')
  const artifacts = join(root, 'artifacts')
  mkdirSync(antigravityHome, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(artifacts, { recursive: true })
  return {
    root,
    antigravityHome,
    project,
    artifacts,
    env: { ...process.env, ANTIGRAVITY_AFK_CONFIG: '', PLUGIN_DATA: '', ANTIGRAVITY_HOME: antigravityHome },
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

export function writeAdapterConfig(antigravityHome, config) {
  const file = join(antigravityHome, 'agent-feedback-kit.json')
  mkdirSync(antigravityHome, { recursive: true })
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return file
}

export function writeMockScript(dir, name, code) {
  const file = join(dir, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, code, 'utf8')
  return file
}

export function diagnosticLines(antigravityHome) {
  const file = join(antigravityHome, 'agent-feedback-kit', 'diagnostics.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

export function runHookCli(payload, { env, runnerPath = RUNNER_PATH, rawInput } = {}) {
  const result = spawnSync(process.execPath, [runnerPath], {
    input: rawInput !== undefined ? rawInput : JSON.stringify(payload),
    encoding: 'utf8',
    env: env ?? process.env,
    windowsHide: true,
  })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: result.stdout?.trim() ? JSON.parse(result.stdout.trim()) : null,
  }
}

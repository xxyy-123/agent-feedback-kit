import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { installPlugin } from '../bin/install.mjs'
import { configure } from '../bin/setup.mjs'
import { uninstallPlugin } from '../bin/uninstall.mjs'
import { ADAPTER_ROOT, makeTempEnv } from './helpers.mjs'

test('installPlugin installs native plugin bundle with relative paths and no hardcoded machine paths', () => {
  const ctx = makeTempEnv('afk-agy-install-')
  try {
    const preview = installPlugin({
      antigravityHome: ctx.antigravityHome,
      dryRun: true,
      env: ctx.env,
      home: ctx.root,
    })
    assert.equal(preview.dryRun, true)
    assert.equal(existsSync(preview.pluginDir), false)

    const installed = installPlugin({
      antigravityHome: ctx.antigravityHome,
      env: ctx.env,
      home: ctx.root,
    })
    assert.equal(existsSync(join(installed.pluginDir, 'plugin.json')), true)
    assert.equal(existsSync(join(installed.pluginDir, 'hooks.json')), true)
    assert.equal(existsSync(join(installed.pluginDir, 'adapter', 'hook-runner.mjs')), true)
    assert.equal(existsSync(join(installed.pluginDir, 'skills', 'context-guard', 'scripts', 'guard.cjs')), true)
    assert.equal(existsSync(join(installed.pluginDir, 'skills', 'context-guard', 'scripts', 'hook.cjs')), true)
    assert.equal(existsSync(join(installed.pluginDir, 'skills', 'context-checkpoint')), false)
    assert.equal(existsSync(join(installed.pluginDir, 'skills', 'failure-review', 'SKILL.md')), true)

    assert.ok(existsSync(join(installed.pluginDir, 'skills/failure-review/scripts/review.cjs')))
    const runtime = readFileSync(join(installed.pluginDir, 'adapter/runtime.mjs'), 'utf8')
    assert.ok(!runtime.includes('../dsh/'), 'installed runtime must not reference sibling adapters')

    const hooksJson = readFileSync(join(installed.pluginDir, 'hooks.json'), 'utf8')
    const hooks = JSON.parse(hooksJson)
    assert.equal(hooks['agent-feedback-kit'].SessionStart[0].command, 'node ./adapter/hook-runner.mjs')
    assert.equal(hooks['agent-feedback-kit'].PreInvocation[0].command, 'node ./adapter/hook-runner.mjs')
    assert.equal(hooks['agent-feedback-kit'].Stop[0].command, 'node ./adapter/hook-runner.mjs')
    assert.ok(!hooksJson.includes(ctx.root), 'hooks.json must not hardcode machine paths')

    // Config stores relative path with forward slashes.
    const cfg = JSON.parse(readFileSync(join(ctx.antigravityHome, 'agent-feedback-kit.json'), 'utf8'))
    assert.equal(cfg.enabled, true)
    assert.equal(cfg.periodicCheckSteps, 0)
    assert.deepEqual(cfg.authorizedScripts, ['plugins/agent-feedback-kit/skills/context-guard/scripts/hook.cjs'])

    // Custom periodicCheckSteps is preserved across --force reinstall.
    configure({ antigravityHome: ctx.antigravityHome, periodicSteps: 6, env: ctx.env, home: ctx.root })
    installPlugin({ antigravityHome: ctx.antigravityHome, force: true, env: ctx.env, home: ctx.root })
    const cfgAfterReinstall = JSON.parse(readFileSync(join(ctx.antigravityHome, 'agent-feedback-kit.json'), 'utf8'))
    assert.equal(cfgAfterReinstall.periodicCheckSteps, 6)

    // Disable & enable toggle via setup.
    configure({ antigravityHome: ctx.antigravityHome, enabled: false, env: ctx.env, home: ctx.root })
    assert.equal(JSON.parse(readFileSync(join(ctx.antigravityHome, 'agent-feedback-kit.json'), 'utf8')).enabled, false)

    // Uninstall without --purge-config keeps config; with --purge-config removes it.
    uninstallPlugin({ antigravityHome: ctx.antigravityHome, env: ctx.env, home: ctx.root })
    assert.equal(existsSync(installed.pluginDir), false)
    assert.equal(existsSync(join(ctx.antigravityHome, 'agent-feedback-kit.json')), true)

    uninstallPlugin({ antigravityHome: ctx.antigravityHome, purgeConfig: true, env: ctx.env, home: ctx.root })
    assert.equal(existsSync(join(ctx.antigravityHome, 'agent-feedback-kit.json')), false)
  } finally {
    ctx.cleanup()
  }
})

test('configure refuses to overwrite corrupted JSON config', () => {
  const ctx = makeTempEnv('afk-agy-badcfg-')
  try {
    installPlugin({ antigravityHome: ctx.antigravityHome, skipSetup: true, env: ctx.env, home: ctx.root })
    const cfgFile = join(ctx.antigravityHome, 'agent-feedback-kit.json')
    writeFileSync(cfgFile, '{broken json', 'utf8')
    assert.throws(() => configure({ antigravityHome: ctx.antigravityHome, env: ctx.env, home: ctx.root }), /invalid JSON/)
    assert.equal(readFileSync(cfgFile, 'utf8'), '{broken json')
  } finally {
    ctx.cleanup()
  }
})

test('project install, hook, setup and purge stay isolated from global settings', () => {
  const ctx = makeTempEnv()
  try {
    const globalFile = join(ctx.antigravityHome, 'agent-feedback-kit.json')
    const original = '{"enabled":false,"authorizedScripts":[]}'
    writeFileSync(globalFile, original)
    const options = { project: ctx.project, env: ctx.env }
    const { pluginDir } = installPlugin(options)
    const localFile = join(ctx.project, '.agents', 'agent-feedback-kit.json')
    assert.equal(readFileSync(globalFile, 'utf8'), original)
    assert.equal(JSON.parse(readFileSync(localFile)).authorizedScripts.length, 1)
    const command = JSON.parse(readFileSync(join(pluginDir, 'hooks.json')))['agent-feedback-kit'].PreInvocation[0].command
    const guardScript = join(pluginDir, 'skills', 'context-guard', 'scripts', 'guard.cjs')
    const taskFile = join(ctx.project, 'work', 'tasks', 'guard-local', 'intent.json')
    const invoke = () => {
      const result = spawnSync(process.execPath, command.split(' ').slice(1), {
        cwd: pluginDir, env: { ...ctx.env, ANTIGRAVITY_AFK_CONFIG: globalFile }, encoding: 'utf8',
        input: JSON.stringify({ conversationId: 'local', hookEventName: 'PreInvocation', invocationNum: 0, cwd: ctx.project }),
      })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout)
    }
    // Silent before a task exists.
    assert.deepEqual(invoke(), {})
    // Active once a task is created.
    spawnSync(process.execPath, [guardScript, 'save', taskFile, JSON.stringify({ goal: 'local check', rules: [{ id: 'L1', text: 'keep local config' }] })], { cwd: ctx.project, encoding: 'utf8' })
    assert.ok(invoke().injectSteps.length)
    const setup = spawnSync(process.execPath, ['bin/setup.mjs', '--project', ctx.project, '--disable'], {
      cwd: ADAPTER_ROOT, env: ctx.env, encoding: 'utf8',
    })
    assert.equal(setup.status, 0, setup.stderr)
    assert.deepEqual(invoke(), {})
    uninstallPlugin({ ...options, purgeConfig: true })
    assert.equal(existsSync(localFile), false)
    assert.equal(existsSync(pluginDir), false)
    assert.equal(readFileSync(globalFile, 'utf8'), original)
  } finally { ctx.cleanup() }
})

test('changing cadence and toggling hooks never reauthorize a removed script', () => {
  const ctx = makeTempEnv()
  try {
    const options = { env: ctx.env, home: ctx.root }
    const { setupResult } = installPlugin(options)
    writeFileSync(setupResult.configFile, '{"authorizedScripts":[]}')
    for (const change of [{ enabled: false }, { periodicSteps: 3 }, { enabled: true }]) {
      const { settings } = configure({ ...options, ...change })
      assert.deepEqual(settings.authorizedScripts, [])
    }
  } finally { ctx.cleanup() }
})

test('installed hook runs through a directory alias', () => {
  const ctx = makeTempEnv()
  try {
    const { pluginDir } = installPlugin({ env: ctx.env })
    const alias = join(ctx.root, 'plugin alias')
    symlinkSync(pluginDir, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const guardScript = join(pluginDir, 'skills', 'context-guard', 'scripts', 'guard.cjs')
    const taskFile = join(ctx.project, 'work', 'tasks', 'guard-alias', 'intent.json')
    spawnSync(process.execPath, [guardScript, 'save', taskFile, JSON.stringify({ goal: 'alias check', rules: [{ id: 'A1', text: 'run through alias' }] })], { cwd: ctx.project, encoding: 'utf8' })
    const result = spawnSync(process.execPath, [join(alias, 'adapter', 'hook-runner.mjs')], {
      env: ctx.env, encoding: 'utf8',
      input: JSON.stringify({ conversationId: 'alias', hookEventName: 'PreInvocation', invocationNum: 0, cwd: ctx.project }),
    })
    assert.equal(result.status, 0, result.stderr)
    assert.ok(JSON.parse(result.stdout).injectSteps.length)
  } finally { ctx.cleanup() }
})

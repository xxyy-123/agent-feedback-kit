import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { configure } from '../bin/setup.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const setupCli = join(here, '..', 'bin', 'setup.mjs')

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'afk-setup-'))
}

function createGuard(home) {
  const file = join(home, 'skills', 'context-guard', 'scripts', 'hook.cjs')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, "'use strict'\n", 'utf8')
  return file
}

function readConfig(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

test('setup discovers a DSH-installed Context Guard skill and writes only relative, explicit authorization', () => {
  const dir = tempDir()
  try {
    const dshHome = join(dir, 'dsh-home')
    const hook = createGuard(dshHome)
    const first = configure({ dshHome })
    assert.equal(first.configFile, join(dshHome, 'agent-feedback-kit.json'))
    assert.equal(first.script, hook)
    assert.equal(first.stored, 'skills/context-guard/scripts/hook.cjs')
    assert.equal(first.migrated, false)

    let saved = readConfig(first.configFile)
    assert.deepEqual(saved, {
      enabled: true,
      periodicCheckSteps: 15,
      requireGuardState: true,
      authorizedScripts: ['skills/context-guard/scripts/hook.cjs'],
    })

    // Re-running with the same script (now explicit/absolute) must not duplicate it.
    const again = configure({ dshHome, guardScript: hook })
    assert.equal(again.stored, first.stored)
    assert.equal(again.migrated, false)
    assert.deepEqual(readConfig(first.configFile).authorizedScripts, [first.stored])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('setup preserves other settings, appends a second script, and migrates obsolete hooksFile', () => {
  const dir = tempDir()
  try {
    const dshHome = join(dir, 'profile-dsh')
    mkdirSync(dshHome, { recursive: true })
    const external = join(dir, 'elsewhere', 'guard-hook.cjs')
    mkdirSync(dirname(external), { recursive: true })
    writeFileSync(external, "'use strict'\n", 'utf8')
    const configFile = join(dshHome, 'agent-feedback-kit.json')
    writeFileSync(configFile, JSON.stringify({
      enabled: false,
      authorizedScripts: [
        'custom/guard.mjs',
        '~/portable-guard.mjs',
        'custom/guard.mjs',
      ],
      periodicCheckSteps: 7,
      defaultTimeoutSec: 3.5,
      maxOutputBytes: 4096,
      diagnostics: false,
      hooksFile: '~/codex/hooks.json',
      customKey: { keep: true },
    }), 'utf8')

    const result = configure({ dshHome, guardScript: external })
    assert.equal(result.migrated, true)
    assert.equal(result.stored, external)
    const saved = readConfig(configFile)
    assert.equal(saved.enabled, false)
    assert.equal(saved.periodicCheckSteps, 7)
    assert.equal(saved.requireGuardState, true)
    assert.equal(saved.defaultTimeoutSec, 3.5)
    assert.equal(saved.maxOutputBytes, 4096)
    assert.equal(saved.diagnostics, false)
    assert.deepEqual(saved.customKey, { keep: true })
    assert.equal(Object.hasOwn(saved, 'hooksFile'), false)
    assert.deepEqual(saved.authorizedScripts, [
      'custom/guard.mjs',
      '~/portable-guard.mjs',
      external,
    ])

    const repeated = configure({ dshHome, guardScript: external })
    assert.equal(repeated.migrated, false)
    assert.deepEqual(readConfig(configFile).authorizedScripts, saved.authorizedScripts)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('setup refuses missing scripts and invalid config without overwriting the file', () => {
  const dir = tempDir()
  try {
    const dshHome = join(dir, 'dsh-home')
    mkdirSync(dshHome, { recursive: true })
    const configFile = join(dshHome, 'agent-feedback-kit.json')
    assert.throws(
      () => configure({ dshHome, guardScript: join(dir, 'missing-hook.cjs') }),
      /Context Guard script not found/,
    )
    assert.equal(existsSync(configFile), false)

    writeFileSync(configFile, '{ broken', 'utf8')
    const hook = join(dir, 'guard.cjs')
    writeFileSync(hook, "'use strict'\n", 'utf8')
    assert.throws(() => configure({ dshHome, guardScript: hook }), /invalid JSON/)
    assert.equal(readFileSync(configFile, 'utf8'), '{ broken')

    writeFileSync(configFile, '[]', 'utf8')
    assert.throws(() => configure({ dshHome, guardScript: hook }), /expected a JSON object/)
    writeFileSync(configFile, JSON.stringify({ authorizedScripts: 'not-an-array' }), 'utf8')
    assert.throws(() => configure({ dshHome, guardScript: hook }), /authorizedScripts must be an array/)
    writeFileSync(configFile, JSON.stringify({ authorizedScripts: [3] }), 'utf8')
    assert.throws(() => configure({ dshHome, guardScript: hook }), /non-empty path string/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('setup CLI configures a DSH home and exposes help/error exit codes', () => {
  const dir = tempDir()
  try {
    const dshHome = join(dir, 'cli-home')
    const hook = createGuard(dshHome)
    const configured = spawnSync(process.execPath, [setupCli, '--dsh-home', dshHome], {
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(configured.status, 0, configured.stderr)
    assert.match(configured.stdout, /Configured agent-feedback-kit for DeepSeek Harness/)
    assert.match(configured.stdout, /every 15 model steps/)
    assert.equal(configured.stderr, '')
    assert.deepEqual(readConfig(join(dshHome, 'agent-feedback-kit.json')).authorizedScripts, [
      'skills/context-guard/scripts/hook.cjs',
    ])

    const explicit = spawnSync(process.execPath, [setupCli, '--help'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(explicit.status, 0)
    assert.match(explicit.stdout, /Usage: node bin\/setup\.mjs/)
    assert.match(explicit.stdout, /Only scripts explicitly listed in authorizedScripts/)

    writeFileSync(join(dshHome, 'agent-feedback-kit.json'), JSON.stringify({
      authorizedScripts: [],
      periodicCheckSteps: 4,
    }), 'utf8')
    const external = join(dir, 'outside.cjs')
    writeFileSync(external, "'use strict'\n", 'utf8')
    const custom = spawnSync(process.execPath, [
      setupCli, '--dsh-home', dshHome, '--guard-script', external,
    ], { encoding: 'utf8', windowsHide: true })
    assert.equal(custom.status, 0, custom.stderr)
    const saved = readConfig(join(dshHome, 'agent-feedback-kit.json'))
    assert.equal(saved.periodicCheckSteps, 4)
    assert.deepEqual(saved.authorizedScripts, [external])
    assert.equal(saved.enabled, true)

    const missing = spawnSync(process.execPath, [
      setupCli, '--dsh-home', dshHome, '--guard-script', join(dir, 'missing.cjs'),
    ], { encoding: 'utf8', windowsHide: true })
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /agent-feedback-kit setup failed: Context Guard script not found/)
    assert.equal(hook, join(dshHome, 'skills', 'context-guard', 'scripts', 'hook.cjs'))

    const badOption = spawnSync(process.execPath, [setupCli, '--not-a-real-option'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(badOption.status, 2)
    assert.match(badOption.stderr, /Usage: node bin\/setup\.mjs/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

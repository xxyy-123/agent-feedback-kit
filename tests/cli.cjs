'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const cli = path.resolve(__dirname, '../bin/afk.cjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afk 测试 '))
const homes = { codex: 'CODEX_HOME', dsh: 'DSH_HOME', agy: 'ANTIGRAVITY_HOME' }
const env = { ...process.env, ANTIGRAVITY_AFK_CONFIG: '' }
for (const [name, key] of Object.entries(homes)) env[key] = path.join(tmp, name)
function run(cmd, ok = true) {
  const out = spawnSync(process.execPath, [cli, ...cmd.split(' ')], { cwd: tmp, env, encoding: 'utf8' })
  assert.equal(out.status, ok ? 0 : 1, cmd + ' ' + out.stdout + out.stderr)
  return out.stdout + out.stderr
}
try {
  assert.match(run('init', false), /uniquely/)
  for (const [name, key] of Object.entries(homes)) {
    const arg = ' --host ' + name
    const root = env[key]
    const dir = name === 'agy' ? path.join(root, 'plugins/agent-feedback-kit') : root
    const config = path.join(root, name === 'codex' ? 'hooks.json' : 'agent-feedback-kit.json')
    assert.match(run('doctor' + arg, false), /Not installed/)
    assert.match(run('init' + arg + ' --dry-run'), /scripts\/review.cjs/)
    assert.ok(!fs.existsSync(root))
    assert.match(run('init' + arg), /Hook smoke test passed/)
    assert.match(run('init' + arg), /Already installed/)
    assert.match(run('doctor' + arg), /Hook smoke test passed/)
    assert.match(run('status' + arg), /Installed files verified/)
    if (name === 'codex') assert.match(run('status'), /Installed files verified/)
    else assert.match(run('init', false), /uniquely/)
    const original = fs.readFileSync(config, 'utf8')
    const data = JSON.parse(original)
    const actual = path.join(dir, 'skills/context-guard/scripts/hook.cjs')
    if (name === 'codex') {
      assert.equal(Object.keys(data.hooks).length, 4)
      for (const entries of Object.values(data.hooks))
        assert.equal(entries[0].hooks[0].command, 'node "' + actual.replaceAll('\\','/') + '"')
    } else assert.deepEqual(data.authorizedScripts.map(script => path.resolve(root, script)), [actual])
    if (name === 'dsh') assert.ok(fs.existsSync(path.join(root, 'agent-feedback-kit/bundle/runtime.mjs')))
    const extra = path.join(dir, 'notes.txt')
    fs.writeFileSync(extra, 'keep')
    fs.appendFileSync(config, ' ')
    for (const action of ['uninstall', 'init', 'doctor']) assert.match(run(action + arg, false), /conflict/)
    assert.ok(fs.existsSync(actual))
    assert.equal(fs.readFileSync(config, 'utf8'), original + ' ')
    fs.writeFileSync(config, original)
    run('uninstall' + arg + ' --dry-run')
    assert.ok(fs.existsSync(config))
    run('uninstall' + arg)
    assert.ok(!fs.existsSync(config))
    assert.equal(fs.readFileSync(extra, 'utf8'), 'keep')
    assert.match(run('uninstall' + arg), /Not installed/)
    fs.writeFileSync(config, '{}')
    assert.match(run('init' + arg, false), /conflict/)
    assert.equal(fs.readFileSync(config, 'utf8'), '{}')
    assert.ok(!fs.existsSync(actual))
  }
  const link = path.join(tmp, 'linked')
  fs.symlinkSync(env.DSH_HOME, link, 'junction')
  env.DSH_HOME = link
  assert.match(run('init --host dsh', false), /regular host directory/)
  console.log('CLI checks passed for Codex, DSH and Antigravity')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

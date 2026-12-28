#!/usr/bin/env node
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { parseArgs } = require('node:util')
const { version } = require('../package.json')
const repo = path.dirname(__dirname)
const usage = 'agent-feedback-kit init|doctor|status|uninstall [--host codex|dsh|agy] [--dry-run]'
const receipt = '.agent-feedback-kit-install.json'
const bundle = 'agent-feedback-kit/bundle'
const adapter = 'adapters/dsh'
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function run(script, args, options = {}) {
  const result = spawnSync(process.execPath, [path.resolve(repo, script), ...args], {
    encoding: 'utf8', timeout: 15000, ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr || 'Child process failed: ' + script)
  return result.stdout
}

function selectHost(name) {
  const roots = {
    codex: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    dsh: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
    agy: process.env.ANTIGRAVITY_HOME || path.join(os.homedir(), '.gemini', 'config'),
  }
  if (!name) {
    const choices = Object.keys(roots).filter(key => fs.existsSync(roots[key]))
    if (choices.length !== 1) throw Error('Cannot uniquely identify a host. Specify --host codex|dsh|agy.')
    name = choices[0]
  }
  if (!Object.hasOwn(roots, name)) throw Error(usage)
  const home = roots[name]
  if (!path.isAbsolute(home) || path.resolve(home) === path.parse(home).root)
    throw Error('Use an absolute non-root host home')
  if (name === 'agy' && process.env.ANTIGRAVITY_AFK_CONFIG?.trim())
    throw Error('Custom ANTIGRAVITY_AFK_CONFIG detected. Use the adapter installer directly.')
  const root = path.resolve(home)
  if (stat(root) && !stat(root).isDirectory()) throw Error('Expected a regular host directory: ' + root)
  return { name, root }
}

// Generate the expected tree using the original installers in a disposable home.
// Only relative adapter authorizations and permanent Codex hook paths may survive.
function stage(name, root, tmp) {
  const home = path.join(tmp, 'home')
  fs.mkdirSync(home)
  if (name === 'agy') {
    run('adapters/antigravity/bin/install.mjs', ['--antigravity-home', home])
  } else {
    run('install.cjs', [name, tmp])
    fs.cpSync(path.join(tmp, '.agents/skills'), path.join(home, 'skills'), { recursive: true })
    if (name === 'dsh') {
      const src = path.join(repo, adapter)
      const manifest = require('../adapters/dsh/package.json')
      for (const file of ['package.json', ...manifest.files]) {
        const target = path.join(home, bundle, file)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(path.join(src, file), target)
      }
      run(adapter + '/bin/setup.mjs', ['--dsh-home', home,
        '--guard-script', path.join(home, 'skills/context-guard/scripts/hook.cjs')])
    } else {
      const tempCodex = path.join(tmp, 'codex')
      run('guard-setup.cjs', [], { env: { ...process.env, CODEX_HOME: tempCodex } })
      const hooks = fs.readFileSync(path.join(tempCodex, 'hooks.json'), 'utf8')
      const permanent = root.replaceAll('\\', '/')
      if (/[$\x60"\r\n%!]/.test(root) || (process.platform !== 'win32' && root.includes('\\')))
        throw Error('Unsupported Codex home path')
      const updated = hooks.replaceAll(tempCodex.replaceAll('\\', '/'), () => permanent)
      if (updated === hooks) throw Error('Missing Codex hook command')
      fs.writeFileSync(path.join(home, 'hooks.json'), updated)
    }
  }
  const files = new Map()
  function collect(dir) {
    for (const part of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, part)
      if (stat(file).isDirectory()) collect(file)
      else files.set(path.relative(home, file).split(path.sep).join('/'), fs.readFileSync(file))
    }
  }
  collect(home)
  const digests = Object.fromEntries([...files].map(([key, data]) => [key, hash(data)]))
  files.set(receipt, Buffer.from(JSON.stringify({ name, version, digests }, null, 2) + '\n'))
  return files
}

// Never use paths from disk receipts for writes or removals.
function check(root, rel, data) {
  const parts = rel.split('/')
  let file = root
  for (const part of parts) {
    file = path.join(file, part)
    const info = stat(file)
    if (!info) return 'missing'
    if (info.isSymbolicLink()) throw Error('Refusing link: ' + file)
    if (file !== path.join(root, rel) && !info.isDirectory()) throw Error('Expected directory: ' + file)
  }
  if (!stat(file).isFile() || !fs.readFileSync(file).equals(data)) return 'conflict'
  return 'ok'
}

function install(root, files) {
  const written = []
  try {
    for (const [rel, data] of files) {
      const file = path.join(root, rel)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      if (check(root, rel, data) !== 'missing') throw Error('Conflict: ' + rel)
      fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
      written.push(rel)
    }
  } catch (error) {
    for (const rel of written.reverse()) {
      if (check(root, rel, files.get(rel)) === 'ok') fs.unlinkSync(path.join(root, rel))
    }
    throw error
  }
}

function smoke(name, root, tmp) {
  const plugin = name === 'agy' ? path.join(root, 'plugins/agent-feedback-kit') : root
  const hook = path.join(plugin, 'skills/context-guard/scripts/hook.cjs')
  const guard = path.join(path.dirname(hook), 'guard.cjs')
  const file = path.join(tmp, 'work/tasks/guard-doctor/intent.json')
  run(guard, ['init', file], { cwd: tmp })
  run(guard, ['add', file, 'R1', 'afk-doctor-restore'], { cwd: tmp })
  const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'doctor', cwd: tmp })
  const response = JSON.parse(run(hook, [], { cwd: tmp, input }))
  if (!response.hookSpecificOutput?.additionalContext?.includes('afk-doctor-restore')) throw Error('Hook smoke test failed')
  console.log('Hook smoke test passed. Host activation is not verified.')
}

function hint(name, root) {
  if (name === 'codex') console.log('Restart Codex and review the four hooks in /hooks.')
  if (name === 'dsh') console.log('Register this local bundle in your DSH profile before use:', path.join(root, bundle))
  if (name === 'agy') console.log('Restart Antigravity and review plugin permissions.')
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    host: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  } })
  if (values.version) return console.log(version)
  if (values.help || !positionals.length) return console.log(usage)
  if (Number(process.versions.node.split('.')[0]) < 20) throw Error('Node.js 20+ required')
  const [action] = positionals
  if (positionals.length !== 1 || !['init', 'status', 'doctor', 'uninstall'].includes(action)) throw Error(usage)
  const { name, root } = selectHost(values.host)
  const dry = values['dry-run']
  console.log('Agent Feedback Kit', version, name, root)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afk-cli-'))
  try {
    const files = stage(name, root, tmp)
    const states = [...files].map(([rel, data]) => [rel, check(root, rel, data)])
    const empty = states.every(([, state]) => state === 'missing')
    const complete = states.every(([, state]) => state === 'ok')
    if (!empty && !complete) {
      for (const [rel, state] of states) if (state !== 'ok') console.error(state, rel)
      throw Error('Existing, modified or incomplete installation. No changes. Review your configuration manually.')
    }
    if (action === 'status') {
      console.log(empty ? 'Not installed' : 'Installed files verified')
      if (complete) hint(name, root)
      return
    }
    if (action === 'doctor') {
      if (empty) throw Error('Not installed')
      smoke(name, root, tmp)
      return hint(name, root)
    }
    if (dry) {
      console.log('Dry run:', action)
      if (empty === (action === 'init')) for (const rel of files.keys()) console.log(rel)
      return
    }
    if (action === 'init') {
      if (empty) install(root, files)
      for (const [rel, data] of files) if (check(root, rel, data) !== 'ok') throw Error('Verification failed: ' + rel)
      console.log(complete ? 'Already installed' : 'Installed files verified')
      smoke(name, root, tmp)
      return hint(name, root)
    }
    if (empty) return console.log('Not installed')
    if (name === 'dsh') console.log('Also remove the bundle registration from your DSH profile.')
    for (const [rel, data] of files) {
      if (check(root, rel, data) !== 'ok') throw Error('Changed during uninstall: ' + rel)
      fs.unlinkSync(path.join(root, rel))
    }
    console.log('Uninstalled. Directories, task records and unrelated files preserved.')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
try { main() } catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

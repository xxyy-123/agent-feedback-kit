'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')

const usage = {
  init: [], add: ['id', 'text', '[source]'], replace: ['oldId', 'newId', 'text', '[source]'],
  revoke: ['id', 'reason'], verify: ['id', 'evidence'], reopen: ['id', 'reason'],
  progress: ['text', 'next'], hold: ['reason'], resume: [], restore: [], audit: [],
  'verify-review': ['id', 'caseId']
}

function ensure(ok, message) {
  if (!ok) throw Error(message)
}

// Only an explicit CLI binding runs review.cjs. Hooks never execute another
// script, a command from a checkpoint, or the project's tests.
function bindReview(id) {
  const script = path.resolve(__dirname, '../../failure-review/scripts/review.cjs')
  ensure(fs.existsSync(script), 'Install failure-review alongside context-guard')
  const stamp = reviewStamp(id, process.cwd())
  const result = spawnSync(process.execPath, [script, 'audit', id],
    { encoding: 'utf8', timeout: 15000, windowsHide: true })
  ensure(result.status === 0, 'Review audit failed: ' + (result.error?.message || result.stderr))
  const report = JSON.parse(result.stdout)
  ensure(report.ok && report.id === id && stamp === reviewStamp(id, process.cwd()), 'Review changed during audit')
  return stamp
}

// Bind the exact three receipts and recheck the tracked files in the suite.
// The earlier red implementation is intentionally different from green.
function reviewStamp(id, root) {
  const hash = data => createHash('sha256').update(data).digest('hex')
  function read(name) {
    ensure(typeof name === 'string' && path.normalize(name) === name && !path.isAbsolute(name), 'Invalid review path')
    const parts = name.split(path.sep)
    let file = root
    for (const part of parts) {
      ensure(part && part !== '.' && part !== '..' && !part.includes(':'), 'Invalid review path')
      file = path.join(file, part)
      ensure(!fs.lstatSync(file).isSymbolicLink(), 'Linked review path')
    }
    ensure(fs.statSync(file).isFile(), 'Invalid review file')
    return fs.readFileSync(file)
  }
  const files = ['red', 'green', 'suite'].map(stage => read(path.join('work', 'failure-review', id, stage + '.json')))
  const suite = JSON.parse(files[2])
  ensure(suite.node === process.version, 'Review Node version changed')
  for (const [file, expected] of [...suite.source, ...suite.tests]) {
    ensure(hash(read(file)) === expected, 'Stale review evidence')
  }
  return hash(JSON.stringify(files.map(hash)))
}

// This is a read-only projection. Never persist a failed audit as a new event.
function activeRules(state, root = process.cwd()) {
  const checked = new Map()
  return state.requirements.filter(r => r.status === 'active').map(r => {
    if (!r.review) return r
    const { id, stamp } = r.review
    if (!checked.has(id)) {
      try { checked.set(id, reviewStamp(id, root)) } catch { checked.set(id, null) }
    }
    return checked.get(id) === stamp ? r : { ...r, evidence: '', stale: true }
  })
}

function validate(op, args) {
  ensure(typeof op === 'string' && Object.hasOwn(usage, op), 'Unknown operation')
  const fields = usage[op]
  const min = fields.filter(f => !f.startsWith('[')).length
  ensure(Array.isArray(args) && args.length >= min && args.length <= fields.length,
    'Expected: node guard.cjs ' + op + ' FILE ' + fields.join(' '))
  for (let i = 0; i < args.length; i++) {
    const value = args[i]
    ensure(typeof value === 'string' && value.trim(), 'Missing ' + fields[i])
    if (/id$/i.test(fields[i])) ensure(!/\s/.test(value), 'Invalid ID')
  }
  if (op === 'verify-review') ensure(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(args[1]), 'Invalid review case ID')
}

// Keep the original user text intact. Only IDs determine which rule is changed.
function apply(state, byId, event) {
  const { op, args, at } = event
  validate(op, args)
  ensure(typeof at === 'string' && Number.isFinite(Date.parse(at)), 'Invalid timestamp')
  ensure((op === 'init') === !state.history.length && !['restore', 'audit'].includes(op),
    'Invalid event sequence')
  const [id, detail] = args
  if (op === 'progress') {
    state.progress = id
    state.next = detail
  } else if (op === 'hold') {
    state.hold = id
  } else if (op === 'resume') {
    delete state.hold
  } else if (op !== 'init') {
    if (op !== 'add') {
      const current = byId.get(id)
      ensure(current?.status === 'active', 'No active requirement: ' + id)
      if (op === 'replace') {
        current.status = 'superseded'
        current.replacedBy = detail
      } else if (op === 'revoke') {
        current.status = 'revoked'
        current.reason = detail
      } else if (op === 'verify-review') {
        ensure(typeof event.stamp === 'string' && /^[0-9a-f]{64}$/.test(event.stamp), 'Missing review stamp')
        current.review = { id: detail, stamp: event.stamp }
        current.evidence = 'failure-review/' + detail
        delete state.hold
      } else {
        ensure(op !== 'verify' || !current.review, 'Use verify-review or explicitly reopen the requirement')
        delete current.review
        current.evidence = op === 'verify' ? detail : ''
        if (op === 'verify') delete state.hold
      }
    }
    if (op === 'add' || op === 'replace') {
      const [key, text, source = 'user'] = args.slice(op === 'replace' ? 1 : 0)
      ensure(!byId.has(key), 'Duplicate ID: ' + key)
      const rule = { id: key, text, source, status: 'active', evidence: '' }
      state.requirements.push(rule)
      byId.set(key, rule)
    }
  }
  state.history.push(event)
}

function empty() {
  return { version: 1, requirements: [], progress: '', next: '', history: [] }
}

function load(file) {
  let saved
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  try { saved = JSON.parse(text) } catch { throw Error('Invalid checkpoint JSON') }
  ensure(Array.isArray(saved?.history) && saved.history.length, 'Missing checkpoint history')
  const state = empty()
  const byId = new Map()
  for (const event of saved.history) apply(state, byId, event)
  ensure(isDeepStrictEqual(saved, state), 'Checkpoint and history differ. Restore a consistent backup.')
  return state
}

// Serialize read-modify-write. An interrupted write never replaces the last valid file.
function write(file, op, args) {
  if (op === 'init') fs.mkdirSync(path.dirname(file), { recursive: true })
  const lock = file + '.lock'
  const temp = path.join(lock, 'pending')
  try { fs.mkdirSync(lock, { mode: 0o700 }) } catch (error) {
    if (error.code === 'EEXIST') throw Error('Checkpoint locked. Retry after the writer finishes.')
    throw error
  }
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (op === 'init') ensure(!stat, 'Checkpoint already exists')
    else ensure(stat?.isFile(), 'Expected an existing checkpoint file')
    const state = op === 'init' ? empty() : load(file)
    const index = new Map(state.requirements.map(r => [r.id, r]))
    const event = { op, args, at: new Date().toISOString() }
    if (op === 'verify-review') event.stamp = bindReview(args[1])
    apply(state, index, event)
    fs.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
    fs.rmdirSync(lock)
  }
}

function execute(op, file, args = []) {
  ensure(file && Object.hasOwn(usage, op), 'node guard.cjs ' + Object.keys(usage).join('|') + ' FILE [args]')
  validate(op, args)
  if (!['restore', 'audit'].includes(op)) {
    write(file, op, args)
    return { op, saved: true }
  }
  const state = load(file)
  const requirements = activeRules(state)
  const pending = requirements.filter(r => !r.evidence).map(r => r.id)
  if (op === 'restore') {
    const out = { requirements, pending, progress: state.progress, next: state.next }
    if (state.hold) out.hold = state.hold
    return out
  }
  const ok = requirements.length > 0 && pending.length === 0
  return { ok, active: requirements.length, pending }
}

// Read-only advisory. The caller supplies field names, never their expected values.
function coverage(requirements, keys) {
  ensure(Array.isArray(keys) && keys.length > 0 && keys.length <= 64 &&
    Array.from(keys).every(k => typeof k === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k)),
    'Expected 1-64 field identifiers')
  const seen = new Set(requirements.flatMap(r => r.text.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) || []))
  const missing = [...new Set(keys)].filter(k => !seen.has(k))
  return { ok: !missing.length, missing }
}

function main([op, file, ...args]) {
  if (op === 'coverage') {
    const report = coverage(execute('restore', file).requirements, args)
    console.log(JSON.stringify(report))
    if (!report.ok) process.exitCode = 1
    return
  }
  const result = execute(op, file, args)
  console.log(JSON.stringify(result, null, op === 'restore' ? 2 : 0))
  if (op === 'audit' && !result.ok) process.exitCode = 1
}

module.exports = { load, execute, activeRules, coverage }
if (require.main === module) {
  try { main(process.argv.slice(2)) } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}

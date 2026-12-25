'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')

const usage = {
  init: [], add: ['id', 'text', '[source]'], replace: ['oldId', 'newId', 'text', '[source]'],
  revoke: ['id', 'reason'], verify: ['id', 'evidence'], reopen: ['id', 'reason'],
  progress: ['text', 'next'], hold: ['reason'], resume: [], restore: [], audit: []
}

function ensure(ok, message) {
  if (!ok) throw Error(message)
}

function validate(op, args) {
  ensure(typeof op === 'string' && Object.hasOwn(usage, op), 'Unknown operation')
  const fields = usage[op]
  const min = fields.filter(f => !f.startsWith('[')).length
  ensure(Array.isArray(args) && args.length >= min && args.length <= fields.length,
    'Expected: node guard.cjs ' + op + ' FILE ' + fields.join(' '))
  args.forEach((value, i) => {
    ensure(typeof value === 'string' && value.trim(), 'Missing ' + fields[i])
    if (/id$/i.test(fields[i])) ensure(!/\s/.test(value), 'Invalid ID')
  })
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
      } else {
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
    apply(state, index, { op, args, at: new Date().toISOString() })
    fs.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
    fs.rmdirSync(lock)
  }
}

function main([op, file, ...args]) {
  ensure(file && Object.hasOwn(usage, op), 'node guard.cjs ' + Object.keys(usage).join('|') + ' FILE [args]')
  validate(op, args)
  if (!['restore', 'audit'].includes(op)) {
    write(file, op, args)
    console.log(JSON.stringify({ op, saved: true }))
    return
  }
  const state = load(file)
  const requirements = state.requirements.filter(r => r.status === 'active')
  const pending = requirements.filter(r => !r.evidence).map(r => r.id)
  if (op === 'restore') {
    const out = { requirements, pending, progress: state.progress, next: state.next }
    if (state.hold) out.hold = state.hold
    console.log(JSON.stringify(out, null, 2))
  } else {
    const ok = requirements.length > 0 && pending.length === 0
    console.log(JSON.stringify({ ok, active: requirements.length, pending }))
    if (!ok) process.exitCode = 1
  }
}

module.exports = { load }
if (require.main === module) {
  try { main(process.argv.slice(2)) } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}

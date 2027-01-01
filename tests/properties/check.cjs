'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { blank, step, view, key, alphabet } = require('./model.cjs')
const { execute } = require('../../skills/context-guard/scripts/guard.cjs')
const { handle } = require('../../skills/context-guard/scripts/hook.cjs')
const cases = require('./cases.json')
const seed = Number(process.argv[2] ?? 24071)
assert.ok(Number.isSafeInteger(seed) && seed > 0 && seed <= 0xffffffff, 'Use a nonzero uint32 seed')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-properties-'))
const file = path.join(root, 'work/tasks/guard-p/intent.json')
const read = () => fs.readFileSync(file)
const stop = (session_id, stop_hook_active = false) => handle({
  cwd: root, session_id, stop_hook_active, hook_event_name: 'Stop',
})

function inspect(s) {
  const before = read()
  const expected = view(s)
  const { pending } = expected
  const restored = execute('restore', file)
  for (const rule of restored.requirements) {
    if (rule.evidence) assert.match(rule.binding || '', /^[a-f0-9]{64}$/, 'restore evidence binding')
    else assert.equal(rule.binding, undefined, 'restore unexpected binding')
    delete rule.binding
  }
  assert.deepEqual(restored, expected, 'restore')
  const manualVerified = expected.requirements.filter(r => r.evidence).length
  assert.deepEqual(execute('audit', file), {
    ok: s.live.size > 0 && pending.length === 0,
    status: 'open',
    active: s.live.size,
    pending,
    hardVerified: 0,
    manualVerified,
  }, 'audit')
  if (pending.length && !s.hold) assert.ok(stop('p').systemMessage, 'missing reminder')
  else assert.deepEqual(stop('p'), {}, 'unexpected reminder')
  assert.deepEqual(stop('p', true), {}, 'Stop loop')
  assert.deepEqual(stop('other'), {}, 'session isolation')
  assert.deepEqual(read(), before, 'query wrote state')
}

function transition(s, action) {
  const [op, ...args] = action
  const next = step(s, action)
  const before = read()
  if (next) {
    assert.deepEqual(execute(op, file, args), { op, saved: true }, 'write result')
    const past = JSON.parse(before).changes
    const { changes } = JSON.parse(read())
    assert.deepEqual(changes.slice(0, -1), past, 'append-only changes prefix')
    assert.equal(changes.at(-1).op, op, 'new change op')
  } else {
    assert.throws(() => execute(op, file, args), /Duplicate ID|No active requirement/, 'expected rejection')
    assert.deepEqual(read(), before, 'rejected edit wrote state')
  }
  inspect(next || s)
  return next
}

function replay(sequence) {
  fs.writeFileSync(file, initial)
  let s = blank()
  for (const action of sequence) s = transition(s, action) || s
}

function report(err, trace) {
  const signature = e => [e.code, e.name, e.message.split('\n')[0]].join(':')
  for (let i = 0; i < trace.length;) {
    const smaller = trace.filter((_, j) => i !== j)
    try { replay(smaller) } catch (candidate) {
      if (signature(candidate) === signature(err)) {
        trace = smaller
        i = 0
        continue
      }
    }
    i++
  }
  console.error('Seed', seed, 'reduced sequence:', JSON.stringify(trace))
  throw err
}

function exhaustive() {
  const commands = alphabet(['A', 'B'])
  const start = blank()
  const queue = [{ state: start, data: initial, trace: [] }]
  const seen = new Set([key(start)])
  let rejected = 0
  for (const { state, data, trace } of queue) {
    for (const cmd of commands) {
      fs.writeFileSync(file, data)
      const pathToNext = [...trace, cmd]
      let next
      try { next = transition(state, cmd) } catch (err) { report(err, pathToNext) }
      if (!next) { rejected++; continue }
      const id = key(next)
      if (seen.has(id)) continue
      queue.push({ state: next, data: read(), trace: pathToNext })
      seen.add(id)
    }
  }
  return { states: seen.size, edges: seen.size * commands.length, rejected }
}

function generated() {
  let random = seed
  function choose(xs) {
    random ^= random << 13
    random ^= random >>> 17
    random ^= random << 5
    return xs[(random >>> 0) % xs.length]
  }
  const ids = ['__proto__', 'constructor', '用户', '🚀', '01', '1', 'x.y', 'a', 'A']
  for (let run = 0; run < 8; run++) {
    const trace = []
    let s = blank()
    fs.writeFileSync(file, initial)
    for (let i = 0; i < 32; i++) {
      const pool = [...ids, ...s.live.keys(), ...s.retired]
      const existing = [...s.live.keys()]
      const target = choose(existing.length ? [...existing, ...existing, choose(pool)] : pool)
      const fresh = choose([choose(pool), 'new-' + i, 'step-' + i])
      const body = choose(['修改\n保留文件验证', '  keep spaces check ', 'A"🚀 checked ok', 'Å diff verified', 'verified-step-' + i])
      const cmd = choose([
        ['hold', body], ['resume'], ['progress', body, '下一步'], ['add', fresh, body],
        ['replace', target, fresh, body, 'user correction'], ['verify', target, body],
        ['reopen', target, body], ['revoke', target, body], ['add', fresh, body, 'source'],
      ])
      trace.push(cmd)
      try { s = transition(s, cmd) || s } catch (err) { report(err, trace) }
    }
  }
}

let initial
try {
  execute('init', file)
  initial = read()
  inspect(blank())
  assert.throws(() => execute('add', file, new Array(2)), /Missing id/)
  assert.deepEqual(read(), initial)
  for (const trace of cases) {
    try { replay(trace) } catch (err) { report(err, trace) }
  }
  const bounds = exhaustive()
  assert.deepEqual(bounds, { states: 80, edges: 1200, rejected: 624 }, 'model coverage changed')
  generated()
  console.log(JSON.stringify({ ...bounds, seed, generatedSteps: 256, regressions: cases.length }))
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

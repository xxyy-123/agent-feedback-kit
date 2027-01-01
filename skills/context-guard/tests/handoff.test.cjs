'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execute, load } = require('../scripts/guard.cjs')
const { handle } = require('../scripts/hook.cjs')

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afk-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'work', 'tasks', 'math', 'task.json')
  const run = (op, ...args) => execute(op, file, args, { cwd: dir })
  const save = data => run('save', JSON.stringify(data))
  const hook = (hook_event_name, data) => handle({ hook_event_name, cwd: dir, session_id: 'new', ...data })
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const write = value => fs.writeFileSync(file, JSON.stringify(value))
  return { dir, file, run, save, hook, read, write }
}
const rules = [
  { id: 'R1', text: 'retain old multiplication behavior' },
  { id: 'R2', text: 'update the project notes' },
]
const pass = 'node -e "console.log(123)"'
const fail = 'node -e "process.exit(3)"'

test('transition retires temporary rules, goal, hold, next but preserves task history', t => {
  const { run, save, hook, read } = fixture(t)
  save({ phase: 'research', goal: 'triage', progress: 'reproduced defect', next: 'review',
    hold: 'waiting', rules: [{ id: 'TEMP', text: 'stay read-only', scope: 'phase' }, ...rules] })
  const before = read()
  assert.throws(() => save({ phase: 'implement', rules }), /Duplicate/)
  assert.deepEqual(read(), before)
  save({ phase: 'research', next: 'inspect data' })
  assert.equal(run('restore').hold, 'waiting')
  save({ phase: 'implement' })
  const s = run('restore')
  assert.equal(s.phase, 'implement')
  assert.equal(s.goal, '')
  assert.equal(s.next, '')
  assert.equal(s.hold, undefined)
  assert.equal(s.progress, 'reproduced defect')
  assert.deepEqual(s.pending, ['R1', 'R2'])
  assert.deepEqual(read().changes.at(-1).revoked, ['TEMP'])
  assert.doesNotMatch(hook('SessionStart', { source: 'compact' }).hookSpecificOutput.additionalContext, /read-only|triage/)
  save({ phase: 'research', goal: 'review again' })
  assert.deepEqual(run('restore').pending, ['R1', 'R2'])
})

test('a phase transition can replace and revoke old rules in the same save', t => {
  const { run, save } = fixture(t)
  assert.throws(() => save({ rules: [{ ...rules[0], scope: 'phase' }] }), /phase/)
  save({ phase: 'read', rules: rules.map(r => ({ ...r, scope: 'phase' })) })
  save({ phase: 'write', goal: 'fix issue',
    replace: [{ oldId: 'R1', newId: 'R3', text: 'implement now', scope: 'phase' }],
    revoke: [{ id: 'R2', reason: 'not needed' }] })
  assert.deepEqual(run('restore').pending, ['R3'])
  save({ phase: 'final' })
  assert.deepEqual(run('restore').pending, [])
})

test('rewording a temporary limitation does not promote it across phases', t => {
  const { run, save } = fixture(t)
  save({ phase: 'read', rules: rules.map(r => ({ ...r, scope: 'phase' })) })
  run('replace', 'R1', 'R3', 'no business changes yet')
  save({ replace: [{ oldId: 'R2', newId: 'R4', text: 'defer notes' }] })
  assert.ok(run('restore').requirements.every(r => r.scope === 'phase' && r.phase === 'read'))
  save({ phase: 'implement' })
  assert.deepEqual(run('restore').pending, [])
})

test('single passing command cannot bulk verify unrelated rules, failure leaves no receipt', t => {
  const { run, save, read } = fixture(t)
  save({ rules })
  const before = read()
  for (const args of [['close', '--cmd', pass], ['verify', '--all', '--cmd', pass],
    ['verify', 'R1,R2', '--cmd', pass], ['verify', '--all', 'checked both in build log']]) {
    assert.throws(() => run(...args), /Unscoped/)
  }
  assert.throws(() => run('verify', 'R1', '--cmd', fail), /exit 3/)
  assert.deepEqual(read(), before)
  run('verify', 'R1', '--cmd', pass)
  assert.deepEqual(run('close').pending, ['R2'])
  run('verify', 'R2', 'new usage notes in README line 12')
  const closed = run('close')
  assert.equal(closed.outcome, 'manual')
  assert.equal(closed.verified, false)
  assert.equal(run('restore').outcome, 'manual')
})

test('declared check groups support one command, other groups must stay pending', t => {
  const { run, save } = fixture(t)
  save({ rules: [...rules.map(r => ({ ...r, checkGroup: 'core' })), { id: 'R3', text: 'UI test', checkGroup: 'ui' }] })
  assert.throws(() => run('close', '--cmd', pass), /Unscoped/)
  run('verify', 'R1,R2', '--cmd', pass)
  assert.deepEqual(run('audit').pending, ['R3'])
  const closed = run('close', '--cmd', pass)
  assert.equal(closed.verifiedCount, 1)
  assert.equal(closed.verified, true)
  assert.equal(run('restore').outcome, 'verified')
})

test('untracked edits to requirements or closure cannot silently pass', t => {
  const { run, save, read, write, hook } = fixture(t)
  save({ rules: [rules[0]] })
  run('verify', 'R1', '--cmd', pass)
  const edited = read()
  edited.requirements[0].text = 'replace the test'
  write(edited)
  assert.deepEqual(run('audit').pending, ['R1'])
  assert.equal(run('close').closed, false)
  write({ ...edited, status: 'closed' })
  assert.equal(run('restore').status, 'open')
  assert.match(hook('SessionStart').hookSpecificOutput.additionalContext, /缺少回执/)
  assert.equal(run('close', '--cmd', pass).verified, true)
  assert.deepEqual(hook('SessionStart'), {})
  write({ ...read(), goal: 'a different goal' })
  assert.equal(run('restore').status, 'open')
  assert.deepEqual(run('audit').pending, ['R1'])
})

test('force archives pending work as unverified, including on later restore', t => {
  const { run, save } = fixture(t)
  save({ rules })
  const result = run('close', 'abandoned', '--force')
  assert.equal(result.outcome, 'forced')
  assert.equal(result.verified, false)
  assert.deepEqual(run('restore').unverified, ['R1', 'R2'])
  assert.equal(run('audit').verified, false)
})

test('legacy archived pairs stay closed, old open evidence is rechecked', t => {
  const { file, run, save, read, write } = fixture(t)
  save({ rules: [rules[0]] })
  const old = read()
  old.version = 1
  old.requirements[0].evidence = 'original claim'
  write(old)
  assert.deepEqual(run('restore').pending, ['R1'])
  old.status = 'closed'
  old.changes.push({ op: 'close', reason: 'finished' })
  fs.mkdirSync(path.join(path.dirname(file), 'archive'))
  fs.writeFileSync(path.join(path.dirname(file), 'archive', 'old.json'), JSON.stringify(old))
  write({ ...old, archivedTo: 'archive/old.json' })
  assert.equal(run('restore').outcome, 'legacy')
  assert.equal(run('restore').verified, false)
  assert.equal(load(file).status, 'closed')
})

test('host hint cannot cross directories or silently choose an unrelated handoff', t => {
  const { file, dir, save, hook } = fixture(t)
  save({ goal: 'math-only', rules })
  const second = path.join(dir, 'work', 'tasks', 'import', 'task.json')
  execute('save', second, [JSON.stringify({ goal: 'import-only', rules })])
  assert.match(hook('SessionStart').hookSpecificOutput.additionalContext, /发现 2 个/)
  const result = hook('SessionStart', { handoff_file: file }).hookSpecificOutput.additionalContext
  assert.match(result, /math-only/)
  assert.doesNotMatch(result, /import-only/)
  assert.deepEqual(hook('SessionStart', { handoff_file: path.join(dir, 'untrusted.json') }), {})
  fs.unlinkSync(file)
  assert.deepEqual(hook('SessionStart', { handoff_file: file }), {})
  assert.match(hook('SessionStart').hookSpecificOutput.additionalContext, /import-only/)
})

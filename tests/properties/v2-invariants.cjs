'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execute, load } = require('../../skills/context-guard/scripts/guard.cjs')
const { handle } = require('../../skills/context-guard/scripts/hook.cjs')

const PASS_CMD = 'node -e "console.log(123)"'
const FAIL_CMD = 'node -e "process.exit(3)"'

const seed = Number(process.argv[2] ?? 20270102)
assert.ok(Number.isSafeInteger(seed) && seed > 0 && seed <= 0xffffffff, 'Use a nonzero uint32 seed')

function makeRng(init) {
  let state = init >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afk-v2-inv-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function checkI1CheckGroupScope() {
  const groups = [undefined, 'core', 'ui']
  for (const g1 of groups) {
    for (const g2 of groups) {
      withDir(dir => {
        const file = path.join(dir, 'work', 'tasks', 'scope', 'task.json')
        const r1 = { id: 'R1', text: 'first rule', ...(g1 ? { checkGroup: g1 } : {}) }
        const r2 = { id: 'R2', text: 'second rule', ...(g2 ? { checkGroup: g2 } : {}) }
        execute('save', file, [JSON.stringify({ rules: [r1, r2] })], { cwd: dir })
        const before = fs.readFileSync(file)
        const sameGroup = Boolean(g1 && g1 === g2)

        assert.throws(() => execute('verify', file, ['--all', 'manual note for both rules'], { cwd: dir }), /Unscoped/)
        assert.throws(() => execute('verify', file, ['R1,R2', 'manual note for both rules'], { cwd: dir }), /Unscoped/)
        assert.deepEqual(fs.readFileSync(file), before, 'I1 manual multi-rule verify mutated disk')

        assert.throws(() => execute('verify', file, ['R1', '--cmd', FAIL_CMD], { cwd: dir }), /exit 3/)
        assert.deepEqual(fs.readFileSync(file), before, 'I1 failing cmd mutated disk')

        if (!sameGroup) {
          assert.throws(() => execute('verify', file, ['R1,R2', '--cmd', PASS_CMD], { cwd: dir }), /Unscoped/)
          assert.throws(() => execute('verify', file, ['--all', '--cmd', PASS_CMD], { cwd: dir }), /Unscoped/)
          assert.throws(() => execute('close', file, ['done', '--cmd', PASS_CMD], { cwd: dir }), /Unscoped/)
          assert.deepEqual(fs.readFileSync(file), before, 'I1 unscoped cmd verify mutated disk')
        } else {
          const closed = execute('close', file, ['done', '--cmd', PASS_CMD], { cwd: dir })
          assert.equal(closed.ok, true)
          assert.equal(closed.outcome, 'verified')
          assert.equal(closed.verified, true)
          assert.equal(closed.verifiedCount, 2)
        }
      })
    }
  }
}

function checkI2PhaseTransitions() {
  const phases = ['research', 'implement']
  for (const initialPhase of phases) {
    for (const nextPhase of phases) {
      for (const scope1 of ['task', 'phase']) {
        for (const scope2 of ['task', 'phase']) {
          withDir(dir => {
            const file = path.join(dir, 'work', 'tasks', 'phase', 'task.json')
            const rules = [
              { id: 'R1', text: 'first rule', scope: scope1 },
              { id: 'R2', text: 'second rule', scope: scope2 },
            ]
            execute('save', file, [JSON.stringify({
              phase: initialPhase,
              goal: 'stage goal',
              progress: 'kept progress',
              next: 'stage next',
              hold: 'waiting',
              rules,
            })], { cwd: dir })

            const beforeDup = fs.readFileSync(file)
            assert.throws(() => execute('save', file, [JSON.stringify({ phase: nextPhase, rules })], { cwd: dir }), /Duplicate/)
            assert.deepEqual(fs.readFileSync(file), beforeDup, 'I2 failed save mutated disk')

            execute('replace', file, ['R1', 'R3', 'reworded first rule'], { cwd: dir })
            const afterReplace = execute('restore', file, [], { cwd: dir })
            const r3 = afterReplace.requirements.find(r => r.id === 'R3')
            assert.equal(r3.scope, scope1 === 'phase' ? 'phase' : undefined, 'I2 replace promoted/demoted scope')
            if (scope1 === 'phase') assert.equal(r3.phase, initialPhase, 'I2 replace lost phase tag')

            if (initialPhase === nextPhase) {
              const beforeNoop = fs.readFileSync(file)
              assert.throws(() => execute('save', file, [JSON.stringify({ phase: nextPhase })], { cwd: dir }), /at least one field/)
              assert.deepEqual(fs.readFileSync(file), beforeNoop, 'I2 noop phase save mutated disk')
              execute('save', file, [JSON.stringify({ phase: nextPhase, next: 'stage next' })], { cwd: dir })
            } else {
              execute('save', file, [JSON.stringify({ phase: nextPhase })], { cwd: dir })
            }
            const afterPhase = execute('restore', file, [], { cwd: dir })
            assert.equal(afterPhase.phase, nextPhase)
            assert.equal(afterPhase.progress, 'kept progress')
            const expectedIds = []
            if (scope2 === 'task' || initialPhase === nextPhase) expectedIds.push('R2')
            if (scope1 === 'task' || initialPhase === nextPhase) expectedIds.push('R3')
            assert.deepEqual(afterPhase.pending, expectedIds, 'I2 wrong active set after phase transition')
            if (initialPhase !== nextPhase) {
              assert.equal(afterPhase.goal, '')
              assert.equal(afterPhase.next, '')
              assert.equal(afterPhase.hold, undefined)
            } else {
              assert.equal(afterPhase.goal, 'stage goal')
              assert.equal(afterPhase.next, 'stage next')
              assert.equal(afterPhase.hold, 'waiting')
            }
          })
        }
      }
    }
  }
}

function checkI3ClosureReceipts() {
  for (const mode of ['verified', 'manual', 'forced']) {
    withDir(dir => {
      const file = path.join(dir, 'work', 'tasks', 'receipt', 'task.json')
      execute('save', file, [JSON.stringify({ goal: 'ship safely', rules: [{ id: 'R1', text: 'check invariant' }] })], { cwd: dir })
      if (mode === 'verified') {
        const res = execute('close', file, ['ok', '--cmd', PASS_CMD], { cwd: dir })
        assert.equal(res.outcome, 'verified')
        assert.equal(res.verified, true)
      } else if (mode === 'manual') {
        execute('verify', file, ['R1', 'verified manually in unit suite output'], { cwd: dir })
        const res = execute('close', file, ['ok'], { cwd: dir })
        assert.equal(res.outcome, 'manual')
        assert.equal(res.verified, false)
      } else {
        const res = execute('close', file, ['stopped', '--force'], { cwd: dir })
        assert.equal(res.outcome, 'forced')
        assert.equal(res.verified, false)
        assert.deepEqual(res.unverified, ['R1'])
      }

      const restored = execute('restore', file, [], { cwd: dir })
      assert.equal(restored.status, 'closed')
      assert.equal(restored.outcome, mode)
      assert.equal(restored.verified, mode === 'verified')

      const closedRaw = JSON.parse(fs.readFileSync(file, 'utf8'))
      assert.ok(closedRaw.archivedTo && fs.existsSync(path.join(path.dirname(file), closedRaw.archivedTo)))
      fs.writeFileSync(file, JSON.stringify({ ...closedRaw, goal: 'tampered goal' }, null, 2))
      const tampered = execute('restore', file, [], { cwd: dir })
      assert.equal(tampered.status, 'open', 'I3 tampered closed file stayed closed')
      assert.ok(tampered.integrityWarning, 'I3 missing integrityWarning after tamper')
      assert.deepEqual(tampered.pending, ['R1'])
    })
  }

  withDir(dir => {
    const file = path.join(dir, 'work', 'tasks', 'forge', 'task.json')
    execute('save', file, [JSON.stringify({ rules: [{ id: 'R1', text: 'keep data safe' }] })], { cwd: dir })
    execute('verify', file, ['R1', '--cmd', PASS_CMD], { cwd: dir })
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    raw.requirements[0].text = 'weakened rule'
    fs.writeFileSync(file, JSON.stringify(raw, null, 2))
    assert.deepEqual(execute('audit', file, [], { cwd: dir }).pending, ['R1'], 'I3 edited verified rule stayed verified')
    raw.status = 'closed'
    fs.writeFileSync(file, JSON.stringify(raw, null, 2))
    assert.equal(execute('restore', file, [], { cwd: dir }).status, 'open', 'I3 forged closed status accepted')
  })
}

function checkI4ClosedSilenceAndStopBound() {
  withDir(dir => {
    const file = path.join(dir, 'work', 'tasks', 'life', 'task.json')
    execute('save', file, [JSON.stringify({ rules: [{ id: 'R1', text: 'must verify before close' }] })], { cwd: dir })
    const base = { cwd: dir, session_id: 's1' }
    assert.ok(handle({ ...base, hook_event_name: 'Stop', stop_hook_active: false }).systemMessage)
    assert.deepEqual(handle({ ...base, hook_event_name: 'Stop', stop_hook_active: true }), {})
    execute('close', file, ['done', '--cmd', PASS_CMD], { cwd: dir })
    for (const hook_event_name of ['SessionStart', 'UserPromptSubmit', 'PreCompact', 'Stop']) {
      assert.deepEqual(handle({ ...base, hook_event_name, prompt: 'continue' }), {}, `I4 closed task spoke on ${hook_event_name}`)
    }
  })
}

function checkI5MultiHandoffAndHintSafety() {
  withDir(dir => {
    const a = path.join(dir, 'work', 'tasks', 'alpha', 'task.json')
    const b = path.join(dir, 'work', 'tasks', 'beta', 'task.json')
    execute('save', a, [JSON.stringify({ goal: 'secret-alpha', rules: [{ id: 'A1', text: 'alpha rule' }] })], { cwd: dir })
    execute('save', b, [JSON.stringify({ goal: 'secret-beta', rules: [{ id: 'B1', text: 'beta rule' }] })], { cwd: dir })
    const start = handle({ cwd: dir, session_id: 's1', hook_event_name: 'SessionStart' })
    const ctx = start.hookSpecificOutput.additionalContext
    assert.match(ctx, /发现 2 个/)
    assert.doesNotMatch(ctx, /secret-alpha|secret-beta/)
    for (const ev of ['UserPromptSubmit', 'PreCompact', 'Stop']) {
      assert.deepEqual(handle({ cwd: dir, session_id: 's1', hook_event_name: ev, prompt: 'hi' }), {})
    }

    const untrusted = path.join(dir, 'outside.json')
    fs.writeFileSync(untrusted, fs.readFileSync(a))
    assert.deepEqual(handle({ cwd: dir, session_id: 's1', hook_event_name: 'SessionStart', handoff_file: untrusted }), {})

    const missing = path.join(dir, 'work', 'tasks', 'gone', 'task.json')
    assert.deepEqual(handle({ cwd: dir, session_id: 's1', hook_event_name: 'SessionStart', handoff_file: missing }), {})

    execute('close', a, ['done', '--cmd', PASS_CMD], { cwd: dir })
    assert.deepEqual(handle({ cwd: dir, session_id: 's1', hook_event_name: 'SessionStart', handoff_file: a }), {})
    const single = handle({ cwd: dir, session_id: 's1', hook_event_name: 'SessionStart' })
    assert.match(single.hookSpecificOutput.additionalContext, /secret-beta/)
  })
}

function checkRandomizedModel(opsCount) {
  const rng = makeRng(seed)
  const pick = arr => arr[Math.floor(rng() * arr.length)]
  const phaseNames = ['plan', 'build', 'verify']
  const groups = [undefined, 'core', 'ui']

  withDir(dir => {
    const file = path.join(dir, 'work', 'tasks', 'fuzz', 'task.json')
    let model = {
      status: 'open',
      phase: undefined,
      goal: '',
      progress: '',
      next: '',
      hold: undefined,
      live: new Map(),
      retired: new Set(),
    }
    let nextId = 1
    let seenOps = 0
    const initPayload = { phase: 'plan', goal: 'fuzz task', rules: [{ id: 'R0', text: 'seed rule', scope: 'task', checkGroup: 'core' }] }
    execute('save', file, [JSON.stringify(initPayload)], { cwd: dir })
    model.phase = 'plan'
    model.goal = 'fuzz task'
    model.live.set('R0', { id: 'R0', scope: undefined, phase: undefined, checkGroup: 'core', verified: false, mode: null })

    for (let i = 0; i < opsCount; i++) {
      const choice = rng()
      const liveIds = [...model.live.keys()]
      if (choice < 0.22 && liveIds.length < 6) {
        const id = 'R' + nextId++
        const scope = pick(['task', 'phase'])
        const checkGroup = pick(groups)
        const rule = { id, text: 'rule ' + id, scope, ...(checkGroup ? { checkGroup } : {}) }
        execute('save', file, [JSON.stringify({ rules: [rule] })], { cwd: dir })
        model.live.set(id, { id, scope: scope === 'phase' ? 'phase' : undefined, phase: scope === 'phase' ? model.phase : undefined, checkGroup, verified: false, mode: null })
      } else if (choice < 0.4 && liveIds.length > 0) {
        const oldId = pick(liveIds)
        const newId = 'R' + nextId++
        const prev = model.live.get(oldId)
        execute('replace', file, [oldId, newId, 'reworded ' + newId], { cwd: dir })
        model.live.delete(oldId)
        model.retired.add(oldId)
        model.live.set(newId, {
          id: newId,
          scope: prev.scope === 'phase' && prev.phase === model.phase ? 'phase' : undefined,
          phase: prev.scope === 'phase' && prev.phase === model.phase ? model.phase : undefined,
          checkGroup: undefined,
          verified: false,
          mode: null,
        })
      } else if (choice < 0.56) {
        const targetPhase = pick(phaseNames)
        if (targetPhase === model.phase) {
          const beforeNoop = fs.readFileSync(file)
          assert.throws(() => execute('save', file, [JSON.stringify({ phase: targetPhase })], { cwd: dir }), /at least one field/)
          assert.deepEqual(fs.readFileSync(file), beforeNoop)
        } else {
          execute('save', file, [JSON.stringify({ phase: targetPhase })], { cwd: dir })
          model.phase = targetPhase
          model.goal = ''
          model.next = ''
          model.hold = undefined
          for (const [id, r] of [...model.live.entries()]) {
            if (r.scope === 'phase' && r.phase !== targetPhase) {
              model.live.delete(id)
              model.retired.add(id)
            }
          }
        }
      } else if (choice < 0.72 && liveIds.length > 0) {
        const id = pick(liveIds)
        const useCmd = rng() < 0.5
        if (useCmd) execute('verify', file, [id, '--cmd', PASS_CMD], { cwd: dir })
        else execute('verify', file, [id, 'verified in randomized check #' + i], { cwd: dir })
        const cur = model.live.get(id)
        cur.verified = true
        cur.mode = useCmd ? 'cmd' : 'manual'
        model.hold = undefined
      } else if (choice < 0.84 && liveIds.length >= 2) {
        const a = pick(liveIds)
        const b = pick(liveIds.filter(x => x !== a))
        const ra = model.live.get(a)
        const rb = model.live.get(b)
        const canShare = Boolean(ra.checkGroup && ra.checkGroup === rb.checkGroup)
        const before = fs.readFileSync(file)
        if (canShare) {
          execute('verify', file, [`${a},${b}`, '--cmd', PASS_CMD], { cwd: dir })
          ra.verified = rb.verified = true
          ra.mode = rb.mode = 'cmd'
          model.hold = undefined
        } else {
          assert.throws(() => execute('verify', file, [`${a},${b}`, '--cmd', PASS_CMD], { cwd: dir }), /Unscoped/)
          assert.deepEqual(fs.readFileSync(file), before)
        }
      } else if (choice < 0.92 && liveIds.length > 0) {
        const id = pick(liveIds)
        execute('revoke', file, [id, 'dropped in fuzz'], { cwd: dir })
        model.live.delete(id)
        model.retired.add(id)
      } else {
        execute('hold', file, ['pause #' + i], { cwd: dir })
        model.hold = 'pause #' + i
      }

      const restored = execute('restore', file, [], { cwd: dir })
      const expectedPending = [...model.live.values()].filter(r => !r.verified).map(r => r.id)
      assert.equal(restored.phase, model.phase)
      assert.deepEqual(restored.pending, expectedPending)
      assert.equal(restored.requirements.length, model.live.size)
      for (const r of restored.requirements) {
        const m = model.live.get(r.id)
        assert.equal(r.scope, m.scope)
        assert.equal(r.phase, m.phase)
        assert.equal(r.checkGroup, m.checkGroup)
      }
      assert.equal(load(file).status, 'open')
      assert.deepEqual(handle({ cwd: dir, session_id: 's1', hook_event_name: 'Stop', stop_hook_active: true }), {})
      seenOps++
    }
    assert.equal(seenOps, opsCount)
  })
}

checkI1CheckGroupScope()
checkI2PhaseTransitions()
checkI3ClosureReceipts()
checkI4ClosedSilenceAndStopBound()
checkI5MultiHandoffAndHintSafety()
checkRandomizedModel(260)
console.log(`v2.1/PR12 invariants passed: 5 formal checks + 260 randomized ops (seed ${seed})`)

'use strict'

// Independent specification: no disk format or production imports.
// Keep only facts that the public operations need, plus retired IDs to forbid reuse.
function blank() {
  return { status: 'open', goal: '', live: new Map(), retired: new Set(), rejected: [], progress: '', next: '' }
}

function step(s, [op, id, value, text, source]) {
  const rule = s.live.get(id)
  const used = key => s.live.has(key) || s.retired.has(key)
  const t = { ...s, live: new Map(s.live), retired: new Set(s.retired), rejected: [...s.rejected] }
  function insert(key, body, origin = 'user') {
    t.live.set(key, { id: key, text: body, status: 'active', source: origin, evidence: '' })
  }
  switch (op) {
    case 'hold': t.hold = id; break
    case 'resume': delete t.hold; break
    case 'progress': t.progress = id; t.next = value; break
    case 'add':
      if (used(id)) return null
      insert(id, value, text)
      break
    case 'replace':
    case 'revoke':
      if (!rule || (op === 'replace' && used(value))) return null
      t.live.delete(id)
      t.retired.add(id)
      if (op === 'replace') insert(value, text, source)
      break
    case 'verify':
    case 'reopen':
      if (!rule) return null
      t.live.set(id, { ...rule, evidence: op === 'verify' ? value : '' })
      if (op === 'verify') delete t.hold
      break
    default: throw new Error('Operation outside model: ' + op)
  }
  return t
}

function view(s) {
  const requirements = Array.from(s.live.values())
  const pending = requirements.flatMap(r => r.evidence === '' ? [r.id] : [])
  return {
    status: s.status,
    goal: s.goal,
    requirements,
    pending,
    rejected: s.rejected,
    progress: s.progress,
    next: s.next,
    ...(s.hold === undefined ? {} : { hold: s.hold }),
  }
}

function key(s) {
  return JSON.stringify([view(s), [...s.retired].sort()])
}

// Finite alphabet: every pair of IDs, including attempted reuse and self-replacement.
function alphabet(ids) {
  return [['hold', 'discuss'], ['resume'], ['progress', 'started', 'review'],
    ...ids.flatMap(id => [
      ['add', id, id], ['verify', id, 'verified in test'], ['reopen', id, 'changed'],
      ['revoke', id, 'withdrawn'], ...ids.map(to => ['replace', id, to, to]),
    ])]
}

module.exports = { blank, step, key, view, alphabet }

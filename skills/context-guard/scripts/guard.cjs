'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')

const MAX_RECOMMENDED_RULES = 8
let tmpSeq = 0

const usage = {
  init: ['[goal]'],
  save: ['[json]'],
  add: ['id', 'text', '[source]'],
  replace: ['oldId', 'newId', 'text', '[source]'],
  revoke: ['id', 'reason'],
  reject: ['option', 'reason'],
  verify: ['id[,id2...]|--all', 'evidence|--cmd'],
  'verify-review': ['id', 'caseId'],
  reopen: ['id', 'reason'],
  progress: ['text', 'next'],
  hold: ['reason'],
  resume: [],
  restore: [],
  audit: [],
  close: ['[reason]', '[--cmd <command>]', '[--force]'],
}

const HOLLOW_EVIDENCE = /^(ok|done|yes|pass|passed|checked|verified|confirmed|fixed|good|tested|已检查|已完成|已核验|已确认|已通过|已核对|通过|没问题|完成|ok了|好了)$/i
const FUTURE_EVIDENCE = /(将在回复中|准备验证|稍后验证|待核验|待验证|后续核对|will verify|to be verified|pending verification)/i

function ensure(ok, message) {
  if (!ok) throw Error(message)
}

function nonEmpty(value, label) {
  ensure(typeof value === 'string' && value.trim().length > 0, 'Missing ' + label)
  return value
}

function validId(value) {
  const id = nonEmpty(value, 'id')
  ensure(!/\s/.test(id) && !id.includes(',') && id !== '--all', 'Invalid ID')
  return id
}

function scopeOf(input, phase, previous) {
  const fields = {}
  // Rewording a temporary constraint within its phase must not silently
  // promote it to a task-wide one. An explicit scope still wins.
  const scope = input.scope === undefined && previous?.phase === phase ? previous?.scope : input.scope
  if (scope !== undefined) {
    ensure(['task', 'phase'].includes(scope), 'scope must be task or phase')
    if (scope === 'phase') {
      fields.scope = 'phase'
      fields.phase = nonEmpty(phase, 'phase for temporary requirement')
    }
  }
  if (input.checkGroup !== undefined) fields.checkGroup = validId(input.checkGroup)
  return fields
}

// Local consistency receipts catch untracked edits, not a malicious writer
// who can replace both the checkpoint and its archive.
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
function binding(rule) {
  return digest([rule.id, rule.text, rule.source, rule.scope, rule.phase,
    rule.checkGroup, rule.evidence, rule.check, rule.review])
}
function bindEvidence(rule) {
  rule.binding = binding(rule)
  delete rule.stale
}
function validateCoverage(targets, mode) {
  if (targets.length <= 1) return
  const group = targets[0].checkGroup
  ensure(mode === 'cmd' && group && targets.every(r => r.checkGroup === group),
    'Unscoped evidence cannot verify multiple requirements. Use verify FILE <id> per requirement, or declare a shared checkGroup for one suite.')
}

function validateEvidence(text) {
  const raw = nonEmpty(text, 'evidence')
  const trimmed = raw.trim()
  const stripped = trimmed.replace(/[。.!！?？]+$/g, '').trim()
  ensure(!FUTURE_EVIDENCE.test(trimmed), 'Evidence must report completed checks, not future plans')
  ensure(!HOLLOW_EVIDENCE.test(stripped), 'Evidence is too generic; include command output, file path, or concrete check')
  const compact = stripped.replace(/\s+/g, '')
  ensure(compact.length >= 6, 'Evidence is too short; include concrete check details (at least 6 non-space chars)')
  return raw
}

function warningFor(activeCount) {
  if (activeCount <= MAX_RECOMMENDED_RULES) return undefined
  return `活跃红线已达 ${activeCount} 条（建议 ≤ ${MAX_RECOMMENDED_RULES} 条）。请把已稳固行为转为自动化测试，或拆分为新任务。`
}

function bindReview(id) {
  const script = path.resolve(__dirname, '../../failure-review/scripts/review.cjs')
  ensure(fs.existsSync(script), 'Install failure-review alongside context-guard')
  const stamp = reviewStamp(id, process.cwd())
  const result = spawnSync(process.execPath, [script, 'audit', id], {
    encoding: 'utf8', timeout: 15000, windowsHide: true,
  })
  ensure(result.status === 0, 'Review audit failed: ' + (result.error?.message || result.stderr))
  const report = JSON.parse(result.stdout)
  ensure(report.ok && report.id === id && stamp === reviewStamp(id, process.cwd()), 'Review changed during audit')
  return stamp
}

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

function runCommandCheck(cmd, cwd = process.cwd()) {
  const command = nonEmpty(cmd, 'command')
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  })
  const rawOutput = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
  const excerpt = rawOutput.replace(/\s+/g, ' ').slice(0, 160)
  if (result.error) {
    throw Error('Command verification error: ' + result.error.message +
      (['EACCES', 'EPERM'].includes(result.error.code) ? '. Keep this requirement pending. Use hold until command verification is available.' : ''))
  }
  if (result.status !== 0) {
    throw Error(`Command verification failed (exit ${result.status}): ${excerpt || command}`)
  }
  return {
    cmd: command,
    exitCode: 0,
    ranAt: new Date().toISOString(),
    outputExcerpt: excerpt,
  }
}

function empty(goal = '') {
  return {
    version: 2,
    status: 'open',
    goal,
    requirements: [],
    rejected: [],
    progress: '',
    next: '',
    changes: [],
  }
}

function normalizeState(saved) {
  ensure(saved && typeof saved === 'object' && !Array.isArray(saved), 'Invalid checkpoint JSON')
  ensure(saved.version === 1 || saved.version === 2, 'Unsupported checkpoint version')
  ensure(Array.isArray(saved.requirements), 'Missing requirements array')
  const seen = new Set()
  const requirements = saved.requirements.map(r => {
    ensure(r && typeof r === 'object', 'Invalid requirement entry')
    const id = validId(r.id)
    ensure(!seen.has(id), 'Duplicate ID: ' + id)
    seen.add(id)
    ensure(typeof r.text === 'string' && r.text.trim(), 'Invalid requirement text: ' + id)
    ensure(['active', 'superseded', 'revoked'].includes(r.status), 'Invalid requirement status: ' + id)
    const entry = {
      id,
      text: r.text,
      source: typeof r.source === 'string' && r.source.trim() ? r.source : 'user',
      status: r.status,
      evidence: typeof r.evidence === 'string' ? r.evidence : '',
      ...scopeOf(r, r.phase),
    }
    if (r.replacedBy) entry.replacedBy = String(r.replacedBy)
    if (r.reason) entry.reason = String(r.reason)
    if (r.review && typeof r.review === 'object') entry.review = r.review
    if (r.check && typeof r.check === 'object') entry.check = r.check
    if (r.binding) entry.binding = r.binding
    if (r.stale || (entry.evidence && entry.binding !== binding(entry))) {
      entry.evidence = ''
      entry.stale = true
      delete entry.check
      delete entry.binding
    }
    if (entry.scope === 'phase' && entry.status === 'active' && entry.phase !== saved.phase) {
      entry.status = 'revoked'
      entry.reason = 'phase ended: ' + entry.phase
    }
    return entry
  })
  const rejected = Array.isArray(saved.rejected)
    ? saved.rejected.filter(item => item && typeof item.option === 'string' && item.option.trim()).map(item => ({
        option: item.option.trim(),
        reason: typeof item.reason === 'string' ? item.reason.trim() : '',
      }))
    : []
  const status = saved.status === 'closed' ? 'closed' : 'open'
  const state = {
    version: 2,
    status,
    goal: typeof saved.goal === 'string' ? saved.goal : '',
    requirements,
    rejected,
    progress: typeof saved.progress === 'string' ? saved.progress : '',
    next: typeof saved.next === 'string' ? saved.next : '',
    changes: Array.isArray(saved.changes)
      ? saved.changes
      : Array.isArray(saved.history)
        ? saved.history.map(h => ({ op: h.op, at: h.at }))
        : [],
  }
  if (typeof saved.hold === 'string' && saved.hold.trim()) state.hold = saved.hold
  if (saved.phase !== undefined) state.phase = nonEmpty(saved.phase, 'phase')
  if (status === 'closed') {
    if (typeof saved.closedAt === 'string') state.closedAt = saved.closedAt
    if (typeof saved.closeReason === 'string') state.closeReason = saved.closeReason
    if (typeof saved.archivedTo === 'string') state.archivedTo = saved.archivedTo
    if (saved.closure) state.closure = saved.closure
  }
  return state
}

function validClosure(file, saved) {
  try {
    const { archivedTo, closure, ...body } = saved
    if (typeof archivedTo !== 'string' || !/^archive\/[^/\\:]+\.json$/.test(archivedTo)) return false
    const archive = path.join(path.dirname(file), archivedTo)
    if (!fs.lstatSync(path.dirname(archive)).isDirectory() || !fs.lstatSync(archive).isFile()) return false
    const copy = JSON.parse(fs.readFileSync(archive, 'utf8'))
    if (!closure) return digest(copy) === digest(body) && body.changes?.at(-1)?.op === 'close'
    return ['verified','manual','forced'].includes(closure.outcome) &&
      closure.digest === digest(body) && digest(copy) === digest({ ...body, closure })
  } catch { return false }
}

function load(file) {
  let saved
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  try { saved = JSON.parse(text) } catch { throw Error('Invalid checkpoint JSON') }
  const state = normalizeState(saved)
  if (state.status === 'closed') {
    if (!validClosure(file, saved)) {
      state.status = 'open'
      state.integrityWarning = '关闭记录与归档不匹配或缺少回执，按未结项处理。请核对原始要求并重新验收。'
      for (const key of ['closure','closedAt','closeReason','archivedTo','hold']) delete state[key]
      for (const r of state.requirements) {
        if (r.status !== 'active') continue
        r.evidence = ''
        r.stale = true
        delete r.check
        delete r.binding
      }
    } else if (!state.closure) state.closure = { outcome: 'legacy' }
  }
  return state
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function archiveClosed(file, state) {
  const dir = path.join(path.dirname(file), 'archive')
  fs.mkdirSync(dir, { recursive: true })
  ensure(fs.lstatSync(dir).isDirectory(), 'Invalid archive directory')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const base = path.basename(file, path.extname(file)) || 'task'
  let dest = path.join(dir, `${stamp}-${base}.json`)
  let n = 1
  while (fs.existsSync(dest)) dest = path.join(dir, `${stamp}-${base}-${++n}.json`)
  writeAtomic(dest, state)
  return path.relative(path.dirname(file), dest).replaceAll('\\', '/')
}

function activeRules(state, root = process.cwd()) {
  if (state.status === 'closed') return []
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

function addRejected(state, option, reason) {
  const opt = nonEmpty(option, 'option').trim()
  const why = typeof reason === 'string' ? reason.trim() : ''
  const existing = state.rejected.find(r => r.option === opt)
  if (existing) {
    if (why) existing.reason = why
  } else {
    state.rejected.push({ option: opt, reason: why })
  }
}

function parseVerifyArgs(args) {
  ensure(Array.isArray(args) && args.length >= 2, 'Expected: node guard.cjs verify FILE <id[,id2...]|--all> <evidence> | --cmd <command> [--note <note>]')
  let ids = null
  let all = false
  if (args[0] === '--all') {
    all = true
  } else {
    const raw = nonEmpty(args[0], 'id')
    ids = [...new Set(raw.split(',').map(part => validId(part)))]
  }
  const rest = args.slice(1)
  const cmdIdx = rest.indexOf('--cmd')
  if (cmdIdx === -1) {
    ensure(rest.length === 1, 'Expected: node guard.cjs verify FILE <id[,id2...]|--all> <evidence>')
    return { ids, all, mode: 'manual', evidence: validateEvidence(rest[0]) }
  }
  ensure(cmdIdx === 0 && rest.length >= 2, 'Expected: node guard.cjs verify FILE <id[,id2...]|--all> --cmd <command> [--note <note>]')
  const cmd = nonEmpty(rest[1], 'command')
  let note = ''
  if (rest.length > 2) {
    ensure(rest.length === 4 && rest[2] === '--note', 'Unexpected verify options')
    note = nonEmpty(rest[3], 'note')
  }
  return { ids, all, mode: 'cmd', cmd, note }
}

function parseCloseArgs(args) {
  let force = false
  let cmd = ''
  let note = ''
  const parts = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--force') {
      force = true
    } else if (arg === '--cmd') {
      ensure(i + 1 < args.length, 'Missing command after --cmd')
      cmd = nonEmpty(args[++i], 'command')
    } else if (arg === '--note') {
      ensure(i + 1 < args.length, 'Missing note after --note')
      note = nonEmpty(args[++i], 'note')
    } else {
      parts.push(arg)
    }
  }
  ensure(parts.length <= 1, 'Expected: node guard.cjs close FILE [reason] [--cmd <command>] [--note <note>] [--force]')
  return { force, cmd, note, reason: parts[0] ? nonEmpty(parts[0], 'reason') : '' }
}

function applySave(state, payload, at) {
  ensure(payload && typeof payload === 'object' && !Array.isArray(payload), 'save payload must be a JSON object')
  let touched = false
  const from = state.phase
  const transitioning = payload.phase !== undefined && payload.phase !== from
  if (transitioning) {
    state.phase = nonEmpty(payload.phase, 'phase')
    if (from !== undefined) {
      state.goal = ''
      state.next = ''
      delete state.hold
    }
    touched = true
  }
  if (payload.goal !== undefined) {
    state.goal = nonEmpty(payload.goal, 'goal')
    touched = true
  }
  const byId = new Map(state.requirements.map(r => [r.id, r]))
  const added = []
  const replaced = []
  const revoked = []

  if (payload.replace !== undefined) {
    ensure(Array.isArray(payload.replace), 'replace must be an array')
    for (const item of payload.replace) {
      ensure(item && typeof item === 'object', 'each replace entry must be {oldId, newId, text}')
      const oldId = validId(item.oldId)
      const newId = validId(item.newId)
      const text = nonEmpty(item.text, 'text')
      const source = item.source !== undefined ? nonEmpty(item.source, 'source') : 'user'
      const current = byId.get(oldId)
      ensure(current?.status === 'active', 'No active requirement: ' + oldId)
      ensure(!byId.has(newId), 'Duplicate ID: ' + newId)
      current.status = 'superseded'
      current.replacedBy = newId
      const rule = { id: newId, text, source, status: 'active', evidence: '', ...scopeOf(item, state.phase, current) }
      state.requirements.push(rule)
      byId.set(newId, rule)
      replaced.push(`${oldId}->${newId}`)
    }
    touched = true
  }

  if (payload.revoke !== undefined) {
    ensure(Array.isArray(payload.revoke), 'revoke must be an array')
    for (const item of payload.revoke) {
      ensure(item && typeof item === 'object', 'each revoke entry must be {id, reason}')
      const id = validId(item.id)
      const reason = nonEmpty(item.reason, 'reason')
      const current = byId.get(id)
      ensure(current?.status === 'active', 'No active requirement: ' + id)
      current.status = 'revoked'
      current.reason = reason
      revoked.push(id)
    }
    touched = true
  }

  if (transitioning) {
    for (const r of state.requirements) {
      if (r.status !== 'active' || r.scope !== 'phase' || r.phase === state.phase) continue
      r.status = 'revoked'
      r.reason = 'phase ended: ' + r.phase
      revoked.push(r.id)
    }
  }
  const incoming = payload.rules ?? payload.add
  if (incoming !== undefined) {
    ensure(Array.isArray(incoming), 'rules must be an array')
    for (const item of incoming) {
      ensure(item && typeof item === 'object', 'each rule must be an object {id, text}')
      const id = validId(item.id)
      const text = nonEmpty(item.text, 'text')
      const source = item.source !== undefined ? nonEmpty(item.source, 'source') : 'user'
      ensure(!byId.has(id), 'Duplicate ID: ' + id)
      const rule = { id, text, source, status: 'active', evidence: '', ...scopeOf(item, state.phase) }
      state.requirements.push(rule)
      byId.set(id, rule)
      added.push(id)
    }
    touched = true
  }

  if (payload.rejected !== undefined) {
    ensure(Array.isArray(payload.rejected), 'rejected must be an array')
    for (const item of payload.rejected) {
      if (typeof item === 'string') addRejected(state, item, '')
      else {
        ensure(item && typeof item === 'object', 'each rejected entry must be string or {option, reason}')
        addRejected(state, item.option, item.reason ?? '')
      }
    }
    touched = true
  }
  if (payload.progress !== undefined) {
    state.progress = typeof payload.progress === 'string' ? payload.progress : ''
    touched = true
  }
  if (payload.next !== undefined) {
    state.next = typeof payload.next === 'string' ? payload.next : ''
    touched = true
  }
  if (payload.hold !== undefined) {
    if (payload.hold === false || payload.hold === null || payload.hold === '') delete state.hold
    else state.hold = nonEmpty(payload.hold, 'hold')
    touched = true
  }
  ensure(touched, 'save payload must include at least one field (phase, goal, rules, replace, revoke, rejected, progress, next, hold)')
  state.changes.push({
    op: 'save',
    ...(transitioning ? { fromPhase: from, phase: state.phase } : {}),
    ...(added.length ? { added } : {}),
    ...(replaced.length ? { replaced } : {}),
    ...(revoked.length ? { revoked } : {}),
    at,
  })
}

function execute(op, file, args = [], options = {}) {
  ensure(file && Object.hasOwn(usage, op), 'node guard.cjs ' + Object.keys(usage).join('|') + ' FILE [args]')
  const at = new Date().toISOString()
  const cwd = options.cwd || process.cwd()

  if (op === 'restore') {
    const state = load(file)
    const requirements = activeRules(state, cwd)
    const pending = requirements.filter(r => !r.evidence).map(r => r.id)
    const out = {
      status: state.status,
      goal: state.goal,
      requirements,
      pending,
      rejected: state.rejected,
      progress: state.progress,
      next: state.next,
    }
    if (state.hold) out.hold = state.hold
    if (state.phase) out.phase = state.phase
    if (state.integrityWarning) out.integrityWarning = state.integrityWarning
    if (state.status === 'closed') {
      out.outcome = state.closure.outcome
      out.verified = out.outcome === 'verified'
      out.unverified = state.closure.unverified || []
      out.closedAt = state.closedAt
      out.closeReason = state.closeReason
      if (state.archivedTo) out.archivedTo = state.archivedTo
    }
    const warning = warningFor(requirements.length)
    if (warning) out.warning = warning
    return out
  }

  if (op === 'audit') {
    const state = load(file)
    const requirements = activeRules(state, cwd)
    const pending = requirements.filter(r => !r.evidence).map(r => r.id)
    const hardVerified = requirements.filter(r => r.evidence && (r.check || r.review)).length
    const manualVerified = requirements.filter(r => r.evidence && !r.check && !r.review).length
    const ok = state.status === 'open' && requirements.length > 0 && pending.length === 0
    return { ok, status: state.status, active: requirements.length, pending, hardVerified, manualVerified,
      ...(state.closure ? { outcome: state.closure.outcome, verified: state.closure.outcome === 'verified' } : {}),
      ...(state.integrityWarning ? { integrityWarning: state.integrityWarning } : {}) }
  }

  if (op === 'init') {
    ensure(args.length <= 1, 'Expected: node guard.cjs init FILE [goal]')
    const goal = args[0] !== undefined ? nonEmpty(args[0], 'goal') : ''
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat) {
      ensure(stat.isFile(), 'Expected a regular checkpoint file')
      const existing = load(file)
      ensure(existing.status === 'closed', 'Checkpoint already exists')
    }
    const state = empty(goal)
    state.changes.push({ op: 'init', at })
    writeAtomic(file, state)
    return { op: 'init', saved: true }
  }

  if (op === 'save') {
    ensure(args.length <= 1, 'Expected: node guard.cjs save FILE <json>')
    const raw = args[0] === undefined || args[0] === '--stdin' || args[0] === '-'
      ? (options.stdin ?? fs.readFileSync(0, 'utf8'))
      : args[0]
    let payload
    try { payload = JSON.parse(String(raw).replace(/^\uFEFF/, '')) } catch { throw Error('Invalid save JSON payload') }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    let state
    if (!stat) {
      state = empty()
    } else {
      ensure(stat.isFile(), 'Expected a regular checkpoint file')
      const loaded = load(file)
      state = loaded.status === 'closed' ? empty() : loaded
    }
    applySave(state, payload, at)
    writeAtomic(file, state)
    const active = activeRules(state, cwd)
    const pending = active.filter(r => !r.evidence).map(r => r.id)
    const warning = warningFor(active.length)
    return {
      op: 'save',
      saved: true,
      status: state.status,
      active: active.length,
      pending,
      ...(warning ? { warning } : {}),
    }
  }

  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  ensure(stat?.isFile(), 'Expected an existing checkpoint file')
  const state = load(file)
  ensure(state.status === 'open', 'Task is closed. Start a new task with init or save.')
  const byId = new Map(state.requirements.map(r => [r.id, r]))

  if (op === 'close') {
    const { force, cmd, note, reason } = parseCloseArgs(args)
    const active = activeRules(state, cwd)
    let pendingIds = active.filter(r => !r.evidence).map(r => r.id)
    let verifiedCount = 0
    if (cmd && active.length > 0) {
      const targets = pendingIds.length ? pendingIds.map(id => byId.get(id)) : active.filter(r => !r.review).map(r => byId.get(r.id))
      validateCoverage(targets, 'cmd')
      for (const target of targets) {
        ensure(!target.review, 'Use verify-review or explicitly reopen the requirement: ' + target.id)
      }
      const check = runCommandCheck(cmd, cwd)
      for (const target of targets) {
        target.check = check
        target.evidence = `cmd[exit=0]: ${check.cmd}${note ? ' | ' + note : ''}`
        bindEvidence(target)
      }
      verifiedCount = targets.length
      state.changes.push({ op: 'verify', ids: targets.map(t => t.id), mode: 'cmd', at })
      pendingIds = activeRules(state, cwd).filter(r => !r.evidence).map(r => r.id)
    }
    if (!force && (active.length === 0 || pendingIds.length > 0)) {
      return {
        ok: false,
        op: 'close',
        closed: false,
        active: active.length,
        pending: pendingIds,
        error: active.length === 0
          ? 'No active requirements to close. Add requirements before verification.'
          : `Unverified requirements remain: ${pendingIds.join(', ')}. Verify each item or use hold while blocked.`,
      }
    }
    const outcome = force ? 'forced' : activeRules(state, cwd).every(r => r.check || r.review) ? 'verified' : 'manual'
    state.status = 'closed'
    state.closedAt = at
    state.closeReason = reason || (force ? 'abandoned' : 'completed')
    delete state.hold
    state.changes.push({ op: 'close', reason: state.closeReason, outcome, at })
    state.closure = { outcome, unverified: pendingIds, digest: digest(state) }
    state.archivedTo = archiveClosed(file, state)
    writeAtomic(file, state)
    return {
      ok: true,
      op: 'close',
      closed: true,
      status: 'closed',
      outcome,
      verified: outcome === 'verified',
      unverified: pendingIds,
      ...(verifiedCount ? { verifiedCount } : {}),
      archivedTo: state.archivedTo,
      handoffHint: force ? '已强制归档，未通过正常验收。' : outcome === 'manual' ? '已归档，含人工说明，未全量通过自动化测试。' : '已按绑定的检查归档，自动化测试的覆盖面需独立复核。',
    }
  }

  if (op === 'progress') {
    ensure(args.length === 2, 'Expected: node guard.cjs progress FILE <text> <next>')
    state.progress = nonEmpty(args[0], 'text')
    state.next = nonEmpty(args[1], 'next')
    state.changes.push({ op: 'progress', at })
  } else if (op === 'hold') {
    ensure(args.length === 1, 'Expected: node guard.cjs hold FILE <reason>')
    state.hold = nonEmpty(args[0], 'reason')
    state.changes.push({ op: 'hold', at })
  } else if (op === 'resume') {
    ensure(args.length === 0, 'Expected: node guard.cjs resume FILE')
    delete state.hold
    state.changes.push({ op: 'resume', at })
  } else if (op === 'reject') {
    ensure(args.length === 2, 'Expected: node guard.cjs reject FILE <option> <reason>')
    addRejected(state, args[0], nonEmpty(args[1], 'reason'))
    state.changes.push({ op: 'reject', at })
  } else if (op === 'add') {
    ensure(args.length >= 2 && args.length <= 3, 'Expected: node guard.cjs add FILE <id> <text> [source]')
    const id = validId(args[0])
    const text = nonEmpty(args[1], 'text')
    const source = args[2] !== undefined ? nonEmpty(args[2], 'source') : 'user'
    ensure(!byId.has(id), 'Duplicate ID: ' + id)
    state.requirements.push({ id, text, source, status: 'active', evidence: '' })
    state.changes.push({ op: 'add', id, at })
  } else if (op === 'replace') {
    ensure(args.length >= 3 && args.length <= 4, 'Expected: node guard.cjs replace FILE <oldId> <newId> <text> [source]')
    const oldId = validId(args[0])
    const newId = validId(args[1])
    const text = nonEmpty(args[2], 'text')
    const source = args[3] !== undefined ? nonEmpty(args[3], 'source') : 'user'
    const current = byId.get(oldId)
    ensure(current?.status === 'active', 'No active requirement: ' + oldId)
    ensure(!byId.has(newId), 'Duplicate ID: ' + newId)
    current.status = 'superseded'
    current.replacedBy = newId
    state.requirements.push({ id: newId, text, source, status: 'active', evidence: '', ...scopeOf({}, state.phase, current) })
    state.changes.push({ op: 'replace', oldId, newId, at })
  } else if (op === 'revoke') {
    ensure(args.length === 2, 'Expected: node guard.cjs revoke FILE <id> <reason>')
    const id = validId(args[0])
    const reason = nonEmpty(args[1], 'reason')
    const current = byId.get(id)
    ensure(current?.status === 'active', 'No active requirement: ' + id)
    current.status = 'revoked'
    current.reason = reason
    state.changes.push({ op: 'revoke', id, at })
  } else if (op === 'reopen') {
    ensure(args.length === 2, 'Expected: node guard.cjs reopen FILE <id> <reason>')
    const id = validId(args[0])
    nonEmpty(args[1], 'reason')
    const current = byId.get(id)
    ensure(current?.status === 'active', 'No active requirement: ' + id)
    delete current.review
    delete current.check
    delete current.binding
    delete current.stale
    current.evidence = ''
    state.changes.push({ op: 'reopen', id, at })
  } else if (op === 'verify') {
    const parsed = parseVerifyArgs(args)
    const active = activeRules(state, cwd)
    let targets
    if (parsed.all) {
      const pending = active.filter(r => !r.evidence).map(r => byId.get(r.id))
      targets = pending.length ? pending : active.filter(r => !r.review).map(r => byId.get(r.id))
      ensure(targets.length > 0, 'No active requirements to verify')
    } else {
      targets = parsed.ids.map(id => {
        const current = byId.get(id)
        ensure(current?.status === 'active', 'No active requirement: ' + id)
        return current
      })
    }
    validateCoverage(targets, parsed.mode)
    for (const target of targets) {
      ensure(!target.review, 'Use verify-review or explicitly reopen the requirement')
    }
    if (parsed.mode === 'cmd') {
      const check = runCommandCheck(parsed.cmd, cwd)
      for (const target of targets) {
        target.check = check
        target.evidence = `cmd[exit=0]: ${check.cmd}${parsed.note ? ' | ' + parsed.note : ''}`
      }
      delete state.hold
      state.changes.push({ op: 'verify', ids: targets.map(t => t.id), mode: 'cmd', at })
    } else {
      for (const target of targets) {
        delete target.check
        target.evidence = parsed.evidence
      }
      delete state.hold
      state.changes.push({ op: 'verify', ids: targets.map(t => t.id), mode: 'manual', at })
    }
    for (const target of targets) bindEvidence(target)
  } else if (op === 'verify-review') {
    ensure(args.length === 2, 'Expected: node guard.cjs verify-review FILE <id> <caseId>')
    const id = validId(args[0])
    const caseId = nonEmpty(args[1], 'caseId')
    ensure(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(caseId), 'Invalid review case ID')
    const current = byId.get(id)
    ensure(current?.status === 'active', 'No active requirement: ' + id)
    const stamp = bindReview(caseId)
    delete current.check
    current.review = { id: caseId, stamp }
    current.evidence = 'failure-review/' + caseId
    bindEvidence(current)
    delete state.hold
    state.changes.push({ op: 'verify-review', id, caseId, at })
  }

  writeAtomic(file, state)
  const activeCount = state.requirements.filter(r => r.status === 'active').length
  const warning = ['add', 'replace'].includes(op) ? warningFor(activeCount) : undefined
  return { op, saved: true, ...(warning ? { warning } : {}) }
}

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
  if ((op === 'audit' || op === 'close') && !result.ok) process.exitCode = 1
}

module.exports = { load, execute, activeRules, coverage, validateEvidence, MAX_RECOMMENDED_RULES }
if (require.main === module) {
  try { main(process.argv.slice(2)) } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}

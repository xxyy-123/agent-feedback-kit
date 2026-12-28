#!/usr/bin/env node
'use strict'

// No stored command is replayed. Only this invocation's explicit file list
// (or --discover for the local node:test suite) is permitted to run.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { run } = require('node:test')

const usage = [
  'review.cjs plan <type|static|behavior|contract|operation|build|convention> <once|repeat> <key> [check-files... | --empty]',
  'review.cjs red <id> <test-file> <test-name> <source...>',
  'review.cjs green <id> <test-file>',
  'review.cjs suite <id> --discover | <test-file...>',
  'review.cjs audit <id>',
  'Run at the project root. Only run trusted local tests.',
].join('\n')
const stages = ['red', 'green', 'suite']
const digest = data => createHash('sha256').update(data).digest('hex')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function check(ok, message) {
  if (!ok) throw new Error(message)
}

function local(file, directory = false) {
  check(typeof file === 'string' && file.trim(), 'Expected a path')
  const name = path.relative(process.cwd(), path.resolve(file))
  check(name && name !== '..' && !name.startsWith('..' + path.sep) && !path.isAbsolute(name),
    'Path must be inside the project')
  let current = '.'
  for (const part of name.split(path.sep)) {
    current = path.join(current, part)
    check(!fs.lstatSync(current).isSymbolicLink(), 'Links are not supported in evidence paths')
  }
  const stat = fs.statSync(name)
  check(directory ? stat.isDirectory() : stat.isFile(), 'Unexpected path type')
  return name
}

// Planning never changes a project, executes checks or certifies coverage.
// Restrict search to files the caller has identified as relevant.
const routes = new Map([
  ['type', 'type-check'], ['static', 'lint'], ['behavior', 'unit-test'],
  ['contract', 'contract-test'], ['operation', 'hook'], ['build', 'ci'],
  ['convention', 'AGENTS.md'],
])

function plan(kind, scope, key, ...files) {
  check(routes.has(kind) && ['once', 'repeat'].includes(scope), usage)
  check(typeof key === 'string' && key.trim() && key === key.trim() &&
    key.length <= 160 && !/[\x00-\x1f]/.test(key), 'Expected a short stable check key')
  if (scope === 'once') return { action: 'task-only', route: null, key }
  const route = routes.get(kind)
  if (!files.length) return { action: 'inspect', route, key }
  if (files.length === 1 && files[0] === '--empty') files = []
  const scanned = [...new Set(files.map(file => local(file)))]
  const matches = []
  // A literal identifier or complete test title, not a caller-supplied regexp.
  const literal = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp('(?<![\\p{L}\\p{N}_.-])' + literal + '(?![\\p{L}\\p{N}_.-])', 'u')
  for (const file of scanned) {
    const text = fs.readFileSync(file, 'utf8')
    check(!text.includes('\0') && !text.includes('\uFFFD'), 'Expected UTF-8 check files')
    const line = text.split(/\r?\n/).findIndex(value => pattern.test(value))
    if (line >= 0) matches.push({ file, line: line + 1 })
  }
  const action = matches.length ? 'review-existing' : kind === 'convention' ? 'manual-review' : 'candidate'
  return { action, route, key, scanned, matches }
}

function directory(id, create) {
  check(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id || ''), 'Expected a short case ID')
  let folder = '.'
  for (const part of ['work', 'failure-review', id]) {
    folder = path.join(folder, part)
    if (create && !fs.existsSync(folder)) fs.mkdirSync(folder)
    local(folder, true)
  }
  return folder
}

function snapshot(files) {
  return files.map(file => {
    const name = local(file)
    return [name, digest(fs.readFileSync(name))]
  })
}

function assertFresh(files) {
  check(Array.isArray(files) && files.length && same(snapshot(files.map(pair => pair[0])), files),
    'Stale evidence: tracked file changed')
}

// Require an actual Node assertion from the named test, not just exit 1.
// Reject file-level loader failures, todo, skips and extra failures.
async function runChecks(files, testFile, name) {
  const options = { timeout: 30000, concurrency: 1 }
  if (files) options.files = files.map(file => path.resolve(file))
  const counts = { passed: 0, failed: 0, controls: 0, target: 0 }
  const seen = new Set()
  let outcome
  let invalid = false
  for await (const { type, data } of run(options)) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    if (data.skip || data.todo || !data.file) {
      invalid = true
      continue
    }
    const file = local(data.file)
    seen.add(file)
    if (data.details?.type === 'suite') {
      if (type === 'test:fail') invalid = true
      continue
    }
    const passed = type === 'test:pass'
    counts[passed ? 'passed' : 'failed']++
    if (file !== testFile || data.nesting !== 0) continue
    if (data.name !== name) {
      if (passed) counts.controls++
      continue
    }
    counts.target++
    const err = data.details?.error
    const cause = err?.cause
    const stack = cause?.stack || ''
    const source = path.resolve(file)
    const atTest = stack.includes(source + ':') || stack.includes(pathToFileURL(source).href + ':')
    outcome = passed ? 'pass'
      : err?.failureType === 'testCodeFailure' && cause?.code === 'ERR_ASSERTION' && atTest
        ? 'assertion' : 'error'
  }
  check(!invalid, 'Skipped, todo or invalid test events')
  check(counts.target === 1, 'Expected exactly one named top-level test in the target file')
  check(counts.controls > 0, 'Include a passing top-level control in the target file')
  return { counts, outcome, files: [...seen].sort() }
}

function validate(record, stage, prior) {
  const { counts, outcome, target, source, tests } = record
  check(record.version === 1 && record.stage === stage && record.node === process.version,
    'Incompatible evidence or Node version')
  check(typeof target?.name === 'string' && target.name.trim() &&
    tests.some(([file]) => file === target.file) && source.length, 'Missing tracked files')
  check(counts.target === 1 && counts.controls > 0 && counts.passed >= counts.controls,
    'Missing target or control')
  check(outcome === (stage === 'red' ? 'assertion' : 'pass') && counts.failed === (stage === 'red' ? 1 : 0),
    stage === 'red' ? 'Expected only the named assertion to fail' : 'Expected all tests to pass')
  if (prior) {
    check(same(target, prior.target) && record.previous === digest(JSON.stringify(prior)),
      'Mismatched evidence chain')
    check(same(source.map(p => p[0]), prior.source.map(p => p[0])), 'Changed source list')
    check(stage === 'green' ? !same(source, prior.source) : same(source, prior.source),
      'Expected changed source at green and unchanged source at suite')
  }
  assertFresh(tests)
}

async function main([op, id, ...args]) {
  if (op === '--help') return console.log(usage)
  if (op === 'plan') return console.log(JSON.stringify(plan(id, ...args)))
  check(stages.includes(op) || op === 'audit', usage)
  const folder = directory(id, op === 'red')
  let prior
  for (const stage of stages) {
    const file = path.join(folder, stage + '.json')
    if (stage !== op) {
      check(fs.existsSync(file), 'Missing evidence: ' + stage)
      const record = JSON.parse(fs.readFileSync(local(file), 'utf8'))
      validate(record, stage, prior)
      prior = record
      continue
    }
    check(!fs.existsSync(file), 'Receipt already exists. Use a new case ID.')
    let target = prior?.target
    let files
    let source
    if (op === 'red') {
      check(args.length >= 3 && args[1].trim(), usage)
      target = { file: local(args[0]), name: args[1] }
      source = snapshot(args.slice(2))
      check(source.every(([name]) => name !== target.file), 'Separate test and production files')
      files = [target.file]
    } else {
      source = snapshot(prior.source.map(pair => pair[0]))
      if (op === 'green') {
        check(args.length === 1 && local(args[0]) === target.file, 'Repeat the same test file')
        check(!same(source, prior.source), 'Production source unchanged')
        files = [target.file]
      } else {
        assertFresh(prior.source)
        check(args.length, usage)
        if (!(args.length === 1 && args[0] === '--discover')) {
          files = args.map(file => local(file))
          check(files.includes(target.file), 'Suite omits the target file')
        }
      }
    }
    const before = snapshot(files || [target.file])
    // Node 20 falls back to process.argv when run() discovers tests.
    // Keep this CLI's arguments out of the child test selection.
    const saved = process.argv
    let result
    try {
      process.argv = saved.slice(0, 1)
      result = await runChecks(files, target.file, target.name)
    } finally { process.argv = saved }
    assertFresh(source)
    assertFresh(before)
    if (files) check(files.every(file => result.files.includes(file)), 'Test file did not emit an event')
    const record = {
      version: 1, stage, node: process.version, time: new Date().toISOString(), target,
      previous: prior ? digest(JSON.stringify(prior)) : null,
      source, tests: snapshot(result.files), counts: result.counts, outcome: result.outcome,
      mode: files ? 'files' : 'discover',
    }
    validate(record, stage, prior)
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return console.log(JSON.stringify({ stage, receipt: file, outcome: result.outcome, ...result.counts }))
  }
  check(!args.length, usage)
  assertFresh(prior.source)
  console.log(JSON.stringify({ ok: true, id, stages, mode: prior.mode, target: prior.target, counts: prior.counts }))
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})

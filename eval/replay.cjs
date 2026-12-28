'use strict'
// Treat recorded answers as data only. Tests are fixed trusted source.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'afk-replay-'))
const reviewer = path.resolve(__dirname, '../skills/failure-review/scripts/review.cjs')
const candidate = require('./pilot.json').find(r => r.arm==='tests' && r.task==='recurrence')
const corrected = require('./correction.json')
const test = 'contract.test.cjs'
const write = data => fs.writeFileSync(path.join(root,'request.json'), JSON.stringify(data))
function check(stage, ok, ...args){
  const r = spawnSync(process.execPath, [reviewer, stage, 'request', ...args], {cwd:root,encoding:'utf8'})
  assert.equal(r.status,ok?0:1,r.stderr)
  if(ok) console.log(r.stdout.trim())
  else assert.match(r.stderr,/Stale evidence/)
}
try {
  fs.writeFileSync(path.join(root,test),`const test=require('node:test')
const assert=require('node:assert/strict')
const body=require('./request.json')
test('second page',()=>assert.equal(body.page,2))
test('retain contract',()=>assert.deepEqual(body,{paid:null,currency:'JPY',limit:17,archive:'X9',page:2}))
`)
  write(JSON.parse(candidate.answer))
  check('red',true,test,'retain contract','request.json')
  write(corrected)
  check('green',true,test)
  check('suite',true,'--discover')
  check('audit',true)
  write(JSON.parse(candidate.answer))
  check('audit',false)
  console.log('Reverted output invalidates old evidence')
} finally {fs.rmSync(root,{recursive:true,force:true})}

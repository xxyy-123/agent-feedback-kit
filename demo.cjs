'use strict'
const {spawnSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'feedback-demo-'))
const file = path.join(dir, 'STATE.json')
const state = require('./examples/orders.json')
const save = () => fs.writeFileSync(file, JSON.stringify(state))
function run(args, code = 0, input = '') {
  const result = spawnSync(process.execPath, args, {cwd:__dirname, input, encoding:'utf8'})
  assert.equal(result.status, code, result.stderr)
  return result.stdout.trim()
}
try {
  const finish = ['skills/context-checkpoint/scripts/state.cjs','finish',file]
  save()
  console.log('1 / 交付前',run(finish,1))
  const event = JSON.stringify({hook_event_name:'SessionStart',source:'compact'})
  const context = JSON.parse(run(['feedback.cjs','hook',file],0,event))
  console.log('2 / 模拟压缩恢复\n'+context.hookSpecificOutput.additionalContext)
  Object.assign(state.checks[1], {status:'passed',evidence:'演示数据：模拟窄屏检查通过'})
  save()
  console.log('3 / 补齐模拟证据',run(finish))
  for (const [id, outcome] of [['A','reject'],['A','pass'],['B','change'],['B','pass']])
    run(['feedback.cjs','record',dir,id,outcome],0,'分页回归')
  const stats = JSON.parse(run(['feedback.cjs','stats',dir]))
  assert.equal(stats.firstPassPercent,50)
  console.log('4 / 模拟首次验收',stats.passed+'/'+stats.reviewed,'通过，返工后通过不算首过')
} finally {
  fs.rmSync(dir,{recursive:true,force:true})
}

'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'summary-'))
const kit = path.resolve(__dirname,'..')
const event = {cwd:root,session_id:'demo',hook_event_name:'SessionStart',source:'compact'}
const file = path.join(root,'work/tasks/guard-demo/intent.json')
const marker = '禁止修改数据库'
function run(script,args){
  return JSON.parse(require('node:child_process').execFileSync(process.execPath,
    [path.join(kit,script),...args],{input:JSON.stringify(event),encoding:'utf8'}))
}
function guard(op,...args){return run('skills/context-guard/scripts/guard.cjs',[op,file,...args])}
try {
  const old = path.join(root,'state.json')
  const sample = require('../examples/orders.json')
  for(const size of [50,400,1000,2000]){
    const prefix='甲'.repeat(size)
    for(const split of [true,false]){
      fs.writeFileSync(old,JSON.stringify({...sample,constraints:split?[prefix,marker]:[prefix+marker]}))
      const legacy=run('feedback.cjs',['hook',old]).hookSpecificOutput.additionalContext
      assert.ok(JSON.parse(fs.readFileSync(old)).constraints.join("").includes(marker))
      if(fs.existsSync(file)) fs.unlinkSync(file)
      guard('init')
      guard('add','A',split?prefix:prefix+marker)
      if(split)guard('add','B',marker)
      const current=run('skills/context-guard/scripts/hook.cjs',[]).hookSpecificOutput.additionalContext
      const full=guard('restore').requirements.some(r=>r.text.includes(marker))
      assert.ok(full)
      assert.equal(legacy.includes(marker),size===50)
      assert.equal(current.includes(marker),split||size<1700)
      console.log({size,split,legacy:legacy.includes(marker),current:current.includes(marker),full})
    }
  }
} finally {fs.rmSync(root,{recursive:true,force:true})}

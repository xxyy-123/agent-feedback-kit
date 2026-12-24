'use strict'
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'guard-demo-'))
const file=path.join(root,'intent.json')
function run(op,...args){
  const r=require('node:child_process').spawnSync(process.execPath,[path.join(__dirname,'skills/context-guard/scripts/guard.cjs'),op,file,...args],{encoding:'utf8'})
  assert.equal(r.status,op==='audit'?1:0,r.stderr)
  return JSON.parse(r.stdout)
}
try {
  run('init')
  run('add','R1','不要改数据库','第一轮')
  run('add','R2','不要用组件库','第一轮')
  console.log('追问未改变要求',run('restore').requirements.map(r=>r.text))
  run('replace','R2','R3','只允许现成的表格组件，其他组件自己写','用户纠正')
  run('verify','R3','演示：已核对依赖清单')
  const active=run('restore').requirements
  assert.deepEqual(active.map(r=>r.id),['R1','R3'])
  console.log('恢复后的有效要求',active)
  const result=run('audit')
  assert.deepEqual(result.pending,['R1'])
  console.log('还需要验收',result.pending,'不要改数据库')
} finally {fs.rmSync(root,{recursive:true,force:true})}

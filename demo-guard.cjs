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
  console.log('离线示例 · 操作已预设，未调用模型，未压缩真实会话。')
  console.log('追问示例「为什么不用现成的表格组件？」仅执行 restore，读取当前清单。')
  const initial=run('restore').requirements
  assert.deepEqual(initial.map(r=>r.id),['R1','R2'])
  console.log(initial.map(r=>r.text))
  console.log('明确纠正后，脚本执行 replace，将 R2 替换为 R3。')
  run('replace','R2','R3','只允许现成的表格组件，其他组件自己写','用户纠正')
  run('verify','R3','模拟证据，未检查真实依赖')
  const active=run('restore').requirements
  assert.deepEqual(active.map(r=>r.id),['R1','R3'])
  console.log('恢复后的有效要求',active)
  const result=run('audit')
  assert.deepEqual(result.pending,['R1'])
  console.log('还需要验收',result.pending,'不要改数据库')
} finally {fs.rmSync(root,{recursive:true,force:true})}

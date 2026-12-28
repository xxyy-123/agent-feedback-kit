process.chdir(__dirname)
const fs=require('fs'),assert=require('assert/strict')
const temp = fs.mkdtempSync(require('path').join(require('os').tmpdir(),'kit-'))
const file = require('path').join(temp, '中文 空格', 'STATE.json')
process.on('exit',()=>fs.rmSync(temp,{recursive:true,force:true}))
let count=0
function run(op,code,s){
 if(s)fs.writeFileSync(file,'\uFEFF'+JSON.stringify(s))
 const r=require('child_process').spawnSync(process.execPath,['skills/context-checkpoint/scripts/state.cjs',op,file])
 assert.equal(r.status,code,r.stderr.toString());count++
}
run('init',0)
const s=JSON.parse(fs.readFileSync(file))
run('check',2)
Object.assign(s,{goal:'分页',progress:'已实现',next:'验收'})
const c=s.checks[0];c.requirement='保留筛选'
run('check',0,s);run('init',2);assert.equal(JSON.parse(fs.readFileSync(file,'utf8').slice(1)).goal,'分页')
run('finish',1)
for(const status of ['failed','blocked'])run('finish',1,{...s,checks:[{...c,status,evidence:'未通过'}]})
c.status='passed';run('finish',2,s)
c.evidence='node --test 通过 2 项'
run('finish',0,s)
for(const checks of [[],[c,c],[{...c,status:'other'}],[{...c,evidence:' '} ]])run('finish',2,{...s,checks})
run('finish',1,{...s,checks:[c,{...c,id:'A2',status:'pending'}]})
console.log(count,'checks passed')

const path = require('node:path')
const project = path.dirname(file)
function install(host, expected) {
  const result = require('node:child_process').spawnSync(process.execPath, ['install.cjs', host, project])
  assert.equal(result.status, expected, result.stderr.toString())
}
for (const host of ['codex', 'dsh', 'claude', 'claude']) {
  install(host, 0)
  if(host==='codex') assert.ok(fs.existsSync(path.join(project,'.agents/skills/context-guard/scripts/guard.cjs')))
  const base = path.join(project, host === 'claude' ? '.claude' : '.agents', 'skills')
  for (const entry of ['failure-review/SKILL.md', 'failure-review/scripts/review.cjs', 'context-checkpoint/SKILL.md', 'context-checkpoint/scripts/state.cjs']) {
    assert.deepEqual(fs.readFileSync(path.join(base, entry)), fs.readFileSync(path.join('skills', entry)))
  }
}
const local = path.join(project, '.agents/skills/failure-review/SKILL.md')
fs.writeFileSync(local, 'local edits')
install('dsh', 1)
assert.equal(fs.readFileSync(local, 'utf8'), 'local edits')
install('unknown', 1)
console.log('Installation, repeat install and conflict checks passed')
function feedback(args,input='') {
  const r=require('node:child_process').spawnSync(process.execPath,['feedback.cjs',...args],{input,encoding:'utf8'})
  assert.equal(r.status,0,r.stderr)
  return JSON.parse(r.stdout)
}
const hook=(event,active=false)=>feedback(['hook',file], JSON.stringify({hook_event_name:event,stop_hook_active:active,source:'compact'}))
assert.match(hook('SessionStart').hookSpecificOutput.additionalContext,/保留筛选/)
assert.equal(hook('Stop').decision,'block')
assert.deepEqual(hook('Stop',true),{})
fs.writeFileSync(file,JSON.stringify(s))
assert.deepEqual(hook('Stop'),{})
fs.writeFileSync(file,JSON.stringify({...s,checks:[{...c,status:'blocked'}]}))
assert.ok(hook('Stop').systemMessage)
fs.writeFileSync(file,'{')
assert.ok(hook('SessionStart').systemMessage)
const stats=()=>feedback(['stats',project])
assert.equal(stats().firstPassPercent,null)
const review=(id,outcome,text)=>feedback(['record',project,id,outcome],text)
review('a','change')
review('a','pass')
assert.equal(review('b','reject','回归 PRIVATE').category,'regression')
review('b','pass')
assert.deepEqual(stats(),{reviewed:2,passed:1,rejected:1,firstPassPercent:50,reasons:{regression:1}})
assert.equal(review('c','reject','回归，漏测').category,'unknown')
assert.ok(!fs.readFileSync(path.join(project,'reviews.jsonl'),'utf8').includes('PRIVATE'))
console.log('Recovery, Stop, review metrics and privacy checks passed')
const longState = {...s, progress:'历史'.repeat(2500),checks:[{...c,status:'pending',requirement:'验证窄屏翻页'}]}
fs.writeFileSync(file,JSON.stringify(longState))
const summary=hook('SessionStart').hookSpecificOutput.additionalContext
assert.ok(summary.includes('验证窄屏翻页'),'Missing pending requirement in long checkpoint')
assert.ok(summary.length<=2400)
const preview = require('node:child_process').spawnSync(process.execPath,['install.cjs','claude',path.dirname(project),'--dry-run'])
assert.equal(preview.status,0)
assert.ok(!fs.existsSync(path.join(path.dirname(project),'.claude')))
console.log('Long checkpoints and read-only previews passed')

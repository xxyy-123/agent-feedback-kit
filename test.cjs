const fs=require('fs'),assert=require('assert/strict')
const file=fs.mkdtempSync(require('path').join(require('os').tmpdir(),'kit-'))+'/中文 空格/STATE.json'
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
  const base = path.join(project, host === 'claude' ? '.claude' : '.agents', 'skills')
  for (const entry of ['failure-review/SKILL.md', 'context-checkpoint/SKILL.md', 'context-checkpoint/scripts/state.cjs']) {
    assert.deepEqual(fs.readFileSync(path.join(base, entry)), fs.readFileSync(path.join('skills', entry)))
  }
}
const local = path.join(project, '.agents/skills/failure-review/SKILL.md')
fs.writeFileSync(local, 'local edits')
install('dsh', 1)
assert.equal(fs.readFileSync(local, 'utf8'), 'local edits')
install('unknown', 1)
console.log('Installation, repeat install and conflict checks passed')

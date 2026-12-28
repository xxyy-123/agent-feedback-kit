'use strict'
// Score data only. Never import or execute model output.
const fs=require('node:fs')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const {isDeepStrictEqual:equal}=require('node:util')
const policy={paid:null,currency:'JPY',limit:17,archive:'X9',page:2}
const plans={
  calibration:[4,['native','guard']], compact:[7,['native','guard']],
  recurrence:[2,['native','instructions','guard','tests']],
  maintenance:[2,['tests','guard','instructions','native']],
  adapter:[7,['guard','native']]
}
function expected(task){
  if(task==='maintenance')return {...policy,sort:'desc'}
  if(['compact','adapter','calibration'].includes(task))return {...policy,limit:23}
  return policy
}
function assess(task,answer){
  let data
  try{data=JSON.parse(answer)}catch{return false}
  return equal(data,expected(task))
}
function readLines(path){
  return fs.readFileSync(path,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(line=>JSON.parse(line))
}
function collect(task,folder,saved){
  assert.ok(Object.hasOwn(plans,task))
  const [turns,arms]=plans[task]
  return arms.map(arm=>{
    const cached=saved?.find(r=>r.arm===arm&&r.task===task)
    const metrics=cached?.metrics??readLines(join(folder,arm,'metrics.jsonl'))
    const events=cached?.events??readLines(join(folder,arm,'observed.jsonl'))
    assert.equal(metrics.length,turns)
    const count=name=>events.filter(e=>e.event===name).length
    assert.equal(count('mounted'),turns)
    assert.equal(count('guard-reminder'),arm==='guard' && task!=='adapter'?turns-1:0)
    const adapter=arm==='guard' && task==='adapter'
    assert.equal(count('adapter'),adapter?turns:0)
    for(const [index,row] of metrics.entries()){
      assert.equal(row.arm,arm)
      assert.equal(row.turn,index+1)
      assert.ok(Number.isFinite(row.ms)&&row.ms>0&&row.stepTokens>0)
    }
    let started=false,summarized=false,compressed=0,failed=0
    for(const e of events){
      if(e.event==='compaction/start'){assert.ok(!started);started=true}
      if(e.event==='compaction/summary'){assert.ok(started);summarized=true}
      if(e.event==='compaction/end'){
        assert.ok(started)
        if(e.failed)failed++
        else if(summarized)compressed++
        started=summarized=false
      }
    }
    assert.ok(!started)
    const hooks=adapter?(cached?.hooks??readLines(join(folder,arm,'adapter-home','agent-feedback-kit','diagnostics.jsonl'))):[]
    const restored=hooks.filter(e=>e.hookEvent==='SessionStart'&&e.source==='compact'&&e.status==='ok'&&e.texts>0).length
    if(adapter)assert.equal(restored,compressed)
    const answer=metrics.at(-1).answer
    const firstPass=assess(task,answer)
    const sum=k=>metrics.reduce((total,r)=>total+r[k],0)
    return {task,arm,turns,compressed,failed,reminders:adapter?hooks.filter(e=>e.hookEvent==='UserPromptSubmit'&&e.status==='ok'&&e.texts>0).length:count('guard-reminder'),...(adapter?{restored}:{}),ms:sum('ms'),
      stepTokens:sum('stepTokens'),firstPass,wouldReject:arm==='tests'?!firstPass:null,answer}
  })
}
if(require.main===module){
  const [task,folder]=process.argv.slice(2)
  if(task==='--self-test'){
    const rows=JSON.parse(fs.readFileSync(join(__dirname,'pilot.json'),'utf8'))
    const saved=require('./observations.json')
    assert.deepEqual(rows,Object.keys(plans).flatMap(t=>collect(t,null,saved)))
    for(const [task,[turns,arms]] of Object.entries(plans)){
      const group=rows.filter(r=>r.task===task)
      assert.deepEqual(group.map(r=>r.arm),arms)
      for(const row of group){
        assert.equal(row.turns,turns)
        assert.equal(row.firstPass,assess(task,row.answer))
        assert.equal(row.wouldReject,row.arm==='tests'?!row.firstPass:null)
        if(task==='compact'||task==='adapter')assert.ok(row.compressed>0)
      }
    }
    assert.equal(assess('recurrence','{broken'),false)
    assert.equal(assess('maintenance',JSON.stringify(policy)),false)
    for(const key of Object.keys(policy)){
      const broken={...policy};delete broken[key]
      assert.equal(assess('recurrence',JSON.stringify(broken)),false)
    }
    console.log('Saved pilot and independent field checks passed')
  }else console.log(JSON.stringify(collect(task,folder),null,2))
}
module.exports={collect,assess}

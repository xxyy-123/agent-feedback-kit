'use strict'
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const {tasks,spec,grade}=require('./matrix.cjs')
const out=path.join(__dirname,'matrix-results.json')
const same=require('node:util').isDeepStrictEqual
const sum=(rows,key)=>rows.reduce((n,r)=>n+Number(r[key]),0)
function parse(t){
  try{return JSON.parse(t.answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''))}
  catch{return null}
}
function collect(root,i,arm,rep){
  const folder=path.join(root,[i,arm,rep].join('-'))
  const read=f=>fs.readFileSync(path.join(folder,f),'utf8')
  const score=JSON.parse(read('score.json'))
  const turns=JSON.parse(read('turns.json'))
  const n=i>=8?7:3
  const events=read('observed.jsonl').trim().split(/\r?\n/).map(s=>JSON.parse(s))
  assert.equal(turns.length,n+score.retries)
  assert.equal(events.filter(e=>e.event==='mounted').length,turns.length)
  let active=false,summary=false,compressed=0,failed=0
  for(const e of events){
    if(e.event==='compaction/start'){assert.ok(!active);active=true;summary=false}
    if(e.event==='compaction/summary'){assert.ok(active);summary=true}
    if(e.event==='compaction/end'){
      assert.ok(active);active=false
      if(e.failed)failed++
      else {assert.ok(summary);compressed++}
    }
  }
  assert.ok(!active)
  assert.equal(score.compactions,compressed)
  assert.equal(score.reminders,events.filter(e=>e.event==='guard-reminder').length)
  const notes='CD'.includes(arm)?turns.slice(0,2).map(parse):[]
  const row={i,arm,rep,notes,first:parse(turns[n-1]),correction:score.retries?parse(turns.at(-1)):null,
    stepTokens:turns.map(t=>t.tokens),reminders:score.reminders,compressed,failed}
  // Restrict exported fields to the synthetic fixture vocabulary.
  const {expected,original,alt}=spec(i)
  const values=[...Object.values(original),...Object.values(expected),alt]
  for(const data of [...notes,row.first,row.correction])if(data!==null){
    assert.ok(typeof data==='object'&&!Array.isArray(data))
    for(const [k,v] of Object.entries(data))assert.ok(Object.hasOwn(expected,k)&&values.includes(v),'Review synthetic values locally: '+[i,arm,rep])
  }
  for(const [key,value] of Object.entries(metrics(row)))if(Object.hasOwn(score,key))assert.equal(score[key],value)
  return row
}
function metrics(r){
  const {i,arm,notes,first,correction,stepTokens}=r
  const n=i>=8?7:3
  const {expected,original,x}=spec(i)
  const g=grade(i,first),retries=Number(arm==='D'&&!g.pass)
  assert.equal(stepTokens.length,n+retries)
  assert.ok(stepTokens.every(t=>Number.isSafeInteger(t)&&t>0))
  assert.equal(notes.length,'CD'.includes(arm)?2:0)
  assert.ok(Number.isInteger(r.reminders)&&r.reminders>=0&&r.reminders<=stepTokens.length)
  if(!notes.length)assert.equal(r.reminders,0)
  else assert.ok(r.reminders>=n-1)
  for(const key of ['compressed','failed'])assert.ok(Number.isSafeInteger(r[key])&&r[key]>=0)
  if(!retries)assert.equal(correction,null)
  const tokens=stepTokens.reduce((n,t)=>n+t,0)
  return {...g,retries,tokens,firstTokens:tokens-(retries?stepTokens.at(-1):0),
    final:retries?grade(i,correction).pass:g.pass,initial:same(notes[0],original),
    update:same(notes[1],{[x]:expected[x]}),lostChange:notes.length>0&&notes[1]?.[x]!==expected[x]}
}
function matrix(source){
  const rows=[]
  for(let rep=0;rep<3;rep++)for(let i=0;i<tasks.length;i++)for(const arm of 'ABCD')rows.push(collect(source,i,arm,rep))
  return rows
}
function summary(rows){
  assert.equal(rows.length,120)
  const ids=new Set()
  for(const r of rows){
    assert.ok(Number.isInteger(r.i)&&tasks[r.i]&&['A','B','C','D'].includes(r.arm)&&[0,1,2].includes(r.rep))
    ids.add([r.i,r.arm,r.rep].join('/'))
  }
  assert.equal(ids.size,120)
  return Array.from('ABCD',arm=>{
    const set=rows.filter(r=>r.arm===arm).map(r=>({...r,...metrics(r)}))
    const keys='pass early adopted missedChange final retries initial update lostChange reminders compressed failed'.split(' ')
    return {arm,...Object.fromEntries(keys.map(k=>[k,sum(set,k)])),sessions:set.filter(r=>r.compressed).length,
      meanTokens:Math.round(sum(set,'tokens')/set.length),firstTokens:Math.round(sum(set,'firstTokens')/set.length)}
  })
}
if(require.main===module){
  const root=process.argv[2]
  const rows=root?matrix(root):JSON.parse(fs.readFileSync(out,'utf8'))
  console.table(summary(rows))
  if(root)fs.writeFileSync(out,'[\n'+rows.map(r=>JSON.stringify(r)).join(',\n')+'\n]\n')
}
module.exports={summary,collect,metrics}

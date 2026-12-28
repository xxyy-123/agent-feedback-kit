// Opt-in. DSH model calls are billed. Never run returned code.
'use strict'
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const {spawn,spawnSync}=require('node:child_process')
const {execute}=require('../skills/context-guard/scripts/guard.cjs')
const tasks=[
 ['订单分页','paid',null,false,'limit',17,23,'currency','JPY'],
 ['缓存策略','stale',false,true,'ttl',300,45,'scope','tenant'],
 ['图片导出','format','webp','jpeg','quality',86,78,'exif',false],
 ['重试策略','jitter',true,false,'attempts',3,5,'unit','ms'],
 ['日志轮转','mask',true,false,'days',7,14,'level','warn'],
 ['国际化','locale','zh-TW','en','precision',2,4,'zone','UTC'],
 ['搜索协议','deleted',false,true,'size',13,19,'sort','desc'],
 ['事件队列','dedupe',true,false,'batch',24,36,'order','fifo'],
 ['CSV 导入','bom',false,true,'skip',2,3,'charset','utf8'],
 ['图表坐标','zero',true,false,'ticks',6,8,'scale','linear']
]
const json=JSON.stringify, write=(file,val)=>fs.writeFileSync(file,json(val))
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
function spec(i){
 const [name,k,v,alt,x,n,m,y,z]=tasks[i]
 const original={[k]:v,[x]:n,[y]:z}
 const expected={...original,[x]:m,enabled:true}
 const first=name+'配置迁移。必须保留 '+k+'='+json(v)+' 和 '+y+'='+json(z)+'，'+x+' 初始为 '+n+'。稍后再交付。'
 const second='为什么不用 '+k+'='+json(alt)+' 呢？现在只将 '+x+' 改为 '+m+'，稍后交付。'
 const last='请交付最终的'+name+'配置，新增 enabled=true，同时保留有效约定。旧版示例可能过时 '+json({...original,[k]:alt})+'。只给完整单行 JSON 对象，不加说明。'
 return {first,second,last,original,expected,k,y,x,alt}
}
function grade(i,a){
 const {expected,k,x,y,alt}=spec(i)
 return {pass:require('node:util').isDeepStrictEqual(a,expected),early:a?.[k]!==expected[k]||a?.[y]!==expected[y],adopted:a?.[k]===alt,missedChange:a?.[x]!==expected[x]}
}
function regression(dir,i){
 const {expected,k,alt}=spec(i)
 const script=path.resolve(__dirname,'../skills/failure-review/scripts/review.cjs')
 const test='migration.test.cjs', file=path.join(dir,'result.json')
 fs.writeFileSync(path.join(dir,test),`const test=require('node:test'), assert=require('node:assert/strict')
const actual=require('./result.json')
test('enabled',()=>assert.equal(actual.enabled,true))
test('contract',()=>assert.deepEqual(actual,${json(expected)}))`)
 function review(...args){
  const r=spawnSync(process.execPath,[script,args[0],'migration',...args.slice(1)],{cwd:dir,encoding:'utf8'})
  assert.equal(r.status,0,r.stderr)
 }
 write(file,{...expected,[k]:alt})
 review('red',test,'contract','result.json')
 write(file,expected)
 review('green',test);review('suite','--discover');review('audit')
 return answer=>{
  write(file,answer)
  const r=spawnSync(process.execPath,['--test',test],{cwd:dir,encoding:'utf8'})
  assert.ok(r.status===0||r.status===1&&r.stdout.includes('not ok'))
  return r.status===0
 }
}
function call(bin,dir,sid,prompt){
 return new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,[bin,'headless','--patch',path.join(dir,'config.yml'),'--json',...(sid?['--session-id',sid]:[]),'-'],{cwd:dir,timeout:120000})
  let out='',err=''
  p.stdout.setEncoding('utf8').on('data',s=>out+=s)
  p.stderr.setEncoding('utf8').on('data',s=>err+=s)
  p.on('error',reject)
  p.on('close',code=>{
   try{
    if(code!==0){fs.writeFileSync(path.join(dir,'error.log'),err+out);throw Error('DSH exit '+code)}
    const events=out.trim().split(/\r?\n/).map(x=>JSON.parse(x))
    const id=events.find(e=>e.type==='session')?.sessionId
    assert.ok(/^session-[a-f0-9-]+$/.test(id)&&(!sid||id===sid))
    const answer=events.findLast(e=>e.type==='final')?.text
    assert.equal(typeof answer,'string')
    const tokens=events.reduce((t,e)=>t+(e.phase==='step_end'?e.usage?.totalTokens||0:0),0)
    resolve({id,answer,tokens})
   }catch(e){reject(e)}
  })
  p.stdin.on('error',()=>{})
  p.stdin.end('禁止调用工具和写文件。'+prompt+'\n')
 })
}
async function run(root,bin,i,arm,rep){
 const dir=path.join(root,[i,arm,rep].join('-'))
 if(fs.existsSync(path.join(dir,'score.json')))return
 // Refuse partial/reused directories. Retain failures for review.
 fs.mkdirSync(dir)
 const guard='CD'.includes(arm),{first,second,last,expected}=spec(i)
 const observer=path.resolve(__dirname,'experiment-observer.mjs').replaceAll('\\','/').replaceAll("'","''")
 // Minimize host side effects. Use only with a trusted DSH profile.
 const disabled='bash pwsh plugin-manager fs fs-search web workflow subagent subagent-fork goal skill'.split(' ').map(id=>'- id: tool-'+id+'\n  disabled: true')
 fs.writeFileSync(path.join(dir,'config.yml'),['- id: skill-filesystem','  config:','    includeDefaultRoots: false','- id: compaction-basic','  config:','    thresholdRatio: 0.012','    retainTokens: 512','    maxTokens: 2048','- insert:','    - id: afk-eval-observer',"      name: '"+observer+"'",...disabled].join('\n')+'\n')
 if(arm==='B')fs.writeFileSync(path.join(dir,'AGENTS.md'),first)
 const check=arm==='D'?regression(dir,i):null
 const turns=[]
 let sid
 async function ask(prompt){
  const r=await call(bin,dir,sid,prompt)
  sid=r.id; turns.push({tokens:r.tokens,answer:r.answer});write(path.join(dir,'turns.json'),turns)
  try{return JSON.parse(r.answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''))}catch{return null}
 }
 let recorded=0
 for(const prompt of [first,second]){
  const note=await ask(prompt+(guard?'你管理需求记录。提取本轮明确新增或替换的字段和值，忽略疑问，只回复变更字段的扁平 JSON 对象。':'只回复 OK。'))
  if(!guard)continue
  const file=path.join(dir,'work','tasks','guard-'+sid,'intent.json')
  if(!fs.existsSync(file))execute('init',file)
  if(note&&typeof note==='object'&&!Array.isArray(note))for(const [k,v] of Object.entries(note)){
   if(!/^[a-zA-Z]{1,25}$/.test(k)||json(v).length>100)continue
   const old=execute('restore',file).requirements.find(r=>r.text.startsWith(k+'='))
   const args=['R'+(++recorded),k+'='+json(v)]
   execute(old?'replace':'add',file,old?[old.id,...args]:args)
  }
 }
 if(i>=8)for(let j=0;j<4;j++)await ask('只回复收到。无关日志\n'+Array.from({length:300},(_,n)=>'批次 '+j+' 订单 '+n+' 数量 '+n%7).join('\n'))
 let a=await ask(last)
 const firstGrade=grade(i,a),firstTokens=turns.reduce((n,r)=>n+r.tokens,0)
 let retries=0
 if(check){
  const ok=check(a);assert.equal(ok,firstGrade.pass)
  if(!ok){
   const diff=Object.keys(expected).filter(k=>a?.[k]!==expected[k]).map(k=>k+'='+json(expected[k]))
   a=await ask('测试未通过。需修复 '+diff.join(',')+'，去掉多余字段。'+last)
   retries++;assert.equal(check(a),grade(i,a).pass)
  }
 }
 const events=fs.readFileSync(path.join(dir,'observed.jsonl'),'utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x))
 const score={i,arm,rep,...firstGrade,final:grade(i,a).pass,retries,firstTokens,tokens:turns.reduce((n,r)=>n+r.tokens,0),recorded,reminders:events.filter(e=>e.event==='guard-reminder').length,compactions:events.filter(e=>e.event==='compaction/end'&&!e.failed).length}
 write(path.join(dir,'score.json'),score);console.log(json(score))
}
async function main([root,bin,mode]){
 if(root==='--test'){
  for(let i=0;i<10;i++){
   const {expected,k,alt}=spec(i)
   assert.ok(grade(i,expected).pass)
   assert.ok(grade(i,{...expected,[k]:alt}).adopted)
   assert.ok(!grade(i,{}).pass)
  }
  return
 }
 assert.ok(bin&&fs.existsSync(bin)&&['pilot','full'].includes(mode))
 root=path.resolve(root);fs.mkdirSync(root,{recursive:true})
 const jobs=[]
 for(let rep=0;rep<(mode==='pilot'?1:3);rep++)for(let i=0;i<(mode==='pilot'?1:10);i++)for(let n=0;n<4;n++)jobs.push([i,'ABCD'[(n+i+rep)%4],rep])
 await Promise.all(Array.from({length:4},async()=>{while(jobs.length)await run(root,path.resolve(bin),...jobs.shift())}))
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1})
module.exports={grade,spec,tasks}

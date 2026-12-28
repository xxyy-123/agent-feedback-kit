// Compare only trusted local checkouts. No model calls or global configuration changes.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve,join } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { makeContext,fakeAgent,runtimeMessage } from '../adapters/dsh/test/helpers.mjs'
const root=fileURLToPath(new URL('../',import.meta.url))
const baseline=process.argv[2]
assert.ok(baseline, 'node eval/performance.mjs <trusted checkout of 98ba57b>')
const dir=fs.mkdtempSync(join(tmpdir(),'guard-perf-'))
const original=process.env.DSH_HOME
process.env.DSH_HOME=dir
const require=createRequire(import.meta.url)
const {execute}=require('../skills/context-guard/scripts/guard.cjs')
const file=join(dir,'work/tasks/guard-load/intent.json')
const results={node:process.version,platform:process.platform,baseline:'98ba57b',samples:25,rows:[]}
const dispose=[]
async function scenario(path) {
  const {apply}=await import(pathToFileURL(join(path,'adapters/dsh/host.js')))
  const {handle}=require(join(path,'skills/context-guard/scripts/hook.cjs'))
  const {ctx,handlers}=makeContext()
  apply(ctx)
  dispose.push(handlers.get('dispose')[0])
  const agent=fakeAgent('idle',dir)
  const step=handlers.get('agent/pre-step')[0]
  const cases={}
  for (const size of [1,256,4096,16384]){
    const messages=Array.from({length:size},(_,i)=>runtimeMessage(String(i),'work'))
    cases['dsh-idle-'+size]=async()=>{
      const result=await step({agent,messages,turn:1,step:1},async()=>({kind:'enter',messages}))
      assert.equal(result.messages.length,size)
    }
  }
  for(const event of ['Stop','UserPromptSubmit']){
    const payload={cwd:dir,session_id:'load',hook_event_name:event,stop_hook_active:true}
    cases[event]=()=>handle(payload)
  }
  return cases
}
try{
  fs.writeFileSync(join(dir,'agent-feedback-kit.json'),JSON.stringify({autoStart:false,diagnostics:false}))
  execute('init',file)
  for(let i=0;i<100;i++)execute('add',file,['R'+i,'保留付款筛选条件 '+i])
  const versions=[await scenario(resolve(baseline)),await scenario(root)]
  for(const name of Object.keys(versions[0])){
    assert.deepEqual(await versions[0][name](),await versions[1][name]())
    const runs=[[],[]]
    const reps=name==='Stop'?50:1
    for(let i=-5;i<results.samples;i++){
      for(const arm of i%2?[1,0]:[0,1]){
        const start=performance.now()
        for(let k=0;k<reps;k++)await versions[arm][name]()
        if(i>=0)runs[arm].push((performance.now()-start)/reps)
      }
    }
    const [before,after]=runs.map(samples=>{
      samples.sort((a,b)=>a-b)
      return {medianMs:samples[12],p95Ms:samples[23]}
    })
    results.rows.push({name,before,after,ratio:before.medianMs/after.medianMs})
  }
  console.log(JSON.stringify(results,null,2))
} finally {
  for(const close of dispose)close()
  if(original===undefined)delete process.env.DSH_HOME
  else process.env.DSH_HOME=original
  fs.rmSync(dir,{recursive:true,force:true})
}

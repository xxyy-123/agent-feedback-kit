'use strict'
const fs = require('node:fs')
const cases = require('./cases.cjs')
const blank = () => ({ref:null, missed:null, misread:null, compacted:null, recovered:null, firstPass:null, reworks:null, tokens:null})
const template = () => cases.map(({id})=>({id, native:blank(), guard:blank()}))
function validate(r,id) {
  const fail = key => { throw Error('Invalid case '+id+' / '+key) }
  if (!r || typeof r !== 'object') fail('arm')
  for (const k of ['firstPass','misread','compacted']) {
    if (r[k] !== null && typeof r[k] !== 'boolean') fail(k)
  }
  for (const [k,max] of [['missed',2],['recovered',3],['reworks',Infinity],['tokens',Infinity]]) {
    if (r[k] !== null && (!Number.isSafeInteger(r[k]) || r[k]<0 || r[k]>max)) fail(k)
  }
  if (r.recovered!==null && r.compacted!==true) fail('unconfirmed compaction')
  if (r.firstPass && (r.reworks>0 || r.missed>0)) fail('firstPass')
  if (r.tokens===0) fail('tokens')
  if (Object.keys(blank()).some(k=>k!=='ref' && r[k]!==null) && !(typeof r.ref==='string' && r.ref.trim())) fail('ref')
}
function report(rows) {
  if (!Array.isArray(rows)) throw Error('Expected array')
  const seen=new Set()
  for (const {id,native,guard} of rows) {
    if (!cases.some(c=>c.id===id) || seen.has(id)) throw Error('Unknown or duplicate case')
    seen.add(id)
    validate(native,id)
    validate(guard,id)
  }
  const out={}
  for (const [k,d] of Object.entries({missed:2,misread:1,recovered:3,firstPass:1,reworks:0,tokens:0})) {
    const pairs=rows.filter(r=>r.native[k]!==null && r.guard[k]!==null)
    const n=pairs.length
    const mean=arm=>n ? pairs.reduce((sum,r)=>sum+Number(r[arm][k]),0)/n*(d?100/d:1) : null
    const a=mean('native'), b=mean('guard')
    const round=x=>x===null?null:Number(x.toFixed(2))
    out[k]={pairs:n,unit:d?'%':'mean',native:round(a),guard:round(b),delta:round(n?b-a:null)}
  }
  return out
}
module.exports={report,template}
if(require.main===module) {
  const [op,arg]=process.argv.slice(2)
  if(op==='cases') console.log(JSON.stringify(cases,null,2))
  else if(op==='init' && arg) fs.writeFileSync(arg,JSON.stringify(template(),null,2)+'\n',{flag:'wx',mode:0o600})
  else if(op==='score' && arg) console.log(JSON.stringify(report(JSON.parse(fs.readFileSync(arg,'utf8').replace(/^\uFEFF/,''))),null,2))
  else throw Error('Usage: node eval/score.cjs cases | init FILE | score FILE')
}

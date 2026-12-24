'use strict'
const assert=require('node:assert/strict')
const {report,template}=require('./score.cjs')
const rows=template()
assert.equal(rows.length,10)
for(const x of Object.values(report(rows))) assert.deepEqual([x.pairs,x.native,x.guard,x.delta],[0,null,null,null])
const {native:a,guard:b}=rows[0]
Object.assign(a,{ref:'A',missed:1,misread:true,compacted:true,recovered:2,firstPass:false,reworks:1,tokens:200})
Object.assign(b,{ref:'B',missed:0,misread:false,compacted:true,recovered:3,firstPass:true,reworks:0,tokens:250})
const result=report(rows)
assert.deepEqual(Object.values(result).map(m=>m.delta),[-50,-100,33.33,100,-1,50])
assert.equal(result.reworks.guard,0)
b.compacted=false
assert.throws(()=>report(rows))
b.recovered=null
assert.equal(report(rows).recovered.pairs,0)
assert.equal(report(rows).firstPass.pairs,1)
assert.throws(()=>report([rows[0],rows[0]]))
b.missed=3
assert.throws(()=>report(rows))
console.log('Evaluation scoring self-test passed with synthetic fixtures')

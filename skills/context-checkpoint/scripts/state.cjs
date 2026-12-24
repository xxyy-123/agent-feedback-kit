'use strict'
const fs = require('node:fs')
const path = require('node:path')
const [op,file,...extra] = process.argv.slice(2)
function requireField(ok,msg){ if(!ok) throw Error(msg) }
const filled = s => typeof s==='string' && s.trim().length>0
function main(){
  requireField(['init','check','finish'].includes(op) && file && !extra.length,'node state.cjs init|check|finish <file>')
  if(op==='init'){
    const state={goal:'',constraints:[],decisions:[],rejected:[],progress:'',risks:[],next:'',checks:[{id:'A1',requirement:'',status:'pending',evidence:''}]}
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,JSON.stringify(state,null,2)+'\n',{flag:'wx',mode:0o600})
    return console.log('已创建，请填写',file)
  }
  const s=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
  for(const k of ['goal','progress','next']) requireField(filled(s[k]),'请填写 '+k)
  for(const k of ['constraints','decisions','rejected','risks']) requireField(Array.isArray(s[k]) && s[k].every(filled),k+' 应为字符串数组')
  requireField(Array.isArray(s.checks) && s.checks.length,'缺少验收项')
  const ids=new Set(), open=[]
  for(const c of s.checks){
    requireField(filled(c?.id) && filled(c.requirement),'缺少编号或验收要求')
    const id=c.id.trim()
    requireField(!ids.has(id),'重复编号 '+id)
    ids.add(id)
    requireField(['passed','failed','pending','blocked'].includes(c.status),'无效状态 '+id)
    requireField(typeof c.evidence==='string' && (c.status==='pending'||filled(c.evidence)),'缺少证据或原因 '+id)
    if(c.status!=='passed') open.push(id+' '+c.status)
  }
  console.log('记录格式有效，验收项',ids.size,'未完成',open.length,...open)
  if(op==='finish' && open.length) process.exitCode=1
}
try{main()}catch(e){console.error(e.message);process.exitCode=2}

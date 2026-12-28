'use strict'
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const {coverage}=require('../skills/context-guard/scripts/guard.cjs')
const {summary,metrics}=require('./report-matrix.cjs')
const {spec}=require('./matrix.cjs')
const rows=require('./matrix-results.json')
const groups=summary(rows)
const guarded=rows.filter(r=>r.notes.length)
const incomplete=guarded.filter(r=>!metrics(r).initial)
const flagged=guarded.filter(r=>!coverage(Object.entries(r.notes[0]||{}).map(([k,v])=>({text:k+'='+JSON.stringify(v)})),Object.keys(spec(r.i).original)).ok)
const caught=flagged.filter(r=>incomplete.includes(r)).length
const total=k=>groups.reduce((n,g)=>n+g[k],0)
const max=Math.max(...groups.map(g=>g.meanTokens))
const nums=n=>n.toLocaleString('en-US')
const bars=groups.map((g,i)=>{
 const label=['原生','AGENTS.md','Guard','Guard + 回归检查'][i]
 const y=155+60*i
 const width=Math.round(370*g.meanTokens/max)
 return `<g transform="translate(0 ${y})"><text x="36">${g.arm}　${label}</text><text x="305">${g.pass} / 30</text>
<rect x="460" y="-17" width="${width}" height="20" rx="5" fill="${i<2?'#7596bd':'#09786b'}"/><text x="920" text-anchor="end">${nums(g.meanTokens)}</text></g>`
}).join('\n')
const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 444" role="img" aria-labelledby="title desc">
<title id="title">四组配置迁移任务实测</title><desc id="desc">共 120 次独立 DSH 会话。首轮记录与预期不一致 ${incomplete.length} 次。</desc>
<rect width="960" height="444" rx="16" fill="#f4f8fa"/>
<g font-family="system-ui, sans-serif" fill="#152c46" font-size="18">
<text x="36" y="50" font-size="27" font-weight="700">120 次 DSH 会话 · 配置迁移</text>
<text x="36" y="103" fill="#415b73">实验条件</text><text x="305" y="103" fill="#415b73">首答通过</text>
<text x="460" y="103" fill="#415b73">平均每会话 step_end tokens</text>
${bars}
<path d="M36 365H920" stroke="#c9d7de"/>
<text x="36" y="410" font-size="17">Guard 两组首轮提取完全匹配 ${60-incomplete.length}/60　·　确认发生压缩 ${total('sessions')}/120　·　不代表真实项目返工率</text>
</g></svg>\n`
const target=path.join(__dirname,'../assets/matrix.svg')
if(process.argv[2]==='--write')fs.writeFileSync(target,svg)
else assert.equal(fs.readFileSync(target,'utf8').replaceAll('\r\n','\n'),svg)
console.log({incomplete:incomplete.length,flagged:flagged.length,caught,compressed:total('compressed'),sessions:total('sessions'),failed:total('failed'),first:total('pass')})

'use strict'
const fs=require('node:fs')
const path=require('node:path')
const home=process.env.CODEX_HOME || path.join(require('node:os').homedir(),'.codex')
const target=path.join(home,'skills','context-guard')
const config=path.join(home,'hooks.json')
const files=['SKILL.md','agents/openai.yaml','scripts/guard.cjs','scripts/hook.cjs']
const command='node "'+path.join(target,'scripts','hook.cjs').replaceAll('\\','/')+'"'
if (/[$\x60"\r\n%]/.test(target)) throw Error('Unsupported path')
const hooks={}
for(const name of ['SessionStart','UserPromptSubmit','PreCompact','Stop']){
  hooks[name]=[{hooks:[{type:'command',command,timeout:5}]}]
}
if(fs.existsSync(config)||fs.existsSync(target))throw Error('Existing skills or hooks detected. Merge manually to preserve your configuration.')
for(const entry of files){
  const dst=path.join(target,entry)
  fs.mkdirSync(path.dirname(dst),{recursive:true})
  fs.copyFileSync(path.join(__dirname,'skills/context-guard',entry),dst,fs.constants.COPYFILE_EXCL)
}
fs.writeFileSync(config,JSON.stringify({hooks},null,2)+'\n',{flag:'wx'})
console.log(target,config)

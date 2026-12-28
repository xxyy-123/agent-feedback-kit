'use strict'
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const run=(args,input)=>require('node:child_process').execFileSync(process.execPath,args,{input,encoding:'utf8',env:{...process.env,CODEX_HOME:root}})
const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'guard-test-'))
try {
  run([path.join(__dirname,'guard-setup.cjs')])
  const config=require(path.join(root,'hooks.json'))
  const scripts=path.join(root,'skills/context-guard/scripts')
  const file=path.join(root,'work/tasks/guard-alpha/intent.json')
  function hook(name,id='alpha'){
    assert.ok(config.hooks[name])
    return JSON.parse(run([path.join(scripts,'hook.cjs')],JSON.stringify({session_id:id,cwd:root,hook_event_name:name,source:'compact',prompt:'PRIVATE'})))
  }
  const op=(cmd,...args)=>run([path.join(scripts,'guard.cjs'),cmd,file,...args])
  assert.ok(!JSON.stringify(hook('UserPromptSubmit')).includes('PRIVATE'))
  assert.ok(!fs.existsSync(file))
  op('init')
  op('add','R1','不要改数据库')
  op('add','R2','禁止使用组件库')
  op('verify','R1','已核对差异')
  op('replace','R2','R3','仅允许引入表格组件')
  op('progress','历史'.repeat(5000),'窄屏验收')
  assert.ok(hook('PreCompact').systemMessage)
  for(const name of ['SessionStart','UserPromptSubmit']){
    const text=hook(name).hookSpecificOutput.additionalContext
    assert.ok(text.includes('不要改数据库') && text.includes('仅允许引入表格组件') && !text.includes('禁止使用组件库') && text.includes('窄屏验收'))
  }
  assert.deepEqual(hook('SessionStart','other'),{})
  assert.ok(hook('Stop').systemMessage)
  op('hold','先只讨论思路，暂不交付代码')
  assert.deepEqual(hook('Stop'),{})
  assert.ok(hook('UserPromptSubmit').hookSpecificOutput.additionalContext.includes('当前已暂停交付核验'))
  op('resume')
  assert.ok(hook('Stop').systemMessage)
  op('verify','R3','依赖检查通过')
  assert.deepEqual(hook('Stop'),{})
  fs.writeFileSync(file, '{broken')
  const repeat={session_id:'alpha',cwd:root,hook_event_name:'Stop',stop_hook_active:true}
  assert.deepEqual(JSON.parse(run([path.join(scripts,'hook.cjs')], JSON.stringify(repeat))), {})
  assert.ok(hook('Stop').systemMessage)
  console.log('Hook scenarios passed')
} finally {fs.rmSync(root,{recursive:true,force:true})}

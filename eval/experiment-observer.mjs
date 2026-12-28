// Opt-in, per-run DSH experiment only. No global registration or model text logging.
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { applyWithSettings } from '../adapters/dsh/host.js'
import { resolveSettings } from '../adapters/dsh/bridge.js'
import { handle } from '../skills/context-guard/scripts/hook.cjs'
export const name = 'afk-eval-observer'
export function apply(ctx) {
  const record = data => appendFileSync(join(process.cwd(), 'observed.jsonl'), JSON.stringify(data)+'\n')
  record({ event: 'mounted' })
  ctx.on('session/event', (_, event) => {
    if (['compaction/start','compaction/summary','compaction/end'].includes(event?.type))
      record({event:event.type, failed:!!event.data?.error})
  })
  if (existsSync(join(process.cwd(), 'adapter-home', 'agent-feedback-kit.json'))) {
    record({event:'adapter'})
    return applyWithSettings(ctx, () => resolveSettings({env:{DSH_HOME:join(process.cwd(),'adapter-home')}}))
  }
  ctx.on('agent/pre-step', async ({agent}, next) => {
    const result = await next()
    if (result?.kind !== 'enter') return result
    const messages = result.messages ?? []
    const session_id = agent.session.id
    const cwd = process.cwd()
    const file = join(cwd, 'work','tasks','guard-'+session_id,'intent.json')
    if (!existsSync(file)) return result
    const text = handle({hook_event_name:'UserPromptSubmit', cwd, session_id}).hookSpecificOutput.additionalContext
    record({event:'guard-reminder',length:text.length})
    return {...result, messages:[...messages, {id:randomUUID(),role:'user',source:{kind:'agent-feedback-kit',form:'hook'},content:[{type:'text',text}]}]}
  })
}

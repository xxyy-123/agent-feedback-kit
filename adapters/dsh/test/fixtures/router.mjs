import { writeFileSync } from 'node:fs'

const [argvMode, argvArg] = process.argv.slice(2)
const mode = process.env.AFK_ROUTER_MODE ?? argvMode
const arg = process.env.AFK_ROUTER_ARG ?? argvArg
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const input = raw ? JSON.parse(raw) : {}

function out(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

switch (mode) {
  case 'user':
    out({
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: `GUARD_USER:${input.prompt}`,
      },
      systemMessage: 'GUARD_WARN',
    })
    break
  case 'session':
    out({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `SESSION:${input.source}:${input.session_id}`,
      },
    })
    break
  case 'precompact':
    out({ systemMessage: `PRECOMPACT:${input.trigger}:${input.hook_event_name}` })
    break
  case 'stop':
    if (input.stop_hook_active) out({})
    else {
      out({
        decision: 'block',
        reason: `RESUME:${input.hook_event_name}`,
        systemMessage: 'STOP_WARN',
      })
    }
    break
  case 'stop-loop':
    // Deliberately ignores stop_hook_active: the DSH adapter itself must
    // enforce at most one continuation per turn.
    out({
      decision: 'block',
      reason: `RESUME:${input.hook_event_name}`,
      systemMessage: 'STOP_WARN',
    })
    break
  case 'capture':
    writeFileSync(arg, JSON.stringify({
      cwd: process.cwd(),
      input,
      env: { afk: process.env.DSH_AGENT_FEEDBACK_KIT, mode: process.env.AFK_ROUTER_MODE },
    }), 'utf8')
    out({})
    break
  case 'lifecycle':
    // A single authorized script sees every event, like Context Guard's
    // hook.cjs. It must ignore everything except the four supported events.
    switch (input.hook_event_name) {
      case 'SessionStart':
        out({
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext: `SESSION:${input.source}:${input.session_id}`,
          },
        })
        break
      case 'UserPromptSubmit':
        if (input.periodic) out({ systemMessage: 'PERIODIC_CHECK' })
        else {
          out({
            hookSpecificOutput: {
              hookEventName: 'UserPromptSubmit',
              additionalContext: `GUARD_USER:${input.prompt}`,
            },
            systemMessage: 'GUARD_WARN',
          })
        }
        break
      case 'PreCompact':
        out({ systemMessage: `PRECOMPACT:${input.trigger}:${input.hook_event_name}` })
        break
      case 'Stop':
        if (!input.stop_hook_active) {
          out({
            decision: 'block',
            reason: `RESUME:${input.hook_event_name}`,
            systemMessage: 'STOP_WARN',
          })
        } else out({})
        break
      default:
        out({})
        break
    }
    break
  case 'marker':
    writeFileSync(arg, 'ran', 'utf8')
    out({})
    break
  case 'lastline':
    process.stdout.write('a diagnostic line\n')
    out({ systemMessage: 'FROM_LAST_LINE' })
    break
  case 'wrong-event':
    out({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'WRONG_EVENT' } })
    break
  case 'duplicate':
    out({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'SAME' },
      systemMessage: 'SAME',
    })
    break
  case 'large':
    out({ systemMessage: 'x'.repeat(5000) })
    break
  case 'bad':
    process.stdout.write('this is not json\n')
    break
  case 'fail':
    process.stderr.write('boom\n')
    process.exit(3)
    break
  case 'slow':
    setTimeout(() => out({}), 10000)
    break
  case 'empty':
    out({})
    break
  default:
    process.stderr.write(`unknown router mode: ${mode}\n`)
    process.exit(2)
}

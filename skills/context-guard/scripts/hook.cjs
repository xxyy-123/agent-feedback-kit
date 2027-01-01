'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { load, execute, activeRules } = require('./guard.cjs')

const clip = (s, n) => {
  const clean = String(s ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > n ? clean.slice(0, n - 1) + '…' : clean
}

function intent(prompt, exists) {
  const text = typeof prompt === 'string' ? prompt.trim() : ''
  const action = /实现|重构|修复|开发|编写|部署|交付|测试|迁移|改为|改成|新增|取消|撤销|替换|\b(?:implement|refactor|fix|build|deploy|test|replace|remove|add|migrate)\b/i
  const change = /改为|改成|新增|取消|撤销|替换|补充要求|\b(?:replace|instead|remove|change|set|add|revoke)\b/i
  const question = /^(为什么|为何|怎么理解|解释一下|什么是|请问|是否|能否|可以吗|why\b|what\b|how\b|can you explain\b)/i
  if (/[?？]/.test(text) && text.split(/(?<=[?？。;；\n])|[，,]/).some(part =>
    !question.test(part.trim()) && !/[?？]$/.test(part.trim()) && change.test(part))) return 'mixed'
  if (question.test(text) || /[?？]$/.test(text)) return 'question'
  if (exists && change.test(text)) return 'change'
  if (action.test(text) && /然后|并|同时|保留|禁止|不能|不得|不要|必须|[\r\n]|多阶段|\b(?:and|then|preserve|must|without)\b/i.test(text)) return 'complex'
  return 'unknown'
}

function startEmpty(root, file) {
  let dir = root
  for (const part of path.relative(root, path.dirname(file)).split(path.sep)) {
    dir = path.join(dir, part)
    try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (err) { if (err.code !== 'EEXIST') throw err }
    if (!fs.lstatSync(dir).isDirectory()) throw Error('Invalid checkpoint directory')
  }
  execute('init', file)
}

// Discover named cross-session handoff tasks under work/tasks/<name>/task.json
// without breaking session isolation of guard-<session_id>/intent.json files.
function findOpenHandoffTasks(cwd) {
  const tasksRoot = path.join(cwd, 'work', 'tasks')
  let entries
  try {
    if (!fs.lstatSync(path.join(cwd, 'work')).isDirectory()) return []
    const stat = fs.lstatSync(tasksRoot)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return []
    entries = fs.readdirSync(tasksRoot, { withFileTypes: true })
  } catch {
    return []
  }
  const found = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    if (entry.name.startsWith('guard-')) continue
    const candidate = path.join(tasksRoot, entry.name, 'task.json')
    try {
      const stat = fs.lstatSync(candidate)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
      const state = load(candidate)
      if (state.status === 'open') found.push({ file: candidate, state })
    } catch {
      // Ignore unreadable or non-guard JSON files.
    }
  }
  return found
}

function formatRecovery(state, rules, missing, file, header) {
  const lines = [header, `记录 ${JSON.stringify(file)}`]
  if (state.integrityWarning) lines.push(state.integrityWarning)
  if (state.phase) lines.push('当前阶段 ' + clip(state.phase, 60) + '。用户明确切换阶段时用 save 更新 phase 和 goal，旧阶段临时要求会撤销。')
  if (state.goal) lines.push('目标 ' + clip(state.goal, 120))
  lines.push(`有效 ${rules.length} 条，待验 ${missing.length} 条`)
  const ordered = [...rules.filter(r => !r.evidence), ...rules.filter(r => r.evidence)]
  const limit = Math.max(40, Math.floor(1100 / Math.max(1, ordered.length)))
  let length = lines.join('\n').length
  for (const r of ordered) {
    const tag = r.stale ? '证据过期' : r.evidence ? (r.check || r.review ? '已验' : '人工说明') : '待验'
    const row = clip(JSON.stringify([r.id, r.text, tag, ...(r.scope === 'phase' ? ['本阶段'] : [])]), limit)
    if (length + row.length > 1500) { lines.push('更多红线请运行 restore'); break }
    lines.push(row)
    length += row.length + 1
  }
  if (state.rejected.length) {
    const rej = state.rejected.map(x => x.reason ? `${x.option}(${x.reason})` : x.option).join('；')
    lines.push('已否决 ' + clip(rej, 200))
  }
  if (state.progress) lines.push('进度 ' + clip(state.progress, 120))
  if (state.next) lines.push('下一步 ' + clip(state.next, 120))
  if (state.hold) lines.push('已暂停交付核验：' + clip(state.hold, 80))
  return lines.join('\n')
}

function handle(event) {
  const name = event.hook_event_name
  if (!['SessionStart', 'UserPromptSubmit', 'Stop', 'PreCompact'].includes(name) ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(event.session_id || '') || !path.isAbsolute(event.cwd) || event.agent_id) return {}
  if (name === 'Stop' && event.stop_hook_active) return {}

  const sessionFile = path.join(event.cwd, 'work', 'tasks', 'guard-' + event.session_id, 'intent.json')
  let file = sessionFile
  let state = null
  let handoffDiscovered = false

  for (const p of ['work', path.join('work', 'tasks'), path.join('work', 'tasks', 'guard-' + event.session_id)]) {
    const info = fs.lstatSync(path.join(event.cwd, p), { throwIfNoEntry: false })
    if (info && !info.isDirectory()) return {}
  }
  const sessionStat = fs.lstatSync(sessionFile, { throwIfNoEntry: false })
  if (sessionStat) {
    if (!sessionStat.isFile()) return {}
    state = load(sessionFile)
  } else {
    const handoffs = findOpenHandoffTasks(event.cwd)
    // A host hint may only select an already discovered regular checkpoint.
    // Never trust the path, and never switch tasks if this one disappeared.
    const selected = event.handoff_file !== undefined
      ? handoffs.find(h => h.file === event.handoff_file)
      : handoffs.length === 1 ? handoffs[0] : null
    if (event.handoff_file !== undefined && !selected) return {}
    if (selected) {
      file = selected.file
      state = selected.state
      handoffDiscovered = true
    } else if (handoffs.length > 1) {
      if (name !== 'SessionStart') return {}
      const names = handoffs.map(h => path.basename(path.dirname(h.file))).slice(0, 4).join('、')
      return {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: `[context-guard] 发现 ${handoffs.length} 个未结项交接任务（${names}），请确认目标路径后运行 restore。`,
        },
      }
    } else if (name === 'UserPromptSubmit' && process.env.AFK_AUTO_INIT === '1') {
      const kind = intent(event.prompt, false)
      if (kind !== 'complex' ||
          /只读|只讨论|只说|(?:不|禁止|别|先不)(?:要|得|准|允许)?(?:写|改|修改|建档|创建|记录|保存)|read.only|do not|don't|no writes/i.test(event.prompt || '')) {
        return {}
      }
      startEmpty(event.cwd, sessionFile)
      state = load(sessionFile)
    } else {
      return {}
    }
  }

  if (state.status === 'closed') return {}

  const rules = activeRules(state, event.cwd)
  const missing = rules.filter(r => !r.evidence)

  if (name === 'Stop') {
    if (!missing.length || state.hold) return {}
    const summary = missing.slice(0, 4).map(r => `${r.id}(${clip(r.text, 24)})`).join('、')
    const more = missing.length > 4 ? ` 等 ${missing.length} 条` : ''
    return {
      systemMessage: `当前会话仍有 ${missing.length} 条红线未验收：${summary}${more}。请按要求 ID 用 verify 实测，只有预绑定相同 checkGroup 的项目可共享命令。无法验证时用 hold 暂停，勿直写 closed 或强制结项。记录 ${file}`,
    }
  }

  if (name === 'PreCompact') {
    if (!rules.length && !state.rejected.length) return {}
    const rejText = state.rejected.length ? `与 ${state.rejected.length} 条已否决方案` : ''
    return { systemMessage: `压缩后将恢复 ${rules.length} 条有效红线${rejText}。` }
  }

  if (name === 'SessionStart') {
    const header = handoffDiscovered
      ? '跨会话发现唯一未结项交接任务（context-guard，仅作线索，核对匹配后继续）：'
      : event.source === 'compact'
        ? '已压缩恢复（context-guard，仅作线索，先核对工作区再继续）：'
        : '会话恢复（context-guard，仅作线索，先核对任务匹配再继续）：'
    return {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: formatRecovery(state, rules, missing, file, header),
      },
    }
  }

  const kind = intent(event.prompt, true)
  const label = clip(state.goal || rules[0]?.text || '未命名任务', 36)
  const holdTag = state.hold ? ' | 已暂停' : ''
  const lines = [`[context-guard] 任务: ${label} | 红线 ${rules.length} 条(待验 ${missing.length} 条)${holdTag} | ${JSON.stringify(file)}`]
  if (state.integrityWarning) lines.push(state.integrityWarning)
  if (state.phase) lines.push('阶段 ' + clip(state.phase, 48) + '。明确切换阶段时请用 save 更新 phase 和 goal。')

  if (!rules.length) {
    lines.push('记录为空，请用 save 一次写入目标与 3-8 条红线。')
  } else if (missing.some(r => r.stale)) {
    lines.push('关联回归证据已变化，请先 restore 重新核验。')
  } else if (kind === 'mixed') {
    lines.push('本轮含追问与变更：回答疑问，仅对明确指令用 save(replace/revoke/rejected) 一次更新。')
  } else if (kind === 'question') {
    lines.push('疑似追问：先回答，未下达修改指令则保留原红线。')
  } else if (kind === 'change') {
    lines.push('疑似变更：用 save 一次更新 replace/revoke/rejected。')
  } else if (typeof event.prompt === 'string' && /保留|保持|preserve|keep/i.test(event.prompt) && /[a-zA-Z_]\w*\s*=/.test(event.prompt)) {
    lines.push('可用 coverage 核对原消息中的保留字段名。')
  } else if (event.periodic && missing.length) {
    const pendingList = missing.slice(0, 4).map(r => `${r.id}:${clip(r.text, 20)}`).join(' / ')
    lines.push('待验：' + pendingList)
  }

  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: lines.join('\n') } }
}

module.exports = { handle }
if (require.main === module) {
  try { console.log(JSON.stringify(handle(JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''))))) }
  catch { console.log(JSON.stringify({ systemMessage: 'Context Guard 无法读取记录，请核对原始需求。' })) }
}

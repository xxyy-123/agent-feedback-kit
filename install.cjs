'use strict'

const fs = require('node:fs')
const path = require('node:path')
const [host, project, ...extra] = process.argv.slice(2)
const roots = { codex: '.agents', dsh: '.agents', claude: '.claude' }
const names = ['failure-review', 'context-checkpoint']

function install() {
  const preview = extra[0] === '--dry-run'
  if (preview) extra.shift()
  if (!Object.hasOwn(roots, host) || !project || extra.length)
    throw Error('node install.cjs codex|dsh|claude <existing-project-directory> [--dry-run]')

  const root = fs.realpathSync(project)
  if (!fs.statSync(root).isDirectory()) throw Error('Target must be a directory')
  const base = path.join(root, roots[host])
  const skills = path.join(base, 'skills')
  for (const dir of [base, skills]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) throw Error('Expected a regular directory: ' + dir)
  }

  const files = ['SKILL.md', 'agents/openai.yaml']
  const pending = []
  const selected = (host === 'codex' || host === 'dsh') ? [...names, 'context-guard'] : names
  for (const name of selected) {
    const dest = path.join(skills, name)
    const entries = name === 'context-guard' ? [...files, 'scripts/guard.cjs', 'scripts/hook.cjs']
      : name === 'context-checkpoint' ? [...files, 'scripts/state.cjs'] : [...files, 'scripts/review.cjs']
    const src = path.join(__dirname, 'skills', name)
    const exists = fs.lstatSync(dest, { throwIfNoEntry: false })
    if (exists && !exists.isDirectory()) throw Error('Conflict: ' + dest)
    for (const entry of entries) {
      const data = fs.readFileSync(path.join(src, entry))
      if (!exists) pending.push([path.join(dest, entry), data])
      else {
        const target = path.join(dest, entry)
        if (!fs.existsSync(target) || !data.equals(fs.readFileSync(target)))
          throw Error('Refusing to overwrite existing skill: ' + dest)
      }
    }
  }
  if (preview) {
    console.log('Dry run:', pending.length, 'new files', skills)
    for (const [file] of pending) console.log(file)
    return
  }
  for (const [file, data] of pending) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, data, { flag: 'wx' })
  }
  console.log(pending.length ? 'Installed' : 'Already installed', skills)
}

try { install() } catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

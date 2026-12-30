'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
process.chdir(path.join(__dirname,'..'))
for (const doc of ['eval/V2-BENCHMARK.md','eval/MATRIX.md','docs/cli.md','docs/regression-map.md','eval/PERFORMANCE.md','docs/invariants.md','docs/failure-review.md','eval/PILOT.md','eval/RESULTS.md','eval/README.md','CONTEXT-GUARD.md','README.md','CONTRIBUTING.md','CHANGELOG.md','SECURITY.md','docs/usage.md']) {
  const content = fs.readFileSync(doc,'utf8')
  for (const [,link] of content.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(link)) continue
    const [file,anchor] = link.split('#')
    const target = file ? path.resolve(path.dirname(doc),file) : doc
    assert.ok(fs.existsSync(target),doc+' missing '+link)
    if (anchor) {
      const headings = [...fs.readFileSync(target,'utf8').matchAll(/^#+ (.+)$/gm)]
      assert.ok(headings.some(m=>m[1].trim().toLowerCase().replace(/ /g,'-')===anchor),link)
    }
  }
  assert.equal((content.match(/^```/gm)||[]).length % 2,0,doc)
}
for (const name of ['context-guard','failure-review']) {
  const text = fs.readFileSync('skills/'+name+'/SKILL.md','utf8')
  assert.ok(text.includes('name: '+name))
  assert.match(text,/^description: .+/m)
}
console.log('Local documentation links and skill metadata passed')

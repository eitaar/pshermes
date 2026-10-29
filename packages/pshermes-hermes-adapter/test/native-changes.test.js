import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'

const fixture=fileURLToPath(new URL('../fixtures/native-changes.mjs',import.meta.url))

test('stock changes observes Pi projection and isolated provider composition can replay retained fixture evidence', {
  skip: !process.env.PSHERMES_DSH_ENTRY, timeout: 60_000,
}, () => {
  const result=spawnSync(process.execPath,[fixture],{encoding:'utf8',timeout:55_000})
  assert.equal(result.status,0,result.stderr||result.error?.message||result.stdout)
  const report=JSON.parse(result.stdout)
  assert.equal(report.cases.length,5)
  assert(report.cases.every(item=>item.passed))
  const [ready,early,ignored,noGit,composed]=report.cases
  assert.deepEqual(ready.summary,{files:1,added:1,deleted:1})
  assert.equal(ready.snapshots,2,'the positive case uses natural Session events, not an added Agent lifecycle trigger')
  assert.equal(ready.observerRecreationLosesSummary,true)
  for(const item of [early,ignored,noGit])assert.equal(item.summary,null,item.name)
  assert.deepEqual(composed.composedReplay,{
    stockSummaryRoute:200,stockDiffRoute:200,missingIndex:404,
    restoredFromFixtureDisk:true,nativeMethodsUnmodified:true,
  })
})

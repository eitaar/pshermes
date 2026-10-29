import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'

const fixture=fileURLToPath(new URL('../fixtures/pi-change-routes.mjs',import.meta.url))
test('real Pi before/after evidence backs stock dsh routes and fresh-process historical replay',{
 skip:!process.env.PSHERMES_DSH_ENTRY||!process.env.PSHERMES_PI_CLI,timeout:90_000,
},()=>{
 const result=spawnSync(process.execPath,[fixture],{encoding:'utf8',timeout:80_000})
 assert.equal(result.status,0,result.stderr||result.error?.message||result.stdout)
 const report=JSON.parse(result.stdout)
 assert.equal(report.realPiCalls,10)
 assert.equal(report.networkRequests,0)
 assert.deepEqual(report.netCounts,[{files:1,added:3,deleted:1},{files:0,added:0,deleted:0},{files:1,added:1,deleted:0}])
 assert.equal(report.stockRoutes,true)
 assert.equal(report.freshProcessReplay,true)
 assert.equal(report.historicalEvidenceIndependentOfCurrentFile,true)
 assert.equal(report.productProjectionStillGeneric,true)
})

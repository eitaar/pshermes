import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {atLeastVersion} from '../src/pi-rpc.js'

const fixture=fileURLToPath(new URL('../fixtures/pi-file-observer.mjs',import.meta.url))
test('native Pi write/edit capture runs inside native operations and retains result details through RPC', {
  skip: !process.env.PSHERMES_PI_CLI, timeout:90_000,
},()=>{
  const result=spawnSync(process.execPath,[fixture],{encoding:'utf8',timeout:80_000})
  assert.equal(result.status,0,result.stderr||result.error?.message||result.stdout)
  const report=JSON.parse(result.stdout)
  assert(/^\d+\.\d+\.\d+$/.test(report.piVersion) && atLeastVersion(report.piVersion,'1.4.0'), `Unsupported Pi ${report.piVersion}`)
  assert.deepEqual(report.cases,[
    'create-overwrite-edit-noop','policy-denial','final-input-path','failed-edit',
    'same-file-queue','binary-size-and-workspace-limits','abort-after-write','crlf-bom',
  ])
  assert.equal(report.networkRequests,0)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from '../src/server.js'

const inferenceKey = 'fixture-local-inference-key'
const hostKey = 'h'.repeat(43)
const config = { inferenceKey, connections: {} }
const bearer = key => ({ authorization: `Bearer ${key}` })

test('both management operations require the separate Host credential before any work', async () => {
  let reads = 0
  const app = createServer({ config, hostKey, siwc: { async publicStatus() { reads++; return { state: 'signed-out' } } } })
  for (const [method, path] of [['GET', '/admin/status'], ['POST', '/admin/refresh']]) {
    for (const headers of [{}, bearer(inferenceKey), bearer('undefined')]) {
      assert.equal((await app.request(path, { method, headers })).status, 401)
    }
  }
  assert.equal(reads, 0)
  const status = await app.request('/admin/status', { headers: bearer(hostKey) })
  assert.equal(status.status, 200)
  assert.deepEqual((await status.json()).siwc, { state: 'signed-out' })
  assert.equal((await app.request('/admin/refresh', { method: 'POST', headers: bearer(hostKey) })).status, 200)
  assert.equal((await app.request('/v1/models', { headers: bearer(hostKey) })).status, 401)
})

test('management is closed without a Host credential and cannot share the inference key', async () => {
  const app = createServer({ config })
  assert.equal((await app.request('/admin/status', { headers: bearer('undefined') })).status, 401)
  assert.throws(() => createServer({ config, hostKey: inferenceKey }))
})

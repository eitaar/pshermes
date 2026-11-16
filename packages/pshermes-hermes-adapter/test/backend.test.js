import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { test } from 'node:test'
import { discoverBackend } from '../src/backend.js'

async function fixture(t, identity = { pid: process.pid, role: 'serve', protocolVersion: 1 }) {
  const root = await mkdtemp(join(tmpdir(), 'hermes-backend-test-'))
  const old = process.env.HERMES_GATEWAY_LOCK_DIR
  process.env.HERMES_GATEWAY_LOCK_DIR = root
  const token = 'test-only-token'
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.url)
    if (request.headers.authorization !== `Bearer ${token}`) { response.writeHead(401).end(); return }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(identity))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const record = { role: 'serve', protocolVersion: 1, pid: process.pid, host: '127.0.0.1',
    port: server.address().port, tokenFingerprint: createHash('sha256').update(token).digest('hex').slice(0, 16) }
  const recordFile = join(root, 'host-serve.json')
  await writeFile(recordFile, JSON.stringify(record), { mode: 0o600 })
  await writeFile(join(root, 'host-serve.token'), token, { mode: 0o600 })
  t.after(async () => {
    if (old === undefined) delete process.env.HERMES_GATEWAY_LOCK_DIR
    else process.env.HERMES_GATEWAY_LOCK_DIR = old
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  return { record, recordFile, requests,
    // Simulate an owner that exited while its PID record stayed behind.
    close: async () => {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    } }
}

test('authenticated native discovery attaches without acquiring shutdown ownership', async t => {
  const h = await fixture(t)
  const backend = await discoverBackend()
  assert.equal(backend.owned, false)
  assert.equal(backend.port, h.record.port)
  assert.deepEqual(h.requests, ['/api/host/identity'])
  backend.stop()
  assert.equal((await discoverBackend()).port, h.record.port)
})

test('dedicated Hermes discovery does not attach the ambient backend', async t => {
  const h = await fixture(t)
  assert.equal(await discoverBackend({ ...process.env, HERMES_GATEWAY_LOCK_DIR: join(dirname(h.recordFile), 'private') }), undefined)
  assert.deepEqual(h.requests, [])
})

test('a forged owner identity is refused', async t => {
  await fixture(t, { pid: process.pid + 1, role: 'serve', protocolVersion: 1 })
  await assert.rejects(discoverBackend(), /identity was not verified/)
})

test('a non-loopback rendezvous cannot receive the native credential', async t => {
  const h = await fixture(t)
  await writeFile(h.recordFile, JSON.stringify({ ...h.record, host: 'example.com' }))
  await assert.rejects(discoverBackend(), /Unsupported Hermes rendezvous/)
  assert.deepEqual(h.requests, [])
})

test('a rendezvous whose PID was reused by another process is not a live backend', async t => {
  const h = await fixture(t)
  // The recorded owner exited and its PID now belongs to an unrelated process: the record still
  // names a live PID, but nothing listens on the port. Treating that as an attached backend makes
  // every later request fail with a bare "fetch failed".
  await h.close()
  assert.equal(await discoverBackend(), undefined,
    'a record whose endpoint refuses the connection describes no backend')
})

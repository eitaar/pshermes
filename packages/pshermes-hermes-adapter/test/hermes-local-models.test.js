import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHermesLocalModels } from '../src/hermes-local-models.js'

// A control-file shape match of local-provider-host.js, against a real loopback server.
async function providerHome(t, { port, key = 'host-control-key', models = [], status = 200 } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'pshermes-hermes-local-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, '.pshermes-provider-host.json'),
    JSON.stringify({ port, key: key.padStart(43, 'k') }))
  const server = createServer((req, res) => {
    assert.equal(req.url, '/v1/models')
    res.writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: models.map(row => typeof row === 'string' ? { id: row, supported_endpoints: ['/v1/responses'] } : row) }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { directory, url: server.address().port }
}

test('the Hermes live listing keeps the last verified models across a transient failure', async t => {
  const { directory, url } = await providerHome(t, { port: null, models: ['fixture/a', 'fixture/b'] })
  const listing = createHermesLocalModels({ directory, inferenceKey: 'fixture-inference-key' })
  // The control file names the provider port; rebuild it against the listening one.
  await rm(join(directory, '.pshermes-provider-host.json'))
  await writeFile(join(directory, '.pshermes-provider-host.json'),
    JSON.stringify({ port: url, key: 'k'.repeat(43) }))
  assert.equal(await listing.read(false), undefined, 'no refresh has verified anything yet')
  assert.deepEqual(await listing.read(true), [{ id: 'fixture/a', endpoints: ['/v1/responses'] },
    { id: 'fixture/b', endpoints: ['/v1/responses'] }])
  await rm(join(directory, '.pshermes-provider-host.json'))
  await writeFile(join(directory, '.pshermes-provider-host.json'),
    JSON.stringify({ port: 1, key: 'k'.repeat(43) }))
  assert.deepEqual((await listing.read(false)).map(row => row.id), ['fixture/a', 'fixture/b'],
    'an unreachable refresh kept the last verified listing')
  assert.deepEqual((await listing.read(true)).map(row => row.id), ['fixture/a', 'fixture/b'],
    'the failed refresh still reports the last verified listing')
})

test('the Hermes live listing keeps advertised efforts for API-key models', async t => {
  const id = 'fixture/deepseek-v4.1-flash'
  const { directory, url } = await providerHome(t, { models: [{ id, supported_endpoints: ['/v1/chat/completions'],
    supported_reasoning_levels: ['low', 'medium', 'high'] }] })
  await writeFile(join(directory, '.pshermes-provider-host.json'), JSON.stringify({ port: url, key: 'k'.repeat(43) }))
  const listing = createHermesLocalModels({ directory, inferenceKey: 'fixture-inference-key' })
  // The endpoints survive because the picker chooses the provider row that speaks them.
  assert.deepEqual(await listing.read(true), [{ id, endpoints: ['/v1/chat/completions'], levels: ['low', 'medium', 'high'] }])
})

test('the Hermes live listing keeps the plan flag a catalog-only install relies on', async t => {
  const id = 'plan/gpt-6.2-sol'
  const { directory, url } = await providerHome(t, { models: [{ id, siwc: true, supported_endpoints: ['/v1/responses'] }] })
  await writeFile(join(directory, '.pshermes-provider-host.json'), JSON.stringify({ port: url, key: 'k'.repeat(43) }))
  const listing = createHermesLocalModels({ directory, inferenceKey: 'fixture-inference-key' })
  // Without the flag the picker groups a plan model under the connection group instead of openai.
  assert.deepEqual(await listing.read(true), [{ id, siwc: true, endpoints: ['/v1/responses'] }])
})

test('the listing stays undefined when no local provider is configured', async () => {
  const listing = createHermesLocalModels({})
  assert.equal(await listing.read(true), undefined)
})

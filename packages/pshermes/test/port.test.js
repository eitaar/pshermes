import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.js'

// Pi and Hermes hold this port in their native provider rows, so a provider that bound an ephemeral
// port would leave them pointed at a dead listener after its first restart.
test('a declared listening port is validated and carried; an absent one stays ephemeral', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-port-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'provider.yml')
  const base = { inferenceKey: 'fake-local-inference-key', connections: { work: { baseUrl: 'https://work.invalid/v1', apiKeyEnv: 'WORK_KEY' } } }
  const load = async extra => {
    await writeFile(file, JSON.stringify({ ...base, ...extra }))
    return loadConfig(file)
  }
  process.env.WORK_KEY = 'fake-upstream'
  t.after(() => { delete process.env.WORK_KEY })

  assert.equal((await load({ port: 43210 })).port, 43210)
  assert.equal((await load({})).port, undefined)
  for (const port of [0, 80, 65536, 1.5, '43210']) {
    await assert.rejects(load({ port }), /port must be an integer between 1024 and 65535/)
  }
})

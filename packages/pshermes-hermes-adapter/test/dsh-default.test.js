import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshDefaultRoute, seedDshDefault, shouldSeed } from '../src/dsh-default.js'

test('a declared ChatGPT default keeps the plan group, an API-key default its own group', () => {
  const registry = { providers: { pshermes: {}, openai: { auth: 'chatgpt' }, work: {} },
    defaults: { dsh: 'openai/gpt-6.2-sol' } }
  assert.deepEqual(dshDefaultRoute({ registry, entries: [] }), { provider: 'pshermes', model: 'openai/gpt-6.2-sol' })
  assert.deepEqual(dshDefaultRoute({ registry: { ...registry, defaults: { dsh: 'work/alpha' } }, entries: [] }),
    { provider: 'pshermes-work', model: 'work/alpha' })
  // A legacy default keeps the plan group while models.yml declares no such connection: only the
  // SIWC connection ever minted a registration-qualified id.
  assert.deepEqual(dshDefaultRoute({ registry: { providers: { pshermes: {} }, defaults: { dsh: 'plan@reg-1/org/m' } }, entries: [] }),
    { provider: 'pshermes', model: 'plan/org/m' })
  // A registration-qualified id whose connection IS declared as an API-key provider is not a plan.
  assert.deepEqual(dshDefaultRoute({ registry: { providers: { pshermes: {}, plan: { apiKeyEnv: 'PLAN_KEY' } },
    defaults: { dsh: 'plan@reg-1/org/m' } }, entries: [] }), { provider: 'pshermes-plan', model: 'plan/org/m' })
  // The declared entry's authentication decides, as it always has.
  assert.deepEqual(dshDefaultRoute({ registry: { providers: { pshermes: {} }, defaults: { dsh: 'con/basic' } },
    entries: [{ id: 'con/basic', definition: { auth: 'chatgpt' } }] }), { provider: 'pshermes', model: 'con/basic' })
  assert.equal(dshDefaultRoute({ registry: { providers: {} } }), undefined)
})

test('a saved legacy default decides the projection through the same route', () => {
  // Canonicalizing first erased the evidence, so the caller hands in the saved id.
  const registry = { providers: { pshermes: {} }, defaults: { dsh: 'plan/org/m' } }
  assert.deepEqual(dshDefaultRoute({ registry, entries: [], defaultId: 'plan@reg-1/org/m' }),
    { provider: 'pshermes', model: 'plan/org/m' })
})

test('the seed writes once, keeps an owner override, and reports an absent editor', async () => {
  const edits = []
  const editor = { configuration: () => [{ entry: { options: { id: 'agent-default-model' } },
      inherited: { provider: 'deepseek-official', model: 'deepseek-flash' }, override: {} }],
    edit: async (_entry, change) => { edits.push(change({}, {})) } }
  const route = { provider: 'pshermes', model: 'plan/org/m' }
  assert.equal(await seedDshDefault({ editor, route }), 'seeded')
  assert.deepEqual(edits, [{ provider: 'pshermes', model: 'plan/org/m' }])
  assert.equal(await seedDshDefault({ editor: { configuration: () => [{ entry: {},
    inherited: { provider: 'pshermes', model: 'plan/org/m' }, override: { model: 'plan/org/m' } }] }, route }), 'kept')
  assert.equal(await seedDshDefault({ editor: { configuration: () => [] }, route }), 'kept')
  assert.equal(await seedDshDefault({ editor: undefined, route }), 'unavailable')
  assert.equal(await seedDshDefault({ editor }), 'unavailable')
})

test('the seed runs only while the owner has never overridden the row', () => {
  assert.equal(shouldSeed({ inherited: { provider: 'deepseek-official', model: 'deepseek-flash' }, override: {} }), true)
  assert.equal(shouldSeed({ inherited: undefined, override: undefined }), true)
  assert.equal(shouldSeed({ inherited: { provider: 'pshermes', model: 'plan/org/m' }, override: { model: 'plan/org/m' } }), false)
})

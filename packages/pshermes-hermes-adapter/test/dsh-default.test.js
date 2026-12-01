import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDocument } from 'yaml'
import { dshDefaultRoute, repairManagedDefault, repairProfilePatch, seedDshDefault, shouldSeed } from '../src/dsh-default.js'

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

test('repair removes the two rows and the isolate key, once', () => {
  const input = parseDocument(['- id: agent-default-model', '  config:', '    provider: pshermes',
    '  isolate:', '    agentDefaultModel: pshermesManagedDefault',
    '- id: ms-other', '  config: {}',
    '- insert:', '    - id: pshermes-managed-default-bridge', '      name: "@pshermes/hermes-adapter/managed-default-bridge"',
    '    - id: pshermes-managed-default', '      name: "@pshermes/hermes-adapter/managed-default"',
    '- id: pshermes-managed-default', '  name: "@pshermes/hermes-adapter/managed-default"',
    '- id: pshermes-hermes-adapter', '  config: {}'].join('\n'))
  const { document, changed } = repairManagedDefault(input)
  assert.deepEqual([...changed].sort(),
    ['isolate', 'pshermes-managed-default', 'pshermes-managed-default', 'pshermes-managed-default-bridge'].sort())
  const rows = document.toJSON()
  assert.equal(rows.some(row => row.id === 'pshermes-managed-default' || row.id === 'pshermes-managed-default-bridge'), false)
  assert.equal(rows.some(row => (row.insert ?? []).some(nested => nested.id.startsWith('pshermes-managed-default'))), false)
  assert.equal(rows.find(row => row.id === 'agent-default-model').isolate, undefined)
  // Only the retired artefacts go: the owner's row and unrelated rows stay as authored.
  assert.equal(rows.find(row => row.id === 'agent-default-model').config.provider, 'pshermes')
  assert.ok(rows.some(row => row.id === 'ms-other'))
  // Idempotent: a clean document reports nothing and is returned unchanged.
  const again = repairManagedDefault(document)
  assert.deepEqual(again.changed, [])
  assert.equal(again.document, document)
})

test('the patch repair writes only when something was retired', async () => {
  const writes = []
  const dirty = ['- id: pshermes-managed-default', '  name: "@pshermes/hermes-adapter/managed-default"', ''].join('\n')
  const read = async () => dirty
  const write = async (_path, content) => { writes.push(content) }
  assert.deepEqual(await repairProfilePatch({ patchPath: '/profile/cordis.patch.yml', read, write }),
    ['pshermes-managed-default'])
  assert.equal(writes.length, 1)
  // A second start reads the repaired file and must not rewrite it.
  const clean = async () => writes[0]
  assert.deepEqual(await repairProfilePatch({ patchPath: '/profile/cordis.patch.yml', read: clean, write }), [])
  assert.equal(writes.length, 1)
})

test('repair reaches an agent-default-model row nested in an insert sequence', () => {
  const input = parseDocument(['- insert:', '    - id: agent-default-model', '      isolate:', '        agentDefaultModel: pshermesManagedDefault',
    '      config: { provider: pshermes, model: plan/org/m }', '- id: pshermes-hermes-adapter', '  config: {}'].join('\n'))
  const { document, changed } = repairManagedDefault(input)
  assert.deepEqual(changed, ['isolate'])
  const rows = document.toJSON()
  const nested = rows[0].insert.find(row => row.id === 'agent-default-model')
  assert.equal(nested.isolate, undefined, 'the native default service must not stay isolated')
  assert.equal(nested.config.provider, 'pshermes')
})

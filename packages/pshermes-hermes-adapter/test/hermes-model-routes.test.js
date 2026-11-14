import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHermesModelRoutes } from '../src/hermes-model-routes.js'

const modelRoutes = {
  'gpt-6-sol': [{ harness: 'dsh', provider: 'openai' }, { harness: 'hermes', provider: 'custom:openai' }],
  'gpt-6-luna': [{ harness: 'pi', provider: 'openai' }, { harness: 'hermes', provider: 'custom:openai' }],
}

function context() {
  const registered = []
  const effects = []
  return {
    registered, effects,
    ctx: {
      llm: { registerAdapter: (providers, adapter) => { registered.push({ providers, adapter }); return () => {} } },
      effect: (setup, name) => { effects.push(name); setup() },
    },
  }
}

test('registers one metadata route per Hermes provider and admits images', async () => {
  const { ctx, registered } = context()
  class FakeAdapter { providerInfo(provider) { return { id: provider } } }
  await registerHermesModelRoutes(ctx, { modelRoutes, loadLlm: async () => ({ LlmAdapter: FakeAdapter }) })
  assert.equal(registered.length, 1)
  assert.deepEqual(registered[0].providers, ['custom:openai'])
  const adapter = registered[0].adapter
  assert.deepEqual((await adapter.listModels('custom:openai')).map(model => model.id), ['gpt-6-sol', 'gpt-6-luna'])
  assert.deepEqual((await adapter.resolveModel('custom:openai', 'gpt-6-sol')).inputModalities, ['text', 'image'])
  await assert.rejects(async () => { for await (const _ of adapter.stream({})) {} }, /run inside Hermes/)
})

test('registers nothing without a Hermes route', async () => {
  const { ctx, registered, effects } = context()
  await registerHermesModelRoutes(ctx, { modelRoutes: { 'gpt-6-sol': [{ harness: 'dsh', provider: 'openai' }] }, loadLlm: async () => { throw new Error('unused') } })
  assert.equal(registered.length, 0)
  assert.equal(effects.length, 0)
})

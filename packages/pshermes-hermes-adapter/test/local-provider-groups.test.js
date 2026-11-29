import test from 'node:test'
import assert from 'node:assert/strict'
import { registerLocalSender } from '../src/dsh-local-models.js'
import { localProvider, localProviderName, ownedGroup, ownedGroupName, ownedNative } from '@pshermes/provider/local-model-capabilities'

test('API-key connections get their own picker group; SIWC keeps the shared one', () => {
  assert.equal(localProvider('openai/gpt-5'), 'pshermes-openai')
  assert.equal(localProvider('cmd/org/model'), 'pshermes-cmd')
  assert.equal(localProvider('plan@reg1/org/m'), 'pshermes')
  assert.equal(localProvider('noseparator'), 'pshermes')
  assert.equal(localProviderName('pshermes-openai'), 'openai')
  assert.equal(localProviderName('pshermes'), 'pshermes')
})

test('the native dsh adapter exposes all six declared Chat Completions efforts', { skip: !process.env.PSHERMES_DSH_ENTRY }, async t => {
  const cleanup = []
  t.after(() => cleanup.reverse().forEach(dispose => dispose()))
  let adapter
  const ctx = {
    llm: { registerAdapter(_ids, value) { adapter = value; return Object.assign(() => {}, { replace() {} }) } },
    effect(fn) { cleanup.push(fn()) }, emit() {},
  }
  const id = 'cmdc/deepseek/deepseek-v4.1-flash'
  const efforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const refresh = await registerLocalSender(ctx, { entries: [], inferenceKey: 'fixture-key' }, async () => ({
    baseURL: 'http://127.0.0.1:1/v1', data: [{ id, supported_endpoints: ['/v1/chat/completions'], supported_reasoning_levels: efforts },
      { id: 'cmdc/plain', supported_endpoints: ['/v1/chat/completions'] }],
  }), process.env.PSHERMES_DSH_ENTRY)
  await refresh()
  const resolved = await adapter.resolveModel('pshermes-cmdc', id)
  assert.equal(resolved.name, 'deepseek/deepseek-v4.1-flash')
  assert.deepEqual(resolved.reasoning?.efforts.map(({ id }) => id), efforts)
  assert.equal((await adapter.resolveModel('pshermes-cmdc', 'cmdc/plain')).reasoning, undefined)
})

test('a declared capability override reaches dsh under its catalog id', { skip: !process.env.PSHERMES_DSH_ENTRY }, async t => {
  const cleanup = []
  t.after(() => cleanup.reverse().forEach(dispose => dispose()))
  let adapter
  const ctx = {
    llm: { registerAdapter(_ids, value) { adapter = value; return Object.assign(() => {}, { replace() {} }) } },
    effect(fn) { cleanup.push(fn()) }, emit() {},
  }
  // The declaration names the wire model separately; the listing only ever uses the catalog id.
  const entries = [{ id: 'cmdc/large', model: 'large', capabilities: { input: ['text', 'image'], contextWindow: 200000, maxTokens: 8192 },
    reasoning: { off: null }, definition: { api: 'openai-completions' } }]
  const refresh = await registerLocalSender(ctx, { entries, inferenceKey: 'fixture-key' }, async () => ({
    baseURL: 'http://127.0.0.1:1/v1', data: [{ id: 'cmdc/large', supported_endpoints: ['/v1/chat/completions'] }],
  }), process.env.PSHERMES_DSH_ENTRY)
  await refresh()
  const resolved = await adapter.resolveModel('pshermes-cmdc', 'cmdc/large')
  assert.deepEqual(resolved.inputModalities, ['text', 'image'])
  assert.equal(resolved.context.contextWindow, 200000)
})

test('owned Pi/Hermes catalogs group by connection while the harness keeps its native provider', () => {
  assert.equal(ownedGroup('pshermes', 'cmdc/gpt-5'), 'pshermes-cmdc')
  assert.equal(ownedGroup('pshermes', 'plan@reg1/org/m'), 'pshermes')
  assert.equal(ownedGroup('custom:pshermes', 'cmd/org/model'), 'custom:pshermes-cmd')
  assert.equal(ownedGroupName('pshermes', 'pshermes'), 'openai')
  assert.equal(ownedGroupName('custom:pshermes', 'custom:pshermes-cmd'), 'cmd')
  assert.equal(ownedNative('pshermes', 'pshermes-cmdc'), 'pshermes')
  assert.equal(ownedNative('pshermes', 'pshermes'), 'pshermes')
  assert.equal(ownedNative('custom:pshermes', 'custom:pshermes-cmd'), 'custom:pshermes')
  assert.equal(ownedNative('custom:pshermes', 'other'), 'other')
})

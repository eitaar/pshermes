import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'

const root = dirname(dirname(dirname(process.argv[2])))
const load = name => import(pathToFileURL(join(root, 'dist/core', name)))
const { ModelRuntime } = await load('model-runtime.js')
const { SessionManager } = await load('session-manager.js')
const { SettingsManager } = await load('settings-manager.js')
const { createAgentSessionServices, createAgentSessionFromServices } = await load('agent-session-services.js')
const { Type } = await import(pathToFileURL(createRequire(process.argv[2]).resolve('typebox')))
const home = process.env.HOME, baseUrl = process.env.PROBE_URL, apiKey = process.env.PROBE_LOCAL
async function listing() {
  const r = await fetch(`${baseUrl}/models`, { headers: { authorization: `Bearer ${apiKey}` } }); assert.equal(r.status, 200)
  return (await r.json()).data.map(m => m.id)
}
const initial = await listing(); assert.deepEqual(initial, ['fixture/a'])
const refuse = () => { throw Error('Unexpected credential mutation') }
const modelRuntime = await ModelRuntime.create({ credentials: { list: async () => [], read: async () => undefined, modify: refuse, delete: refuse }, modelsPath: null, allowModelNetwork: false })
const settingsManager = SettingsManager.inMemory({ defaultProvider: 'pshermes', defaultModel: initial[0], retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: { enabled: false } })
let tick = 0, publish
const services = await createAgentSessionServices({ cwd: home, agentDir: home, modelRuntime, settingsManager,
  resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'Offline fixture.',
    extensionFactories: [{ name: 'provider-fixture', factory: pi => {
      publish = ids => pi.registerProvider('pshermes', { apiKey, api: 'openai-responses', baseUrl, models: ids.map(id => ({ id, name: id, input: ['text'], reasoning: false, contextWindow: 65536, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })) })
      publish(initial)
      pi.registerTool({ name: 'fixture_tick', label: 'Tick', description: 'Offline fixture.', parameters: Type.Object({}),
        execute: async () => { tick++; return { content: [{ type: 'text', text: process.env.PROBE_TICK }], details: {} } } })
    } }] } })
const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(home), tools: ['fixture_tick'] })
try {
  await session.bindExtensions({})
  const prompt = async (input, want) => {
    await session.prompt(input)
    const last = session.messages.at(-1); assert.equal(last.stopReason, 'stop'); assert.equal(last.content.filter(b => b.type === 'text').map(b => b.text).join(''), want)
  }
  await prompt('first fixture input', 'first fixture reply')
  const ids = await listing(); assert.deepEqual(ids, ['fixture/a', 'fixture/b']); publish(ids)
  const next = (await modelRuntime.getAvailable('pshermes')).find(m => m.id === ids[1]); assert.ok(next)
  await session.setModel(next); await prompt('second fixture input', 'offline complete'); assert.equal(tick, 1)
  for (const f of ['auth.json', 'models.json']) assert.equal(existsSync(join(home, f)), false)
} finally { session.dispose() }

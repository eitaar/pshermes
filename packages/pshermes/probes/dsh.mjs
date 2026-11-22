import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { installProviderHostRoutes } from '@pshermes/hermes-adapter/provider-host'
const require = createRequire(process.argv[2]), load = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)))
const { Context } = await load('cordis'), ctx = new Context(), forks = [], events = []
const mount = async plugin => { const f = ctx.plugin(plugin, {}); forks.push(f); await f.await() }
const pi = await load('dsh-llm-pi-ai'), llm = await load('dsh-llm')
let tick = 0
const routes = new Map(), catalogUpdates = []
const directory = process.env.PROBE_DIRECTORY
const a = `${process.env.PROBE_QUALIFIER}/a`, b = `${process.env.PROBE_QUALIFIER}/b`
const localDsh = { directory, inferenceKey: process.env.PROBE_LOCAL, entries: [{
  model: a, name: 'Fixture A', capabilities: { input: ['text'], contextWindow: 32000, maxTokens: 2000 },
  reasoning: { off: null }, definition: { api: 'openai-responses' },
}] }
const path = '/api/pshermes/provider/models'
async function refresh() {
  const response = await routes.get(path)?.fetch(new Request(`http://localhost${path}`))
  assert.equal(response?.status ?? 404, 204, 'owner refresh must reach the production Host route')
  assert.equal(await response.text(), '')
}
try {
  for (const name of ['dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) await mount((await load(name)).default)
  await mount(await load('dsh-tool-executor-native'))
  const neighbor = { neighbor: { api: 'openai-responses', baseURL: process.env.PROBE_URL, models: [{ id: 'other' }] } }
  await mount({ name: 'stock-neighbor', inject: ['llm'], apply: child => pi.apply(child, { providers: { get: () => neighbor } }) })
  ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } })
  ctx.on('llm/models-updated', provider => catalogUpdates.push(provider))
  await mount({ name: 'local-provider', inject: ['llm', 'connection'], apply(child) {
    return installProviderHostRoutes(child, directory, localDsh, process.argv[2])
  } })
  await refresh()
  await mount({ name: 'fixture-tool', inject: ['tools'], apply(child) {
    child.tools.register({ name: 'fixture_tick', description: 'Offline fixture.', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => { tick++; return process.env.PROBE_TICK } })
  } })
  ctx.on('session/event', (_s, e) => events.push(e)); await mount((await load('dsh-agent-loop')).default)
  const list = async () => (await ctx.llm.listModels('pshermes')).map(m => m.id)
  assert.deepEqual(await list(), [a])
  const agent = await ctx.agentLoop.create('local-provider-fixture', { provider: 'pshermes', model: a }, { cwd: process.env.HOME })
  async function prompt(text, want) {
    agent.followup(llm.createUserMessage({ source: { kind: 'user', rpcId: 'probe' }, content: [{ type: 'text', text }] })); await agent.whenIdle()
    const reason = events.filter(e => e.type === 'turn/end').at(-1)?.data.reason
    assert.equal(reason?.kind, 'completed', JSON.stringify(reason)?.replaceAll(process.env.PROBE_LOCAL, '[redacted]'))
    assert.equal(events.filter(e => e.type === 'assistant/message').at(-1)?.data.message.content.filter(b => b.type === 'text').map(b => b.text).join(''), want)
  }
  await prompt('first fixture input', 'first fixture reply')
  const beforeUpdate = catalogUpdates.length
  await Promise.all([refresh(), refresh()])
  await refresh()
  assert.deepEqual(catalogUpdates.slice(beforeUpdate), ['pshermes'])
  assert.deepEqual((await ctx.llm.listModels('neighbor')).map(m => m.id), ['other'])
  const ids = await list(); assert.deepEqual(ids, [a, b]); agent.model.select({ provider: 'pshermes', model: ids[1] })
  await prompt('second fixture input', 'offline complete'); assert.equal(tick, 1)
  await refresh()
  assert.deepEqual(await list(), [a])
  await assert.rejects(ctx.llm.prepareCall({ provider: 'pshermes', model: b }), { code: 'UNKNOWN_MODEL' })
} finally { for (const f of forks.reverse()) await f.dispose() }

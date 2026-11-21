import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const require = createRequire(process.argv[2]), load = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)))
const { Context } = await load('cordis'), ctx = new Context(), forks = [], events = []
const mount = async plugin => { const f = ctx.plugin(plugin, {}); forks.push(f); await f.await() }
const pi = await load('dsh-llm-pi-ai'), llm = await load('dsh-llm')
let tick = 0, profiles
async function refresh() {
  const res = await fetch(`${process.env.PROBE_URL}/models`, { headers: { authorization: `Bearer ${process.env.PROBE_LOCAL}` } }); assert.equal(res.status, 200)
  const models = (await res.json()).data.map(({ id }) => ({ id }))
  profiles = { pshermes: { baseURL: process.env.PROBE_URL, api: 'openai-responses', apiKeyEnv: 'PROBE_LOCAL', models, retryPolicy: { mode: 'normal', maxRetries: 0 } } }
}
try {
  for (const name of ['dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) await mount((await load(name)).default)
  await mount(await load('dsh-tool-executor-native'))
  await refresh()
  await mount({ name: 'fixture-provider', inject: ['llm'], apply: child => pi.apply(child, { providers: { get: () => profiles } }) })
  await mount({ name: 'fixture-tool', inject: ['tools'], apply(child) {
    child.tools.register({ name: 'fixture_tick', description: 'Offline fixture.', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => { tick++; return process.env.PROBE_TICK } })
  } })
  ctx.on('session/event', (_s, e) => events.push(e)); await mount((await load('dsh-agent-loop')).default)
  const list = async () => (await ctx.llm.listModels('pshermes')).map(m => m.id)
  assert.deepEqual(await list(), ['fixture/a'])
  const agent = await ctx.agentLoop.create('local-provider-fixture', { provider: 'pshermes', model: 'fixture/a' }, { cwd: process.env.HOME })
  async function prompt(text, want) {
    agent.followup(llm.createUserMessage({ source: { kind: 'user', rpcId: 'probe' }, content: [{ type: 'text', text }] })); await agent.whenIdle()
    const reason = events.filter(e => e.type === 'turn/end').at(-1)?.data.reason
    assert.equal(reason?.kind, 'completed', JSON.stringify(reason)?.replaceAll(process.env.PROBE_LOCAL, '[redacted]'))
    assert.equal(events.filter(e => e.type === 'assistant/message').at(-1)?.data.message.content.filter(b => b.type === 'text').map(b => b.text).join(''), want)
  }
  await prompt('first fixture input', 'first fixture reply')
  await refresh(); ctx.emit('llm/models-updated', 'pshermes')
  const ids = await list(); assert.deepEqual(ids, ['fixture/a', 'fixture/b']); agent.model.select({ provider: 'pshermes', model: ids[1] })
  await prompt('second fixture input', 'offline complete'); assert.equal(tick, 1)
} finally { for (const f of forks.reverse()) await f.dispose() }

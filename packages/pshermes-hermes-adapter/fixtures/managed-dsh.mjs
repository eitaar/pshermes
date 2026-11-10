import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { installDshAuthentication, dshAccessReference } from '../src/dsh-auth.js'

/** Caller preloads managed-pi-wire's socket/secret guards and owns the synthetic Host. */
export async function runManagedDsh(authority, root, entry) {
  const require = createRequire(entry)
  const native = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)))
  const { Context } = await native('cordis')
  const ctx = new Context()
  const forks = []
  const events = []
  const mount = async (plugin, config = {}) => { const fork = ctx.plugin(plugin, config); forks.push(fork); await fork.await() }
  const model = 'gpt-6.1-sol'
  try {
    await mount({ name: 'strict-empty-credentials', apply(child) {
      child.provide('credentials', { resolve: async () => undefined, readRecord: async () => undefined,
        listRecords: async () => [], modifyRecord: async () => { assert.fail('native credential mutation') } })
    } })
    for (const name of ['dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) await mount((await native(name)).default)
    ctx.on('session/event', (_session, event) => { events.push(event) })
    const provider = await native('dsh-llm-pi-ai')
    await mount({ name: 'native-siwc-provider', inject: ['llm'], apply(child) {
      provider.apply(child, provider.Config({ providers: { openai: { apiKeyEnv: dshAccessReference,
        baseURL: 'https://api.openai.com/v1', api: 'openai-responses', models: [{ id: model }], reasoning: 'high',
        retryPolicy: { mode: 'normal', maxRetries: 0 } } } }))
    } })
    const { isAgentLoopRequest } = await native('dsh-llm')
    await mount({ name: 'central-dsh-auth', apply: child => installDshAuthentication(child, { authority, models: [model], isAgentLoopRequest }) })
    await mount({ name: 'fixture-write', inject: ['tools'], apply(child) {
      child.tools.register({ name: 'write', description: 'Write the one fixture clock marker.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
        output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'fixture tool ran' }] },
        execute: async ({ path, content }) => {
          assert.equal(path, join(root, 'clock-step'))
          assert.equal(content, 'fixture tool ran')
          await writeFile(path, content)
          return null
        } })
    } })
    await mount((await native('dsh-agent-loop')).default)
    const agent = await ctx.agentLoop.create('managed-central-dsh', { provider: 'openai', model, reasoningEffort: 'high' }, { cwd: root })
    await authority.preflight()
    const { createUserMessage } = await native('dsh-llm')
    agent.followup(createUserMessage({ source: { kind: 'user', rpcId: 'fixture' }, content: [{ type: 'text', text: 'Run the local fixture tool.' }] }))
    await agent.whenIdle()
    assert.equal(events.filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind, 'completed')
    const last = events.filter(event => event.type === 'assistant/message').at(-1)?.data.message
    assert.equal(last.content.filter(block => block.type === 'text').map(block => block.text).join(''), 'offline complete')
  } finally { for (const fork of forks.reverse()) await fork.dispose() }
}

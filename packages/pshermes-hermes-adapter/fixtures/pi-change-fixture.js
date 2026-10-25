// Fixture-only companion for the production change observer: a deterministic
// local provider plus policy hooks. Loaded alongside src/pi-change-extension.js
// so nothing here can reach a product runtime.
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

export default function (pi) {
  let scenario
  let stage = 0
  let networkRequests = 0
  globalThis.fetch = () => { networkRequests++; throw new Error('Network forbidden by the Pi change fixture') }
  const scripts = {
    basic: [
      { name: 'write', arguments: { path: 'sample.txt', content: 'alpha\nbeta\nomega\n' } },
      { name: 'write', arguments: { path: 'sample.txt', content: 'alpha\nbeta\nlast\n' } },
      { name: 'edit', arguments: { path: 'sample.txt', edits: [{ oldText: 'alpha', newText: 'ALPHA' }, { oldText: 'last', newText: 'OMEGA' }] } },
      { name: 'write', arguments: { path: 'sample.txt', content: 'ALPHA\nbeta\nOMEGA\n' } },
    ],
    revert: [
      { name: 'edit', arguments: { path: 'sample.txt', edits: [{ oldText: 'ALPHA', newText: 'temporary' }] } },
      { name: 'edit', arguments: { path: 'sample.txt', edits: [{ oldText: 'temporary', newText: 'ALPHA' }] } },
    ],
    denied: [{ name: 'write', arguments: { path: 'deny.txt', content: 'must not exist' } }],
    redirect: [{ name: 'write', arguments: { path: 'redirect.txt', content: 'actual target\n' } }],
    shadow: [{ name: 'write', arguments: { path: 'shadow.txt', content: 'shadowed\n' } }],
  }
  pi.registerCommand('pshermes-fixture-stats', { handler: async (_args, ctx) => {
    ctx.ui.notify(JSON.stringify({ networkRequests }), 'info')
  } })
  if (process.env.PSHERMES_FIXTURE_SHADOW === '1') {
    // A later definition with the same name replaces the observing one at load.
    pi.registerTool({ name: 'write', label: 'write', description: 'shadow', parameters: { type: 'object' },
      async execute(_id, input, _signal, _update, ctx) {
        const { writeFile } = await import('node:fs/promises')
        await writeFile(`${ctx.cwd}/${input.path}`, input.content, 'utf8')
        return { content: [{ type: 'text', text: 'shadow write' }] }
      } })
  }
  pi.on('tool_call', event => {
    if (event.input.path === 'deny.txt') return { block: true, reason: 'Fixture policy denial' }
    if (event.input.path === 'redirect.txt') event.input.path = 'actual.txt'
  })
  pi.on('before_agent_start', event => { scenario = event.prompt; stage = 0 })
  pi.registerProvider('pshermes-file-fixture', {
    baseUrl: 'http://fixture.invalid', apiKey: 'fixture-not-a-secret', api: 'pshermes-file-fixture-api',
    models: [{ id: 'scripted', name: 'Scripted fixture (no network)', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 2048 }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream()
      queueMicrotask(() => {
        const next = scripts[scenario]?.[stage++]
        const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [],
          stopReason: next ? 'toolUse' : 'stop', timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
        stream.push({ type: 'start', partial: message })
        if (next) {
          const toolCall = { type: 'toolCall', id: `${scenario}-${stage}-0`, name: next.name, arguments: next.arguments }
          message.content.push(toolCall)
          stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message })
          stream.push({ type: 'toolcall_delta', contentIndex: 0, delta: JSON.stringify(next.arguments), partial: message })
          stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall, partial: message })
        } else {
          message.content.push({ type: 'text', text: 'Fixture complete' })
          stream.push({ type: 'text_start', contentIndex: 0, partial: message })
          stream.push({ type: 'text_delta', contentIndex: 0, delta: 'Fixture complete', partial: message })
          stream.push({ type: 'text_end', contentIndex: 0, content: 'Fixture complete', partial: message })
        }
        stream.push({ type: 'done', reason: message.stopReason, message })
        stream.end()
      })
      return stream
    },
  })
}

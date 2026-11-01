import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
export async function probeSiwcContract(harness) {
  const { probeCodexContract } = await import('./codex-native-contract.mjs')
  return probeCodexContract({ harness, mode: harness === 'hermes' ? 'siwc-adapter' : 'siwc' })
}

export async function probeSiwcLoop(harness, outcome = 'completed') {
  assert(['completed', 'failed', 'incomplete', 'truncated'].includes(outcome))
  const { probeCodexContract } = await import('./codex-native-contract.mjs')
  return probeCodexContract({ harness, mode: outcome === 'completed' ? 'siwc-loop' : 'siwc-loop-' + outcome })
}

export async function probeStockSiwcHermes() {
  const { probeCodexContract } = await import('./codex-native-contract.mjs')
  return probeCodexContract({ harness: 'hermes', mode: 'siwc' })
}

/** Called only after codex-native-contract installs filesystem/socket/child guards. */
export async function probeSiwcNode(harness) {
  const access = 'fixture-siwc-access-only'
  const modelId = 'gpt-6.1-sol'
  const requests = []
  let nativeRefreshCalls = 0
  const forbid = async () => { nativeRefreshCalls++; throw new Error('native credential mutation forbidden') }
  globalThis.fetch = async (url, options) => {
    const headers = new Headers(options.headers)
    let body
    try { body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
    catch { throw new Error('synthetic native body is not valid JSON') }
    requests.push({ url: String(url), bearerMatches: headers.get('authorization') === 'Bearer ' + access, body })
    return new Response(JSON.stringify({ error: { message: 'offline request construction capture', type: 'invalid_request_error' } }),
      { status: 400, headers: { 'content-type': 'application/json' } })
  }
  const tool = { name: 'fixture_tick', description: 'A local synthetic tool.', parameters: { type: 'object', properties: {} } }
  if (harness === 'pi') {
    const piRoot = dirname(dirname(dirname(process.env.PSHERMES_PI_CLI)))
    const { ModelRuntime } = await import(pathToFileURL(join(piRoot, 'dist/core/model-runtime.js')))
    const runtime = await ModelRuntime.create({ credentials: { read: async () => undefined, list: async () => [],
      modify: forbid, delete: forbid }, modelsPath: null, allowModelNetwork: false })
    const model = runtime.getModel('openai', modelId)
    assert(model, 'installed native OpenAI model missing')
    const reply = { role: 'assistant', content: [{ type: 'text', text: 'first synthetic reply' }],
      api: 'openai-responses', provider: 'openai', model: modelId,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: 1 }
    await runtime.completeSimple(model, { systemPrompt: 'Offline SIWC contract.', tools: [tool], messages: [
      { role: 'user', content: 'first synthetic input', timestamp: 0 }, reply,
      { role: 'user', content: 'second synthetic input', timestamp: 2 },
    ] }, { apiKey: access, reasoning: 'high', maxTokens: 256, temperature: 0.5,
      cacheRetention: 'long', maxRetries: 0 })
  } else {
    const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
    const native = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)))
    const { Context } = await native('cordis')
    const llm = await native('dsh-llm')
    const provider = await native('dsh-llm-pi-ai')
    const ctx = new Context()
    const forks = []
    const mount = async (plugin, config = {}) => { const fork = ctx.plugin(plugin, config); forks.push(fork); await fork.await() }
    try {
      await mount({ name: 'siwc-access-only', apply(child) { child.provide('credentials', {
        resolve: async ref => ref === 'SIWC_FIXTURE_ACCESS' ? { value: access, source: 'fixture' } : undefined,
        readRecord: async () => undefined, listRecords: async () => [], modifyRecord: forbid,
      }) } })
      await mount(llm.default)
      await mount({ name: 'siwc-native-provider', inject: ['llm'], apply(child) {
        provider.apply(child, provider.Config({ providers: { openai: {
          apiKeyEnv: 'SIWC_FIXTURE_ACCESS', models: [{ id: modelId }], reasoning: 'high',
        } } }))
      } })
      const user = text => llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', rpcId: 'fixture' } })
      try {
        for await (const _chunk of ctx.llm.stream({ provider: 'openai', model: modelId, reasoningEffort: 'high',
          maxTokens: 256, temperature: 0.5, system: 'Offline SIWC contract.', tools: [tool], messages: [
            user('first synthetic input'), llm.createAssistantMessage({ content: [{ type: 'text', text: 'first synthetic reply' }],
              source: { provider: 'openai', model: modelId } }), user('second synthetic input'),
          ] })) { /* final synthetic HTTP intentionally rejects */ }
      } catch (error) { if (requests.length === 0) throw error }
    } finally { for (const fork of forks.reverse()) await fork.dispose() }
  }
  return { requests, nativeRefreshCalls }
}

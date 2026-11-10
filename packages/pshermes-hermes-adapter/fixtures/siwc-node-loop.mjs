import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

/** Runs only inside the audited native-contract child. */
export async function probeSiwcNodeLoop(harness, outcome = 'completed', admission, managed = false) {
  if (admission) assert.equal(harness, 'dsh')
  const access = 'fixture-siwc-access-only'
  const modelId = 'gpt-6.1-sol'
  const root = process.env.CODEX_CONTRACT_ROOT
  const requests = []
  let nativeRefreshCalls = 0
  let toolCalls = 0
  let admissions = 0
  let settlements = 0
  let uncertain = false
  const forbid = async () => { nativeRefreshCalls++; throw new Error('native credential mutation forbidden') }
  globalThis.fetch = async (url, options) => {
    const headers = new Headers(options.headers)
    let body
    try { body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
    catch { throw new Error('native synthetic request is not valid JSON') }
    const bearerMatches = admission ? await admission.matches(headers.get('authorization')) : headers.get('authorization') === 'Bearer ' + (managed && toolCalls ? access + '-renewed' : access)
    requests.push({ url: String(url), bearerMatches, body })
    assert(requests.length <= 6, 'unexpected native retry/replay')
    const failing = requests.length > 1 && !['completed', 'completed-cr', 'completed-no-media', 'completed-mixed-media'].includes(outcome)
    const text = failing ? 'uncommitted synthetic output' : requests.length === 1 ? 'first synthetic reply' : 'offline complete'
    const item = requests.length === 2 && !failing
      ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'fixture_tick', arguments: '{}', status: 'completed' }
      : { type: 'message', id: 'msg_' + requests.length, role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }] }
    const response = { id: 'resp_' + requests.length, object: 'response', model: modelId, status: 'completed',
      output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item }]
    if (!failing) events.push({ type: 'response.completed', response })
    else if (outcome !== 'truncated') events.push({ type: 'response.' + outcome, response: {
      ...response, status: outcome, error: outcome === 'failed' ? { code: 'subscription_sharing_workplace_individual_usage_limit_exceeded',
        message: managed ? 'Synthetic provider echoed ' + access : 'Synthetic usage limit' } : null, incomplete_details: outcome === 'incomplete' ? { reason: 'max_output_tokens' } : null,
    } })
    const newline = outcome === 'completed-cr' ? '\r' : '\n'
    return new Response(new TextEncoder().encode(events.map(event => `event: ${event.type}${newline}data: ${JSON.stringify(event)}${newline}${newline}`).join('')),
      { headers: outcome === 'completed-no-media' ? {} : { 'content-type': outcome === 'completed-mixed-media' ? 'Text/Event-Stream; charset=utf-8' : 'text/event-stream' } })
  }
  await admission?.start()
  if (harness === 'pi') {
    const piRoot = dirname(dirname(dirname(process.env.PSHERMES_PI_CLI)))
    const load = file => import(pathToFileURL(join(piRoot, 'dist/core', file)))
    const { ModelRuntime } = await load('model-runtime.js')
    const { SessionManager } = await load('session-manager.js')
    const { SettingsManager } = await load('settings-manager.js')
    const { createAgentSessionServices, createAgentSessionFromServices } = await load('agent-session-services.js')
    const { openaiProvider } = await import(pathToFileURL(join(dirname(piRoot), 'pi-ai/dist/providers/openai.js')))
    const { Type } = await import(pathToFileURL(createRequire(join(piRoot, 'package.json')).resolve('typebox')))
    const base = openaiProvider()
    const modelRuntime = await ModelRuntime.create({ credentials: { read: async () => undefined,
      list: async () => [], modify: forbid, delete: forbid }, modelsPath: null, allowModelNetwork: false })
    const settingsManager = SettingsManager.inMemory({ defaultProvider: 'openai', defaultModel: modelId,
      defaultThinkingLevel: 'high', compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: { enabled: false } })
    const services = await createAgentSessionServices({ cwd: root, agentDir: root, modelRuntime, settingsManager,
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        systemPrompt: 'Offline SIWC contract.',
        extensionFactories: [{ name: 'siwc-access-tool-fixture', factory: pi => {
          pi.registerProvider({ ...base, auth: { oauth: { ...base.auth.oauth, login: forbid, refresh: forbid },
            apiKey: { name: 'pshermes fixture', check: async () => ({ type: 'oauth', source: 'fixture' }),
              resolve: async () => ({ source: 'fixture', auth: { apiKey: access } }) } } })
          pi.registerTool({ name: 'fixture_tick', label: 'Fixture tick', description: 'A local synthetic tool.', parameters: Type.Object({}),
            execute: async () => { toolCalls++; return { content: [{ type: 'text', text: 'fixture tool ran' }], details: {} } } })
        } }] } })
    assert.deepEqual(services.diagnostics.filter(d => d.type === 'error'), [])
    const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(root),
      tools: ['fixture_tick'], thinkingLevel: 'high' })
    try {
      await session.bindExtensions({})
      await session.prompt('first synthetic input')
      await session.prompt('second synthetic input')
      const last = session.messages.at(-1)
      return { requests, nativeRefreshCalls, toolCalls, completed: last.stopReason === 'stop',
        finalResponse: last.content.filter(block => block.type === 'text').map(block => block.text).join('') }
    } finally { session.dispose() }
  }
  const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
  const native = name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)))
  const { Context } = await native('cordis')
  const llm = await native('dsh-llm')
  const provider = await native('dsh-llm-pi-ai')
  const ctx = new Context()
  const forks = []
  const mount = async (plugin, config = {}) => { const fork = ctx.plugin(plugin, config); forks.push(fork); await fork.await() }
  const events = []
  try {
    await mount({ name: 'siwc-access-only', apply(child) { child.provide('credentials', {
      resolve: async ref => ref === 'SIWC_FIXTURE_ACCESS' ? { value: admission?.readAccess() ?? access, source: 'fixture' } : undefined,
      readRecord: async () => undefined, listRecords: async () => [], modifyRecord: forbid,
    }) } })
    for (const name of ['dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) {
      await mount((await native(name)).default)
    }
    ctx.on('session/event', (_session, event) => { events.push(event) })
    await mount({ name: 'siwc-native-provider', inject: ['llm'], apply(child) {
      provider.apply(child, provider.Config({ providers: { openai: {
        apiKeyEnv: managed ? 'PSHERMES_CHATGPT_ACCESS' : 'SIWC_FIXTURE_ACCESS', models: [{ id: modelId }], reasoning: 'high',
      } } }))
    } })
    if (managed) {
      const { installDshAuthentication } = await import('../src/dsh-auth.js')
      await mount({ name: 'managed-dsh-auth', apply(child) {
        installDshAuthentication(child, { models: [modelId], isAgentLoopRequest: llm.isAgentLoopRequest, authority: {
          isConfigured: async () => true,
          begin: async () => {
            if (uncertain) throw new Error('fixture uncertainty refuses replay')
            admissions++
            return { requestId: String(admissions), accessToken: toolCalls ? access + '-renewed' : access }
          },
          finish: async () => { settlements++ },
          uncertain: async () => { uncertain = true },
        } })
      } })
    }
    await mount({ name: 'siwc-local-tool', inject: ['tools'], apply(child) {
      child.tools.register({ name: 'fixture_tick', description: 'A local synthetic tool.', parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'fixture tool ran' }] },
        execute: async () => { toolCalls++; return null } })
    } })
    await mount((await native('dsh-agent-loop')).default)
    const agent = await ctx.agentLoop.create(admission?.sessionId ?? 'siwc-loop-fixture', { provider: 'openai', model: modelId, reasoningEffort: 'high' }, { cwd: root })
    const snapshot = () => ({ canonicalHash: createHash('sha256').update(JSON.stringify(agent.session.snapshotEvents())).digest('hex'),
      inbox: { nextTurn: agent.inbox.nextTurn, nextStep: agent.inbox.nextStep }, status: agent.status, requests: requests.length })
    let refusal
    let inputIndex = 0
    for (const text of ['first synthetic input', 'second synthetic input']) {
      if (admission) {
        const before = snapshot()
        try { await admission.beforeInput(inputIndex++) }
        catch (error) { refusal = { code: error.code, before, after: snapshot() }; break }
      }
      agent.followup(llm.createUserMessage({ source: { kind: 'user', rpcId: 'fixture' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    const last = events.filter(event => event.type === 'assistant/message').at(-1)
    return { requests, nativeRefreshCalls, toolCalls, admissions, settlements, uncertain, failures: events.filter(event => event.type === 'turn/end').map(event => event.data.reason), sessionId: agent.session.id, refusal,
      completed: events.filter(event => event.type === 'turn/end').at(-1)?.data.reason?.kind === 'completed',
      finalResponse: last?.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('') }
  } finally { for (const fork of forks.reverse()) await fork.dispose() }
}

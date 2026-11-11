import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { installDshAuthentication, dshAccessReference } from '../src/dsh-auth.js'

/** Exact rc.5 dispatch services, including native first-prompt title and retry; no network or user storage. */
export async function probeDshOneSend(outcome) {
  const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
  assert.equal(require('@deepseek-ai/dsh/package.json').version, '0.2.1-rc.5')
  const native = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)))
  const { Context } = await native('cordis')
  const llm = await native('dsh-llm')
  const ctx = new Context()
  const forks = [], events = [], streams = [], admissions = [], requests = [], finished = [], uncertain = [], diagnostics = [], retryPolicies = []
  const root = process.env.CODEX_CONTRACT_ROOT
  const sessionId = 'one-explicit-send'
  const model = 'gpt-6.1-sol'
  const mount = async (plugin, config = {}) => { const fork = ctx.plugin(plugin, config); forks.push(fork); await fork.await() }
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses')
    const headers = new Headers(options.headers)
    const body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body)
    const receipt = admissions.find(id => headers.get('authorization') === 'Bearer fixture-private-access-' + id)
    assert(receipt, 'every actual dispatch must correlate to an admitted receipt')
    requests.push({ receipt, kind: JSON.stringify(body.input).includes('Generate the session title') ? 'session-title' : 'agent-loop',
      model: body.model, effort: body.reasoning?.effort })
    await delay(80)
    if (outcome === 'http429') return new Response('private fixture-private-access-1', { status: 429 })
    if (outcome === 'transport') throw Object.assign(new Error('private fixture-private-access-1'), { cause: { code: 'ECONNRESET' } })
    if (outcome === 'quota-sse') return new Response('event: error\ndata: ' + JSON.stringify({ type: 'error',
      code: 'subscription_sharing_usage_limit_exceeded', message: 'private fixture-private-access-1', sequence_number: 0 }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
    const response = { id: 'resp_fixture', object: 'response', model, status: outcome === 'failed' ? 'failed' : 'completed', output: [],
      ...(outcome === 'failed' ? { error: { code: 'subscription_sharing_workplace_individual_usage_limit_exceeded', message: 'private fixture-private-access-1' } } : {}),
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const item = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'offline reply', annotations: [] }] }
    return new Response([{ type: 'response.created', response: { ...response, status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item },
      { type: outcome === 'failed' ? 'response.failed' : 'response.completed', response: { ...response, output: [item] } }]
      .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  }
  let result
  try {
    await mount({ name: 'one-send-local-carrier', apply(child) {
      child.provide('credentials', { resolve: async () => undefined, readRecord: async () => undefined,
        listRecords: async () => [], modifyRecord: async () => assert.fail('native credential mutation') })
      child.provide('connection', { rpc: { intercept: () => () => {} }, fetch: { register: () => () => {} } })
      child.provide('commands', { registerFileReceiptResolver: () => () => {} })
      child.provide('workspaceRegistry', { archivedSessionIds: [], get: () => undefined })
    } })
    for (const name of ['dsh-typert-registry', 'dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) await mount((await native(name)).default)
    await mount(await native('dsh-session-persistence-jsonl'), { root: join(root, 'history'), compression: 'none' })
    await mount((await native('dsh-session-query-sqlite')).default, { path: join(root, 'query.db'), openAt: 'never' })
    for (const name of ['dsh-fs-local', 'dsh-attachment-local', 'dsh-api-remote-access', 'dsh-client-file-upload']) {
      await mount((await native(name)).default, name === 'dsh-fs-local' ? { cwd: root } : name === 'dsh-attachment-local' ? { dshHome: root } : {})
    }
    await mount((await native('dsh-agent-default-model')).default, { provider: 'openai', model, reasoningEffort: 'high' })
    await mount((await native('dsh-session-title')).default, { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 })
    await mount(await native('dsh-session-title-first-prompt-llm'), { targetWords: 5, targetCjkCharacters: 10, maxInputBytes: 4096, maxOutputTokens: 4096, timeoutMs: 60000 })
    await mount(await native('dsh-llm-retry'))
    const provider = await native('dsh-llm-pi-ai')
    await mount(provider, { providers: { openai: { apiKeyEnv: dshAccessReference, api: 'openai-responses', baseURL: 'https://api.openai.com/v1',
      models: [{ id: model, reasoningEfforts: { high: 'high', low: 'low' } }], retryPolicy: { mode: 'normal', maxRetries: 0 } } } })
    ctx.on('llm/stream', (options, next) => { streams.push({ purpose: options.purpose ?? 'agent-loop', loopOwned: llm.isAgentLoopRequest(options), sessionId: options.sessionId }); return next() })
    await mount({ name: 'one-send-managed-auth', apply(child) {
      installDshAuthentication({ get: key => child.get(key), on: (...args) => child.on(...args), effect: (...args) => child.effect(...args),
        logger: () => ({ warn: (_format, details) => diagnostics.push(details) }) }, {
        models: [model], isAgentLoopRequest: llm.isAgentLoopRequest,
        authority: { isConfigured: async () => true,
          begin: async () => { if (uncertain.length) throw Object.assign(new Error('held'), { code: 'auth/request-uncertain' }); const id = String(admissions.length + 1); admissions.push(id); return { requestId: id, accessToken: 'fixture-private-access-' + id } },
          finish: async id => finished.push(id), uncertain: async id => uncertain.push(id) },
      })
    } })
    await mount((await native('dsh-agent-loop')).default)
    await mount((await native('dsh-api-session-controller')).SessionController)
    const { TYPERT } = await native('dsh-api-session-controller/typert')
    await mount({ name: 'one-send-descriptors', inject: ['typert'], apply(child) { child.typert.register(TYPERT) } })
    await mount((await native('dsh-api-gateway')).default)
    ctx.on('session/event', (_session, event) => events.push(event))
    ctx.on('agent/request-error', (payload, next) => {
      retryPolicies.push({ mode: payload.retryPolicy?.mode, maxRetries: payload.retryPolicy?.maxRetries })
      return next()
    })
    const invoke = (method, request) => ctx.typertGateway.invoke({ namespace: 'session', method, args: { request },
      peer: { id: 'offline-owner', ctx, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} } })
    await invoke('create', { sessionId, cwd: root })
    await invoke('prompt', { sessionId, requestId: 'one-send', mode: 'queue', content: [{ type: 'text', text: 'One explicit offline input. No tools.' }] })
    await ctx.agents.get(sessionId).whenIdle()
    await delay(200)
    result = { requests, admissions, finished, uncertain, streams, diagnostics, retryPolicies,
      requestHeaders: events.filter(event => event.type === 'request/header').length,
      titleAttempts: events.filter(event => event.type === 'session/title-llm-request').length,
      retries: events.filter(event => event.type === 'llm/retry').length,
      turns: events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind) }
  } finally { for (const fork of forks.toReversed()) await fork.dispose() }
  return result
}

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { isDeepStrictEqual } from 'node:util'

/** Fixture-only admission around the real dsh controller; no production auth. */
export async function probeDshController() {
  const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
  const native = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)))
  const { Context } = await native('cordis')
  const root = process.env.CODEX_CONTRACT_ROOT
  const historyRoot = join(root, 'history')
  const sessionId = 'siwc-controller-fixture'
  const requests = []
  const nativeHeaders = []
  const refusals = []
  const validation = []
  const guardDisposals = []
  let clock = 0
  let generation = 'fixture-grant-1'
  const installedGeneration = generation
  let access = { value: 'fixture-siwc-access-0', epoch: 0, expiresAt: 600000 }
  let snapshot = { ...access }
  let failRefresh = false
  let refreshCalls = 0
  let authChecks = 0
  let nativeRefreshCalls = 0
  let completedTurns = 0
  let heldResponse
  const nativeAuthMutation = async () => { nativeRefreshCalls++; throw new Error('native credential mutation forbidden') }
  const failure = (code, message) => Object.assign(new Error(message), { code })
  const resolve = async signal => {
    authChecks++
    signal?.throwIfAborted()
    if (generation !== installedGeneration) throw failure('fixture/adoption-required', 'grant changed')
    if (access.expiresAt - clock <= 300000) {
      if (failRefresh) throw failure('fixture/refresh-failed', 'synthetic refresh refused')
      refreshCalls++
      access = { value: 'fixture-siwc-access-' + refreshCalls, epoch: refreshCalls, expiresAt: clock + 600000 }
    }
    signal?.throwIfAborted()
    return { ...access }
  }
  globalThis.fetch = async (url, options) => {
    const headers = new Headers(options.headers)
    let body
    try { body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
    catch { throw new Error('native controller body is not valid JSON') }
    requests.push({ url: String(url), bearerMatches: headers.get('authorization') === 'Bearer ' + access.value, body })
    assert(requests.length <= 4, 'unexpected native replay')
    const turn = requests.length
    const item = { type: 'message', id: 'msg_controller_' + turn, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'controller reply ' + turn, annotations: [] }] }
    const response = { id: 'resp_controller_' + turn, object: 'response', model: 'gpt-6.1-sol', status: 'completed',
      output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]
    if (heldResponse) {
      heldResponse.started.resolve()
      await heldResponse.release.promise
    }
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } })
  }
  let ctx
  let forks = []
  let nativeEvents = 0
  const close = async () => {
    for (const fork of forks.toReversed()) await fork.dispose()
    forks = []
  }
  const open = async () => {
    ctx = new Context()
    nativeEvents = 0
    const mount = async (plugin, config = {}) => {
      const fork = ctx.plugin(plugin, config)
      forks.push(fork)
      await fork.await()
    }
    await mount({ name: 'controller-fixture-leaves', apply(child) {
      child.provide('credentials', { resolve: async ref => ref === 'SIWC_CONTROLLER_ACCESS'
        ? { value: snapshot.value, source: 'access-only-fixture' } : undefined,
      readRecord: async () => undefined, listRecords: async () => [], modifyRecord: nativeAuthMutation })
      // No physical carrier, commands or Workspace is exercised by this in-process ingress.
      child.provide('connection', { rpc: { intercept: () => () => {} }, fetch: { register: () => () => {} } })
      child.provide('commands', { registerFileReceiptResolver: () => () => {} })
      child.provide('workspaceRegistry', { archivedSessionIds: [], get: () => undefined })
    } })
    for (const name of ['dsh-typert-registry', 'dsh-session-projection', 'dsh-session', 'dsh-llm',
      'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) await mount((await native(name)).default)
    await mount(await native('dsh-session-persistence-jsonl'), { root: historyRoot, compression: 'none' })
    await mount((await native('dsh-session-query-sqlite')).default, { path: join(root, 'query.db'), openAt: 'never' })
    await mount((await native('dsh-fs-local')).default, { cwd: root })
    await mount((await native('dsh-attachment-local')).default, { dshHome: root })
    await mount((await native('dsh-api-remote-access')).default)
    await mount((await native('dsh-client-file-upload')).default)
    await mount((await native('dsh-agent-default-model')).default,
      { provider: 'openai', model: 'gpt-6.1-sol', reasoningEffort: 'high' })
    const provider = await native('dsh-llm-pi-ai')
    await mount({ name: 'siwc-controller-provider', inject: ['llm'], apply(child) {
      provider.apply(child, provider.Config({ providers: { openai: {
        apiKeyEnv: 'SIWC_CONTROLLER_ACCESS', models: [{ id: 'gpt-6.1-sol' }], reasoning: 'high',
      } } }))
    } })
    await mount((await native('dsh-agent-loop')).default)
    await mount((await native('dsh-api-session-controller')).SessionController)
    const { TYPERT } = await native('dsh-api-session-controller/typert')
    await mount({ name: 'native-session-descriptors', inject: ['typert'], apply(child) { child.typert.register(TYPERT) } })
    await mount((await native('dsh-api-gateway')).default)
    ctx.on('session/event', (_session, event) => {
      nativeEvents++
      if (event.type === 'request/header') nativeHeaders.push(event.data.header)
      if (event.type === 'turn/end' && event.data.reason?.kind === 'completed') completedTurns++
    })
    for (const event of ['session/created', 'session/disposed', 'agent/inbox/inserted']) ctx.on(event, () => { nativeEvents++ })
    await mount({ name: 'fixture-controller-admission', inject: ['sessionController', 'agents'], apply(child) {
      const controller = child.sessionController
      const originals = { create: controller.create, prompt: controller.prompt }
      const descriptors = { create: Object.getOwnPropertyDescriptor(controller, 'create'),
        prompt: Object.getOwnPropertyDescriptor(controller, 'prompt') }
      const pending = new Set()
      const admit = async (request, signal, original, kind, receiver) => {
        const id = request.sessionId
        signal?.throwIfAborted()
        if (pending.has(id) || child.agents.get(id)?.status === 'running') {
          throw failure('fixture/admission-busy', 'native work or admission is busy')
        }
        pending.add(id)
        try {
          const next = await resolve(signal)
          signal?.throwIfAborted()
          snapshot = next
          return await original.call(receiver, request, ...(kind === 'prompt' ? [signal] : []))
        } finally { pending.delete(id) }
      }
      const create = function (request) { return admit(request, undefined, originals.create, 'create', this) }
      const prompt = function (request, signal) { return admit(request, signal, originals.prompt, 'prompt', this) }
      controller.create = create
      controller.prompt = prompt
      child.effect(() => () => {
        // Cordis returns fresh method proxies on property reads.
        for (const [name, wrapper] of Object.entries({ create, prompt })) {
          if (Object.getOwnPropertyDescriptor(controller, name)?.value !== wrapper) continue
          if (descriptors[name]) Object.defineProperty(controller, name, descriptors[name])
          else delete controller[name]
        }
        guardDisposals.push({ controllerAlive: !!ctx.sessionController,
          createRestored: isDeepStrictEqual(Object.getOwnPropertyDescriptor(controller, 'create'), descriptors.create),
          promptRestored: isDeepStrictEqual(Object.getOwnPropertyDescriptor(controller, 'prompt'), descriptors.prompt) })
      }, 'fixture-controller-admission.restore')
    } })
    assert(ctx.sessionController && ctx.typertGateway, 'native controller/Gateway must be active')
    assert.equal(ctx.typert.local.get('session/prompt').parameters[0].wire, 'request')
  }
  const invoke = (method, request, options = {}) => ctx.typertGateway.invoke({
    namespace: 'session', method, args: request === undefined ? {} : { request }, signal: options.signal,
    peer: { id: 'fixture-peer', ctx, principal: options.principal ?? { kind: 'owner' },
      signal: new AbortController().signal, interactions: 'none', dispose: async () => {} },
  })
  const prompt = (turn, options) => invoke('prompt', { sessionId, requestId: 'controller-rpc-' + turn,
    content: [{ type: 'text', text: 'controller input ' + turn }], mode: 'queue' }, options)
  const state = async () => {
    let canonical
    try { canonical = await ctx.sessionQuery.readSession(sessionId) }
    catch (error) { if (error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error }
    const files = existsSync(historyRoot) ? readdirSync(historyRoot, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => [join(entry.parentPath, entry.name).slice(historyRoot.length),
        createHash('sha256').update(readFileSync(join(entry.parentPath, entry.name))).digest('hex')]).sort() : []
    const agent = ctx.agents.get(sessionId)
    return { canonicalHash: createHash('sha256').update(JSON.stringify(canonical ?? null)).digest('hex'),
      inbox: agent ? { nextTurn: agent.inbox.nextTurn, nextStep: agent.inbox.nextStep } : null,
      liveAgent: !!agent, liveSession: !!ctx.sessions.get(sessionId), nativeEvents, requests: requests.length,
      files, snapshotEpoch: snapshot.epoch }
  }
  const refuse = async (target, name, operation) => {
    const before = await state()
    const checks = authChecks
    let code
    try { await operation() } catch (error) { code = error.code ?? error.name }
    target.push({ name, refused: code !== undefined, code, before, after: await state(), authChecks: authChecks - checks })
  }
  try {
    await open()
    const metaBefore = authChecks
    await invoke('modelCatalog', undefined)
    let metadataResolveCalls = authChecks - metaBefore
    const created = await invoke('create', { sessionId, cwd: root })
    assert.equal(created.sessionId, sessionId)
    await prompt(1)
    await ctx.agents.get(sessionId).whenIdle()
    clock = 400000
    await prompt(2)
    await ctx.agents.get(sessionId).whenIdle()
    await close()
    await open()
    const coldResume = !ctx.agents.get(sessionId) && !ctx.sessions.get(sessionId)
    await prompt(3)
    await ctx.agents.get(sessionId).whenIdle()
    const lifecycleRefreshCalls = refreshCalls

    heldResponse = { started: Promise.withResolvers(), release: Promise.withResolvers() }
    await prompt(4)
    await heldResponse.started.promise
    clock = 800000
    await refuse(refusals, 'busy-renewal', () => prompt('refused-busy'))
    heldResponse.release.resolve()
    heldResponse = undefined
    await ctx.agents.get(sessionId).whenIdle()
    failRefresh = true
    const expiredMetaBefore = authChecks
    await invoke('modelCatalog', undefined)
    metadataResolveCalls += authChecks - expiredMetaBefore
    await refuse(refusals, 'failed-live-input', () => prompt('refused-refresh'))
    await refuse(refusals, 'failed-create', () => invoke('create', { sessionId: 'refused-new-session', cwd: root }))
    const cancelled = new AbortController()
    cancelled.abort()
    await refuse(refusals, 'cancelled-input', () => prompt('refused-cancel', { signal: cancelled.signal }))
    failRefresh = false
    clock = 400000
    await refuse(validation, 'invalid-arguments', () => invoke('prompt', { sessionId, content: 42 }))
    await refuse(validation, 'invalid-time-zone', () => invoke('prompt', { sessionId, requestId: 'invalid-zone',
      content: [{ type: 'text', text: 'invalid-zone' }], clientTimeZone: 'Not/AZone', mode: 'queue' }))
    await refuse(validation, 'blank-content', () => invoke('prompt', { sessionId, requestId: 'blank',
      content: [{ type: 'text', text: '   ' }], mode: 'queue' }))
    await refuse(validation, 'unauthorized', () => prompt('unauthorized', { principal: { kind: 'fixture-guest' } }))
    generation = 'fixture-grant-2'
    await refuse(refusals, 'replaced-live-input', () => prompt('refused-live-grant'))
    await close()
    await open()
    clock = 800000
    failRefresh = true
    generation = installedGeneration
    await refuse(refusals, 'failed-cold-resume', () => prompt('refused-cold-refresh'))
    generation = 'fixture-grant-2'
    await refuse(refusals, 'replaced-cold-resume', () => prompt('refused-grant'))
    await refuse(refusals, 'replaced-create', () => invoke('create', { sessionId: 'refused-grant-session', cwd: root }))
    return { sessionId, coldResume, lifecycleRefreshCalls, nativeRefreshCalls, metadataResolveCalls,
      completedTurns, requests, nativeHeaders, refusals, validation, guardDisposals }
  } finally {
    heldResponse?.release.resolve()
    await close()
  }
}

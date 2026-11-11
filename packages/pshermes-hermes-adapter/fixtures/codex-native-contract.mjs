import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const providerId = 'openai-codex'
const modelId = 'gpt-6.1-sol'
const jwt = (account, epoch = 0) => `e30.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: account }, jti: epoch })).toString('base64url')}.fixture`

function createProbeAuthority({ now, refresh }) {
  let generation = '11111111-1111-4111-8111-111111111111'
  let snapshot = { apiKey: jwt('fixture-account', 0), expiresAt: 600000, generation }
  let refreshing
  const stats = { requestChecks: 0, centralRefreshCalls: 0, snapshotReads: 0, statusChecks: 0 }
  return {
    stats,
    async status() { stats.statusChecks++; return { state: 'stored', generation, expiresAt: snapshot.expiresAt } },
    readAccessSnapshot() { stats.snapshotReads++; return { ...snapshot } },
    async isConfigured() { return true },
    async preflight({ signal } = {}) {
      const credential = await this.resolve({ expectedGeneration: generation, signal })
      return { generation: credential.generation, registrationId: 'fixture-registration' }
    },
    async admit({ signal } = {}) {
      const credential = await this.resolve({ expectedGeneration: generation, signal })
      return { accessToken: credential.apiKey, epoch: credential.expiresAt, expiresAt: credential.expiresAt,
        generation: credential.generation, registrationId: 'fixture-registration' }
    },
    replaceGrant() { generation = '22222222-2222-4222-8222-222222222222' },
    async resolve({ expectedGeneration, minimumValidityMs = 300000, signal } = {}) {
      stats.requestChecks++
      signal?.throwIfAborted()
      if (expectedGeneration !== generation) throw new Error('adoption required')
      if (snapshot.expiresAt - now() <= minimumValidityMs) {
        refreshing ??= (async () => {
          stats.centralRefreshCalls++
          const next = await refresh()
          if (expectedGeneration !== generation) throw new Error('adoption required')
          snapshot = { ...next, generation }
        })().finally(() => { refreshing = undefined })
        await refreshing
      }
      signal?.throwIfAborted()
      if (expectedGeneration !== generation) throw new Error('adoption required')
      return { ...snapshot }
    },
  }
}

/** Test-only installed-native probes. No token values leave the disposable child. */
export async function probeCodexContract({ harness, mode = 'reference' }) {
  assert(['pi', 'dsh', 'hermes'].includes(harness))
  const root = mkdtempSync(join(tmpdir(), 'pshermes-codex-contract-'))
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT',
    'PSHERMES_PI_CLI', 'PSHERMES_DSH_ENTRY', 'PSHERMES_HERMES_SOURCE', 'PSHERMES_HERMES_PYTHON']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]))
  Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    DSH_HOME: root, HERMES_HOME: root, PI_CODING_AGENT_DIR: root, PI_OFFLINE: '1',
    TEMP: root, TMP: root, PYTHONDONTWRITEBYTECODE: '1', HERMES_DISABLE_LAZY_INSTALLS: '1', CODEX_CONTRACT_ROOT: root })
  try {
    const command = harness === 'hermes' ? env.PSHERMES_HERMES_PYTHON : process.execPath
    assert(command, 'installed Hermes Python must be explicitly configured')
    const args = harness === 'hermes' ? ['client', 'renewal', 'loop', 'initialization', 'admission', 'siwc-refusal', 'siwc-product-loop', 'siwc-product-boundary', 'siwc', 'siwc-adapter', 'siwc-loop', 'siwc-loop-failed', 'siwc-loop-incomplete', 'siwc-loop-truncated'].includes(mode)
      ? ['-I', '-B', fileURLToPath(new URL('./codex-hermes-client.py', import.meta.url)), env.PSHERMES_HERMES_SOURCE, mode]
      : ['-I', '-B', '-c', hermesProbe, env.PSHERMES_HERMES_SOURCE]
      : [fileURLToPath(import.meta.url), '--codex-child', harness, mode]
    if (harness === 'hermes' && mode === 'platform-fallback') args.splice(0, args.length, '-I', '-B', '-c', `
import platform, runpy, subprocess, sys
from unittest.mock import patch
fixture, source = sys.argv[1:]
sys.argv = [fixture, source, 'renewal']
with patch.object(platform, '_wmi_query', side_effect=OSError('fixture WMI unavailable')):
    runpy.run_path(fixture, run_name='__main__')
try:
    subprocess.run([sys.executable, '-c', 'raise SystemExit(99)'], check=True)
except RuntimeError as error:
    assert str(error) == 'native network/children forbidden'
else:
    raise AssertionError('native child guard was weakened')
`, fileURLToPath(new URL('./codex-hermes-client.py', import.meta.url)), env.PSHERMES_HERMES_SOURCE)
    return JSON.parse(execFileSync(command, args, { env, cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true }))
  } finally { rmSync(root, { recursive: true, force: true }) }
}

async function nodeProbe(harness, mode) {
  const fs = (await import('node:fs')).default
  const fsp = (await import('node:fs/promises')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const root = process.env.CODEX_CONTRACT_ROOT.toLowerCase()
  let forbiddenReads = 0
  const guard = path => {
    const value = String(path).replaceAll('\\', '/').toLowerCase()
    if (/(?:^|\/)(auth\.json|settings\.json|models\.json|models-store\.json|\.credentials\.yaml|\.env|oauth\.json)$/.test(value)
      && !resolve(String(path)).toLowerCase().startsWith(root)) {
      forbiddenReads++
      throw new Error('owner credential/config access forbidden')
    }
  }
  for (const name of ['readFile', 'readFileSync', 'access', 'accessSync', 'open', 'openSync', 'stat', 'statSync']) {
    const original = fs[name]
    fs[name] = function (path, ...args) { guard(path); return original.call(this, path, ...args) }
  }
  for (const name of ['readFile', 'access', 'open', 'stat']) {
    const original = fsp[name]
    fsp[name] = function (path, ...args) { guard(path); return original.call(this, path, ...args) }
  }
  let forbiddenCalls = 0
  const deny = () => { forbiddenCalls++; throw new Error('native network/child process forbidden') }
  const net = (await import('node:net')).default
  const tls = (await import('node:tls')).default
  net.connect = net.createConnection = tls.connect = deny
  net.Socket.prototype.connect = deny
  for (const protocol of ['node:http', 'node:https']) {
    const module = (await import(protocol)).default
    module.request = module.get = deny
  }
  const cp = (await import('node:child_process')).default
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[name] = deny
  syncBuiltinESMExports()
  if (mode.startsWith('siwc-dsh-one-send-')) {
    assert.equal(harness, 'dsh')
    const { probeDshOneSend } = await import('./dsh-one-send.mjs')
    const result = await probeDshOneSend(mode.slice('siwc-dsh-one-send-'.length))
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return result
  }
  if (mode === 'siwc-controller') {
    assert.equal(harness, 'dsh')
    const { probeDshController } = await import('./siwc-dsh-controller.mjs')
    const result = await probeDshController()
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return result
  }
  if (mode === 'siwc-publication') {
    assert.equal(harness, 'dsh')
    const { probePublicationNative } = await import('./siwc-publication-native.mjs')
    const result = await probePublicationNative()
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return result
  }
  if (mode.startsWith('siwc-managed-')) {
    const result = await (await import('./siwc-node-loop.mjs')).probeSiwcNodeLoop(harness, mode.slice('siwc-managed-'.length), undefined, true)
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return result
  }
  if (mode === 'siwc' || mode.startsWith('siwc-loop')) {
    const result = mode === 'siwc'
      ? await (await import('./siwc-native-contract.mjs')).probeSiwcNode(harness)
      : await (await import('./siwc-node-loop.mjs')).probeSiwcNodeLoop(harness, mode.slice('siwc-loop-'.length) || 'completed')
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return result
  }
  if (mode === 'renewal' || mode === 'admission') {
    const result = harness === 'pi' ? await probePiRenewal(mode === 'admission') : await probeDshRenewal(mode === 'admission')
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return { ...result, restartCalls: forbiddenCalls }
  }
  const { zstdDecompressSync } = await import('node:zlib')
  let epoch = 0
  let revoked = false
  let authResolutions = 0
  const tokens = [jwt('fixture-account-a'), jwt('fixture-account-b')]
  const requests = []
  let refreshCalls = 0
  globalThis.fetch = async (url, options) => {
    if (mode === 'record' && String(url) === 'https://auth.openai.com/oauth/token') {
      refreshCalls++
      return new Response('{"error":"offline refresh refused"}', { status: 400 })
    }
    assert.equal(String(url), 'https://chatgpt.com/backend-api/codex/responses')
    const headers = new Headers(options.headers)
    let body
    try {
      body = JSON.parse(headers.get('content-encoding') === 'zstd'
        ? zstdDecompressSync(options.body).toString() : options.body)
    } catch { throw new Error('Native transport emitted an invalid request body') }
    requests.push({ url: String(url), bearerMatches: headers.get('authorization') === `Bearer ${tokens[epoch]}`,
      accountMatches: headers.get('chatgpt-account-id') === `fixture-account-${epoch ? 'b' : 'a'}`,
      model: body.model, reasoning: body.reasoning?.effort })
    return new Response('{"error":{"message":"offline capture"}}', { status: 400 })
  }
  const resolveAuth = () => {
    authResolutions++
    if (revoked) throw new Error('adoption required')
    return tokens[epoch]
  }
  const credential = { type: 'oauth', access: 'metadata-only', refresh: 'never-native-refresh', expires: Number.MAX_SAFE_INTEGER }
  const store = { read: async () => credential, list: async () => [{ providerId, type: 'oauth' }],
    modify: async () => { throw new Error('native refresh/write forbidden') }, delete: async () => { throw new Error('native delete forbidden') } }
  let catalogAuthResolutions
  let subscription
  let offSupported
  let nativeApi
  let run
  let explicitApiSupported
  if (harness === 'pi') {
    const cli = process.env.PSHERMES_PI_CLI
    assert(cli, 'installed Pi CLI must be explicitly configured')
    const piRoot = dirname(dirname(dirname(cli)))
    const aiRoot = join(dirname(piRoot), 'pi-ai')
    const { default: aiPackage } = await import(pathToFileURL(join(aiRoot, 'package.json')), { with: { type: 'json' } })
    assert.equal(aiPackage.version, '1.4.0')
    const { openaiCodexProvider } = await import(pathToFileURL(join(aiRoot, 'dist/providers/openai-codex.js')))
    const base = openaiCodexProvider()
    const { ModelRuntime } = await import(pathToFileURL(join(piRoot, 'dist/core/model-runtime.js')))
    const runtime = await ModelRuntime.create({ credentials: store, modelsPath: null, allowModelNetwork: false })
    runtime.registerNativeProvider({ ...base, auth: { oauth: { ...base.auth.oauth,
      refresh: async () => { throw new Error('native refresh forbidden') }, toAuth: async () => ({ apiKey: resolveAuth() }),
    } } })
    await runtime.refresh({ allowNetwork: false })
    catalogAuthResolutions = authResolutions
    subscription = runtime.isUsingSubscription(providerId)
    const model = runtime.models.getModel(providerId, modelId)
    nativeApi = model.api
    offSupported = model.thinkingLevelMap?.off !== null
    run = () => runtime.completeSimple(model, { messages: [{ role: 'user', content: 'offline', timestamp: 0 }] },
      { transport: 'sse', reasoning: 'high', maxRetries: 0 })
  } else {
    const entry = process.env.PSHERMES_DSH_ENTRY
    assert(entry, 'installed dsh entry must be explicitly configured')
    const adapterRoot = dirname(dirname(createRequire(entry).resolve('@deepseek-ai/dsh-llm-pi-ai')))
    const { default: adapterPackage } = await import(pathToFileURL(join(adapterRoot, 'package.json')), { with: { type: 'json' } })
    assert(['0.2.1-rc.3', '0.2.1-rc.5'].includes(adapterPackage.version), 'unqualified dsh adapter version')
    const module = await import(pathToFileURL(join(adapterRoot, 'lib/index.js')))
    explicitApiSupported = module.supportedProtocols().includes('openai-codex-responses')
    let adapter
    const ctx = { fiber: { entry: { options: { id: 'contract' } } }, inject() {}, on() {},
      get: name => name === 'credentials' ? {
        resolve: async () => ({ value: resolveAuth() }),
        readRecord: async () => mode === 'record' ? { kind: 'grant', payload: { type: 'oauth',
          access: tokens[epoch], refresh: 'fixture-refresh-never-send', expires: 0 } } : undefined,
        modifyRecord: async (_key, mutate) => mutate({ kind: 'grant', payload: { type: 'oauth',
          access: tokens[epoch], refresh: 'fixture-refresh-never-send', expires: 0 } }),
      } : undefined,
      llm: { registerConfigurableProviders: () => ({ replace() {} }), registerModelDiscovery() {},
        registerAdapter(_routes, value) { adapter = value; return { replace() {} } } } }
    module.apply(ctx, module.Config({ providers: { [providerId]: {
      ...(mode === 'record' ? {} : { apiKeyEnv: 'PSHERMES_CODEX_DUMMY' }),
      transport: 'sse', models: [{ id: modelId }] } } }))
    const catalog = await adapter.listModels(providerId)
    assert(catalog.some(model => model.id === modelId))
    catalogAuthResolutions = authResolutions
    await adapter.prepareCall(providerId, modelId)
    run = async () => {
      try { for await (const _chunk of adapter.stream({ provider: providerId, model: modelId, reasoningEffort: 'high',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'offline' }] }] })) {} }
      catch (error) { if (!requests.length && !revoked && mode !== 'record') throw error }
    }
  }
  await run()
  if (mode === 'record') {
    assert.equal(forbiddenCalls, 0)
    assert.equal(forbiddenReads, 0)
    return { catalogAuthResolutions, refreshCalls, centralRefreshCalls: authResolutions, requests }
  }
  assert.equal(requests.length, 1, 'first epoch must reach intercepted native transport')
  epoch = 1
  await run()
  assert.equal(requests.length, 2, 'long-lived native consumer must reacquire the second epoch')
  revoked = true
  await run()
  assert.equal(forbiddenCalls, 0)
  assert.equal(forbiddenReads, 0)
  return { nativeProvider: providerId, nativeApi, subscription, offSupported, explicitApiSupported,
    catalogAuthResolutions, refreshCalls: 0, dispatchCalls: forbiddenCalls, requests,
    nativeTurnAccepted: requests.length !== 2 }
}

async function probePiRenewal(admissionOnly = false) {
  const { zstdDecompressSync } = await import('node:zlib')
  const { createRequire } = await import('node:module')
  const piRoot = dirname(dirname(dirname(process.env.PSHERMES_PI_CLI)))
  const load = file => import(pathToFileURL(join(piRoot, 'dist/core', file)))
  const { ModelRuntime } = await load('model-runtime.js')
  const { SessionManager } = await load('session-manager.js')
  const { SettingsManager } = await load('settings-manager.js')
  const { createAgentSessionServices, createAgentSessionFromServices } = await load('agent-session-services.js')
  const { openaiCodexProvider } = await import(pathToFileURL(join(dirname(piRoot), 'pi-ai/dist/providers/openai-codex.js')))
  const { Type } = await import(pathToFileURL(createRequire(join(piRoot, 'package.json')).resolve('typebox')))
  const root = process.env.CODEX_CONTRACT_ROOT
  let clock = 0
  let failRefresh = false
  let nativeRefreshCalls = 0
  let storedCredentials = 0
  let toolCalls = 0
  let promptSubmissions = 0
  const requests = []
  const authority = createProbeAuthority({ now: () => clock, refresh: async () => {
    if (failRefresh) throw new Error('fixture central refresh refused')
    return { apiKey: jwt('fixture-account', 1), expiresAt: clock + 600000 }
  } })
  const generation = (await authority.status()).generation
  let snapshot
  const admissions = { sessionChecks: 0, inputChecks: 0 }
  const admit = async kind => {
    snapshot = await authority.resolve({ expectedGeneration: generation })
    admissions[kind]++
  }
  if (admissionOnly) await admit('sessionChecks')
  const base = openaiCodexProvider()
  const nativeForbidden = async () => { nativeRefreshCalls++; throw new Error('native auth mutation forbidden') }
  const emptyStore = { read: async () => undefined, list: async () => [],
    modify: async () => { storedCredentials++; throw new Error('native storage forbidden') }, delete: nativeForbidden }
  const modelRuntime = await ModelRuntime.create({ credentials: emptyStore, modelsPath: null, allowModelNetwork: false })
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://chatgpt.com/backend-api/codex/responses')
    const headers = new Headers(options.headers)
    let body
    try { body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
    catch { throw new Error('native request body invalid') }
    requests.push({ url: String(url), bearerMatches: headers.get('authorization') === `Bearer ${admissionOnly ? authority.readAccessSnapshot().apiKey : jwt('fixture-account', clock ? 1 : 0)}`,
      accountMatches: headers.get('chatgpt-account-id') === 'fixture-account', model: body.model, reasoning: body.reasoning?.effort })
    const item = requests.length === 1
      ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'renewal_tick', arguments: '{}' }
      : { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }
    const response = { id: 'resp_fixture_' + requests.length, status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const events = [ { type: 'response.created', response: { id: response.id } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response } ]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const settingsManager = SettingsManager.inMemory({ defaultProvider: providerId, defaultModel: modelId,
    defaultThinkingLevel: 'high', compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: { enabled: false } })
  const services = await createAgentSessionServices({ cwd: root, agentDir: root, modelRuntime, settingsManager,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPrompt: 'Use the fixture tool if asked. This is an offline contract test.',
      additionalExtensionPaths: [fileURLToPath(new URL('../src/pi-change-extension.js', import.meta.url))],
      extensionFactories: [ { name: 'central-auth-fixture', factory: pi => {
        pi.registerProvider({ ...base, auth: { oauth: { ...base.auth.oauth, login: nativeForbidden, refresh: nativeForbidden },
          apiKey: { name: 'pshermes', check: async () => (await authority.status()).state === 'stored' ? { type: 'oauth', source: 'pshermes' } : undefined,
            resolve: async ({ signal }) => ({ source: 'pshermes', auth: { apiKey: admissionOnly ? snapshot.apiKey : (await authority.resolve({ expectedGeneration: generation, signal })).apiKey } }) } },
          streamSimple: (model, context, options) => base.streamSimple(model, context, { ...options, transport: 'sse', maxRetries: 0 }) })
        pi.registerTool({ name: 'renewal_tick', label: 'Renewal tick', description: 'Advance the offline fixture clock.', parameters: Type.Object({}),
          execute: async () => { toolCalls++; clock = 400000; return { content: [{ type: 'text', text: 'clock advanced' }], details: {} } } })
      } } ],
    } })
  assert.deepEqual(services.diagnostics.filter(d => d.type === 'error'), [])
  const registeredBeforeSelection = modelRuntime.getRegisteredProviderIds().includes(providerId)
  const metadataResolveCalls = authority.stats.requestChecks
  const subscription = modelRuntime.isUsingSubscription(providerId)
  const model = modelRuntime.getModel(providerId, modelId)
  const manager = SessionManager.inMemory(root)
  const originalSession = manager.getSessionId()
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, tools: ['renewal_tick'], thinkingLevel: 'high' })
  try {
    await session.bindExtensions({})
    if (admissionOnly) await admit('inputChecks')
    promptSubmissions++
    await session.prompt('Run the fixture tool once, then finish.')
    const loopRequests = requests.length
    const loopRequestChecks = authority.stats.requestChecks
    const loopRefreshCalls = authority.stats.centralRefreshCalls
    if (admissionOnly) {
      const internalRefreshChecks = loopRequestChecks - admissions.sessionChecks - admissions.inputChecks
      await admit('sessionChecks')
      await admit('inputChecks')
      promptSubmissions++
      await session.prompt('Continue the same offline conversation.')
      const refreshCalls = authority.stats.centralRefreshCalls
      const beforeRefusal = requests.length
      clock = 800000
      failRefresh = true
      let refusedAfterRefreshFailure = false
      try { await admit('inputChecks') } catch { refusedAfterRefreshFailure = requests.length === beforeRefusal }
      authority.replaceGrant()
      let refusedAfterGrantChange = false
      try { await admit('sessionChecks') } catch { refusedAfterGrantChange = requests.length === beforeRefusal }
      return { ...admissions, promptSubmissions, refreshCalls, requests,
        internalRefreshChecks, sameSession: manager.getSessionId() === originalSession,
        refusedAfterRefreshFailure, refusedAfterGrantChange, nativeRefreshCalls }
    }
    const directBefore = authority.stats.requestChecks
    await modelRuntime.completeSimple(model, { messages: [{ role: 'user', content: 'offline direct', timestamp: 0 }] }, { reasoning: 'high' })
    const directRequestChecked = authority.stats.requestChecks === directBefore + 1
    const beforeRefusal = requests.length
    failRefresh = true
    clock = 800000
    const failed = await modelRuntime.completeSimple(model, { messages: [{ role: 'user', content: 'offline refusal', timestamp: 0 }] }, { reasoning: 'high' })
    const refusedAfterRefreshFailure = failed.stopReason === 'error' && requests.length === beforeRefusal
    authority.replaceGrant()
    const replaced = await modelRuntime.completeSimple(model, { messages: [{ role: 'user', content: 'offline replaced', timestamp: 0 }] }, { reasoning: 'high' })
    return { loopRequests, loopRequestChecks, loopRefreshCalls, requests, subscription, registeredBeforeSelection,
      offSupported: model.thinkingLevelMap?.off !== null, storedCredentials, nativeRefreshCalls, metadataResolveCalls,
      sameSession: manager.getSessionId() === originalSession, promptSubmissions, toolCalls,
      observerLoaded: services.resourceLoader.getExtensions().extensions.some(extension => extension.path.endsWith('pi-change-extension.js')),
      directRequestChecked, refusedAfterRefreshFailure,
      refusedAfterGrantChange: replaced.stopReason === 'error' && requests.length === beforeRefusal }
  } finally { session.dispose() }
}

async function probeDshRenewal(admissionOnly = false) {
  const { createRequire } = await import('node:module')
  const { zstdDecompressSync } = await import('node:zlib')
  const require = createRequire(process.env.PSHERMES_DSH_ENTRY)
  const native = async name => import(pathToFileURL(require.resolve(`@deepseek-ai/${name}`)))
  const { Context } = await native('cordis')
  const llmModule = await native('dsh-llm')
  const providerModule = await native('dsh-llm-pi-ai')
  const ctx = new Context()
  const forks = []
  const mount = async (plugin, config = {}) => { const fork = ctx.plugin(plugin, config); forks.push(fork); await fork.await(); return fork }
  let clock = 0
  let failRefresh = false
  let snapshot
  let toolCalls = 0
  let promptSubmissions = 0
  let nativeRefreshCalls = 0
  const requests = []
  const authority = createProbeAuthority({ now: () => clock, refresh: async () => {
    if (failRefresh) throw new Error('fixture central refresh refused')
    return { apiKey: jwt('fixture-account', 1), expiresAt: clock + 600000 }
  } })
  const generation = (await authority.status()).generation
  const admissions = { sessionChecks: 0, inputChecks: 0 }
  const admit = async kind => {
    snapshot = await authority.resolve({ expectedGeneration: generation })
    admissions[kind]++
  }
  let metadataSnapshotReads = 0
  const credentials = {
    resolve: async ref => {
      if (ref !== 'PSHERMES_CODEX_DUMMY') return { value: 'unrelated-fixture', source: 'fixture' }
      metadataSnapshotReads++
      return snapshot ? { value: snapshot.apiKey, source: 'central-snapshot' } : undefined
    },
    readRecord: async () => undefined, listRecords: async () => [],
    modifyRecord: async () => { nativeRefreshCalls++; throw new Error('native refresh forbidden') },
  }
  const readBody = options => {
    try { return JSON.parse(new Headers(options.headers).get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
    catch { throw new Error('native request body invalid') }
  }
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://chatgpt.com/backend-api/codex/responses')
    const headers = new Headers(options.headers)
    const body = readBody(options)
    requests.push({ bearerMatches: headers.get('authorization') === `Bearer ${admissionOnly ? authority.readAccessSnapshot().apiKey : jwt('fixture-account', clock >= 400000 ? 1 : 0)}`,
      accountMatches: headers.get('chatgpt-account-id') === 'fixture-account', reasoning: body.reasoning?.effort })
    const item = requests.length === 1
      ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'renewal_tick', arguments: '{}' }
      : { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }
    const response = { id: 'resp_' + requests.length, status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const events = [{ type: 'response.created', response: { id: response.id } }, { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } })
  }
  try {
    await mount({ name: 'fixture-credentials', apply(child) { child.provide('credentials', credentials) } })
    for (const name of ['dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) {
      await mount((await native(name)).default)
    }
    await mount({ name: 'fixture-native-provider', inject: ['llm'], apply(child) {
      providerModule.apply(child, providerModule.Config({ providers: { [providerId]: {
        apiKeyEnv: 'PSHERMES_CODEX_DUMMY', transport: 'sse', reasoning: 'high', models: [{ id: modelId }],
      } } }))
    } })
    await mount({ name: 'fixture-central-waterfall', apply(child) {
      child.on('llm/stream', async function* (options, next) {
        if (!admissionOnly && options.provider === providerId) {
          const access = await authority.resolve({ expectedGeneration: generation, signal: options.signal })
          if (!snapshot || access.expiresAt >= snapshot.expiresAt) snapshot = access
        }
        yield* next()
      })
    } })
    const absentCatalogModels = (await ctx.llm.listModels(providerId)).length
    snapshot = authority.readAccessSnapshot()
    clock = 700000
    const expiredCatalogModels = (await ctx.llm.listModels(providerId)).length
    const metadataResolveCalls = authority.stats.requestChecks
    const metadataRefreshCalls = authority.stats.centralRefreshCalls
    const readsBeforeWork = metadataSnapshotReads
    clock = 0
    await mount({ name: 'fixture-renewal-tool', inject: ['tools'], apply(child) {
      child.tools.register({ name: 'renewal_tick', description: 'Advance the offline clock.', parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'null' }, render: () => [{ type: 'text', text: 'clock advanced' }] },
        execute: async () => { toolCalls++; clock = 400000; return null } })
    } })
    await mount((await native('dsh-agent-loop')).default)
    if (admissionOnly) await admit('sessionChecks')
    const agent = await ctx.agentLoop.create('codex-renewal-fixture', { provider: providerId, model: modelId, reasoningEffort: 'high' }, { cwd: process.env.CODEX_CONTRACT_ROOT })
    const input = () => llmModule.createUserMessage({ source: { kind: 'user', rpcId: 'fixture' }, content: [{ type: 'text', text: 'offline' }] })
    if (admissionOnly) await admit('inputChecks')
    promptSubmissions++
    agent.followup(input())
    await agent.whenIdle()
    const loopRequests = requests.length
    const loopRequestChecks = authority.stats.requestChecks
    const loopRefreshCalls = authority.stats.centralRefreshCalls
    if (admissionOnly) {
      const internalRefreshChecks = loopRequestChecks - admissions.sessionChecks - admissions.inputChecks
      await admit('sessionChecks')
      await admit('inputChecks')
      promptSubmissions++
      agent.followup(input())
      await agent.whenIdle()
      const refreshCalls = authority.stats.centralRefreshCalls
      const beforeRefusal = requests.length
      clock = 800000
      failRefresh = true
      let refusedAfterRefreshFailure = false
      try { await admit('inputChecks') } catch { refusedAfterRefreshFailure = requests.length === beforeRefusal }
      authority.replaceGrant()
      let refusedAfterGrantChange = false
      try { await admit('sessionChecks') } catch { refusedAfterGrantChange = requests.length === beforeRefusal }
      return { ...admissions, promptSubmissions, refreshCalls, requests, internalRefreshChecks,
        sameSession: agent.session.id === 'codex-renewal-fixture', refusedAfterRefreshFailure,
        refusedAfterGrantChange, nativeRefreshCalls }
    }
    const directOptions = { provider: providerId, model: modelId, reasoningEffort: 'high', messages: [input()] }
    Object.freeze(directOptions.messages)
    Object.freeze(directOptions)
    const before = JSON.stringify(directOptions)
    const consume = async iterable => { for await (const chunk of iterable) if (chunk.type === 'finish' && chunk.reason === 'error') throw new Error('native error') }
    let checks = authority.stats.requestChecks
    await consume(ctx.llm.stream(directOptions))
    const directRequestChecked = authority.stats.requestChecks === checks + 1
    clock = 800000
    checks = authority.stats.requestChecks
    const refreshBefore = authority.stats.centralRefreshCalls
    const transportBefore = requests.length
    await Promise.all([consume(ctx.llm.stream(directOptions)), (async () => {
      const prepared = await ctx.llm.prepareCall({ provider: providerId, model: modelId, reasoningEffort: 'high' })
      await consume(prepared.stream({ ...directOptions, ...prepared.config }))
    })()])
    const concurrentRequestChecks = authority.stats.requestChecks - checks
    const concurrentRefreshCalls = authority.stats.centralRefreshCalls - refreshBefore
    const concurrentTransports = requests.length - transportBefore
    const unchanged = JSON.stringify(directOptions) === before
    failRefresh = true
    clock = 1200000
    const beforeRefusal = requests.length
    let refusedAfterRefreshFailure = false
    try { await consume(ctx.llm.stream(directOptions)) } catch { refusedAfterRefreshFailure = requests.length === beforeRefusal }
    authority.replaceGrant()
    let refusedAfterGrantChange = false
    try { await consume(ctx.llm.stream(directOptions)) } catch { refusedAfterGrantChange = requests.length === beforeRefusal }
    const centralChecksBeforeOther = authority.stats.requestChecks
    await consume(ctx.llm.stream({ provider: 'unregistered-unrelated', model: 'unused', messages: [] })).catch(() => {})
    return { requests, loopRequests, loopRequestChecks, loopRefreshCalls, toolCalls, promptSubmissions,
      sameSession: agent.session.id === 'codex-renewal-fixture', metadataResolveCalls, metadataRefreshCalls,
      metadataSnapshotReads: readsBeforeWork, absentCatalogModels, expiredCatalogModels, nativeRefreshCalls,
      concurrentRequestChecks, concurrentRefreshCalls, concurrentTransports, directRequestChecked,
      frozenRequestUnchanged: unchanged, refusedAfterGrantChange, refusedAfterRefreshFailure,
      unrelatedProviderUnaffected: authority.stats.requestChecks === centralChecksBeforeOther }
  } finally { for (const fork of forks.reverse()) await fork.dispose() }
}

const hermesProbe = String.raw`
import base64, importlib.util, json, os, pathlib, sys
from unittest.mock import patch
root = pathlib.Path(os.environ['CODEX_CONTRACT_ROOT']).resolve()
forbidden = 0
def audit(event, args):
    global forbidden
    if event in ('socket.connect', 'socket.getaddrinfo', 'subprocess.Popen', 'os.system'):
        forbidden += 1
        raise RuntimeError('native network/children forbidden')
    if event == 'open' and isinstance(args[0], (str, bytes)):
        p = pathlib.Path(os.fsdecode(args[0]))
        writing = (isinstance(args[1], str) and any(c in args[1] for c in 'wax+')) or (isinstance(args[2], int) and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
        if writing and not p.resolve().is_relative_to(root):
            forbidden += 1
            raise RuntimeError('write outside disposable home forbidden')
        if p.name in ('auth.json', 'settings.json', '.env', 'config.yaml', 'oauth.json') and not p.resolve().is_relative_to(root):
            forbidden += 1
            raise RuntimeError('owner configuration access forbidden')
sys.addaudithook(audit)
def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, pathlib.Path(sys.argv[1]) / 'agent' / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
source = load('contract_token_source', 'command_token_source.py')
headers = load('contract_codex_headers', 'codex_headers.py')
def token(account):
    payload = base64.urlsafe_b64encode(json.dumps({'https://api.openai.com/auth': {'chatgpt_account_id': account}}).encode()).decode().rstrip('=')
    return 'e30.' + payload + '.fixture'
current = token('fixture-account-a')
clock = 0
calls = 0
def mint(command, label):
    global calls
    calls += 1
    return current, 3600
with patch.object(source, '_mint', mint), patch.object(source.time, 'monotonic', lambda: clock):
    consumer = source.CommandTokenSource('unused-offline-helper', 'openai-codex')
    _ = consumer.cache_identity
    catalog_calls = calls
    first = consumer()
    account_match = headers.codex_account_headers(first).get('ChatGPT-Account-ID') == 'fixture-account-a'
    current = token('fixture-account-b')
    cached = consumer()
    stale = cached == first
    clock = 4000
    assert consumer() == current
    assert forbidden == 0
    print(json.dumps({'catalogAuthResolutions': catalog_calls, 'refreshCalls': 0, 'dispatchCalls': 0,
        'accountHeadersMatch': account_match, 'helperCallsAfterExpiry': calls, 'appServerChildren': 0,
        'nativeTurnAccepted': None,
        'cacheObservations': {'staleBearerReturned': stale}}))
`

if (process.argv[2] === '--codex-child') console.log(JSON.stringify(await nodeProbe(process.argv[3], process.argv[4])))

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
    const args = harness === 'hermes' ? mode === 'client'
      ? ['-I', '-B', fileURLToPath(new URL('./codex-hermes-client.py', import.meta.url)), env.PSHERMES_HERMES_SOURCE]
      : ['-I', '-B', '-c', hermesProbe, env.PSHERMES_HERMES_SOURCE]
      : [fileURLToPath(import.meta.url), '--codex-child', harness, mode]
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
  if (mode === 'renewal') {
    assert.equal(harness, 'pi', 'renewal path not implemented for this Harness')
    const result = await probePiRenewal()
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
    const adapterRoot = join(dirname(dirname(entry)), 'node_modules/@deepseek-ai/dsh-llm-pi-ai')
    const { default: adapterPackage } = await import(pathToFileURL(join(adapterRoot, 'package.json')), { with: { type: 'json' } })
    assert.equal(adapterPackage.version, '0.2.1-rc.3')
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

async function probePiRenewal() {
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
    requests.push({ url: String(url), bearerMatches: headers.get('authorization') === `Bearer ${jwt('fixture-account', clock ? 1 : 0)}`,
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
            resolve: async ({ signal }) => ({ source: 'pshermes', auth: { apiKey: (await authority.resolve({ expectedGeneration: generation, signal })).apiKey } }) } },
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
    promptSubmissions++
    await session.prompt('Run the fixture tool once, then finish.')
    const loopRequests = requests.length
    const loopRequestChecks = authority.stats.requestChecks
    const loopRefreshCalls = authority.stats.centralRefreshCalls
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

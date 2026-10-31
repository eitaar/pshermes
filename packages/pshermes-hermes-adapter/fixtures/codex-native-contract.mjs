import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const providerId = 'openai-codex'
const modelId = 'gpt-6.1-sol'
const jwt = account => `e30.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: account } })).toString('base64url')}.fixture`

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

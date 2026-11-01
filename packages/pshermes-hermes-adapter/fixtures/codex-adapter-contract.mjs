import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createRuntime } from '../src/runtime.js'
import { connectGateway } from '../src/gateway.js'
import { createPiRuntime } from '../src/pi-runtime.js'
import { startPi } from '../src/pi-rpc.js'

const here = fileURLToPath(import.meta.url)
const model = 'gpt-6.1-sol'
const provider = 'custom:pshermes-codex-adapter'
const token = epoch => `e30.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' }, jti: epoch })).toString('base64url')}.fixture`

/** Fixture-only admission; no production auth Module or owner environment is used. */
export function probeCodexAdapter(harness) {
  assert(['hermes', 'pi'].includes(harness))
  const root = mkdtempSync(join(tmpdir(), 'pshermes-codex-adapter-'))
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT',
    'PSHERMES_PI_CLI', 'PSHERMES_DSH_ENTRY', 'PSHERMES_HERMES_PYTHON', 'PSHERMES_HERMES_SOURCE']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]))
  Object.assign(env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    HERMES_HOME: root, XDG_STATE_HOME: root, HERMES_GATEWAY_LOCK_DIR: join(root, 'locks'),
    DSH_HOME: root, PI_CODING_AGENT_DIR: join(root, 'pi'), TEMP: root, TMP: root,
    HERMES_DISABLE_LAZY_INSTALLS: '1', HERMES_IGNORE_RULES: '1', CODEX_CONTRACT_ROOT: root,
    PYTEST_CURRENT_TEST: 'codex-adapter-isolation', PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0' })
  try {
    return JSON.parse(execFileSync(process.execPath, [here, '--child', harness], {
      env, cwd: root, encoding: 'utf8', timeout: 100000, windowsHide: true,
    }))
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}

function authority(publish) {
  let clock = 0, expiry = 600000, epoch = 0, generation = 1, fail = false, renewals = 0
  return {
    get renewals() { return renewals },
    advance() { clock = 400000 },
    fail() { clock = 800000; fail = true },
    replace() { generation++ },
    async admit() {
      if (generation !== 1) throw new Error('adoption required')
      if (expiry - clock <= 300000) {
        if (fail) throw new Error('fixture central renewal refused')
        epoch++; renewals++; expiry = clock + 600000
      }
      await publish(token(epoch), epoch)
    },
  }
}

function view(root) {
  const events = []
  let saved
  const session = { header: { cwd: root }, append(type, data, extra) {
    const event = { seq: events.length + 1, type, data, ...extra }; events.push(event); return event
  } }
  return { events,
    ctx: { logger: () => ({ info() {}, warn() {}, error() {} }),
      sessions: { get: () => session, flush: async () => {} },
      sessionQuery: { readSession: async () => ({ events: [...events] }) } },
    mappings: { get: () => saved, put: async (_id, value) => { saved = structuredClone(value) } },
  }
}

async function hermesProbe(root) {
  const native = process.env.PSHERMES_HERMES_SOURCE
  assert(native && process.env.PSHERMES_HERMES_PYTHON)
  const target = 'https://chatgpt.com/backend-api/codex'
  const config = { model: { default: model, provider, context_length: 500000 },
    providers: { 'pshermes-codex-adapter': { base_url: target, api_mode: 'codex_responses', models: [model] } },
    compression: { enabled: false }, tools: { tool_search: { enabled: 'off' } },
    platform_toolsets: { cli: [] }, dashboard: { turn_isolation: false },
    agent: { environment_probe: false, reasoning_effort: 'high' },
    auxiliary: { background_review: { enabled: false } },
  }
  let published, adopted
  const auth = authority(async (access, epoch) => {
    if (published === access) return
    config.providers['pshermes-codex-adapter'].api_key = access
    await writeFile(join(root, 'config.yaml'), JSON.stringify(config))
    await writeFile(join(root, 'access.json'), JSON.stringify({ access, epoch }))
    published = access
  })
  await auth.admit()
  const child = spawn(process.env.PSHERMES_HERMES_PYTHON,
    ['-I', '-B', fileURLToPath(new URL('./codex-hermes-client.py', import.meta.url)), native, 'gateway'],
    { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let diagnostics = ''
  child.stdout.resume()
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-12000) })
  const exited = once(child, 'exit')
  const watchdog = setTimeout(() => child.kill(), 80000)
  let runtime
  const clients = []
  try {
    let ready
    const deadline = Date.now() + 30000
    while (!ready) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Isolated Gateway exited: ' + diagnostics)
      try { ready = JSON.parse(await readFile(join(root, 'gateway-ready.json'), 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (Date.now() > deadline) throw new Error('Isolated Gateway readiness timed out: ' + diagnostics)
      if (!ready) await delay(50)
    }
    const shared = view(root)
    let promptSubmissions = 0, nativeResumes = 0
    const calls = []
    const open = async () => {
      const raw = await connectGateway({ port: ready.port, token: 'fixture-gateway-access' })
      clients.push(raw)
      return { get closed() { return raw.closed }, onEvent: raw.onEvent.bind(raw), close: raw.close.bind(raw),
        readCanonicalHistory: raw.readCanonicalHistory.bind(raw),
        async request(method, params) {
          if (['session.create', 'session.resume', 'prompt.submit'].includes(method)) {
            await auth.admit()
            if (params.session_id && adopted !== published) {
              const switched = await raw.request('config.set', { session_id: params.session_id, key: 'model',
                value: `${model} --provider ${provider}`, scope: 'session' })
              assert.equal(switched.confirm_required, false)
              await raw.request('config.set', { session_id: params.session_id, key: 'reasoning', value: 'high', scope: 'session' })
            }
          }
          calls.push(method)
          const result = await raw.request(method, params)
          if (method === 'session.create' || method === 'session.resume') adopted = published
          if (method === 'session.resume') nativeResumes++
          if (method === 'prompt.submit') { adopted = published; promptSubmissions++ }
          return result
        } }
    }
    const makeRuntime = () => createRuntime(shared.ctx, { sessionId: 'fixture-hermes-view',
      modelRoute: { model, provider, reasoningEffort: 'high' } }, {
      mappings: shared.mappings, connectGateway: open,
      startBackend: async () => ({ port: ready.port, owned: false, stop() {} }),
    }, () => {})
    const submit = async text => {
      await auth.admit()
      return runtime.submit({ requestId: text, content: [{ type: 'text', text }] })
    }
    runtime = makeRuntime()
    await submit('First adapter input.')
    const stored = shared.mappings.get().storedId
    auth.advance()
    await submit('Second adapter input.')
    const warm = await runtime.readSettings()
    runtime.dispose()
    runtime = makeRuntime()
    const resumed = await runtime.readSettings()
    await submit('Third adapter input after reconnect.')
    const prior = await readFile(join(root, 'gateway-stats.json'), 'utf8')
    const beforeRefusal = JSON.stringify({ mapping: shared.mappings.get(), events: shared.events })
    auth.fail()
    let refusedRefresh = false, refusedGeneration = false
    try { await submit('Must not dispatch failed renewal.') } catch { refusedRefresh = promptSubmissions === 3 }
    auth.replace()
    try { await submit('Must not dispatch another grant.') } catch { refusedGeneration = promptSubmissions === 3 }
    const stats = JSON.parse(await readFile(join(root, 'gateway-stats.json'), 'utf8'))
    assert.equal(JSON.stringify({ mapping: shared.mappings.get(), events: shared.events }), beforeRefusal,
      'refusal before submit must not mutate history or pending state')
    assert.equal(JSON.stringify(stats), JSON.stringify(JSON.parse(prior)), 'refusal must not change native requests')
    const primary = stats.requests.filter(request => request.primary)
    return { promptSubmissions, renewals: auth.renewals, nativeResumes, refusedRefresh, refusedGeneration,
      sameStoredSession: shared.mappings.get().storedId === stored,
      identityPreserved: [warm, resumed].every(s => s.model === model && s.provider === provider && s.reasoningEffort === 'high'),
      historyPreserved: primary.length === 3 && primary[2].inputIncludesFirst,
      requests: primary, auxiliaryRequests: stats.requests.filter(request => !request.primary),
      nativeRefreshes: stats.nativeRefreshes, forbidden: stats.forbidden, calls }
  } catch (error) {
    const stats = await readFile(join(root, 'gateway-stats.json'), 'utf8').catch(() => 'unavailable')
    throw new Error(error.message + '\nGateway measurements: ' + stats + '\nGateway diagnostics: ' + diagnostics, { cause: error })
  } finally {
    runtime?.dispose()
    for (const client of clients) client.close()
    child.kill()
    await exited
    clearTimeout(watchdog)
  }
}

async function piProbe(root) {
  const agentDir = join(root, 'pi')
  const managedRoot = join(root, 'install')
  await mkdir(join(agentDir, 'extensions'), { recursive: true })
  await mkdir(managedRoot)
  await writeFile(join(managedRoot, 'current-version'), '1.4.0')
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { enabled: false },
    retry: { enabled: false }, cacheWarming: { enabled: false }, packages: [], defaultThinkingLevel: 'high' }))
  await copyFile(new URL('./codex-pi-rpc-extension.js', import.meta.url), join(agentDir, 'extensions', 'codex-fixture.js'))
  const auth = authority(async access => writeFile(join(root, 'access.json'), JSON.stringify({ access })))
  const shared = view(root)
  const clients = []
  let runtime, promptSubmissions = 0, opens = 0
  const nativeProvider = 'openai-codex'
  const makeRuntime = () => createPiRuntime(shared.ctx, { sessionId: 'fixture-pi-view',
    modelRoute: { model, provider: nativeProvider, reasoningEffort: 'high' },
    modelRoutes: { [model]: { harness: 'pi', provider: nativeProvider, reasoningEfforts: ['high'] } },
  }, { mappings: shared.mappings,
    startPi: async options => {
      await auth.admit()
      const raw = await startPi({ ...options, cliPath: process.env.PSHERMES_PI_CLI, managedRoot, agentDir })
      clients.push(raw)
      opens++
      return { ...raw, get closed() { return raw.closed }, request: async (method, params) => {
        if (method === 'prompt') promptSubmissions++
        return raw.request(method, params)
      } }
    } }, () => {})
  const submit = async text => {
    await auth.admit()
    return runtime.submit({ requestId: text, content: [{ type: 'text', text }] })
  }
  try {
    runtime = makeRuntime()
    await submit('First adapter input.')
    const stored = shared.mappings.get().storedId
    auth.advance()
    await submit('Second adapter input.')
    assert.equal(opens, 1, 'same-account renewal must not restart the warm RPC process')
    const warm = await runtime.readSettings()
    runtime.dispose()
    await clients.at(-1).closeAndWait()
    runtime = makeRuntime()
    await runtime.start()
    const resumed = await runtime.readSettings()
    await submit('Third adapter input after reconnect.')
    const before = await readFile(join(root, 'pi-stats.json'), 'utf8')
    const beforeRefusal = JSON.stringify({ mapping: shared.mappings.get(), events: shared.events })
    auth.fail()
    let refusedRefresh = false, refusedGeneration = false
    try { await submit('Must not dispatch failed renewal.') } catch { refusedRefresh = promptSubmissions === 3 }
    auth.replace()
    try { await submit('Must not dispatch another grant.') } catch { refusedGeneration = promptSubmissions === 3 }
    const stats = JSON.parse(await readFile(join(root, 'pi-stats.json'), 'utf8'))
    assert.equal(JSON.stringify({ mapping: shared.mappings.get(), events: shared.events }), beforeRefusal,
      'refusal before submit must not mutate history or pending state')
    assert.deepEqual(stats, JSON.parse(before), 'refusal must not change native requests')
    return { promptSubmissions, renewals: auth.renewals, nativeResumes: opens - 1,
      sameStoredSession: shared.mappings.get().storedId === stored,
      historyPreserved: stats.requests.length === 3 && stats.requests[2].inputIncludesFirst,
      identityPreserved: [warm, resumed].every(s => s.model === model && s.provider === nativeProvider && s.reasoningEffort === 'high'),
      refusedRefresh, refusedGeneration, requests: stats.requests, nativeRefreshes: stats.nativeRefreshes, forbidden: stats.forbidden }
  } finally {
    runtime?.dispose()
    for (const client of clients) await client.closeAndWait()
  }
}

if (process.argv[2] === '--child') {
  const root = process.env.CODEX_CONTRACT_ROOT
  await mkdir(join(root, 'locks'), { recursive: true })
  process.stdout.write(JSON.stringify(await (process.argv[3] === 'hermes' ? hermesProbe(root) : piProbe(root))))
}

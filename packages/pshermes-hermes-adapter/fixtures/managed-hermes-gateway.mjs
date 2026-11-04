import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { prepareHermesAuthentication, hermesAuthenticationEnvironment } from '../src/hermes-auth-configuration.js'
import { publishModelConfiguration } from '../src/model-configuration.js'
import { prepareManagedConsumer } from '../src/host-lifecycle.js'
import { createRuntime } from '../src/runtime.js'
import { connectGateway } from '../src/gateway.js'
import { createCentralAuth } from '../src/central-auth.js'
import { openAuthStore } from '../src/central-auth-store.js'
import { inspectSystemDescendant, terminateSystemProcessTree } from '../src/process-identity.js'

export async function runManagedHermesGateway(root, authority, python, source) {
  const configuration = await prepareHermesAuthentication(root, [{ model: 'gpt-6.1-sol', name: 'Fixture',
    definition: { auth: 'chatgpt' }, capabilities: { contextWindow: 500000 } }])
  await publishModelConfiguration({ inputs: [], writes: configuration.writes })
  const environment = { ...hermesAuthenticationEnvironment(root, configuration), CODEX_CONTRACT_ROOT: configuration.home,
    PSHERMES_TEST_ROOT: root, PSHERMES_TEST_GATEWAY_HOME: configuration.home, NODE_OPTIONS: process.env.NODE_OPTIONS,
    PSHERMES_TEST_TIMINGS: '1',
    HOME: configuration.home, USERPROFILE: configuration.home, APPDATA: configuration.home, LOCALAPPDATA: configuration.home,
    TEMP: configuration.home, TMP: configuration.home, PYTEST_CURRENT_TEST: 'managed-hermes-gateway-isolation' }
  const reservation = await prepareManagedConsumer()
  const native = await prepareManagedConsumer()
  const child = spawn(python, ['-I', '-B', fileURLToPath(new URL('./codex-hermes-client.py', import.meta.url)), source, 'siwc-central-gateway'],
    { env: environment, cwd: configuration.home, stdio: ['pipe', 'ignore', 'pipe'] })
  let diagnostics = ''
  child.stderr.on('data', value => { diagnostics = (diagnostics + value).slice(-16000) })
  const exited = once(child, 'exit')
  let launcherIdentity
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (launcherIdentity) await terminateSystemProcessTree(launcherIdentity)
      else child.kill()
    }
    await exited
  }
  let runtime
  try {
    launcherIdentity = await reservation.adopt(child.pid, stop)
    child.stdin.end('go\n')
    let ready
    const deadline = performance.now() + 30000
    while (!ready) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Gateway exited: ' + diagnostics)
      try { ready = JSON.parse(await fs.readFile(join(configuration.home, 'gateway-locks', 'host-serve.json'), 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (performance.now() > deadline) throw new Error('Gateway readiness failed: ' + diagnostics)
      if (!ready) await delay(50)
    }
    assert.equal(ready.role, 'serve')
    const identity = await inspectSystemDescendant(ready.pid, launcherIdentity)
    await native.adopt(ready.pid, stop, identity)
    await fs.writeFile(join(configuration.home, 'gateway-ready.json'), JSON.stringify({ port: ready.port }))
    const events = []
    let saved
    const session = { header: { cwd: configuration.home }, append(type, data, extra) {
      const event = { seq: events.length + 1, type, data, ...extra }; events.push(event); return event
    } }
    const mappings = { get: () => saved, put: async (_id, value) => { saved = structuredClone(value) } }
    const ctx = { sessions: { get: () => session, flush: async () => {} },
      sessionQuery: { readSession: async () => ({ events: [...events] }) }, logger: () => ({ info() {}, warn() {}, error() {} }) }
    const makeRuntime = () => createRuntime(ctx, { sessionId: 'fixture-view',
      modelRoute: { provider: 'custom:openai', model: 'gpt-6.1-sol', reasoningEffort: 'high' } }, {
      authentication: authority, mappings,
      startBackend: async () => ({ port: ready.port, owned: false, stop() {} }),
      connectGateway: () => connectGateway({ port: ready.port, token: 'fixture-gateway-access' }),
    }, () => {})
    const submit = text => runtime.submit({ requestId: text, content: [{ type: 'text', text }] })
    runtime = makeRuntime()
    await submit('First managed gateway input.')
    const stored = saved.storedId
    await fs.writeFile(join(root, 'clock-step'), 'advance')
    await submit('Second managed gateway input.')
    runtime.dispose()
    runtime = makeRuntime()
    await submit('Third managed gateway input after reconnect.')
    assert.equal(saved.storedId, stored)
    const state = await (await openAuthStore(join(root, '.pshermes-auth'))).read()
    const active = state.registrations[state.active]
    assert.equal(active.epoch === 1 && active.tokens.accessToken === 'fixture-access-renewed'
      && active.tokens.refreshToken === 'fixture-refresh-renewed' && active.tokens.expiresAt === 1700004000000, true)
    const before = JSON.stringify({ saved, events })
    const auth = await createCentralAuth({ directory: join(root, '.pshermes-auth'), provider: { revoke: async () => false } })
    await auth.logout({ expectedGeneration: (await auth.status()).generation })
    await assert.rejects(submit('Refused input.'), /auth\//)
    assert.equal(JSON.stringify({ saved, events }), before)
    const result = JSON.parse(await fs.readFile(join(configuration.home, 'gateway-stats.json'), 'utf8'))
    assert.equal(result.forbidden, 0)
    assert.equal(result.requests.length, 3)
    assert(result.requests.every(request => request.bearerMatches && request.model === 'gpt-6.1-sol' && request.reasoning === 'high'))
    assert(result.requests[2].messages.some(message => message.text.includes('First managed gateway input.')))
    runtime.dispose()
    const retirement = async body => {
      const response = await fetch(`http://127.0.0.1:${ready.port}/api/health/retirement`, {
        method: 'POST', headers: { authorization: 'Bearer fixture-gateway-access', 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      })
      assert.equal(response.status, 200)
      return response.json()
    }
    const prepared = await retirement({ action: 'prepare' })
    assert.equal(prepared.ok && prepared.idle, true)
    assert.equal((await retirement({ action: 'commit', token: prepared.token })).ok, true)
    return { ...result, completed: true, sameStoredSession: true, refused: true, rotationPersisted: true, nativeRetirement: true }
  } catch (error) {
    let timings = ''
    try { timings = (await fs.readFile(join(root, 'wire.ndjson'), 'utf8')).split('\n').filter(line => line.includes('process-timing')).slice(-24).join('\n') }
    catch { timings = 'No timing records' }
    const reported = new Error(error.message + '\nGateway diagnostics: ' + diagnostics + '\n' + timings, { cause: error })
    native.fail(reported)
    throw reported
  }
  finally { runtime?.dispose(); await stop() }
}

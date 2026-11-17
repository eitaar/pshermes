import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

test('Pi startup preserves an exit verifier when authentication and child cleanup both fail', async () => {
  const program = `
    import assert from 'node:assert/strict'
    import { mock } from 'node:test'
    import { EventEmitter } from 'node:events'
    import { PassThrough, Writable } from 'node:stream'
    const child = new EventEmitter()
    child.pid = 12345
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done() } })
    child.kill = () => false
    mock.module('node:child_process', { namedExports: { spawn() {
      setImmediate(() => child.emit('message', { type: 'pshermes/siwc-failed', pid: child.pid, reason: 'init-refused' }))
      return child
    } } })
    // Shorten only the exit-verification deadline; the fake child deliberately does not exit.
    const setTimer = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms, ...args) => setTimer(fn, ms === 5000 ? 10 : ms, ...args)
    const { startPi } = await import(${JSON.stringify(new URL('../src/pi-rpc.js', import.meta.url).href)})
    let failure
    await assert.rejects(startPi({ cwd: '.', cliPath: ${JSON.stringify(new URL('./pi-auth-extension.test.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))},
      agentDir: '/private-agent', centralAuthentication: true, sessionId: 'fixture-session', modelRoute: { provider: 'openai', model: 'fixture' } }),
      error => { failure = error; return true })
    assert.equal(failure.code, 'pi/cleanup-unconfirmed')
    assert.equal(typeof failure.confirmStopped, 'function')
    await assert.rejects(failure.confirmStopped(), /exit could not be confirmed/)
    child.emit('exit', 0)
    await failure.confirmStopped()
  `
  await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', program], { timeout: 30000 })
})

for (const scenario of ['mismatch', 'missing', 'malformed', 'partial', 'refresh-mismatch', 'same-account']) {
  test(`Pi child authentication ${scenario} is bound to the expected conversation identity`, async () => {
    const program = `
      import assert from 'node:assert/strict'
      import { mock } from 'node:test'
      import { registerHooks } from 'node:module'
      import { EventEmitter } from 'node:events'
      import { PassThrough, Writable } from 'node:stream'
      const scenario = ${JSON.stringify(scenario)}
      const { authError } = await import(${JSON.stringify(new URL('../src/central-auth-store.js', import.meta.url).href)})
      const identity = { clientId: 'private-client', subject: 'private-A' }
      let current = { ...identity, generation: 'generation-2', registrationId: 'private-registration' }
      if (scenario === 'mismatch') current.subject = 'private-B'
      let minted = 0
      const sent = [], handlers = new Map(), providers = []
      globalThis.fixtureAuth = {
        binding: async () => ({ ...current }),
        status: async () => ({ generation: current.generation, active: current.registrationId, state: 'stored' }),
        resolve: async ({ expectedGeneration }) => {
          if (expectedGeneration !== current.generation) throw authError('adoption-required')
          minted++
          return { generation: current.generation, registrationId: current.registrationId,
            accessToken: 'private-token', epoch: 0, expiresAt: Date.now() + 3600000 }
        },
      }
      // Pi supplies these packages in production; keep this offline boundary test independent of its install.
      registerHooks({ resolve(specifier, context, next) {
        const source = specifier === '@earendil-works/pi-ai' ? 'export const lazyStream = (_model, run) => run()'
          : specifier === '@earendil-works/pi-ai/providers/all'
            ? 'export const builtinProviders = () => [{ id: "openai", auth: { oauth: {} }, getModels: () => [], stream() {}, streamSimple() {} }]'
          : specifier === './central-auth.js' ? 'export const createCentralAuth = async () => globalThis.fixtureAuth' : undefined
        return source === undefined ? next(specifier, context) : { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
      } })
      const extension = (await import(${JSON.stringify(new URL('../src/pi-auth-extension.js', import.meta.url).href)})).default
      const child = new EventEmitter()
      child.pid = 12345
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new Writable({ write(_chunk, _encoding, done) { done() }, final(done) { done(); setImmediate(() => child.emit('exit', 0)) } })
      child.kill = () => child.emit('exit', 0)
      const model = { provider: 'openai', id: 'fixture', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }
      const ctx = { model, modelRegistry: {
        refresh: async () => { if (scenario === 'refresh-mismatch') current = { ...current, subject: 'private-B', generation: 'generation-3' } },
        isUsingOAuth: () => true, getProvider: () => providers[0],
      } }
      mock.module('node:child_process', { namedExports: { spawn(_command, _args, options) {
        assert.equal(options.env.PSHERMES_PI_EXPECTED_IDENTITY, process.env.PSHERMES_PI_EXPECTED_IDENTITY)
        setImmediate(async () => {
          process.send = value => { sent.push(value); child.emit('message', { ...value, pid: child.pid }) }
          try { await extension({ registerProvider: provider => providers.push(provider), on: (name, fn) => handlers.set(name, fn) }) } catch {}
          await handlers.get('session_start')?.({}, ctx)
        })
        return child
      } } })
      const { startPi } = await import(${JSON.stringify(new URL('../src/pi-rpc.js', import.meta.url).href)})
      process.env.PSHERMES_MODEL_CONFIG_DIR = '/private-registry'
      if (scenario === 'missing') delete process.env.PSHERMES_PI_EXPECTED_IDENTITY
      else process.env.PSHERMES_PI_EXPECTED_IDENTITY = scenario === 'malformed' ? '{private-invalid'
        : JSON.stringify(scenario === 'partial' ? { clientId: identity.clientId } : identity)
      const opening = startPi({ cwd: '.', cliPath: ${JSON.stringify(new URL('./pi-auth-extension.test.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))},
        agentDir: '/private-agent', centralAuthentication: true, sessionId: 'fixture-session', modelRoute: { provider: 'openai', model: 'fixture' },
        environment: { PSHERMES_PI_EXPECTED_IDENTITY: process.env.PSHERMES_PI_EXPECTED_IDENTITY } })
      if (scenario !== 'same-account') {
        await assert.rejects(opening, error => {
          assert.equal(error.code, 'auth/account-changed')
          assert.equal(error.message, 'The signed-in account changed. Start an explicit new session to continue.')
          return true
        })
        assert.equal(minted, 0)
        assert.equal(sent.some(value => value.type === 'pshermes/siwc-ready'), false)
        assert.deepEqual(sent.map(value => value.reason), ['account-changed'])
        if (scenario !== 'refresh-mismatch') assert.equal(providers.length, 0)
        else {
          handlers.get('input')({ source: 'rpc' }, ctx)
          handlers.get('agent_start')()
          await assert.rejects(providers[0].stream(model, {}), { code: 'auth/admission-required' })
          assert.equal(minted, 0)
        }
        const publicOutput = JSON.stringify(sent)
        for (const secret of ['private-A', 'private-B', 'private-client', 'private-registration', 'private-token', '/private-registry']) assert.equal(publicOutput.includes(secret), false)
      } else {
        const client = await opening
        assert.equal(sent.filter(value => value.type === 'pshermes/siwc-ready').length, 1)
        assert.equal(minted, 0, 'readiness does not mint')
        handlers.get('input')({ source: 'rpc' }, ctx)
        handlers.get('agent_start')()
        await providers[0].stream(model, {})
        assert.equal(minted, 1)
        current = { ...current, generation: 'generation-3', registrationId: 'private-new-registration' }
        await providers[0].stream(model, {})
        assert.equal(minted, 2, 'same identity adopts a newer generation')
        current = { ...current, subject: 'private-B', generation: 'generation-4' }
        await assert.rejects(providers[0].stream(model, {}), { code: 'auth/account-changed' })
        assert.equal(minted, 2, 'changed identity cannot mint on a warm child')
        await client.closeAndWait()
      }
    `
    await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', program], { timeout: 30000 })
  })
}

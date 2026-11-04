import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stringify, parse } from 'yaml'
import * as adapter from '../src/index.js'
import * as publication from '../../pshermes-session/src/index.js'
import { shutdownManagedHost } from '../src/host-lifecycle.js'
import { createCentralAuth } from '../src/central-auth.js'
import { openAuthStore } from '../src/central-auth-store.js'

export async function prepareComposition(root) {
  const dsh = join(root, 'dsh', 'profiles', 'fixture', 'cordis.patch.yml')
  const pi = join(root, 'pi-agent')
  const hermes = join(root, 'hermes')
  await Promise.all([dirname(dsh), pi, hermes].map(path => fs.mkdir(path, { recursive: true })))
  await fs.writeFile(dsh, '- id: llm-pi-ai\n  config: {}\n- id: pshermes-hermes-adapter\n  config: {sessionId: fixture-hermes}\n')
  await fs.writeFile(join(pi, 'models.json'), '{}')
  await fs.writeFile(join(pi, 'settings.json'), '{}')
  await fs.writeFile(join(hermes, 'config.yaml'), '{}')
  await fs.writeFile(join(root, '.env'), '')
  const model = 'gpt-6.1-sol'
  await fs.writeFile(join(root, 'models.yml'), stringify({ version: 1,
    providers: { openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', auth: 'chatgpt' } },
    models: { 'openai/sol': { provider: 'openai', model,
      capabilities: { input: ['text'], contextWindow: 500000, maxTokens: 128000, reasoning: ['high'] },
      native: Object.fromEntries(['pi', 'hermes', 'dsh'].map(name => [name, { reasoning: { high: 'high' } }])) } },
    defaults: { pi: 'openai/sol', hermes: 'openai/sol', dsh: 'openai/sol' },
    modelRoutes: { [model]: { harness: 'dsh', provider: 'openai' } },
    runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } } }))
}

/** Real index.apply, Controller, Pi RPC and headless Hermes; only carrier/Workspace leaves are fixture-local. */
export async function runComposition(root, entry, python, source, piCli, managedRoot) {
  process.chdir(root)
  process.argv[1] = entry
  const require = createRequire(entry)
  const native = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)))
  const home = join(root, 'generated', 'hermes-chatgpt')
  const runner = fileURLToPath(new URL('./codex-hermes-client.py', import.meta.url))
  // Python's ordinary script argument is the production backend's "serve" argv.
  await fs.writeFile(join(root, 'serve'), `import os, sys, runpy, traceback\nsys.dont_write_bytecode=True\nos.environ.update(${JSON.stringify({
    CODEX_CONTRACT_ROOT: home, PSHERMES_TEST_ROOT: root, PSHERMES_TEST_GATEWAY_HOME: home,
    NODE_OPTIONS: process.env.NODE_OPTIONS, PSHERMES_TEST_SERVE: '1', TEMP: home, TMP: home,
    LOCALAPPDATA: home, PYTEST_CURRENT_TEST: 'managed-composition-isolation',
  })})\nos.chdir(${JSON.stringify(home)})\nsys.argv=[${JSON.stringify(runner)},${JSON.stringify(source)},'siwc-central-gateway']\ntry:\n runpy.run_path(${JSON.stringify(runner)},run_name='__main__')\nexcept BaseException:\n with open('fixture-startup-error.txt','w') as f: traceback.print_exc(file=f)\n raise\n`)
  const { Context } = await native('cordis')
  const { JsonStorageBackend } = await native('dsh-storage-json')
  const { DomainFacility } = await native('dsh-storage-domain')
  const storage = new JsonStorageBackend(join(root, 'storage'))
  const facility = new DomainFacility({ storage: { backend: { get: () => storage } }, emit() {}, logger: { warn() {}, error() {} } }, { backend: 'json' })
  const ctx = new Context()
  const forks = []
  const routes = new Map()
  const errors = []
  const mount = async (plugin, config = {}) => {
    const fork = ctx.plugin(plugin, config); forks.push(fork)
    try { await fork.await(); return fork }
    catch (error) { console.error('Composition mount failed:', plugin.name, error); throw error }
  }
  const workspace = { id: 'fixture', path: root, sessionIds: [], async attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id) }, async detachSession() {} }
  try {
    await mount({ name: 'composition-local-carrier', apply(child) {
      child.provide('storageDomain', facility)
      child.provide('credentials', { resolve: async () => undefined, readRecord: async () => undefined, listRecords: async () => [],
        modifyRecord: async () => assert.fail('native refresh forbidden') })
      child.provide('connection', { rpc: { intercept: () => () => {} }, fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } })
      child.provide('commands', { registerFileReceiptResolver: () => () => {}, register: () => () => {}, list: () => [] })
      child.provide('workspaceRegistry', { archivedSessionIds: [], get: () => workspace, list: () => [workspace], resolveByPath: async () => workspace })
    } })
    for (const name of ['dsh-typert-registry', 'dsh-session-projection', 'dsh-session', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent']) await mount((await native(name)).default)
    await mount(await native('dsh-session-persistence-jsonl'), { root: join(root, 'history'), compression: 'none' })
    await mount((await native('dsh-session-query-sqlite')).default, { path: join(root, 'query.db'), openAt: 'never' })
    await mount((await native('dsh-fs-local')).default, { cwd: root })
    await mount((await native('dsh-attachment-local')).default, { dshHome: root })
    await mount((await native('dsh-api-remote-access')).default)
    await mount((await native('dsh-client-file-upload')).default)
    await mount((await native('dsh-agent-default-model')).default, { provider: 'openai', model: 'gpt-6.1-sol', reasoningEffort: 'high' })
    const provider = await native('dsh-llm-pi-ai')
    const patch = parse(await fs.readFile(join(root, 'dsh', 'profiles', 'fixture', 'cordis.patch.yml'), 'utf8'))
    await mount(provider, patch.find(row => row.id === 'llm-pi-ai').config)
    await mount((await native('dsh-agent-loop')).default)
    await mount((await native('dsh-api-session-controller')).SessionController)
    const { TYPERT } = await native('dsh-api-session-controller/typert')
    await mount({ name: 'composition-descriptors', inject: ['typert'], apply(child) { child.typert.register(TYPERT) } })
    await mount((await native('dsh-api-gateway')).default)
    ctx.on('agent/error', (_agent, event) => errors.push(event))
    await mount(publication, { sessionId: 'fixture-hermes', cwd: root, agentPreset: 'pshermes-hermes-owned' })
    await mount(adapter, { sessionId: 'fixture-hermes', cwd: root, modelRegistryDir: root, hermesBinary: python,
      modelRoute: { provider: 'custom:openai', model: 'gpt-6.1-sol', reasoningEffort: 'high' },
      pi: { cliPath: piCli, managedRoot } })
    const invoke = (method, request) => ctx.typertGateway.invoke({ namespace: 'session', method, args: { request },
      peer: { id: 'fixture-peer', ctx, principal: { kind: 'owner' }, signal: new AbortController().signal, interactions: 'none', dispose: async () => {} } })
    const prompt = async id => {
      await invoke('prompt', { sessionId: id, requestId: 'input-' + id, content: [{ type: 'text', text: 'offline composition input' }], mode: 'queue' })
      await ctx.agents.get(id).whenIdle()
      const history = await ctx.sessionQuery.readSession(id)
      const end = history.events.filter(event => event.type === 'turn/end').at(-1)
      assert.equal(end?.data.reason.kind, 'completed', JSON.stringify({ id, reason: end?.data.reason }))
    }
    await prompt('fixture-hermes')
    await Promise.all(['native-one', 'native-two'].map(sessionId => invoke('create', { sessionId, cwd: root })))
    await fs.writeFile(join(root, 'clock-step'), 'advance')
    await Promise.all(['native-one', 'native-two'].map(prompt))
    const route = routes.get('/api/pshermes/pi/sessions')
    const created = await route.fetch(new Request('http://127.0.0.1/api/pshermes/pi/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gpt-6.1-sol', reasoningEffort: 'high' }),
    }))
    assert.equal(created.status, 201)
    const pi = await created.json()
    assert.equal(typeof pi.sessionId, 'string')
    await prompt(pi.sessionId)
    assert.deepEqual(errors, [])
    const state = await (await openAuthStore(join(root, '.pshermes-auth'))).read()
    const active = state.registrations[state.active]
    assert.equal(active.epoch === 1 && active.tokens.accessToken === 'fixture-access-renewed'
      && active.tokens.refreshToken === 'fixture-refresh-renewed' && active.tokens.expiresAt === 1700004000000, true)
    const auth = await createCentralAuth({ directory: join(root, '.pshermes-auth'), provider: { revoke: async () => false } })
    const before = JSON.stringify(await ctx.sessionQuery.readSession('native-one'))
    await auth.logout({ expectedGeneration: (await auth.status()).generation })
    await assert.rejects(prompt('native-one'), /auth\//)
    assert.equal(JSON.stringify(await ctx.sessionQuery.readSession('native-one')), before)
    await fs.writeFile(join(root, 'composition-result.json'), JSON.stringify({ plugin: true, hermes: true, pi: true, concurrentDsh: true, refused: true }))
  } finally {
    for (const fork of forks.toReversed()) await fork.dispose()
    await shutdownManagedHost()
  }
}

// Opt-in acceptance: does real Pi accept a loopback provider row whose only model is the default?
//
// ADR-0147/P1 promised one provider row and nothing per-model. Measured against the real CLI, that
// is not possible: Pi drops a provider row that declares no models and refuses `--provider pshermes`
// with `Unknown provider`, so the row now carries exactly the harness default. `pi.mjs` cannot show
// any of it: it publishes the provider programmatically and passes `modelsPath: null`. This probe
// prepares a real registry through the projection, launches real Pi against the generated
// models.json, and requires the live upstream catalog to appear and serve a turn.
//
// Verified 2026-11-26 against Pi 1.6.1: the row is accepted, Pi resolves the `$LOCAL_INFERENCE`
// reference from the environment, `pi-local-models.js` fetches the live catalog on Pi's network
// refresh pass (`modelRuntime.refresh({ allowNetwork: true })` — `getAvailable` alone is cache-only),
// and a model the row never declared serves a turn.
//
// Everything is disposable: temp roots, one temp fixture server, no existing Host or Pi profile.
// Usage: node probes/pi-zero-models.mjs <path-to-pi-cli.js>
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stringify, parseDocument } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'
import piLocalModels from '../../pshermes-hermes-adapter/src/pi-local-models.js'

const piCli = process.argv[2]
assert.ok(piCli, 'supply the installed Pi CLI path')
const MODEL = 'fixture/a'
const localKey = `local-${Date.now()}`
const turns = []

// One fixture server plays both roles: what the Local Provider relays to, and the loopback Pi
// points at. It accepts the inference key Pi sends and lists a single chat-capable model.
const upstream = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, `Bearer ${localKey}`)
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: MODEL, supported_endpoints: ['/v1/responses'] }] }))
      return
    }
    assert.equal(req.url, '/v1/responses')
    assert.equal(req.method, 'POST')
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    assert.equal(body.model, MODEL, 'the loopback relayed a model the registry never declared')
    turns.push(body.model)
    const message = { type: 'message', id: `msg_${turns.length}`, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'zero-model fixture reply', annotations: [] }] }
    const response = { id: `resp_${turns.length}`, object: 'response', status: 'completed', model: body.model,
      output: [message], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const e of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: message },
      { type: 'response.output_item.done', output_index: 0, item: message },
      { type: 'response.completed', response }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    res.end()
  } catch (error) { console.error('fixture wire refused:', error.message); res.writeHead(400); res.end() }
})
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`
process.env.NO_PROXY = '127.0.0.1'
process.env.no_proxy = '127.0.0.1'
// Pi interpolates a "$NAME" apiKey from the environment; the projection writes exactly that reference.
process.env.LOCAL_INFERENCE = localKey

const root = await mkdtemp(join(tmpdir(), 'pshermes-zero-model-'))
const directory = join(root, 'central')
const pi = join(root, 'pi')
const hermes = join(root, 'hermes')
const dsh = join(root, 'dsh', 'profiles', 'probe', 'cordis.patch.yml')
await Promise.all([directory, pi, hermes, dirname(dsh)].map(path => mkdir(path, { recursive: true })))
const registry = {
  version: 1,
  providers: { pshermes: { baseUrl, api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' } },
  // The whole point: no models. Every name comes from the upstream catalog.
  models: {},
  defaults: { pi: MODEL, hermes: MODEL, dsh: MODEL },
  runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
}
await writeFile(join(directory, 'models.yml'), stringify(registry))
await writeFile(join(directory, '.env'), `LOCAL_INFERENCE=${localKey}\n`, { mode: 0o600 })
await writeFile(dsh, '- id: pshermes-hermes-adapter\n  config:\n    sessionId: probe-session\n')
const patch = parseDocument(await readFile(dsh, 'utf8'))
patch.contents.items[0].setIn(['config', 'localProviderDirectory'], directory)
await writeFile(dsh, patch.toString())
const emptyJson = '{}'
await writeFile(join(pi, 'models.json'), emptyJson)
await writeFile(join(pi, 'settings.json'), emptyJson)
await writeFile(join(hermes, 'config.yaml'), emptyJson)

const plan = await prepareModelConfiguration(directory)
assert.equal(plan.localDsh?.directory, directory, 'the zero-model registry did not activate the local route')
assert.deepEqual(plan.entries.pi, [], 'a zero-model registry must project no Pi model entries')
const modelsPath = join(pi, 'models.json')
await publishModelConfiguration(plan)

// The one native write Pi receives: a provider row whose only model is the default.
const written = JSON.parse(await readFile(modelsPath, 'utf8'))
const row = written.providers.pshermes
assert.ok(row, 'Pi received no pshermes provider row')
assert.equal(row.baseUrl, baseUrl)
assert.equal(row.api, 'openai-responses')
assert.equal(row.apiKey, '$LOCAL_INFERENCE')
assert.deepEqual(row.models, [{ id: MODEL }], 'Pi must receive only the default row: its CLI drops a provider that declares none')
const piSettings = JSON.parse(await readFile(join(pi, 'settings.json'), 'utf8'))
assert.equal(piSettings.defaultProvider, 'pshermes')
assert.equal(piSettings.defaultModel, MODEL)

// Real Pi against that file, with the adapter's own catalog extension loaded.
const sdkRoot = dirname(dirname(dirname(piCli)))
const load = name => import(pathToFileURL(join(sdkRoot, 'dist/core', name)))
const { ModelRuntime } = await load('model-runtime.js')
const { SessionManager } = await load('session-manager.js')
const { SettingsManager } = await load('settings-manager.js')
const { createAgentSessionServices, createAgentSessionFromServices } = await load('agent-session-services.js')
const modelRuntime = await ModelRuntime.create({ modelsPath, allowModelNetwork: true })
const inMemorySettings = { ...piSettings, retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: { enabled: false } }
const settingsManager = SettingsManager.inMemory(inMemorySettings)
const services = await createAgentSessionServices({ cwd: pi, agentDir: pi, modelRuntime, settingsManager,
  resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'Offline fixture.', extensionFactories: [{ name: 'pi-local-models', factory: piLocalModels }] } })
const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(pi), tools: [] })
try {
  await session.bindExtensions({})
  // Pi refreshes a provider's catalog on an explicit network pass. `getAvailable` alone reads the
  // cache, which is empty for a provider that declares no models — this is the trigger the model
  // selector uses, so a probe that skips it measures nothing.
  await modelRuntime.refresh({ allowNetwork: true, providers: ['pshermes'] })
  const available = await modelRuntime.getAvailable('pshermes')
  assert.deepEqual(available.map(model => model.id), [MODEL], 'Pi did not publish the live upstream catalog')
  await session.setModel(available[0])
  await session.prompt('zero-model fixture input')
  const last = session.messages.at(-1)
  assert.equal(last.stopReason, 'stop')
  const text = last.content.filter(block => block.type === 'text').map(block => block.text).join('')
  assert.equal(text, 'zero-model fixture reply')
  assert.deepEqual(turns, [MODEL], 'the turn did not travel through the row that declared no models')
  process.stdout.write('pi zero-model acceptance: PASS\n')
} finally {
  session.dispose()
  upstream.close()
}

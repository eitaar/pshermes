// Opt-in acceptance: real Pi, reading the published models.json, inferring through the real
// Local Provider, with one upstream that never sees the inference key.
//
// The unit tests cover each layer with a fake neighbour: the adapter spawns real Pi against a
// published config, the provider tests relay between two fakes. Nothing ran all three together,
// which is why ADR-0147's zero-model row could ship and then fail to start on real hardware.
//
// Usage: node probes/pi-loopback-inference.mjs <path-to-pi-cli.js>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify, parseDocument } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'
import { startPi } from '../../pshermes-hermes-adapter/src/pi-rpc.js'

const piCli = process.argv[2]
assert.ok(piCli, 'supply the installed Pi CLI path')
const upstreamId = 'chat'
const MODEL = `work/${upstreamId}`
const inferenceKey = `local-${Date.now()}-inference`
const upstreamKey = `upstream-${Date.now()}-secret`
const seen = []

// One fixture plays the upstream: it accepts only its own key and lists one Responses model.
const upstream = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, `Bearer ${upstreamKey}`, 'the provider relayed the wrong credential')
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: upstreamId, supported_endpoints: ['/v1/responses'] }] }))
      return
    }
    assert.equal(req.url, '/v1/responses')
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    // The provider removes only the connection qualifier before dispatch.
    assert.equal(body.model, upstreamId, 'the upstream received the qualified id')
    seen.push(body.model)
    const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'loopback fixture reply', annotations: [] }] }
    const response = { id: 'resp_1', object: 'response', status: 'completed', model: body.model,
      output: [message], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: message },
      { type: 'response.output_item.done', output_index: 0, item: message },
      { type: 'response.completed', response }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    res.end()
  } catch (error) {
    console.error('upstream refused:', error.message)
    res.writeHead(400)
    res.end()
  }
})
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`

// A free port the native row and the provider both name, so no ephemeral republish is involved.
const probe = createServer()
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
const providerPort = probe.address().port
await new Promise(resolve => probe.close(resolve))

const root = await mkdtemp(join(tmpdir(), 'pshermes-loopback-'))
const directory = join(root, 'central')
const pi = join(root, 'pi')
const hermes = join(root, 'hermes')
const dsh = join(root, 'dsh', 'profiles', 'probe', 'cordis.patch.yml')
const workspace = join(root, 'workspace')
await Promise.all([directory, pi, hermes, workspace, dirname(dsh)].map(path => mkdir(path, { recursive: true })))
const baseUrl = `http://127.0.0.1:${providerPort}/v1`
const registry = {
  version: 1,
  providers: {
    pshermes: { baseUrl, api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
    work: { baseUrl: upstreamUrl, api: 'openai-responses', apiKeyEnv: 'WORK_KEY' },
  },
  models: { [MODEL]: { provider: 'work', model: upstreamId,
    capabilities: { input: ['text'], contextWindow: 32000, maxTokens: 2048, reasoning: [] } } },
  defaults: { pi: MODEL, hermes: MODEL, dsh: MODEL },
  runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: dsh } },
}
await writeFile(join(directory, 'models.yml'), stringify(registry))
await writeFile(join(directory, '.env'), `LOCAL_INFERENCE=${inferenceKey}\nWORK_KEY=${upstreamKey}\n`, { mode: 0o600 })
await writeFile(dsh, '- id: pshermes-hermes-adapter\n  config:\n    sessionId: probe-session\n')
const patch = parseDocument(await readFile(dsh, 'utf8'))
patch.contents.items[0].setIn(['config', 'localProviderDirectory'], directory)
await writeFile(dsh, patch.toString())
await writeFile(join(pi, 'models.json'), '{}')
await writeFile(join(pi, 'settings.json'), '{}')
await writeFile(join(hermes, 'config.yaml'), '{}')

const plan = await prepareModelConfiguration(directory)
assert.equal(plan.localDsh?.directory, directory, 'the registry did not activate the loopback route')
await publishModelConfiguration(plan)

// The provider's own file: the upstream connection and the port the native row already names.
const providerFile = join(directory, 'provider.yml')
await writeFile(providerFile, stringify({ port: providerPort, inferenceKey,
  connections: { work: { baseUrl: upstreamUrl, apiKeyEnv: 'WORK_KEY' } } }))

const provider = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), providerFile], {
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT, WORK_KEY: upstreamKey, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let providerLog = ''
provider.stdout.on('data', chunk => { providerLog += String(chunk) })
provider.stderr.on('data', chunk => { providerLog += String(chunk) })

async function ready() {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/models`, { headers: { authorization: `Bearer ${inferenceKey}` } })
      if (response.ok) return (await response.json()).data
    } catch { /* not listening yet */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`provider never became ready: ${providerLog}`)
}

let piClient
try {
  const listed = await ready()
  assert.deepEqual(listed.map(row => row.id), [MODEL], 'the provider did not list the qualified id')

  piClient = await startPi({ cwd: workspace, sessionId: 'probe-loopback', localModels: true,
    modelRoute: { provider: 'pshermes', model: MODEL }, agentDir: pi,
    environment: plan.environments.pi, cliPath: piCli })
  const settled = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Pi never settled the turn')), 60000)
    piClient.onEvent(record => {
      if (record.type === 'agent_settled') { clearTimeout(timer); resolve() }
      if (record.type === 'extension_error') { clearTimeout(timer); reject(new Error(record.error)) }
    })
  })
  const reply = await piClient.request('prompt', { message: 'loopback composition probe' })
  assert.equal(reply.disposition, 'started')
  await settled
  assert.deepEqual(seen, [upstreamId], 'the turn did not travel through the loopback row to the upstream')
  const state = await piClient.request('get_state')
  assert.equal(state.model.provider, 'pshermes', 'Pi did not report the loopback provider')
  assert.equal(state.model.id, MODEL)
  process.stdout.write('pi loopback inference: PASS\n')
} finally {
  await piClient?.closeAndWait?.()
  provider.kill()
  upstream.close()
}

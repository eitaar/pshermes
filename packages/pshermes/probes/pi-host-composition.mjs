// Opt-in acceptance: the whole stack, once — a real dsh Host starts a Pi conversation that
// infers through the real Local Provider.
//
// Every pair had been tested and this triple never had: the Host's own suite drives storage and
// sessions, the adapter's suite spawns real Pi against a published config, and the provider's
// tests relay between two fakes. The layer nobody ran is the one where the Host creates a
// pshermes Pi conversation and the harness answers. Two defects already came from that gap (Pi
// refused a row declaring no model; a declared model was routed to its upstream provider).
//
// Usage: node probes/pi-host-composition.mjs <dsh-bin.js> <pi-cli.js>
// Needs no browser: dsh prints a one-time token URL, the probe trades it for the owner cookie
// and calls the Host's own routes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'

const dshBin = process.argv[2]
const piCli = process.argv[3]
assert.ok(dshBin && piCli, 'usage: node probes/pi-host-composition.mjs <dsh-bin.js> <pi-cli.js>')
const adapter = fileURLToPath(new URL('../../pshermes-hermes-adapter', import.meta.url))
const session = fileURLToPath(new URL('../../pshermes-session', import.meta.url))
const providerCli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
const MODEL = 'work/chat'
const inferenceKey = `local-${Date.now()}-inference`
const upstreamKey = `upstream-${Date.now()}-secret`
const hits = []

const upstream = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, `Bearer ${upstreamKey}`, 'the provider relayed the wrong credential')
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'chat', supported_endpoints: ['/v1/responses'] }] }))
      return
    }
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    assert.equal(body.model, 'chat', 'the upstream received the connection-qualified id')
    hits.push(body.model)
    const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'host composition reply', annotations: [] }] }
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
await new Promise(done => upstream.listen(0, '127.0.0.1', done))
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`

// The native row names this port, so the provider binds it rather than taking an ephemeral one.
const scout = createServer()
await new Promise(done => scout.listen(0, '127.0.0.1', done))
const providerPort = scout.address().port
await new Promise(done => scout.close(done))

const root = await mkdtemp(join(tmpdir(), 'pshermes-host-composition-'))
const central = join(root, 'central')
const profile = join(root, '.dsh', 'profiles', 'probe')
const workspace = join(root, 'ws')
const pi = join(root, 'pi')
const hermes = join(root, 'hermes')
const patchFile = join(profile, 'cordis.patch.yml')
await Promise.all([central, profile, workspace, pi, hermes].map(dir => mkdir(dir, { recursive: true })))
await mkdir(join(profile, 'node_modules', '@pshermes'), { recursive: true })
await symlink(adapter, join(profile, 'node_modules', '@pshermes', 'hermes-adapter'), 'junction')
await symlink(session, join(profile, 'node_modules', '@pshermes', 'session'), 'junction')
await symlink(fileURLToPath(new URL('..', import.meta.url)), join(profile, 'node_modules', '@pshermes', 'provider'), 'junction')

// The pshermes bundle layers insert their own rows; listing them here is what makes the profile
// patch below able to address the adapter row by id.
await writeFile(join(profile, 'package.json'), JSON.stringify({
  name: 'dsh-profile-probe', private: true, dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app',
    '@pshermes/session', '@pshermes/hermes-adapter'] } },
}, null, 2))
await writeFile(patchFile, [
  '- id: credentials', '  config: {}',
  '- id: llm-pi-ai', '  config: {}',
  '- id: agent-default-model', `  config: { provider: pshermes, model: ${MODEL} }`,
  '  isolate:', '    agentDefaultModel: pshermesManagedDefault',
  '- id: pshermes-hermes-adapter', '  config:', `    cwd: ${workspace}`,
  `    modelRegistryDir: ${central}`, `    localProviderDirectory: ${central}`, '',
].join('\n'))

// Declared on the upstream provider on purpose: whichever provider a model is declared on, a
// loopback install must start the harness on its one native row.
const registry = {
  version: 1,
  providers: { pshermes: { baseUrl: `http://127.0.0.1:${providerPort}/v1`, api: 'openai-responses',
    apiKeyEnv: 'LOCAL_INFERENCE' },
    work: { baseUrl: upstreamUrl, api: 'openai-responses', apiKeyEnv: 'WORK_KEY' } },
  models: { [MODEL]: { provider: 'work', model: MODEL,
    capabilities: { input: ['text'], contextWindow: 32000, maxTokens: 2048, reasoning: [] } } },
  defaults: { pi: MODEL, hermes: MODEL, dsh: MODEL },
  runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: patchFile } },
}
await writeFile(join(central, 'models.yml'), stringify(registry))
await writeFile(join(central, '.env'), `LOCAL_INFERENCE=${inferenceKey}\nWORK_KEY=${upstreamKey}\n`, { mode: 0o600 })
await writeFile(join(central, 'provider.yml'), stringify({ port: providerPort, inferenceKey,
  connections: { work: { baseUrl: upstreamUrl, apiKeyEnv: 'WORK_KEY' } } }))
await publishModelConfiguration(await prepareModelConfiguration(central))
// The published patch appends its own inserted rows; the profile keeps them.

const provider = spawn(process.execPath, [providerCli, join(central, 'provider.yml')], {
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT, WORK_KEY: upstreamKey, NO_PROXY: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] })
let providerLog = ''
provider.stdout.on('data', chunk => { providerLog += chunk })
provider.stderr.on('data', chunk => { providerLog += chunk })

const port = providerPort + 1
const host = spawn(process.execPath, [dshBin, '--profile', 'probe', '--no-open', '--host', '127.0.0.1',
  '--port', String(port), '--trusted-host', `127.0.0.1:${port}`], {
  cwd: workspace,
  env: { ...process.env, DSH_HOME: join(root, '.dsh'), NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'] })
let hostLog = ''
host.stdout.on('data', chunk => { hostLog += chunk })
host.stderr.on('data', chunk => { hostLog += chunk })

const base = `http://127.0.0.1:${port}`
let token
// A cold dsh start on this machine prints its token in 30-60s; the window has to outlast that.
for (let tries = 0; tries < 300 && !token; tries += 1) {
  token = hostLog.match(/token=([\w-]+)/)?.[1]
  if (!token) await new Promise(done => setTimeout(done, 250))
}
assert.ok(token, `dsh never printed its token: ${hostLog}`)
const boot = await fetch(`${base}/?token=${token}`, { redirect: 'manual' })
const cookie = boot.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
assert.equal(boot.status, 303, 'the token URL did not bootstrap the owner cookie')
const headers = { 'content-type': 'application/json', cookie }

try {
  const created = await fetch(`${base}/api/pshermes/pi/sessions`, { method: 'POST', headers,
    body: JSON.stringify({ model: MODEL }) })
  const createdBody = await created.text()
  assert.equal(created.status, 201, `the Host did not create the Pi conversation: ${createdBody} ${hostLog}`)
  const sessionId = JSON.parse(createdBody).sessionId
  const prompted = await fetch(`${base}/api/session/prompt`, { method: 'POST', headers,
    body: JSON.stringify({ type: 'client-request', rpcId: 'probe-1', method: 'session/prompt',
      payload: { args: { request: { requestId: 'probe-1', sessionId, mode: 'queue',
        content: [{ type: 'text', text: 'say hello' }] } } } }) })
  assert.equal(prompted.status, 200, 'the Host refused the prompt')
  const reply = await prompted.json()
  assert.equal(reply.result?.ok, true, `the prompt was not accepted: ${JSON.stringify(reply)}`)
  for (let tries = 0; tries < 120 && hits.length === 0; tries += 1) await new Promise(done => setTimeout(done, 500))
  const settings = await (await fetch(`${base}/api/pshermes/pi/settings?sessionId=${encodeURIComponent(sessionId)}`,
    { headers: { cookie } })).json()
  assert.equal(settings.status, 'ready', `the Pi view never became ready: ${settings.startFailure}`)
  assert.deepEqual(hits, ['chat'], 'the turn never reached the upstream through the loopback')
  process.stdout.write('pi host composition: PASS\n')
} finally {
  host.kill()
  provider.kill()
  upstream.close()
}

// A disposable dsh web Host for looking at the real WebUI: fresh DSH_HOME and profile, the real
// Local Provider, one fixture upstream, and a Pi conversation seeded so the UI has something to
// show. The Host's token is single-use, so the seeding pass consumes one token and the script then
// restarts the Host and writes a live URL for the browser.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { prepareModelConfiguration, publishModelConfiguration } from '../../pshermes-hermes-adapter/src/model-configuration.js'

const DSH = 'C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js'
const PORT = 43401
const MODEL = 'work/chat'
const inferenceKey = 'local-ui-inference-key-0123456789'
const upstreamKey = 'upstream-ui-key'
const adapter = fileURLToPath(new URL('../../pshermes-hermes-adapter', import.meta.url))
const sessionBundle = fileURLToPath(new URL('../../pshermes-session', import.meta.url))
const providerCli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
const redact = text => String(text).split('\n').map(line => line.replace(/token=[\w-]+/g, 'token=<hidden>')).join('\n')

const upstream = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.end(JSON.stringify({ data: [{ id: 'chat', supported_endpoints: ['/v1/responses'] }] }))
    return
  }
  let raw = ''
  for await (const part of req) raw += part
  const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'これはループバック経由のダミー応答です。', annotations: [] }] }
  const response = { id: 'resp_1', object: 'response', status: 'completed', model: JSON.parse(raw).model,
    output: [message], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: message },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
})
await new Promise(done => upstream.listen(43211, '127.0.0.1', done))

const root = await mkdtemp(join(tmpdir(), 'pshermes-ui-'))
const central = join(root, 'central')
const profile = join(root, '.dsh', 'profiles', 'ui')
const workspace = join(root, 'ws')
const pi = join(root, 'pi')
const hermes = join(root, 'hermes')
const patchFile = join(profile, 'cordis.patch.yml')
await Promise.all([central, profile, workspace, pi, hermes].map(dir => mkdir(dir, { recursive: true })))
await mkdir(join(profile, 'node_modules', '@pshermes'), { recursive: true })
for (const [name, target] of [['hermes-adapter', adapter], ['session', sessionBundle],
  ['provider', fileURLToPath(new URL('..', import.meta.url))]]) {
  await symlink(target, join(profile, 'node_modules', '@pshermes', name), 'junction')
}
await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-ui', private: true, dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@pshermes/session', '@pshermes/hermes-adapter'] } } }, null, 2))
await writeFile(patchFile, [
  '- id: credentials', '  config: {}',
  '- id: llm-pi-ai', '  config: {}',
  '- id: agent-default-model', `  config: { provider: pshermes, model: ${MODEL} }`,
  '  isolate:', '    agentDefaultModel: pshermesManagedDefault',
  '- id: pshermes-hermes-adapter', '  config:', `    cwd: ${workspace}`,
  `    modelRegistryDir: ${central}`, `    localProviderDirectory: ${central}`, '',
].join('\n'))
await writeFile(join(central, 'models.yml'), stringify({
  version: 1,
  providers: { pshermes: { baseUrl: `http://127.0.0.1:43210/v1`, api: 'openai-responses', apiKeyEnv: 'LOCAL_INFERENCE' },
    work: { baseUrl: 'http://127.0.0.1:43211/v1', api: 'openai-responses', apiKeyEnv: 'WORK_KEY' } },
  models: { [MODEL]: { provider: 'work', model: MODEL,
    capabilities: { input: ['text'], contextWindow: 200000, maxTokens: 16384, reasoning: ['low', 'medium', 'high'] } } },
  defaults: { pi: MODEL, hermes: MODEL, dsh: MODEL },
  runtimes: { pi: { directory: pi }, hermes: { directory: hermes }, dsh: { configFile: patchFile } },
}))
await writeFile(join(central, '.env'), `LOCAL_INFERENCE=${inferenceKey}\nWORK_KEY=${upstreamKey}\n`, { mode: 0o600 })
await writeFile(join(central, 'provider.yml'), stringify({ port: 43210, inferenceKey,
  connections: {
    openai: { baseUrl: 'https://api.openai.com/v1', auth: 'siwc' },
    work: { baseUrl: 'http://127.0.0.1:43211/v1', apiKeyEnv: 'WORK_KEY' } } }))
await publishModelConfiguration(await prepareModelConfiguration(central))

const provider = spawn(process.execPath, [providerCli, join(central, 'provider.yml')], {
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT, WORK_KEY: upstreamKey, NO_PROXY: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] })
provider.stderr.on('data', chunk => process.stdout.write(redact(chunk)))
await new Promise(done => setTimeout(done, 3000))

let host
async function boot() {
  host = spawn(process.execPath, [DSH, '--profile', 'ui', '--no-open', '--host', '127.0.0.1',
    '--port', String(PORT), '--trusted-host', `127.0.0.1:${PORT}`], { cwd: workspace,
    env: { ...process.env, DSH_HOME: join(root, '.dsh'), NO_PROXY: '127.0.0.1',
      PSHERMES_HERMES_BIN: 'C:/Users/eitab/AppData/Local/hermes/bin/hermes.exe', HERMES_HOME: hermes },
  stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  const forward = chunk => { const text = String(chunk); log += text; process.stdout.write(redact(text)) }
  host.stdout.on('data', forward)
  host.stderr.on('data', forward)
  let token
  for (let tries = 0; tries < 300 && !token; tries += 1) {
    token = log.match(/token=([\w-]+)/)?.[1]
    if (!token) await new Promise(done => setTimeout(done, 200))
  }
  if (!token) throw new Error(`dsh never printed a token: ${log.slice(-400)}`)
  return `http://127.0.0.1:${PORT}/?token=${token}`
}

const base = `http://127.0.0.1:${PORT}`
const seedUrl = await boot()
const boot_ = await fetch(seedUrl, { redirect: 'manual' })
const cookie = boot_.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
const headers = { 'content-type': 'application/json', cookie }
console.log('bootstrap', boot_.status)

let created
for (let attempt = 0; attempt < 30; attempt += 1) {
  created = await fetch(`${base}/api/pshermes/pi/sessions`, { method: 'POST', headers, body: JSON.stringify({ model: MODEL }) })
  if (created.status === 201) break
  if (created.status !== 404 && created.status !== 405) break
  await new Promise(done => setTimeout(done, 1000))
}
const createdBody = await created.text()
console.log('pi create', created.status, createdBody.slice(0, 160))
if (created.status === 201) {
  const { sessionId } = JSON.parse(createdBody)
  const prompted = await fetch(`${base}/api/session/prompt`, { method: 'POST', headers,
    body: JSON.stringify({ type: 'client-request', rpcId: 'seed', method: 'session/prompt',
      payload: { args: { request: { requestId: 'seed', sessionId, mode: 'queue',
        content: [{ type: 'text', text: 'ループバック経由で挨拶して' }] } } } }) })
  console.log('prompt', prompted.status)
  await new Promise(done => setTimeout(done, 6000))
  const settings = await (await fetch(`${base}/api/pshermes/pi/settings?sessionId=${sessionId}`, { headers: { cookie } })).json()
  console.log('pi settings', settings.status, settings.startFailure ?? '')
  const picker = await (await fetch(`${base}/api/pshermes/pi/models?sessionId=${sessionId}`, { headers: { cookie } })).text()
  console.log('pi picker rows', (picker.match(/"model"/g) ?? []).length)
  const created2 = await fetch(`${base}/api/pshermes/hermes/sessions`, { method: 'POST', headers, body: '{}' })
  const body2 = await created2.text()
  console.log('hermes create', created2.status, body2.slice(0, 120))
  if (created2.status === 201) {
    const hermesId = JSON.parse(body2).sessionId
    const rows = JSON.parse(await (await fetch(`${base}/api/pshermes/hermes/models?sessionId=${hermesId}`, { headers: { cookie } })).text()).models ?? []
    const target = rows.find(row => String(row.model).startsWith('openai@')) ?? rows.find(row => String(row.provider).includes('pshermes')) ?? rows[0]
    console.log('hermes picker rows', rows.length)
    if (target) {
      const switched = await fetch(`${base}/api/pshermes/hermes/model`, { method: 'POST', headers,
        body: JSON.stringify({ sessionId: hermesId, model: target.model, provider: target.provider }) })
      console.log('hermes setModel', switched.status, (await switched.text()).slice(0, 240))
    }
  }
}

host.kill()
await new Promise(done => setTimeout(done, 4000))
const url = await boot()
await writeFile(join(root, 'url.txt'), url)
await writeFile('C:/Users/eitab/AppData/Local/Temp/pshermes-host-probe/url.txt', url)
await writeFile('C:/Users/eitab/AppData/Local/Temp/pshermes-host-probe/root.txt', root)
console.log('UI READY', base)
void rm

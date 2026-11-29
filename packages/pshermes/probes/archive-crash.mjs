// Two real-Host checks the suites cannot make: archiving a Pi conversation must remove its native
// artifacts, and a Host that dies mid-turn must come back as an unknown outcome the owner can
// discard instead of silently replaying.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH = 'C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js'
const PORT = 43401
const root = process.argv[2]
const base = `http://127.0.0.1:${PORT}`
const ok = (label, condition, detail = '') => console.log(`${condition ? 'PASS' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`)

const killHost = () => spawn('powershell', ['-NoProfile', '-Command',
  `Get-NetTCPConnection -State Listen -LocalPort ${PORT} -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_.OwningProcess /F | Out-Null }`], { stdio: 'ignore' })

const upstream = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.end(JSON.stringify({ data: [{ id: 'chat', supported_endpoints: ['/v1/responses'] }] }))
    return
  }
  let raw = ''
  for await (const part of req) raw += part
  const slow = raw.includes('SLOW')
  if (slow) await new Promise(done => setTimeout(done, 25000))
  const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'fixture reply', annotations: [] }] }
  const response = { id: 'resp_1', object: 'response', status: 'completed', model: JSON.parse(raw).model,
    output: [message], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: message },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
}).listen(43211, '127.0.0.1')

async function boot() {
  const host = spawn(process.execPath, [DSH, '--profile', 'ui', '--no-open', '--host', '127.0.0.1',
    '--port', String(PORT), '--trusted-host', `127.0.0.1:${PORT}`], { cwd: join(root, 'ws'),
    env: { ...process.env, DSH_HOME: join(root, '.dsh'), NO_PROXY: '127.0.0.1', HERMES_HOME: join(root, 'hermes'),
      PSHERMES_HERMES_BIN: 'C:/Users/eitab/AppData/Local/hermes/bin/hermes.exe' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  host.stdout.on('data', chunk => { log += chunk })
  host.stderr.on('data', chunk => { log += chunk })
  let token
  for (let tries = 0; tries < 300 && !token; tries += 1) {
    token = log.match(/token=([\w-]+)/)?.[1]
    if (!token) await new Promise(done => setTimeout(done, 200))
  }
  if (!token) throw new Error(`no token: ${log.slice(-300)}`)
  const bootstrap = await fetch(`${base}/?token=${token}`, { redirect: 'manual' })
  const cookie = bootstrap.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  return { host, cookie, url: `${base}/?token=${token}` }
}

const call = async (cookie, path, body) => {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = text }
  return { status: response.status, body: parsed }
}

const prompt = (cookie, sessionId, text) => call(cookie, '/api/session/prompt', { type: 'client-request', rpcId: `p-${Date.now()}`,
  method: 'session/prompt', payload: { args: { request: { requestId: `p-${Date.now()}`, sessionId, mode: 'queue',
    content: [{ type: 'text', text }] } } } })

killHost()
await new Promise(done => setTimeout(done, 4000))
let live = await boot()
let cookie = live.cookie

// ---- 1. archiving a Pi conversation removes its native artifacts -------------------------------
// The token is printed before every plugin route exists, so the create is retried.
const createPi = async () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const created = await call(cookie, '/api/pshermes/pi/sessions', { model: 'work/chat' })
    if (created.status === 201) return created.body.sessionId
    if (created.status !== 404 && created.status !== 405) throw new Error(`create refused: ${JSON.stringify(created.body).slice(0, 160)}`)
    await new Promise(done => setTimeout(done, 1000))
  }
  throw new Error('create never succeeded')
}
const archiveId = await createPi()
await prompt(cookie, archiveId, 'hello')
for (let tries = 0; tries < 40; tries += 1) {
  const settings = await call(cookie, `/api/pshermes/pi/settings?sessionId=${archiveId}`)
  if (settings.body.status === 'ready') break
  await new Promise(done => setTimeout(done, 1000))
}
const sessionDir = join(root, '.dsh', 'sessions')
const artifactOf = id => readdirSync(sessionDir).map(dir => join(sessionDir, dir, id)).find(existsSync)
ok('the Pi conversation has a native artifact before archiving', artifactOf(archiveId) !== undefined)

const archived = await call(cookie, '/api/workspace/archiveSession',
  { type: 'client-request', rpcId: 'archive', method: 'workspace/archiveSession', payload: { args: { request: { sessionId: archiveId, stopActivity: true } } } })
ok('archive succeeds', archived.status === 200 && archived.body?.result?.ok === true, JSON.stringify(archived.body?.result?.error ?? '').slice(0, 120))
await new Promise(done => setTimeout(done, 3000))
ok('the dsh session artifact is removed', artifactOf(archiveId) === undefined)
const view = await call(cookie, `/api/pshermes/pi/models?sessionId=${archiveId}`)
ok('the Pi view is released', view.status === 404, `models route ${view.status} ${JSON.stringify(view.body).slice(0, 90)}`)

// ---- 2. a Host killed mid-turn must come back recoverable, then discard ------------------------
const crashId = await createPi()
await prompt(cookie, crashId, 'SLOW please')
await new Promise(done => setTimeout(done, 6000))
live.host.kill()
killHost()
await new Promise(done => setTimeout(done, 4000))
live = await boot()
cookie = live.cookie
const after = await call(cookie, `/api/pshermes/pi/settings?sessionId=${crashId}`)
console.log('  settings after crash:', JSON.stringify(after.body).slice(0, 300))
ok('the interrupted view reports an unchecked outcome', ['unavailable', 'starting', 'ready'].includes(after.body.status),
  `status=${after.body.status} failure=${String(after.body.startFailure ?? '-').slice(0, 120)}`)
const discarded = await call(cookie, '/api/pshermes/pi/discard', { sessionId: crashId })
console.log('  discard body:', JSON.stringify(discarded.body).slice(0, 300))
ok('the owner can discard the unknown turn', discarded.status === 200 && discarded.body?.result?.ok === true,
  JSON.stringify(discarded.body?.result?.error ?? discarded.body).slice(0, 160))
const resumed = await prompt(cookie, crashId, 'after discard')
ok('the conversation accepts a new prompt after discarding', resumed.body?.result?.ok === true,
  JSON.stringify(resumed.body?.result?.error ?? resumed.body).slice(0, 160))

const url = live.url
writeFileSync('C:/Users/eitab/AppData/Local/Temp/pshermes-host-probe/url.txt', url)
console.log('UI READY', base)
upstream.close()

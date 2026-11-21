// Opt-in native acceptance. Supply installed paths (README); no global install, real accounts or Host.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const file = name => fileURLToPath(new URL(name, import.meta.url))
const lane = process.argv[2]
assert.ok(['pi', 'dsh', 'hermes'].includes(lane))
const root = await mkdtemp(join(tmpdir(), `pshermes-provider-${lane}-`))
const home = join(root, 'harness'); await mkdir(home)
const local = randomUUID(), upstreamKey = randomUUID(), tick = `tick-${randomUUID()}`
const posts = [], listings = []
const upstream = createServer(async (req, res) => {
  try {
    assert.ok(req.headers.authorization === `Bearer ${upstreamKey}`, 'wrong upstream credential')
    if (req.method === 'GET' && req.url === '/v1/models') {
      const ids = posts.length ? ['a', 'b'] : ['a']; listings.push(ids.join(','))
      res.end(JSON.stringify({ data: ids.map(id => ({ id, supported_endpoints: ['/v1/responses'] })) })); return
    }
    assert.equal(req.url, '/v1/responses'); assert.equal(req.method, 'POST')
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw), n = posts.push(body.model)
    assert.equal(body.model, ['a', 'b', 'b'][n - 1]); assert.equal(body.stream, true)
    const history = JSON.stringify(body.input)
    assert.ok(history.includes('first fixture input'))
    if (n > 1) { assert.ok(history.includes('first fixture reply')); assert.ok(history.includes('second fixture input')) }
    if (n === 3) {
      const output = body.input.filter(i => i.type === 'function_call_output')
      assert.equal(output.length, 1); assert.equal(output[0].call_id, 'call_fixture'); const result = JSON.stringify(output[0].output)
      assert.ok(result.includes(tick), `native tool returned ${result.replaceAll(local, '[redacted]').replaceAll(upstreamKey, '[redacted]').slice(0, 300)}`)
      assert.ok(body.input.some(i => i.type === 'function_call' && i.name === 'fixture_tick' && i.call_id === output[0].call_id))
    }
    const item = n === 2 ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'fixture_tick', arguments: '{}', status: 'completed' }
      : { type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: n === 1 ? 'first fixture reply' : 'offline complete', annotations: [] }] }
    const response = { id: `resp_${n}`, object: 'response', status: 'completed', model: body.model, output: [item], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const e of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    res.end()
  } catch (error) { console.error('fixture wire refused:', error.message); res.writeHead(400); res.end() }
})
const system = Object.fromEntries(['PATH', 'SystemRoot', 'COMSPEC', 'PATHEXT'].filter(k => process.env[k]).map(k => [k, process.env[k]]))
const env = { ...system, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
  PI_CODING_AGENT_DIR: home, PI_OFFLINE: '1', HERMES_HOME: home, HERMES_DISABLE_LAZY_INSTALLS: '1', DSH_HOME: home, NO_PROXY: '127.0.0.1' }
const children = []
function start(binary, args, vars) {
  const p = spawn(binary, args, { cwd: home, env: { ...env, ...vars }, timeout: 90000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const done = once(p, 'exit'); children.push({ p, done }); p.stderr.pipe(process.stderr)
  return { p, done }
}
try {
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  const config = join(root, 'provider.yml')
  const source = JSON.stringify({ inferenceKey: local, connections: { fixture: { baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKeyEnv: 'UPSTREAM_FIXTURE' } } })
  await writeFile(config, source)
  const provider = start(process.execPath, [file('../src/cli.js'), config], { UPSTREAM_FIXTURE: upstreamKey })
  const lines = createInterface({ input: provider.p.stdout })
  const [line] = await Promise.race([once(lines, 'line'), provider.done.then(() => { throw Error('provider did not start') })])
  const url = line.match(/http:\/\/127\.0\.0\.1:\d+\/v1$/)?.[0]; assert.ok(url)
  const vars = { PROBE_URL: url, PROBE_LOCAL: local, PROBE_TICK: tick }
  let child
  if (lane === 'hermes') {
    assert.ok(process.env.PSHERMES_HERMES_PYTHON && process.env.PSHERMES_HERMES_SOURCE)
    child = start(process.env.PSHERMES_HERMES_PYTHON, ['-I', '-B', file('hermes.py'), process.env.PSHERMES_HERMES_SOURCE], vars)
  } else {
    const path = lane === 'pi' ? process.env.PSHERMES_PI_CLI : process.env.PSHERMES_DSH_ENTRY; assert.ok(path)
    child = start(process.execPath, ['--import', new URL('node-guard.mjs', import.meta.url).href, file(`${lane}.mjs`), path], vars)
  }
  child.p.stdout.pipe(process.stdout)
  assert.equal((await child.done)[0], 0, `${lane} failed after ${listings.length} upstream listings and ${posts.length} upstream POSTs`)
  assert.deepEqual(posts, ['a', 'b', 'b']); assert.ok(listings.includes('a') && listings.includes('a,b'))
  assert.equal(await readFile(config, 'utf8'), source)
  console.log(`${lane}: PASS — live A→B, wire A/B/B, matched tool result, same upstream credential, final text verified`)
} finally {
  for (const { p, done } of children.reverse()) { if (p.exitCode === null && !p.signalCode) p.kill(); await done.catch(() => {}) }
  upstream.closeAllConnections(); await new Promise(r => upstream.close(r)); await rm(root, { recursive: true, force: true })
}

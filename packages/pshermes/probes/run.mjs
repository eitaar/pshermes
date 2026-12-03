// Opt-in native acceptance. Supply installed paths (README); all profiles and credentials are disposable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const file = name => fileURLToPath(new URL(name, import.meta.url))
const ring = process.argv[2] === 'hermes-ring'
const breakdown = process.argv[2] === 'hermes-breakdown-ui'
const ringUi = breakdown || process.argv[2] === 'hermes-ring-ui'
const lane = ringUi ? 'hermes-picker' : ({ 'hermes-ring': 'hermes' }[process.argv[2]] ?? process.argv[2])
assert.ok(['pi', 'dsh', 'hermes', 'dsh-picker', 'dsh-picker-siwc', 'hermes-picker', 'dsh-siwc'].includes(lane))
const browser = lane === 'dsh-picker' || lane === 'dsh-picker-siwc' || lane === 'hermes-picker', plan = lane.endsWith('-siwc')
const hermesPicker = lane === 'hermes-picker'
const expectedModels = ringUi ? ['a', 'a', 'a'] : ['a', 'b', 'b']
const callName = hermesPicker ? 'tool_call' : 'fixture_tick'
const root = await mkdtemp(join(tmpdir(), `pshermes-provider-${lane}-`))
const home = join(root, 'harness'); await mkdir(home)
const local = randomUUID(), upstreamKey = randomUUID(), tick = `tick-${randomUUID()}`
const posts = [], listings = []
let qualifier = 'fixture'
const upstream = createServer(async (req, res) => {
  try {
    assert.ok(req.headers.authorization === `Bearer ${upstreamKey}`, 'wrong upstream credential')
    if (req.method === 'GET' && req.url === '/v1/models') {
      const added = browser ? existsSync(join(home, 'upstream-add-b')) : posts.length && !((lane === 'dsh' || plan) && posts.length === 3)
      const ids = added ? ['a', 'b'] : ['a']
      if (browser && added && !listings.includes('a,b')) assert.deepEqual(posts, ['a'], 'first B listing must precede the B turn')
      listings.push(ids.join(','))
      res.end(JSON.stringify(plan ? { models: ids.map(slug => ({ slug, display_name: slug, visibility: 'list',
        ...(lane === 'dsh-picker-siwc' ? { supported_reasoning_levels: [{ effort: slug === 'a' ? 'high' : 'max' }] } : {}) })) }
        : { data: ids.map(id => ({ id, supported_endpoints: ['/v1/responses'] })) })); return
    }
    assert.equal(req.url, '/v1/responses'); assert.equal(req.method, 'POST')
    let raw = ''; for await (const part of req) raw += part
    const body = JSON.parse(raw), n = posts.push(body.model)
    assert.equal(body.model, expectedModels[n - 1]); assert.equal(body.stream, true)
    if (plan) {
      assert.equal(body.store, false)
      if (lane === 'dsh-picker-siwc') assert.equal(body.reasoning?.effort, n === 1 ? 'high' : 'max', 'wire effort for the selected model')
      const forbidden = ['background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata', 'moderation', 'multi_agent',
        'prompt', 'prompt_cache_retention', 'prompt_cache_options', 'safety_identifier', 'temperature', 'top_logprobs', 'top_p', 'truncation', 'user', 'previous_response_id']
      const violations = forbidden.filter(key => Object.hasOwn(body, key))
      if (body.input.some(item => item.role === 'system')) violations.push('system role')
      if (body.tools?.some(tool => tool.type !== 'namespace')) violations.push('top-level non-namespace tool')
      assert.deepEqual(violations, [], 'unsupported SIWC request')
      const declarations = [...(body.tools ?? []).flatMap(ns => ns.tools), ...body.input
        .filter(item => item.type === 'additional_tools' && item.role === 'developer').flatMap(item => item.tools)]
      assert.ok(declarations.some(tool => tool.type === 'function' && tool.name === 'fixture_tick'), 'missing SIWC tool')
      assert.ok(body.input.some(item => item.role === 'developer' && typeof item.content === 'string' && item.content.trim()), 'system guidance lost')
      const history = body.input.filter(item => ['user', 'assistant'].includes(item.role))
        .map(item => [item.role, typeof item.content === 'string' ? item.content : item.content.map(block => block.text).join('')])
      // Stock dsh adds its session/skills reminders and clock as user messages. They are not fixture turns.
      const turns = browser ? history.filter(([role, value]) => role !== 'user'
        || !(value.startsWith('<system-reminder>') || value.startsWith('Time sampled while preparing turn '))) : history
      const expected = [['user', 'first fixture input']]
      if (n > 1) {
        expected.push(['assistant', 'first fixture reply'], ['user', 'second fixture input'])
        // The stock agent appends its route notice on the switch step; it is not another user turn.
        const notice = `[model changed: assistant turns above this point were generated by ${qualifier}/a; the session continues with ${qualifier}/b]`
        if (browser && (n === 2 || turns.some(([, value]) => value === notice))) expected.push(['user', notice])
      }
      assert.deepEqual(turns, expected)
    }
    const history = JSON.stringify(body.input)
    assert.ok(history.includes('first fixture input'))
    if (n > 1) { assert.ok(history.includes('first fixture reply')); assert.ok(history.includes('second fixture input')) }
    if (browser && n === 2) {
      if (!ringUi) assert.ok(listings.includes('a,b'), 'no fresh catalog read before sending B')
      if (!plan) assert.ok(body.tools?.some(tool => tool.name === callName), 'fixture tool not offered')
      if (hermesPicker) assert.ok(JSON.stringify(body.tools).includes('fixture_tick'), 'fixture absent from bridge catalog')
    }
    if (n === 3) {
      const output = body.input.filter(i => i.type === 'function_call_output')
      assert.equal(output.length, 1); assert.equal(output[0].call_id, 'call_fixture'); const result = JSON.stringify(output[0].output)
      assert.ok(result.includes(tick), `native tool returned ${result.replaceAll(local, '[redacted]').replaceAll(upstreamKey, '[redacted]').slice(0, 300)}`)
      const calls = body.input.filter(i => i.type === 'function_call' && i.name === callName)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].call_id, output[0].call_id)
      assert.ok(body.input.indexOf(calls[0]) < body.input.indexOf(output[0]))
    }
    const finalText = hermesPicker ? `offline complete ${tick}` : 'offline complete'
    const item = n === 2 ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: callName,
      arguments: hermesPicker ? JSON.stringify({ calls: [{ name: 'fixture_tick', arguments: {} }] }) : '{}', status: 'completed' }
      : { type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: n === 1 ? 'first fixture reply' : finalText, annotations: [] }] }
    const input = ring || ringUi ? [500, 8000, 12000][n - 1] : 5
    const response = { id: `resp_${n}`, object: 'response', status: 'completed', model: body.model, output: [item], usage: { input_tokens: input, output_tokens: 5, total_tokens: input + 5 } }
    res.writeHead(200, plan ? {} : { 'content-type': 'text/event-stream' })
    for (const e of [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    res.end()
  } catch (error) { console.error('fixture wire refused:', error.message); res.writeHead(400); res.end() }
})
const system = Object.fromEntries(['PATH', 'SystemRoot', 'COMSPEC', 'PATHEXT'].filter(k => process.env[k]).map(k => [k, process.env[k]]))
const env = { ...system, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
  PI_CODING_AGENT_DIR: home, PI_OFFLINE: '1', HERMES_HOME: home, HERMES_DISABLE_LAZY_INSTALLS: '1', DSH_HOME: home, NO_PROXY: '127.0.0.1' }
const children = []
function start(binary, args, vars) {
  const p = spawn(binary, args, { cwd: home, env: { ...env, ...vars }, timeout: browser ? 540000 : 90000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const done = once(p, 'exit'); children.push({ p, done }); p.stderr.pipe(process.stderr)
  return { p, done }
}
try {
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  const directory = lane.startsWith('dsh') || lane === 'hermes-picker' ? join(home, 'provider') : root
  if (directory !== root) await mkdir(directory)
  const config = join(directory, 'provider.yml')
  const fakeOrigin = `http://127.0.0.1:${upstream.address().port}`
  if (plan) {
    const { createCentralAuth } = await import('../src/central-auth.js')
    const auth = await createCentralAuth({ directory: join(directory, '.pshermes-auth'), provider: { login: async () => ({
      clientId: 'oaiapp_fixture', issuer: 'https://auth.openai.com', subject: 'fixture', tokens: { accessToken: upstreamKey,
        refreshToken: 'unused-fixture-refresh', idToken: 'fixture-id', scopes: ['chatgpt.tokens.use.direct'], expiresAt: Date.now() + 3600000, earliestRefreshAt: null } }) } })
    const signed = await auth.login({ expectedGeneration: (await auth.status()).generation })
    qualifier = `fixture@${signed.active}`
  }
  const source = JSON.stringify({ inferenceKey: local, connections: { fixture: plan ? { auth: 'siwc', baseUrl: 'https://api.openai.com/v1' }
    : { baseUrl: `${fakeOrigin}/v1`, apiKeyEnv: 'UPSTREAM_FIXTURE' } } })
  await writeFile(config, source)
  const preload = plan ? ['--import', new URL('siwc-upstream.mjs', import.meta.url).href] : []
  const provider = start(process.execPath, [...preload, file('../src/cli.js'), config], plan ? { PROBE_UPSTREAM: fakeOrigin } : { UPSTREAM_FIXTURE: upstreamKey })
  const lines = createInterface({ input: provider.p.stdout })
  const [line] = await Promise.race([once(lines, 'line'), provider.done.then(() => { throw Error('provider did not start') })])
  const url = line.match(/http:\/\/127\.0\.0\.1:\d+\/v1$/)?.[0]; assert.ok(url)
  const vars = { ...(breakdown ? { PROBE_BREAKDOWN: '1' } : {}), ...(ringUi ? { PROBE_RING_UI: '1' } : {}), PROBE_URL: url, PROBE_LOCAL: local, PROBE_TICK: tick, PSHERMES_HERMES_BIN: process.env.PSHERMES_HERMES_BIN, ...(lane.startsWith('dsh') || lane === 'hermes-picker' ? { PROBE_DIRECTORY: directory, PROBE_QUALIFIER: qualifier } : {}) }
  let child
  if (browser) {
    const { PSHERMES_DSH_ENTRY, PSHERMES_AGENT_BROWSER_BIN, AGENT_BROWSER_EXECUTABLE_PATH, PSHERMES_HERMES_BIN } = process.env
    assert.ok(PSHERMES_DSH_ENTRY && (hermesPicker || PSHERMES_AGENT_BROWSER_BIN) && AGENT_BROWSER_EXECUTABLE_PATH, 'supply the dsh, agent-browser and Chromium paths')
    if (lane === 'hermes-picker') assert.ok(PSHERMES_HERMES_BIN, 'supply the isolated Hermes venv binary')
    await writeFile(join(home, 'picker-fixture'), 'isolated picker')
    child = start(process.execPath, [file(lane === 'hermes-picker' ? 'hermes-picker.mjs' : 'dsh-picker.mjs'), PSHERMES_DSH_ENTRY, ...(hermesPicker ? [] : [PSHERMES_AGENT_BROWSER_BIN]), AGENT_BROWSER_EXECUTABLE_PATH], vars)
  } else if (lane === 'hermes') {
    assert.ok(process.env.PSHERMES_HERMES_PYTHON && process.env.PSHERMES_HERMES_SOURCE)
    child = start(process.env.PSHERMES_HERMES_PYTHON, ['-I', '-B', file('hermes.py'), process.env.PSHERMES_HERMES_SOURCE, ...(ring ? ['ring'] : [])], vars)
  } else {
    const path = lane === 'pi' ? process.env.PSHERMES_PI_CLI : process.env.PSHERMES_DSH_ENTRY; assert.ok(path)
    child = start(process.execPath, ['--import', new URL('node-guard.mjs', import.meta.url).href, file(`${plan ? 'dsh' : lane}.mjs`), path], vars)
  }
  child.p.stdout.pipe(process.stdout)
  assert.equal((await child.done)[0], 0, `${lane} failed after ${listings.length} upstream listings and ${posts.length} upstream POSTs`)
  assert.deepEqual(posts, expectedModels); assert.ok(listings.includes('a') && (ringUi || listings.includes('a,b')))
  if (browser) {
    assert.deepEqual((await readFile(join(home, 'tick-count'), 'utf8')).split(/\r?\n/), ['tick', ''])
    assert.equal(provider.p.exitCode, null)
    console.log('Stock picker: native tool executed once; provider process unchanged')
  }
  assert.equal(await readFile(config, 'utf8'), source)
} finally {
  for (const { p, done } of children.reverse()) { if (p.exitCode === null && !p.signalCode) p.kill(); await done.catch(() => {}) }
  upstream.closeAllConnections(); await new Promise(r => upstream.close(r))
  // Windows may briefly retain the browser's working directory after its close command returns.
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
if (breakdown) console.log('Hermes breakdown: plugin-free RPC, distinct chats, fixture removed')
else if (ringUi) console.log('Hermes ring: 12% in active chat only, 20000 input in tool turn; fixture removed')
else console.log(`${lane}: PASS — live A→B, wire A/B/B, matched tool result, final text verified; fixture removed`)

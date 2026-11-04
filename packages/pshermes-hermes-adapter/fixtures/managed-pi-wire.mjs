import assert from 'node:assert/strict'
import fs, { appendFileSync, existsSync } from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import dns from 'node:dns'
import dgram from 'node:dgram'
import childProcess from 'node:child_process'
import { promisify } from 'node:util'
import { syncBuiltinESMExports } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const root = process.env.PSHERMES_TEST_ROOT
assert(root)
const now = 1700000000000
Date.now = () => now + (existsSync(join(root, 'clock-step')) ? 400000 : 0)
const record = value => appendFileSync(join(root, 'wire.ndjson'), JSON.stringify(value) + '\n')
if (process.env.PSHERMES_TEST_TIMINGS === '1') {
  const execute = childProcess.execFile
  const measured = (...args) => execute(...args)
  measured[promisify.custom] = async (...args) => {
    const start = performance.now()
    const stack = new Error().stack
    const operation = stack.includes('process-identity.js') ? 'identity' : stack.includes('central-auth-store.js') ? 'permissions' : 'other'
    try { return await execute[promisify.custom](...args) }
    finally { record({ kind: 'process-timing', pid: process.pid, binary: basename(args[0]), operation,
      start: performance.timeOrigin + start, duration: performance.now() - start }) }
  }
  childProcess.execFile = measured
}
if (process.send) {
  const send = process.send.bind(process)
  process.send = (message, ...args) => {
    if (message?.type === 'pshermes/siwc-failed') record({ kind: 'startup-refusal' })
    return send(message, ...args)
  }
}
let requests = 0
let networkAttempts = 0
let fetchReplacements = 0
const deny = () => { networkAttempts++; throw new Error('fixture native network forbidden') }
const nativeFetch = globalThis.fetch
const gatewayPort = () => {
  if (!process.env.PSHERMES_TEST_GATEWAY_HOME) return undefined
  try {
    const home = process.env.PSHERMES_TEST_GATEWAY_HOME
    const path = existsSync(join(home, 'gateway-ready.json')) ? join(home, 'gateway-ready.json') : join(home, 'gateway-locks', 'host-serve.json')
    return JSON.parse(fs.readFileSync(path, 'utf8')).port
  }
  catch { return undefined }
}
const local = (host, port) => host === '127.0.0.1' && Number.isInteger(gatewayPort()) && Number(port) === gatewayPort()
for (const [target, key] of [[net, 'connect'], [net, 'createConnection'], [net.Socket.prototype, 'connect']]) {
  const original = target[key]
  target[key] = function (...args) {
    const input = Array.isArray(args[0]) ? args[0] : args
    const options = typeof input[0] === 'object' ? input[0] : { port: input[0], host: input[1] }
    if (local(options?.host, options?.port)) return original.apply(this, args)
    return deny()
  }
}
tls.connect = net.Server.prototype.listen = deny
dgram.Socket.prototype.send = dgram.Socket.prototype.connect = dgram.Socket.prototype.bind = deny
for (const name of ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname',
  'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse']) {
  for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    if (typeof target[name] === 'function') target[name] = deny
  }
}
const inside = path => resolve(String(path)).toLowerCase().startsWith(resolve(root).toLowerCase() + (process.platform === 'win32' ? '\\' : '/'))
const checkRead = path => {
  if (/(?:^|[/\\])(?:auth|settings|models|oauth)\.json$|(?:^|[/\\])(?:\.env|credentials(?:\.ya?ml)?)$/i.test(String(path))
    && !inside(path)) throw new Error('fixture owner-secret read forbidden')
}
for (const name of ['readFileSync', 'readFile']) {
  const original = fs[name]
  fs[name] = function (path, ...args) { checkRead(path); return original.call(this, path, ...args) }
}
const readFile = fs.promises.readFile
fs.promises.readFile = async function (path, ...args) { checkRead(path); return readFile.call(this, path, ...args) }
if (process.env.PSHERMES_TEST_SCENARIO === 'settlement-refused') {
  const rename = fs.promises.rename
  fs.promises.rename = async function (from, to) {
    if (resolve(String(to)) === resolve(join(root, '.pshermes-ownership', 'state.json'))) {
      let state
      try { state = JSON.parse(await readFile(from, 'utf8')) }
      catch { throw new Error('fixture ownership state unreadable') }
      if (state.owner?.requests.some(request => request.phase === 'uncertain')) {
        record({ kind: 'settlement-refusal', pid: process.pid })
        throw new Error('fixture uncertainty persistence refused')
      }
    }
    return rename.call(this, from, to)
  }
}
syncBuiltinESMExports()
assert.throws(() => net.connect({ host: '127.0.0.1', port: 9 }), /fixture native network forbidden/)
assert.throws(() => tls.connect({ host: '127.0.0.1', port: 9 }), /fixture native network forbidden/)
networkAttempts = 0
process.once('exit', () => record({ kind: 'isolation', pid: process.pid, networkAttempts, fetchReplacements }))
const fixtureFetch = async (url, options = {}) => {
  if (String(url).startsWith('http://127.0.0.1:')) {
    try {
      const parsed = new URL(String(url))
      if (local(parsed.hostname, parsed.port)) return nativeFetch(url, options)
    } catch { return deny() }
  }
  if (String(url) === 'https://auth.openai.com/.well-known/openid-configuration') return Response.json({
    issuer: 'https://auth.openai.com', authorization_endpoint: 'https://auth.openai.com/api/accounts/authorize',
    token_endpoint: 'https://auth.openai.com/api/accounts/oauth/token', jwks_uri: 'https://auth.openai.com/jwks',
    revocation_endpoint: 'https://auth.openai.com/revoke',
  })
  if (String(url) === 'https://auth.openai.com/api/accounts/oauth/token') {
    const form = new URLSearchParams(options.body)
    record({ kind: 'refresh', valid: form.get('client_id') === 'fixture-issued-client'
      && form.get('refresh_token') === 'fixture-refresh' && form.get('grant_type') === 'refresh_token'
      && form.get('resource') === 'https://api.openai.com/v1' && !form.has('scope') })
    if (process.env.PSHERMES_TEST_SCENARIO === 'refresh-refused') return Response.json({ error: 'invalid_grant' }, { status: 400 })
    return Response.json({ access_token: 'fixture-access-renewed', refresh_token: 'fixture-refresh-renewed', token_type: 'Bearer', expires_in: 3600 })
  }
  assert(String(url) === 'https://api.openai.com/v1/responses', 'unexpected fixture network request')
  const headers = new Headers(options.headers)
  let body
  try { body = JSON.parse(headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(options.body).toString() : options.body) }
  catch { throw new Error('fixture native request is not valid JSON') }
  record({ kind: 'inference', at: performance.timeOrigin + performance.now(), pid: process.pid, url: String(url), body,
    bearerMatches: headers.get('authorization') === 'Bearer ' + ((process.env.PSHERMES_TEST_COMPOSITION ? existsSync(join(root, 'clock-step')) : requests) ? 'fixture-access-renewed' : 'fixture-access') })
  requests++
  assert(requests <= (process.env.PSHERMES_TEST_COMPOSITION ? 8 : 2), 'unexpected replay')
  const item = requests === 1 && !process.env.PSHERMES_TEST_COMPOSITION
    ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'write',
      arguments: JSON.stringify({ path: join(root, 'clock-step'), content: 'fixture tool ran' }), status: 'completed' }
    : { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'offline complete', annotations: [] }] }
  const response = { id: 'resp_' + requests, object: 'response', model: 'gpt-6.1-sol', status: 'completed', output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
  const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response }]
  if (['truncated', 'settlement-refused'].includes(process.env.PSHERMES_TEST_SCENARIO)) events.pop()
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } })
}
// CLI dispatcher installation otherwise replaces a fetch mock loaded before the CLI.
if (process.env.PSHERMES_TEST_HARNESS === 'dsh' && !process.env.PSHERMES_MANAGED_CONSUMER) globalThis.fetch = fixtureFetch
else Object.defineProperty(globalThis, 'fetch', { configurable: false, enumerable: true,
  get: () => fixtureFetch, set: value => { if (value !== fixtureFetch) fetchReplacements++ } })

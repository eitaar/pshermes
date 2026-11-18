// Artifact-only reproduction. Builtins load first; all application imports follow refusal guards.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import https from 'node:https'
import http2 from 'node:http2'
import dns from 'node:dns'
import dgram from 'node:dgram'
import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const script = fileURLToPath(import.meta.url)
const output = dirname(script)
const condition = process.argv[2]
if (!condition) {
  const dummy = fs.mkdtempSync(join(output, 'dummy-'))
  const runs = []
  try {
    for (const collector of ['default', 'level2']) {
      const args = [script, collector]
      const result = childProcess.spawnSync(process.execPath, args, {
        cwd: dummy, encoding: 'utf8', timeout: 20000,
        env: { SystemRoot: 'C:\\Windows', HOME: dummy, USERPROFILE: dummy, TEMP: dummy, TMP: dummy },
      })
      fs.writeFileSync(join(output, `${collector}.stdout.log`), result.stdout ?? '')
      fs.writeFileSync(join(output, `${collector}.stderr.log`), result.stderr ?? '')
      assert.equal(result.error, undefined, 'child launch must succeed')
      assert.equal(result.signal, null)
      assert.equal(result.stderr, '')
      const receipt = JSON.parse(result.stdout)
      assert.equal(receipt.verdict, collector === 'default' ? 'diagnostic-absent' : 'diagnostic-captured')
      assert.equal(result.status, collector === 'default' ? 1 : 0)
      runs.push({ command: [process.execPath, ...args], exitCode: result.status, signal: result.signal,
        stdout: `${collector}.stdout.log`, stderr: `${collector}.stderr.log`, receipt })
    }
    assert.deepEqual(runs[0].receipt.outcome, runs[1].receipt.outcome)
    const receipt = { scriptSha256: createHash('sha256').update(fs.readFileSync(script)).digest('hex'),
      runs, verdict: 'PASS: identical managed outcome; only level2 collector retains diagnostic', dummyRemoved: true }
    fs.writeFileSync(join(output, 'run-receipts.json'), JSON.stringify(receipt, null, 2) + '\n')
    console.log(receipt.verdict)
  } finally { fs.rmSync(dummy, { recursive: true, force: true }) }
} else {
  assert(['default', 'level2'].includes(condition))
  // pi-lens-ignore: unchecked-throwing-call-js
  const pins = JSON.parse(fs.readFileSync(join(output, 'module-pins.json'), 'utf8'))
  assert.equal(process.version, pins.node)
  for (const pin of pins.files) assert.equal(createHash('sha256').update(fs.readFileSync(resolve(pins.repository, pin.path))).digest('hex'), pin.sha256)
  const nativeRoot = resolve(pins.repository, '.superpowers/sdd/2026-11-02-central-auth-integration/dsh-pinned/node_modules')
  const require = createRequire(join(nativeRoot, '@deepseek-ai/cordis/package.json'))
  assert.equal(require.resolve('@deepseek-ai/cosmokit'), join(nativeRoot, '@deepseek-ai/cosmokit/lib/index.js'))

  const attempts = { network: 0, process: 0, filesystem: 0 }
  const deny = kind => () => { attempts[kind]++; throw new Error(`offline ${kind} forbidden`) }
  for (const [target, names] of [
    [net, ['connect', 'createConnection']], [net.Socket.prototype, ['connect']], [net.Server.prototype, ['listen']],
    [tls, ['connect']], [http, ['request', 'get']], [https, ['request', 'get']], [http2, ['connect']],
    [dgram.Socket.prototype, ['send', 'connect', 'bind']],
  ]) for (const name of names) target[name] = deny('network')
  for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa',
      'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse']) {
      if (typeof target[name] === 'function') target[name] = deny('network')
    }
  }
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) childProcess[name] = deny('process')
  // Node 24's ESM loader uses public readFileSync: allow only the exact pinned import closure.
  const allowedReads = new Set(pins.files.map(pin => resolve(pins.repository, pin.path).toLowerCase()))
  const sourceReads = new Set()
  for (const name of ['readFile', 'readFileSync', 'open', 'openSync']) {
    const original = fs[name]
    fs[name] = (path, ...args) => {
      const normalized = resolve(path instanceof URL ? fileURLToPath(path) : String(path)).toLowerCase()
      if (!allowedReads.has(normalized) || (name.startsWith('open') && args[0] !== 'r' && args[0] !== 0)) return deny('filesystem')()
      sourceReads.add(normalized)
      return original.call(fs, path, ...args)
    }
  }
  for (const name of ['createReadStream', 'createWriteStream',
    'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'readdir', 'readdirSync', 'stat', 'statSync',
    'lstat', 'lstatSync', 'access', 'accessSync', 'existsSync', 'mkdir', 'mkdirSync', 'rename', 'renameSync', 'unlink', 'unlinkSync']) {
    fs[name] = deny('filesystem')
  }
  for (const name of ['readFile', 'open', 'writeFile', 'appendFile', 'readdir', 'stat', 'lstat', 'access', 'mkdir', 'rename', 'unlink']) fs.promises[name] = deny('filesystem')
  syncBuiltinESMExports()
  assert.throws(() => net.connect({ host: '127.0.0.1', port: 9 }), /offline network forbidden/)
  assert.throws(() => tls.connect({ host: '127.0.0.1', port: 9 }), /offline network forbidden/)
  assert.throws(() => fs.readFileSync('unavailable-owner-data'), /offline filesystem forbidden/)
  assert.throws(() => childProcess.spawn('unavailable-process'), /offline process forbidden/)
  const guardSelfChecks = { ...attempts }
  for (const key of Object.keys(attempts)) attempts[key] = 0

  const access = 'dummy-private-access-never-export'
  const privateMessage = 'dummy-private-provider-message-never-export'
  const code = 'subscription_sharing_usage_limit_exceeded'
  let fetchCalls = 0
  const stubFetch = async (url, options) => {
    fetchCalls++
    assert.equal(fetchCalls, 1)
    assert.equal(String(url), 'https://api.openai.com/v1/responses')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(new Headers(options.headers).get('authorization'), `Bearer ${access}`)
    return new Response('data: ' + JSON.stringify({ type: 'error', code, message: privateMessage, access_token: access }) + '\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  // No native fetch reference is retained or delegated to, including for unexpected URLs.
  globalThis.fetch = stubFetch
  const { Context } = await import(pathToFileURL(join(nativeRoot, '@deepseek-ai/cordis/lib/index.js')))
  const { installDshAuthentication, dshAccessReference } = await import(pathToFileURL(resolve(pins.repository, 'packages/pshermes-hermes-adapter/src/dsh-auth.js')))
  const ctx = new Context()
  const collected = []
  const removeCollector = condition === 'level2' ? ctx.logger.exporter({ levels: { default: 2 }, export: message => collected.push(message) }) : () => {}
  ctx.logger('offline-control').info('dummy buffer control')
  assert.equal(ctx.logger.buffer.filter(message => message.name === 'offline-control').length, 1)
  const settled = []
  let begins = 0
  const request = Object.freeze({ provider: 'openai', model: 'fixture-model', sessionId: 'dummy-session' })
  const authority = {
    begin: async () => { begins++; return { requestId: 'dummy-request', accessToken: access } },
    finish: async id => settled.push(['finish', id]), uncertain: async id => settled.push(['uncertain', id]),
  }
  const credentials = { resolve: async () => undefined }
  const originalResolve = credentials.resolve
  const services = ctx.plugin({ name: 'strict-dummy-services', apply(child) {
    child.provide('credentials', credentials)
    child.provide('agents', new Map([['dummy-session', { status: 'running' }]]))
  } })
  await services.await()
  const fork = ctx.plugin({ name: 'offline-auth-reproduction', apply(child) {
    installDshAuthentication(child, { authority, models: ['fixture-model'], isAgentLoopRequest: value => value === request })
  } })
  await fork.await()
  let outward
  const expected = { requestId: 'dummy-request', sessionId: 'dummy-session', phase: 'stream', terminalSeen: false,
    httpStatus: 200, providerCode: 'subscription_sharing_usage_limit_exceeded' }
  try {
    await assert.rejects(async () => {
      const stream = ctx.waterfall('llm/stream', request, async function* () {
        const credential = await credentials.resolve(dshAccessReference)
        assert.equal(credential.value, access)
        const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST' })
        await response.text()
        yield { type: 'finish', reason: { kind: 'stop' } }
      })
      for await (const _ of stream) { /* Drain the real hook and both real SSE observers. */ }
    }, error => {
      outward = { message: error.message, code: error.code }
      assert.deepEqual(outward, { message: 'auth/request-failed', code: 'auth/request-failed' })
      assert.deepEqual(Object.getOwnPropertyNames(error).sort(), ['code', 'message', 'stack'])
      const errorText = [String(error), error.stack, JSON.stringify(error)].join('\n')
      for (const secret of [access, privateMessage, 'access_token', 'authorization', 'Bearer']) assert.equal(errorText.includes(secret), false)
      return true
    })
    assert.equal(begins, 1)
    assert.equal(fetchCalls, 1)
    assert.deepEqual(settled, [['uncertain', 'dummy-request']])
    assert.deepEqual(attempts, { network: 0, process: 0, filesystem: 0 })
    const isDiagnostic = message => message.name === 'pshermes' && message.args[0] === 'Managed ChatGPT request failed: %o'
    const buffered = ctx.logger.buffer.filter(isDiagnostic)
    const diagnostics = collected.filter(isDiagnostic)
    assert.equal(buffered.length, 0)
    for (const message of diagnostics) {
      assert.equal(message.type, 'warn')
      assert.equal(message.level, 2)
      assert.equal(message.args.length, 2)
      assert.deepEqual(message.args[1], expected)
    }
    const exported = JSON.stringify([...ctx.logger.buffer, ...collected])
    for (const secret of [access, privateMessage, 'access_token', 'authorization', 'Bearer']) {
      assert.equal(exported.includes(secret), false)
      assert.equal(JSON.stringify(outward).includes(secret), false)
    }
    const observation = { condition, node: process.version, guardSelfChecks, applicationAttempts: attempts, pinnedSourceFilesRead: sourceReads.size,
      outcome: { begins, fetchCalls, settled, outward }, defaultBufferWarnings: buffered.length,
      diagnostics: diagnostics.map(message => ({ name: message.name, type: message.type, level: message.level, details: message.args[1] })) }
    // Identical acceptance assertion in both children: missing diagnostic is the deliberate red signal.
    try { assert.equal(diagnostics.length, 1, 'required managed diagnostic must be retained') }
    catch (error) {
      if (condition !== 'default' || error.code !== 'ERR_ASSERTION') throw error
      console.log(JSON.stringify({ ...observation, verdict: 'diagnostic-absent', failedAssertion: 'required managed diagnostic must be retained' }))
      process.exitCode = 1
    }
    if (!process.exitCode) console.log(JSON.stringify({ ...observation, verdict: 'diagnostic-captured' }))
  } finally {
    await fork.dispose()
    await services.dispose()
    removeCollector()
    assert.equal(globalThis.fetch, stubFetch)
    assert.equal(credentials.resolve, originalResolve)
  }
}

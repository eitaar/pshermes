// Loaded only in the disposable SIWC provider process. Nothing may dial a public host.
import assert from 'node:assert/strict'
import net from 'node:net'
import tls from 'node:tls'
import { syncBuiltinESMExports } from 'node:module'

const fixture = new URL(process.env.PROBE_UPSTREAM)
assert.equal(fixture.hostname, '127.0.0.1')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const [options] = Array.isArray(args[0]) ? args[0] : args
  assert.ok(options.host === fixture.hostname && Number(options.port) === Number(fixture.port), 'non-fixture connection refused')
  return connect.apply(this, args)
}
tls.connect = () => { throw Error('public TLS refused in SIWC probe') }
syncBuiltinESMExports()
const transport = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(input)
  assert.ok(['https://api.openai.com/v1/models', 'https://api.openai.com/v1/responses'].includes(url.href), 'unexpected SIWC destination')
  assert.equal(init.redirect, 'error')
  return transport(new URL(url.pathname, fixture), init)
}

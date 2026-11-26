// Native SDKs may replace fetch. Restrict the underlying socket instead.
import net from 'node:net'
import tls from 'node:tls'
import dns from 'node:dns'
import dgram from 'node:dgram'
import cp from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { resolve, sep } from 'node:path'
import assert from 'node:assert/strict'

const port = Number(new URL(process.env.PROBE_URL).port)
const deny = () => { throw Error('External fixture I/O refused') }
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const input = Array.isArray(args[0]) ? args[0] : args
  const options = typeof input[0] === 'object' ? input[0] : { port: input[0], host: input[1] }
  if (options?.host !== '127.0.0.1' || Number(options.port) !== port) return deny()
  return connect.apply(this, args)
}
tls.connect = net.Server.prototype.listen = dgram.Socket.prototype.send = dgram.Socket.prototype.connect = deny
for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.getOwnPropertyNames(target)) if (/^(lookup|resolve|reverse)/.test(key) && typeof target[key] === 'function') target[key] = deny
}
for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[key] = deny
const home = resolve(process.env.HOME).toLowerCase() + sep
for (const [object, names] of [[fs, ['readFile', 'readFileSync', 'open', 'openSync']], [fs.promises, ['readFile', 'open']]]) {
  for (const name of names) {
    const original = object[name]
    object[name] = function (path, ...args) {
      if (/(^|[/\\])(auth\.json|models\.json|settings\.json|config\.yaml|\.env|provider\.yml|\.pshermes-provider-host\.json)$/i.test(String(path)) && !resolve(String(path)).toLowerCase().startsWith(home)) return deny()
      return original.call(this, path, ...args)
    }
  }
}
syncBuiltinESMExports()
assert.throws(() => net.connect({ host: '127.0.0.1', port: 1 }), /fixture I\/O/)

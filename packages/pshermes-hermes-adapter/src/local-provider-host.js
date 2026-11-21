import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { atomicWrite } from './dashboard-registry.js'

const filename = '.pshermes-provider-host.json'
const json = (body, status) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })

async function checkDirectory(directory) {
  const stat = await lstat(directory)
  if (!stat.isDirectory() || await realpath(directory) !== resolve(directory) ||
      (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o022)))) throw Error('Unsafe provider directory')
}

/** A new port and key on every launch. Neither belongs in browser state or harness environments. */
export async function publishProviderHost(directory, port, key) {
  await checkDirectory(directory)
  await atomicWrite(directory, filename, JSON.stringify({ port, key }))
}

/** dsh's exact connection.fetch routes are dispatched only for an authenticated owner peer. */
export function installProviderHostRoutes(ctx, directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw Error('localProviderDirectory must be absolute')
  for (const [method, operation] of [['GET', 'status'], ['POST', 'refresh']]) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/pshermes/provider/${operation}`, methods: [method], requestBody: 'buffered',
      fetch: async request => {
        if (method === 'POST' && request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json({ error: 'Expected JSON' }, 415)
        try {
          await checkDirectory(directory)
          const file = join(directory, filename)
          const stat = await lstat(file)
          if (!stat.isFile() || stat.size > 512 || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error('Unsafe control file')
          const { port, key } = JSON.parse(await readFile(file, 'utf8'))
          if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) throw Error('Invalid control file')
          const response = await fetch(`http://127.0.0.1:${port}/admin/${operation}`, {
            method, headers: { authorization: `Bearer ${key}` }, redirect: 'error',
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
          })
          if (response.ok) {
            const body = await response.json()
            if (!JSON.stringify(body).includes(key)) return json(body, 200)
          }
        } catch { /* A stopped or replaced provider is not an alternate destination. */ }
        return json({ error: 'Local provider unavailable' }, 503)
      },
    }), `pshermes-provider.${operation}`)
  }
}

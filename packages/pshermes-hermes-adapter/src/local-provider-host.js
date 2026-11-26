import { lstat, readFile, realpath, rename, rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { stagePrivateFile } from './private-file.js'
import { registerLocalSender } from './dsh-local-models.js'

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
  const target = join(directory, filename)
  const file = await stagePrivateFile(target, JSON.stringify({ port, key }))
  try { await rename(file, target) } finally { await rm(file, { force: true }) }
}

async function readHandle(directory) {
  await checkDirectory(directory)
  const file = join(directory, filename)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > 512 || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error('Unsafe control file')
  const { port, key } = JSON.parse(await readFile(file, 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) throw new Error('Invalid control file')
  return { origin: `http://127.0.0.1:${port}`, key }
}

export async function readLocalModels(directory, inferenceKey, signal, attribution) {
  const { origin, key } = await readHandle(directory)
  if (!inferenceKey || key === inferenceKey) throw new Error('Local inference credential unavailable')
  const baseURL = `${origin}/v1`
  const res = await fetch(`${baseURL}/models`, {
    headers: { ...attribution, authorization: `Bearer ${inferenceKey}` }, redirect: 'error', signal,
  })
  if (!res.ok) throw new Error('Local models unavailable')
  const { data } = await res.json()
  if (!Array.isArray(data) || data.some(row => typeof row?.id !== 'string' || !/^[^/\s]+\/.+$/u.test(row.id)
    || row.id.includes(inferenceKey) || row.id.includes(key) || !Array.isArray(row.supported_endpoints))
    || new Set(data.map(row => row.id)).size !== data.length) throw new Error('Invalid local catalog')
  return { baseURL, data }
}

/** dsh's exact connection.fetch routes are dispatched only for an authenticated owner peer. */
export function installProviderHostRoutes(ctx, directory, localDsh, dshEntry) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw Error('localProviderDirectory must be absolute')
  for (const [method, operation] of [['GET', 'status'], ['POST', 'refresh'], ['POST', 'connections']]) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/pshermes/provider/${operation}`, methods: [method], requestBody: 'buffered',
      fetch: async request => {
        if (method === 'POST' && request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json({ error: 'Expected JSON' }, 415)
        try {
          let payload
          if (operation === 'connections') {
            payload = await request.text()
            if (Buffer.byteLength(payload) > 16384) return json({ error: 'Request too large' }, 413)
          }
          const { origin, key } = await readHandle(directory)
          const response = await fetch(`${origin}/admin/${operation}`, {
            method, headers: { authorization: `Bearer ${key}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) }, body: payload, redirect: 'error',
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
          })
          if (operation === 'connections') {
            if (response.status === 409 || response.status === 400) return json({ ok: false }, response.status)
            if (response.status === 201) {
              const { chatModels, listingFailed } = await response.json()
              if (Number.isSafeInteger(chatModels) && chatModels >= 0 && typeof listingFailed === 'boolean') return json({ chatModels, listingFailed }, 201)
            }
            return json({ ok: false }, 503)
          }
          if (response.ok) {
            const body = await response.json()
            if (!JSON.stringify(body).includes(key)) return json(body, 200)
          }
        } catch { /* A stopped or replaced provider is not an alternate destination. */ }
        return json({ error: 'Local provider unavailable' }, 503)
      },
    }), `pshermes-provider.${operation}`)
  }
  if (localDsh) return installLocalModels(ctx, localDsh, dshEntry)
}

async function installLocalModels(ctx, source, dshEntry) {
  const refresh = await registerLocalSender(ctx, source, (signal, headers) =>
    readLocalModels(source.directory, source.inferenceKey, signal, headers), dshEntry)
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/pshermes/provider/models', methods: ['GET'], requestBody: 'buffered',
    fetch: async request => {
      try {
        await refresh(request.signal)
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
      } catch { return json({ error: 'Local provider unavailable' }, 503) }
    },
  }), 'pshermes-provider.models')
  // A stopped provider leaves just this route empty. The next picker open retries.
  await refresh().catch(() => ctx.logger?.warn?.('Local pshermes model list unavailable'))
}

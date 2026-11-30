import { timingSafeEqual } from 'node:crypto'
import { saveConnection, validateConnection } from './saved-connections.js'
import { bodyLimit } from 'hono/body-limit'
import { Hono } from 'hono'
import { createCatalog } from './catalog.js'
import { relay, refusal } from './relay.js'

function requireKey(key) {
  const expected = key && Buffer.from(`Bearer ${key}`)
  return async (c, next) => {
    const actual = Buffer.from(c.req.header('authorization') ?? '')
    if (!expected || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refusal('unauthorized', 401)
    await next()
  }
}

export function createServer({ config, siwc, hostKey, fetch: transport = globalThis.fetch }) {
  const app = new Hono()
  const catalog = createCatalog({ connections: config.connections, siwc, transport })
  if (hostKey && hostKey === config.inferenceKey) throw Error('Management and inference keys must be distinct')
  app.use('/v1/*', requireKey(config.inferenceKey))
  app.use('/admin/*', requireKey(hostKey))

  app.get('/v1/models', async c => {
    const status = await catalog.refresh()
    const data = status.flatMap(({ connectionId, models }) => models.filter(m => m.endpoints.length).map(m => ({
      object: 'model', id: m.id, owned_by: connectionId, supported_endpoints: m.endpoints,
      ...(m.siwc === true ? { siwc: true } : {}),
      ...(m.levels ? { supported_reasoning_levels: m.levels } : {}),
    })))
    return c.json({ object: 'list', data }, 200, { 'cache-control': 'no-store' })
  })
  for (const route of ['responses', 'chat/completions']) {
    app.post(`/v1/${route}`, async c => {
      let input
      try { input = await c.req.json() } catch { return refusal('invalid-json', 400) }
      if (typeof input?.model !== 'string') return refusal('invalid-model', 400)
      const target = await catalog.resolve(input.model)
      if (!target) return refusal('route-invalid', 404)
      if (!target.endpoints.includes(`/v1/${route}`)) return refusal('unsupported-endpoint', 400)
      const response = await relay(target, route, input, c.req.raw.signal, siwc, transport)
      if (response.status === 401 || response.status === 403) catalog.refuse(target)
      return response
    })
  }
  app.post('/admin/connections', bodyLimit({ maxSize: 16384 }), async c => {
    if (c.req.header('content-type')?.split(';')[0] !== 'application/json') return refusal('expected-json', 415)
    let connection
    try { connection = validateConnection(await c.req.json(), config.inferenceKey, hostKey) }
    catch { return refusal('invalid-connection', 400) }
    if (Object.hasOwn(config.connections, connection.id)) return refusal('duplicate-connection', 409)
    try { await saveConnection(config.file, connection) }
    catch (error) { return error.code === 'EEXIST' ? refusal('duplicate-connection', 409) : refusal('save-failed', 500) }
    config.connections[connection.id] = connection
    const snapshot = await catalog.refreshConnection(connection)
    return c.json({ chatModels: snapshot.models.filter(m => m.endpoints.length).length, listingFailed: !!snapshot.failure }, 201, { 'cache-control':'no-store' })
  })
  app.get('/admin/status', async c => c.json({ connections: catalog.status(), siwc: await siwc?.publicStatus?.() ?? null }, 200, { 'cache-control': 'no-store' }))
  app.post('/admin/refresh', async c => c.json({ connections: await catalog.refresh() }, 200, { 'cache-control': 'no-store' }))
  return app
}

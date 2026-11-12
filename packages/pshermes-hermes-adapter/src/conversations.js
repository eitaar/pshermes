import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export const OWNER_PRESET = 'pshermes-hermes-owned'
export const CREATE_PATH = '/api/pshermes/hermes/sessions'
export const BRAND_PATH = '/api/pshermes/hermes/brand.svg'

/** Publish independent owned views; never reuse a native dsh blank or its factory. */
export async function installConversations(ctx, config, { mappings, mount, readSettings, setReasoning,
  harness = 'hermes', defaultModel, respondUI, discard }) {
  const ownerPreset = `pshermes-${harness}-owned`
  const basePath = `/api/pshermes/${harness}`
  const routesOf = value => Array.isArray(value) ? value : [value]
  const defaultRoute = () => {
    const entry = Object.entries(config.modelRoutes ?? {}).find(([model, routes]) => (defaultModel === undefined || model === defaultModel)
      && routesOf(routes).some(route => route.harness === harness))
    // A workspace without a routed model keeps the native default: only a configured route is
    // pinned, so an unconfigured harness still mounts the way it always did.
    if (entry === undefined) return undefined
    const route = routesOf(entry[1]).find(route => route.harness === harness)
    return { model: entry[0], provider: route.provider, reasoningEffort: route.reasoningEfforts?.[0] }
  }
  const publications = new Map()
  const attach = async (sessionId, cwd, modelRoute) => {
    const publication = await ctx.pshermesSessions.publish(ctx, { sessionId, cwd, agentPreset: ownerPreset })
    try {
      await mount({ ...config, sessionId, modelRoute })
      publications.set(sessionId, publication)
    } catch (error) {
      try { await publication.dispose?.() }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Hermes view and cleanup failed') }
      throw error
    }
  }
  for (const [sessionId, view] of mappings.views()) {
    if (sessionId === config.sessionId || mappings.deletion?.(sessionId) || !await ctx.sessionPersistence.stat(sessionId)) continue
    try { await attach(sessionId, view.cwd, view.modelRoute) }
    catch (error) {
      if (error.code !== 'ENOENT' || error.syscall !== 'realpath') throw error
      ctx.logger('pshermes').warn('Could not restore %s view %s: workspace is missing; history retained', harness, sessionId)
    }
  }
  const create = async (workspaceId, modelRoute, manual = false) => {
    const workspace = workspaceId === undefined ? undefined : ctx.workspaceRegistry.get(workspaceId)
    if (workspaceId !== undefined && !workspace) throw new Error('Workspace is no longer available')
    const cwd = workspace?.path ?? config.cwd ?? process.env.PSHERMES_POC_CWD ?? process.cwd()
    let mode = harness
    if (modelRoute && !manual) mode = harness === 'pi' ? 'model-pi' : 'model'
    // Both harnesses pin the registry default for a new view: the native config's own
    // default belongs to the user and must not decide what a pshermes conversation talks to.
    modelRoute ??= defaultRoute()
    const sessionId = `session-pshermes-${mode}-${randomUUID()}`
    await mappings.rememberView(sessionId, { cwd, ...(modelRoute ? { modelRoute } : {}) })
    await attach(sessionId, cwd, modelRoute)
    return { sessionId }
  }
  const models = Object.entries(config.modelRoutes ?? {}).flatMap(([model, routes]) => routesOf(routes)
    .filter(route => route.harness === harness)
    .map(route => ({ model, harness, provider: route.provider,
      reasoning: { efforts: (route.reasoningEfforts ?? []).map(id => ({ id, name: id === 'off' ? 'Off' : id })) },
    })))
  if (harness === 'pi') ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/models`, methods: ['GET'], requestBody: 'buffered',
    fetch: () => Response.json({ models }, { headers: { 'cache-control': 'no-store' } }),
  }), 'pshermes-pi.models-route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/sessions`, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return Response.json({ error: 'Expected application/json' }, { status: 415 })
      }
      let input
      try { input = await request.json() } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 })
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !(harness === 'pi' ? ['workspaceId', 'model', 'reasoningEffort'] : ['workspaceId']).includes(key))
        || (input.workspaceId !== undefined && (typeof input.workspaceId !== 'string' || !input.workspaceId || input.workspaceId.length > 256))) {
        return Response.json({ error: 'Expected an optional workspaceId' }, { status: 400 })
      }
      if (input.workspaceId !== undefined && !ctx.workspaceRegistry.get(input.workspaceId)) {
        return Response.json({ error: 'Workspace is no longer available' }, { status: 400 })
      }
      let modelRoute
      if (harness === 'pi' && input.model !== undefined) {
        const selected = models.find(entry => entry.model === input.model)
        if (!selected || (input.reasoningEffort !== undefined && !selected.reasoning.efforts.some(effort => effort.id === input.reasoningEffort))) {
          return Response.json({ error: 'Choose an eligible Pi model and reasoning effort' }, { status: 400 })
        }
        modelRoute = { model: selected.model, provider: selected.provider,
          ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) }
      } else if (input.reasoningEffort !== undefined) {
        return Response.json({ error: 'Choose a model before its reasoning effort' }, { status: 400 })
      }
      try { return Response.json(await create(input.workspaceId, modelRoute, true), { status: 201 }) }
      catch (error) {
        ctx.logger('pshermes').error('Could not create %s conversation: %s', harness, error.message)
        return Response.json({ error: `Could not create ${harness} conversation; no prompt was sent` }, { status: 503 })
      }
    },
  }), `pshermes-${harness}.create-route`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/settings`, methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      let query
      try { query = new URL(request.url).searchParams } catch {
        return Response.json({ error: 'Invalid settings URL' }, { status: 400, headers })
      }
      const ids = query.getAll('sessionId')
      if (ids.length !== 1 || !ids[0] || ids[0].length > 256 || [...query.keys()].some(key => key !== 'sessionId')) {
        return Response.json({ error: 'Expected one sessionId' }, { status: 400, headers })
      }
      try {
        const settings = await readSettings?.(ids[0])
        return settings === undefined
          ? Response.json({ error: `${harness} view is not available` }, { status: 404, headers })
          : Response.json(settings, { headers })
      } catch {
        return Response.json({ status: 'unavailable' }, { status: 503, headers })
      }
    },
  }), `pshermes-${harness}.settings-route`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/reasoning`, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return Response.json({ error: 'Expected application/json' }, { status: 415, headers })
      }
      let input
      try { input = await request.json() } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400, headers })
      }
      const view = typeof input?.sessionId === 'string' && mappings.views().find(([id]) => id === input.sessionId)?.[1]
      const declared = view?.modelRoute && config.modelRoutes?.[view.modelRoute.model]
      // A model may declare routes for several harnesses; this view uses the one for its own.
      const route = Array.isArray(declared) ? declared.find(candidate => candidate.harness === harness) : declared
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['sessionId', 'reasoningEffort'].includes(key))
        || !view || route?.harness !== harness || route.provider !== view.modelRoute.provider
        || !route.reasoningEfforts?.length
        || (input.reasoningEffort !== undefined && !route.reasoningEfforts.includes(input.reasoningEffort))) {
        return Response.json({ error: `Choose an available ${harness} view and configured effort` }, { status: 400, headers })
      }
      try {
        const result = await setReasoning?.(input.sessionId, input.reasoningEffort)
        if (!result) throw new Error('Hermes view is unavailable')
        return Response.json(result, { headers })
      } catch {
        return Response.json({ error: `Could not confirm ${harness} effort; no prompt was sent` }, { status: 503, headers })
      }
    },
  }), `pshermes-${harness}.reasoning-route`)
  if (discard) ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/discard`, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return Response.json({ error: 'Expected application/json' }, { status: 415, headers })
      }
      let input
      try { input = await request.json() } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400, headers })
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => key !== 'sessionId')
        || typeof input.sessionId !== 'string' || !input.sessionId || input.sessionId.length > 256) {
        return Response.json({ error: 'Expected one sessionId' }, { status: 400, headers })
      }
      if (!mappings.views().some(([id]) => id === input.sessionId)) {
        return Response.json({ error: `Not an owned ${harness} view` }, { status: 404, headers })
      }
      try {
        const result = await discard(input.sessionId)
        if (!result) throw new Error('View unavailable')
        return Response.json(result, { headers })
      } catch {
        return Response.json({ error: `No unknown-outcome ${harness} turn was discarded` }, { status: 409, headers })
      }
    },
  }), `pshermes-${harness}.discard-route`)
  if (respondUI) ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/ui-response`, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return Response.json({ error: 'Expected application/json' }, { status: 415 })
      let input
      try { input = await request.json() } catch { return Response.json({ error: 'Invalid JSON' }, { status: 400 }) }
      if (!input || Array.isArray(input) || typeof input.sessionId !== 'string' || typeof input.id !== 'string'
        || Object.keys(input).some(key => !['sessionId', 'id', 'value', 'confirmed', 'cancelled'].includes(key))
        || !mappings.views().some(([id]) => id === input.sessionId)) return Response.json({ error: 'Invalid Pi dialog response' }, { status: 400 })
      try {
        if (!await respondUI(input.sessionId, input)) throw new Error('View unavailable')
        return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
      } catch { return Response.json({ error: 'Pi dialog is unavailable or response is invalid' }, { status: 409 }) }
    },
  }), 'pshermes-pi.ui-response')
  // Fixed package assets only; no client-selected file paths.
  for (const [path, file] of (harness === 'hermes' ? [[BRAND_PATH, 'brand.svg'], ['/api/pshermes/hermes/wordmark.svg', 'wordmark.svg'], ['/api/pshermes/wordmark.svg', 'pshermes.svg']] : [])) {
    const asset = readFile(new URL(`../assets/${file}`, import.meta.url)).then(
      svg => () => new Response(svg, { headers: {
        'content-type': 'image/svg+xml', 'cache-control': 'private, max-age=86400',
      } }),
      error => () => Response.json({ error: `Brand asset unavailable: ${error.message}` }, { status: 500 }),
    )
    ctx.effect(() => ctx.connection.fetch.register({
      path, methods: ['GET', 'HEAD'], requestBody: 'buffered',
      fetch: async () => (await asset)(),
    }), `pshermes-hermes.${file}-route`)
  }
  return { create, async release(id) {
    await publications.get(id)?.dispose?.()
    publications.delete(id)
  } }
}

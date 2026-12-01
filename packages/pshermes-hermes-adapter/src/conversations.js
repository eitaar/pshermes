import { ownedGroup } from '@pshermes/provider/local-model-capabilities'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export const OWNER_PRESET = 'pshermes-hermes-owned'
export const CREATE_PATH = '/api/pshermes/hermes/sessions'
export const BRAND_PATH = '/api/pshermes/hermes/brand.svg'

/** Publish independent owned views; never reuse a native dsh blank or its factory. */
export async function installConversations(ctx, config, { mappings, mount, readSettings, setReasoning, setModel, recordSelection,
  harness = 'hermes', catalog = [], defaultEntry, respondUI, discard, compact,
  getCatalog = () => catalog, getSessionCatalog = getCatalog, getDefaultEntry = () => defaultEntry,
  isLocal = () => false, nativeProviderFor, localProviderFor = harness => (harness === 'hermes' ? 'custom:pshermes' : 'pshermes') }) {
  const ownerPreset = `pshermes-${harness}-owned`
  const basePath = `/api/pshermes/${harness}`
  // The harness decides which models it can run; there is no model-to-harness routing table.
  // The same wire model may reach one harness through several providers, so the provider belongs
  // to the identity: a model alone is only usable when exactly one entry serves it.
  const routeFor = (model, provider, entries = getCatalog(), native = false) => {
    const matches = entries.filter(entry => entry.model === model && (provider === undefined
      || (native ? entry.nativeProvider ?? entry.provider : entry.provider) === provider))
    return matches.length === 1 ? matches[0] : undefined
  }
  // The row a live model is served on. A harness without a protocol-split catalog keeps the one
  // native row; Hermes resolves it from the model's advertised endpoints.
  const nativeRowFor = async model => nativeProviderFor === undefined
    ? localProviderFor(harness) : await nativeProviderFor(model)
  const sessionCatalog = async (id, refresh = false) => {
    try { return await getSessionCatalog(id, refresh) } catch { return undefined }
  }
  const unavailableCatalog = () => Response.json({ error: 'Model catalog unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  const ambiguous = model => getCatalog().filter(entry => entry.model === model).length > 1
  const defaultRoute = async () => {
    const entry = getDefaultEntry()
    if (entry === undefined) return undefined
    const selected = routeFor(entry.model, entry.provider)
    // The row a model is served on follows the protocol it advertises, exactly as the picker and
    // the explicit-model branches do: naming the Responses row for a Chat-only default sends the
    // first prompt of a new conversation to an endpoint the model does not speak.
    const provider = isLocal() ? await nativeRowFor(entry.model) : selected?.provider ?? entry.provider
    // A loopback install's default need not appear in the static catalog — the live one supplies
    // it — so the configured route stands on its own rather than leaving the harness with none.
    return selected === undefined
      ? { model: entry.model, provider }
      : { model: selected.model, provider, reasoningEffort: selected.reasoning?.efforts[0]?.id }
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
    if (sessionId === config.sessionId || mappings.deletion?.(sessionId)) continue
    // A log the Host cannot read back — truncated by a crash, a rejected record — must not keep
    // the whole harness from mounting. The view keeps its stored history and the owner can still
    // discard it, so this is reported and skipped; a failure to mount is still the caller's.
    let present
    try { present = await ctx.sessionPersistence.stat(sessionId) }
    catch (error) {
      ctx.logger('pshermes').warn('Could not read %s view %s: %s', harness, sessionId, error?.message ?? error)
      continue
    }
    if (!present) continue
    try { await attach(sessionId, view.cwd, view.modelRoute) }
    catch (error) {
      if (error.code !== 'ENOENT' || error.syscall !== 'realpath') throw error
      ctx.logger('pshermes').warn('Could not restore %s view %s: workspace is missing; history retained', harness, sessionId)
    }
  }
  const create = async (workspaceId, modelRoute, manual = false) => {
    const workspace = workspaceId === undefined ? undefined : ctx.workspaceRegistry.get(workspaceId)
    if (workspaceId !== undefined && !workspace) throw new Error('Workspace is no longer available')
    const cwd = workspace?.path ?? config.cwd ?? process.cwd()
    let mode = harness
    if (modelRoute && !manual) mode = harness === 'pi' ? 'model-pi' : 'model'
    // Both harnesses pin the registry default for a new view: the native config's own
    // default belongs to the user and must not decide what a pshermes conversation talks to.
    const route = modelRoute ?? await defaultRoute()
    const sessionId = `session-pshermes-${mode}-${randomUUID()}`
    await mappings.rememberView(sessionId, { cwd, ...(route ? { modelRoute: route } : {}) })
    await attach(sessionId, cwd, route)
    return { sessionId }
  }
  ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/models`, methods: ['GET'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      const ids = request ? new URL(request.url).searchParams.getAll('sessionId') : []
      if (ids.length > 1 || (ids.length && (!ids[0] || ids[0].length > 256))) return Response.json({ error: 'Expected one sessionId' }, { status: 400, headers })
      if (ids.length && !mappings.views().some(([id]) => id === ids[0])) return Response.json({ error: `${harness === 'pi' ? 'Pi' : 'Hermes'} view is not available` }, { status: 404, headers })
      const entries = ids.length ? await sessionCatalog(ids[0], true) : getCatalog()
      if (!entries) return unavailableCatalog()
      return Response.json({ models: entries.map(entry => ({ model: entry.model, harness, provider: entry.provider,
        providerName: entry.providerName, name: entry.displayName, reasoning: { efforts: entry.reasoning?.efforts ?? [] } })) }, { headers })
    },
  }), `pshermes-${harness}.models-route`)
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
        || Object.keys(input).some(key => !['workspaceId', 'model', 'provider', 'reasoningEffort'].includes(key))
        || (input.workspaceId !== undefined && (typeof input.workspaceId !== 'string' || !input.workspaceId || input.workspaceId.length > 256))) {
        return Response.json({ error: 'Expected an optional workspaceId' }, { status: 400 })
      }
      if (input.workspaceId !== undefined && !ctx.workspaceRegistry.get(input.workspaceId)) {
        return Response.json({ error: 'Workspace is no longer available' }, { status: 400 })
      }
      let modelRoute
      if (input.model !== undefined) {
        // The same wire model can reach one harness through several providers; without a provider
        // the first match would silently decide which one is used.
        if (input.provider === undefined && ambiguous(input.model)) {
          return Response.json({ error: `Choose a ${harness} provider for this model` }, { status: 400 })
        }
        const selected = routeFor(input.model, input.provider)
        // A local install serves its picker from the live catalog, so a model the static registry
        // does not describe is legitimate: the harness still receives its one native provider.
        if (selected === undefined && isLocal()) {
          modelRoute = { model: input.model, provider: await nativeRowFor(input.model),
            ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) }
        } else {
          if (!selected || (input.reasoningEffort !== undefined && !selected.reasoning.efforts.some(effort => effort.id === input.reasoningEffort))) {
            return Response.json({ error: `Choose an eligible ${harness} model and reasoning effort` }, { status: 400 })
          }
          // A loopback install serves every declared model through its one native row: routing to
          // the provider the model was declared on would name a provider the harness cannot start.
          modelRoute = { model: selected.model,
            provider: isLocal() ? await nativeRowFor(selected.model) : selected.nativeProvider ?? selected.provider,
            ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) }
        }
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
        if (settings === undefined) return Response.json({ error: `${harness} view is not available` }, { status: 404, headers })
        if (typeof settings?.provider !== 'string' || typeof settings.model !== 'string') return Response.json(settings, { headers })
        // A stable ID doesn't say whether this is a plan model. Use the picker's group without refreshing its catalog.
        const entry = routeFor(settings.model, settings.provider, await sessionCatalog(ids[0]) ?? [], true)
        return Response.json({ ...settings, provider: entry?.provider ?? ownedGroup(settings.provider, settings.model) }, { headers })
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
      // The view's own model decides which efforts this harness accepts.
      const entries = view?.modelRoute ? await sessionCatalog(input.sessionId) : []
      if (!entries) return unavailableCatalog()
      const route = view?.modelRoute && typeof view.modelRoute.provider === 'string'
        ? routeFor(view.modelRoute.model, view.modelRoute.provider, entries, true) : undefined
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['sessionId', 'reasoningEffort'].includes(key))
        || !view || route === undefined
        || !route.reasoning?.efforts.length
        || (input.reasoningEffort !== undefined && !route.reasoning.efforts.some(effort => effort.id === input.reasoningEffort))) {
        return Response.json({ error: `Choose an available ${harness} view and configured effort` }, { status: 400, headers })
      }
      try {
        const result = await setReasoning?.(input.sessionId, input.reasoningEffort, route.reasoning.efforts.map(({ id }) => id))
        if (!result) throw new Error('Hermes view is unavailable')
        // The effort changed on the harness; dsh's record has to name the one it confirmed.
        recordSelection?.(input.sessionId, { provider: route.provider, model: route.model,
          ...(typeof result?.reasoningEffort === 'string' ? { reasoningEffort: result.reasoningEffort }
            : input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) })
        return Response.json(result, { headers })
      } catch {
        return Response.json({ error: `Could not confirm ${harness} effort; no prompt was sent` }, { status: 503, headers })
      }
    },
  }), `pshermes-${harness}.reasoning-route`)
  if (setModel) ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/model`, methods: ['POST'], requestBody: 'buffered',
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
        || Object.keys(input).some(key => !['sessionId', 'model', 'provider', 'reasoningEffort', 'confirmExpensive'].includes(key))
        || typeof input.sessionId !== 'string' || !input.sessionId || input.sessionId.length > 256
        || typeof input.model !== 'string' || !input.model || input.model.length > 256
        || (input.provider !== undefined && (typeof input.provider !== 'string' || !input.provider || input.provider.length > 256))
        || (input.reasoningEffort !== undefined && typeof input.reasoningEffort !== 'string')
        || (input.confirmExpensive !== undefined && typeof input.confirmExpensive !== 'boolean')) {
        return Response.json({ error: `Choose a ${harness} model and its provider` }, { status: 400, headers })
      }
      // An owned view keeps its native session; an unknown id must never create one.
      if (!mappings.views().some(([id]) => id === input.sessionId)) {
        return Response.json({ error: `Not an owned ${harness} view` }, { status: 404, headers })
      }
      const entries = await sessionCatalog(input.sessionId)
      if (!entries) return unavailableCatalog()
      const entry = routeFor(input.model, input.provider, entries)
      if (!entry) return Response.json({ error: `This ${harness} view cannot run that model` }, { status: 400, headers })
      const efforts = entry.reasoning?.efforts?.map(effort => effort.id) ?? []
      if (input.reasoningEffort !== undefined && !efforts.includes(input.reasoningEffort)) {
        return Response.json({ error: `Choose an available ${harness} reasoning effort` }, { status: 400, headers })
      }
      try {
        const selected = await setModel(input.sessionId, { model: entry.model, provider: entry.nativeProvider ?? entry.provider, efforts,
          ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
          confirmExpensive: input.confirmExpensive === true })
        if (!selected) throw new Error(`${harness} view is unavailable`)
        // dsh keeps its own selection record; without this it would keep naming the previous model.
        // The harness may confirm a different effort than requested, and that one ran.
        recordSelection?.(input.sessionId, { provider: entry.provider, model: entry.model,
          ...(typeof selected.reasoningEffort === 'string' ? { reasoningEffort: selected.reasoningEffort }
            : input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }) })
        return Response.json({ selected: { ...selected, provider: entry.provider } }, { headers })
      } catch (error) {
        // Hermes asks before an expensive model; that answer is a refusal, not a switch.
        if (error?.code === 'pshermes/model-confirm') {
          return Response.json({ error: error.message, confirmRequired: true }, { status: 409, headers })
        }
        if (/busy|disposed|running/i.test(error?.message ?? '')) {
          return Response.json({ error: `${harness} is busy; the model was not changed` }, { status: 409, headers })
        }
        if (/unknown|recovery/i.test(error?.message ?? '')) {
          // The owner cannot reconcile what it cannot read, and this branch covers several causes.
          return Response.json({ error: `${harness} needs reconciliation before its model can change`,
            reason: String(error?.message ?? '') }, { status: 409, headers })
        }
        // The reason matters for diagnosis: a swallowed message hides a history mismatch, a
        // provider refusal and an internal fault behind one sentence.
        return Response.json({ error: `Could not confirm the ${harness} model; the view keeps its native model`,
          reason: String(error?.message ?? error) }, { status: 503, headers })
      }
    },
  }), `pshermes-${harness}.model-route`)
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
  if (compact) ctx.effect(() => ctx.connection.fetch.register({
    path: `${basePath}/compact`, methods: ['POST'], requestBody: 'buffered',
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
        const result = await compact(input.sessionId)
        if (!result) throw new Error('View unavailable')
        return Response.json(result, { headers })
      } catch (error) {
        // A refusal is a state problem, not a failure: the view stays exactly as it was.
        return Response.json({ error: error?.message ?? `Could not compact this ${harness} view` }, { status: 409, headers })
      }
    },
  }), `pshermes-${harness}.compact-route`)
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

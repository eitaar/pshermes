import { randomUUID } from 'node:crypto'

/** A model may name several harnesses; the first declared route is the model-only default. */
export function installModelRouting(ctx, config, { createHermes, createPi }) {
  const table = config.modelRoutes === undefined ? {} : config.modelRoutes
  const word = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 256
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error('modelRoutes must be a model-to-harness table')
  const models = Object.entries(table).flatMap(([model, routes]) => (Array.isArray(routes) ? routes : [routes]).map(route => {
    if (!word(model) || !route || !['dsh', 'hermes', 'pi'].includes(route.harness) || !word(route.provider)
      || (route.harness === 'pi' && !route.reasoningEfforts?.length)
      || Object.keys(route).some(key => !['harness', 'provider', 'reasoningEfforts'].includes(key))
      || (route.reasoningEfforts !== undefined && (!['hermes', 'pi'].includes(route.harness) || !Array.isArray(route.reasoningEfforts)
        || !route.reasoningEfforts.length || new Set(route.reasoningEfforts).size !== route.reasoningEfforts.length
        || route.reasoningEfforts.some(level => !(route.harness === 'pi' ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).includes(level))))) {
      throw new Error('modelRoutes entries require an exact model ID, harness (dsh/hermes/pi) and provider')
    }
    return { model, harness: route.harness, provider: route.provider,
      ...(route.reasoningEfforts ? { reasoning: { efforts: route.reasoningEfforts.map(id => ({ id, name: ['none', 'off'].includes(id) ? 'Off' : id[0].toUpperCase() + id.slice(1) })) } } : {}),
    }
  }))
  const key = (model, harness) => `${model}\u0000${harness}`
  const byRoute = new Map(models.map(route => [key(route.model, route.harness), route]))
  const defaultHarness = new Map()
  for (const route of models) if (!defaultHarness.has(route.model)) defaultHarness.set(route.model, route.harness)
  const headers = { 'cache-control': 'no-store' }
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/pshermes/models', methods: ['GET'], requestBody: 'buffered',
    fetch: () => Response.json({ models }, { headers }),
  }), 'pshermes.models-route')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/pshermes/sessions', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return Response.json({ error: 'Expected application/json' }, { status: 415, headers })
      }
      let input
      try { input = await request.json() } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400, headers })
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['model', 'harness', 'workspaceId', 'reasoningEffort'].includes(key))
        || !defaultHarness.has(input.model) || (input.harness !== undefined && !word(input.harness))
        || (input.reasoningEffort !== undefined && !word(input.reasoningEffort))
        || (input.workspaceId !== undefined && (!word(input.workspaceId) || !ctx.workspaceRegistry.get(input.workspaceId)))) {
        return Response.json({ error: 'Choose a configured model and an available workspace' }, { status: 400, headers })
      }
      const route = byRoute.get(key(input.model, input.harness ?? defaultHarness.get(input.model)))
      if (route === undefined) return Response.json({ error: 'That harness cannot run the chosen model' }, { status: 400, headers })
      const { model, harness, provider } = route
      if (harness !== 'dsh' && input.reasoningEffort !== undefined
        && !route.reasoning?.efforts.some(effort => effort.id === input.reasoningEffort)) {
        return Response.json({ error: 'Choose a configured reasoning effort for this Hermes model' }, { status: 400, headers })
      }
      let stage = 'prepare'
      try {
        let result
        if (harness !== 'dsh') {
          stage = harness
          result = await (harness === 'pi' ? createPi : createHermes)(input.workspaceId, { model, provider,
            ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
          })
        } else {
          stage = 'create'
          const sessionId = `session-pshermes-model-${randomUUID()}`
          result = await ctx.sessionController.create({ sessionId,
            ...(input.workspaceId === undefined ? { cwd: config.cwd ?? process.env.PSHERMES_POC_CWD ?? process.cwd() } : { workspaceId: input.workspaceId }),
          })
          if (result.sessionId !== sessionId) throw new Error('Native session identity was not preserved')
          stage = 'select'
          const { selected } = await ctx.sessionController.selectModel({ sessionId, model, provider,
            ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
          })
          if (selected.model !== model || selected.provider !== provider
            || (input.reasoningEffort !== undefined && selected.reasoningEffort !== input.reasoningEffort)) {
            throw new Error('Native model selection was not preserved')
          }
          stage = 'flush'
          const session = ctx.sessions.get(sessionId)
          if (session === undefined) throw new Error('Native session was not registered')
          await ctx.sessions.flush(session)
        }
        return Response.json(result, { status: 201, headers })
      } catch (error) {
        // Only a sanitized stage and native code may be logged; provider messages can carry secrets.
        ctx.logger?.('pshermes')?.warn?.('pshermes: model session preparation failed at %s (%s)', stage,
          typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(error.code) ? error.code : 'no-code')
        // The stage is a fixed vocabulary, never a provider message: safe to expose for support.
        return Response.json({ error: 'Could not prepare the selected model; no prompt was sent and no fallback was used' },
          { status: 503, headers: { ...headers, 'x-pshermes-stage': stage } })
      }
    },
  }), 'pshermes.model-session-route')
}

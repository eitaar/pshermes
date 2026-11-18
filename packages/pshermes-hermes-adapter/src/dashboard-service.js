import { join } from 'node:path'
import { lstat, readFile } from 'node:fs/promises'
import { createCentralAuth } from './central-auth.js'
import { authError } from './central-auth-store.js'
import { openOsBrowser } from './account-cli.js'
import { absoluteDirectoryDefect } from './readiness.js'
import { addProvider, writeProviderSecret, addModel, updateModel, removeModel, setRuntimeDefault,
  saveRegistry, readDashboardState } from './dashboard-registry.js'

const shape = (input, keys) => input !== null && typeof input === 'object' && !Array.isArray(input)
  && Object.keys(input).every(key => keys.includes(key))
const text = value => typeof value === 'string' && value.trim().length > 0
const modelFields = ['id', 'provider', 'model', 'name', 'capabilities', 'exclude', 'native']
const modelInput = input => shape(input, modelFields) && text(input.id) && text(input.provider)
  && text(input.model) && shape(input.capabilities, ['input', 'contextWindow', 'maxTokens', 'reasoning'])

const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]))
const runtimes = ['hermes', 'pi', 'dsh']
function registryDisplay(registry) {
  if (!registry) return null
  return {
    providers: Object.fromEntries(Object.entries(registry.providers).map(([id, provider]) => [id, {
      ...pick(provider, ['baseUrl', 'api', 'apiKeyEnv', 'auth', 'enabled']),
      ...(provider.native ? { native: pick(provider.native, runtimes) } : {}),
    }])),
    models: Object.fromEntries(Object.entries(registry.models).map(([id, model]) => [id, {
      ...pick(model, ['provider', 'model', 'name', 'exclude']),
      capabilities: pick(model.capabilities, ['input', 'contextWindow', 'maxTokens', 'reasoning']),
      ...(model.native ? { native: Object.fromEntries(runtimes.filter(h => model.native[h]).map(h => [h, {
        ...pick(model.native[h], ['model']),
        ...(model.native[h].reasoning ? { reasoning: pick(model.native[h].reasoning,
          ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) } : {}),
      }])) } : {}),
    }])),
    defaults: pick(registry.defaults, runtimes),
  }
}

function display(status) {
  return { generation: status.generation, active: status.active, state: status.state,
    registrations: status.registrations.map(({ id, label, pending, connected, remoteRevocation }) =>
      ({ id, label, pending, connected, remoteRevocation })) }
}

export function installDashboardService(ctx, { directory, applyEngine, ready = { state: 'active' } }, {
  createAuth = createCentralAuth, openBrowser = openOsBrowser,
} = {}) {
  const respond = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
  // A relative location names a different directory per working directory, so it must never be
  // read or written: the owner sees the defect and the transport 404s every absent route.
  if (ready.state === 'validation' && ready.defect === absoluteDirectoryDefect) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: '/api/pshermes/dashboard/overview', methods: ['GET'], requestBody: 'buffered',
      // Unknown rather than empty, so the client renders 未確認 instead of an invented registry.
      fetch: async () => respond({ ready, registryValid: false, registry: null, incomplete: undefined,
        auth: { state: 'signed-out', active: null, registrations: [] }, pending: {} }),
    }), 'pshermes-dashboard.overview')
    return
  }
  const json = async (request, handle) => {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return respond({ error: 'Expected application/json' }, 415)
    }
    let input
    try { input = await request.json() }
    catch { return respond({ error: 'Invalid JSON' }, 400) }
    return handle(input)
  }
  for (const operation of ['login', 'logout']) ctx.effect(() => ctx.connection.fetch.register({
    path: `/api/pshermes/dashboard/auth/${operation}`, methods: ['POST'], requestBody: 'buffered',
    fetch: request => json(request, async input => {
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => operation !== 'login' || !['consent', 'registrationId'].includes(key))
        || (operation === 'login' && (input.consent !== true || (input.registrationId !== undefined && !text(input.registrationId))))) {
        return respond({ error: operation === 'login' ? 'Explicit consent is required' : 'Expected an empty JSON object' }, 400)
      }
      try {
        const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
        const before = await auth.status()
        const registrations = before.registrations ?? []
        const needsChoice = !before.active && registrations.length > 1
        if (operation === 'login' && (input.registrationId !== undefined || needsChoice)
          && !(needsChoice && registrations.some(row => row.id === input.registrationId))) {
          return respond({ error: 'Choose an account in the dashboard to sign in.' }, 409)
        }
        // Re-read immediately before the transaction: a pending row committed by another sign-in must be
        // reused, so the auto-selection cannot fall back to an explicit new registration.
        const current = operation === 'login' ? await auth.status() : before
        // A concurrent change between the gate and this read invalidates the choice above, and the fresh
        // generation would let the transaction commit an account the user never chose.
        if (current.generation !== before.generation) throw authError('adoption-required')
        const rows = current.registrations ?? []
        // The gate above judged `before`; a registration that appeared since must not be skipped silently.
        if (operation === 'login' && current.active === null && rows.length > 1 && input.registrationId === undefined) {
          return respond({ error: 'Choose an account in the dashboard to sign in.' }, 409)
        }
        const status = operation === 'login'
          ? await auth.login({ registrationId: current.active ?? input.registrationId ?? rows[0]?.id,
            expectedGeneration: current.generation, onAuthorization: async url => {
            const parsed = new URL(url)
            if (parsed.origin !== 'https://auth.openai.com' || parsed.pathname !== '/api/accounts/authorize'
              || parsed.username || parsed.password) throw authError('provider-invalid')
            await openBrowser(url)
          } })
          : await auth.logout({ expectedGeneration: current.generation })
        return respond(display(status))
      } catch (error) {
        if (error?.code === 'auth/adoption-required') {
          return respond({ error: 'Authentication changed in another operation. Reload and try again.' }, 409)
        }
        if (error?.code === 'auth/identity-mismatch') return respond({ error: 'Sign in with the same account as the selected registration.' }, 409)
        if (error?.code === 'auth/login-busy') return respond({ error: 'A sign-in is already in progress. Try again after it finishes.' }, 409)
        if (error?.code === 'auth/registration-missing') return respond({ error: 'No active registration. Reload the authentication status.' }, 409)
        return respond({ error: 'Authentication operation failed. Please try again.' }, 500)
      }
    }),
  }), `pshermes-dashboard.auth-${operation}`)

  const resultResponse = (result, applying = false) => {
    if (!result.ok) {
      const busy = applying && ['Configuration apply is already running',
        'Managed runtimes must be idle before applying configuration'].includes(result.error)
      return respond({ error: busy ? result.error : 'Configuration operation failed. Check the configuration and try again.',
        ...(result.committed ? { committed: result.committed } : {}) }, result.committed ? 500 : busy ? 409 : 400)
    }
    return respond({ ok: true, ...(result.incomplete !== undefined ? { incomplete: result.incomplete } : {}),
      ...(result.committed !== undefined ? { committed: result.committed } : {}),
      ...(result.perRuntime ? { perRuntime: { hermes: result.perRuntime.hermes,
        pi: result.perRuntime.pi, dsh: result.perRuntime.dsh } } : {}) })
  }
  const routes = [
    ['overview', 'GET', null, async () => {
      const state = await readDashboardState(directory)
      const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
      return respond({ registryValid: state.valid, registry: registryDisplay(state.registry), incomplete: state.incomplete,
        auth: display(await auth.status()), pending: state.pending.holds, ready })
    }],
    ['providers', 'POST', input => shape(input, ['id', 'baseUrl', 'api', 'apiKeyEnv', 'auth', 'enabled', 'native', 'secret'])
      && text(input.id) && text(input.baseUrl) && text(input.api)
      && (input.secret === undefined || text(input.secret)),
    async input => {
      const result = await addProvider(directory, input)
      if (!result.ok && !result.committed) return respond({ error: 'Provider registration failed.', errors: [result.error] }, 400)
      return resultResponse(result)
    }],
    ['providers/secret', 'POST', input => shape(input, ['providerId', 'value']) && text(input.providerId) && text(input.value),
    async input => {
      const state = await readDashboardState(directory)
      if (!state.valid) return respond({ error: 'Repair the registry before editing provider credentials.' }, 400)
      const provider = Object.hasOwn(state.registry.providers, input.providerId) ? state.registry.providers[input.providerId] : undefined
      if (!provider) return respond({ error: 'Unknown provider ID' }, 404)
      if (provider.auth === 'chatgpt' || !provider.apiKeyEnv) {
        return respond({ error: 'This provider has no API-key credential. Use the sign-in flow for ChatGPT.' }, 400)
      }
      return resultResponse(await writeProviderSecret(directory, provider.apiKeyEnv, input.value))
    }],
    ['models', 'POST', modelInput, async input => resultResponse(await addModel(directory, input))],
    ...['update', 'remove'].map(operation => [`models/${operation}`, 'POST', operation === 'update' ? modelInput
      : input => shape(input, ['id']) && text(input.id), async input => {
      const state = await readDashboardState(directory)
      if (!state.valid) return respond({ error: 'Repair the registry before editing models.' }, 400)
      if (!Object.hasOwn(state.registry.models, input.id)) return respond({ error: 'Unknown model ID' }, 404)
      return resultResponse(await (operation === 'update' ? updateModel(directory, input.id, input) : removeModel(directory, input.id)))
    }]),
    ['defaults', 'POST', input => shape(input, ['harness', 'id']) && ['hermes', 'pi', 'dsh'].includes(input.harness)
      && typeof input.id === 'string', async input => resultResponse(await setRuntimeDefault(directory, input.harness, input.id))],
    ['registry', 'POST', input => shape(input, ['source']) && typeof input.source === 'string',
      async input => {
        const result = await saveRegistry(directory, input.source)
        return result.errors ? respond({ error: 'Registry repair failed.', errors: result.errors }, 400) : resultResponse(result)
      }],
    ['apply', 'POST', input => shape(input, []), async () => resultResponse(await applyEngine.requestApply(), true)],
  ]
  // dsh's Fetch seam is exact-path and GET/HEAD/POST only; IDs travel in JSON, never route templates.
  for (const [path, method, valid, handle] of routes) ctx.effect(() => ctx.connection.fetch.register({
    path: `/api/pshermes/dashboard/${path}`, methods: path === 'registry' ? ['GET', 'POST'] : [method], requestBody: 'buffered',
    async fetch(request) {
      if (path === 'registry' && request.method === 'GET') {
        // Owner-only repair exception: raw source may contain hand-pasted secrets; never return it on any other route.
        try {
          const file = join(directory, 'models.yml')
          const info = await lstat(file)
          if (!info.isFile() || info.isSymbolicLink()) throw new Error('Not a regular file')
          return respond({ source: await readFile(file, 'utf8') })
        } catch { return respond({ error: 'Cannot read registry file. Please try again.' }, 500) }
      }
      try {
        if (method === 'GET') return await handle()
        return await json(request, input => valid(input) ? handle(input) : respond({ error: 'Invalid request fields' }, 400))
      } catch {
        return respond({ error: 'Configuration operation failed. Please try again.' }, 500)
      }
    },
  }), `pshermes-dashboard.${path}`)
}

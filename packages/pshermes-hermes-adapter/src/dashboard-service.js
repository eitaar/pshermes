import { join } from 'node:path'
import { createCentralAuth } from '@pshermes/provider/central-auth'
import { authError } from '@pshermes/provider/central-auth-store'
import { openOsBrowser } from './open-browser.js'
import { discoverBackend } from './backend.js'
import { applyRunningError, applyBusyError } from './apply-engine.js'
import { prepareModelConfiguration, publishModelConfiguration, inspectRegistry } from './model-configuration.js'
import { createFirstRunStore } from './first-run.js'
import { absoluteDirectoryDefect, liveHermesHome, referencedChatgptProviders, sameLocation } from './readiness.js'

const shape = (input, keys) => input !== null && typeof input === 'object' && !Array.isArray(input)
  && Object.keys(input).every(key => keys.includes(key))
const text = value => typeof value === 'string' && value.trim().length > 0
// The first publication is only offered where nothing is published yet or the projection drifted.
const setupStates = ['uninitialized', 'stale']

const setupCopies = {
  // The copy the dashboard already shows to a signed-out owner; a ChatGPT route cannot publish first.
  signIn: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。',
  hermesRunning: 'Hermes is already running; stop it explicitly before generating configuration.',
  defect: 'Configuration cannot be prepared. Check models.yml and .env, then try again.',
  foreignHermesHome: 'The Hermes directory is not this machine\'s Hermes home; no second installation may be configured.',
  publication: 'Configuration publication did not complete; inspect the native files before retrying.',
  alreadyInitialized: 'A configuration already exists here; reload the dashboard to see it.',
  modelsUnavailable: 'The ChatGPT model list is empty or unreachable. Sign in again and retry.',
  initialization: 'The configuration could not be created. Check the configuration directory and retry.',
}
// Only the defect channel's own text is rendered; raw parser/native payloads never are.
const defectCopy = error => typeof error?.message === 'string' && error.message.startsWith('Model configuration: ')
  ? error.message : setupCopies.defect
function display(status) {
  return { generation: status.generation, active: status.active, state: status.state,
    registrations: status.registrations.map(({ id, label, pending, connected, remoteRevocation }) =>
      ({ id, label, pending, connected, remoteRevocation })) }
}

export function installDashboardService(ctx, { directory, applyEngine, ready = { state: 'active' }, liveLocations, localProviderDirectory, localProvider }, {
  createAuth = createCentralAuth, openBrowser = openOsBrowser, discover = discoverBackend, initialize = createFirstRunStore,
} = {}) {
  const respond = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
  // A relative location names a different directory per working directory, so it must never be
  // read or written: the owner sees the defect and the transport 404s every absent route.
  if (ready.state === 'validation' && ready.defect === absoluteDirectoryDefect) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: '/api/pshermes/dashboard/overview', methods: ['GET'], requestBody: 'buffered',
      // Unknown rather than empty, so the client renders 未確認 instead of an invented registry.
      fetch: async () => respond({ ready, registryValid: false,
        auth: { state: 'signed-out', active: null, registrations: [] }, pending: {} }),
    }), 'pshermes-dashboard.overview')
    return
  }
  const authStatus = async () => createAuth({ directory: join(directory, '.pshermes-auth') })
  const signedIn = async () => (await (await authStatus()).status()).state === 'stored'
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

  // F4: the CLI startup checked that the projection targets THIS Hermes home; the route keeps that
  // check, or a first publish could configure a second installation. dsh is no longer a target.
  const setupLocations = liveLocations ?? {}
  const foreignLocation = plan => {
    const hermes = setupLocations.hermesHome ?? liveHermesHome()
    if (!sameLocation(plan.registry.runtimes.hermes.directory, hermes)) return setupCopies.foreignHermesHome
    return undefined
  }
  const publishSequence = async () => {
    let plan
    try { plan = await prepareModelConfiguration(directory) } catch (error) { return respond({ error: defectCopy(error) }, 409) }
    const foreign = foreignLocation(plan)
    if (foreign !== undefined) return respond({ error: foreign }, 409)
    if (referencedChatgptProviders(plan).length && !await signedIn()) return respond({ error: setupCopies.signIn }, 409)
    if (await discover()) return respond({ error: setupCopies.hermesRunning }, 409)
    try { await publishModelConfiguration(plan) } catch { return respond({ error: setupCopies.publication }, 500) }
    return respond({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn' },
      hostRestartRequired: true })
  }
  // A fresh store is created for the account already signed into this directory: it declares that
  // account as the one ChatGPT connection every harness reaches through the loopback.
  const createStore = async () => {
    if (!await signedIn()) return respond({ error: setupCopies.signIn }, 409)
    try {
      await initialize({ directory, hermesHome: setupLocations.hermesHome })
      return respond({ ok: true, hostRestartRequired: true })
    } catch (error) {
      if (error?.code === 'first-run/already-initialized') return respond({ error: setupCopies.alreadyInitialized }, 409)
      if (error?.code === 'first-run/models-unavailable') return respond({ error: setupCopies.modelsUnavailable }, 409)
      return respond({ error: setupCopies.initialization }, 500)
    }
  }
  const publishSetup = async () => {
    // Exclusion is on the write side only: a runtime serving a turn refuses a publication, because
    // the publication would replace the files that runtime is reading.
    if (applyEngine && !(await applyEngine.isIdle())) return respond({ error: applyBusyError }, 409)
    return publishSequence()
  }
  const apply = async () => {
    const result = await applyEngine.requestApply()
    if (!result.ok) {
      const conflict = result.refused || [applyRunningError, applyBusyError].includes(result.error)
      const rejectedStatus = conflict ? 409 : 400
      return respond({ error: conflict ? result.error : 'Configuration operation failed. Check the configuration and try again.',
        ...(result.committed ? { committed: true } : {}), ...(result.refused ? { refused: true } : {}) },
      result.committed ? 500 : rejectedStatus)
    }
    const { hermes, pi, dsh } = result.perRuntime
    return respond({ ok: true, perRuntime: { hermes, pi, dsh } })
  }
  const routes = [
    ['overview', 'GET', null, async () => {
      const status = await inspectRegistry(directory)
      const auth = await authStatus()
      return respond({ ...status, ...(localProviderDirectory ? { canAddProvider: true } : {}), ...(localProvider ? { localProvider } : {}),
        auth: display(await auth.status()), ready })
    }],
    ['apply', 'POST', input => shape(input, []), apply],
    ...(setupStates.includes(ready.state) ? [['setup/publish', 'POST', input => shape(input, []), publishSetup]] : []),
    ...(ready.state === 'uninitialized' ? [['setup/initialize', 'POST', input => shape(input, []), createStore]] : []),
  ]
  for (const [path, method, valid, handle] of routes) ctx.effect(() => ctx.connection.fetch.register({
    path: `/api/pshermes/dashboard/${path}`, methods: [method], requestBody: 'buffered',
    async fetch(request) {
      try {
        if (method === 'GET') return await handle()
        return await json(request, input => valid(input) ? handle(input) : respond({ error: 'Invalid request fields' }, 400))
      } catch {
        return respond({ error: 'Configuration operation failed. Please try again.' }, 500)
      }
    },
  }), `pshermes-dashboard.${path}`)
}

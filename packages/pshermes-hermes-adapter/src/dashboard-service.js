import { join, resolve } from 'node:path'
import { createCentralAuth } from './central-auth.js'
import { authError } from './central-auth-store.js'
import { openOsBrowser } from './open-browser.js'
import { discoverBackend } from './backend.js'
import { publishedConfigurationIdentity, applyRunningError, applyBusyError } from './apply-engine.js'
import { prepareModelConfiguration, publishModelConfiguration, runtimeTargets, inspectRegistry } from './model-configuration.js'
import { validateNativeConfiguration } from './native-model-validation.js'
import { publishWithHolds, readPending } from './pending-holds.js'
import { absoluteDirectoryDefect, liveHermesHome, referencedChatgptProviders, foreignProfileRefusal,
  sameLocation } from './readiness.js'

const shape = (input, keys) => input !== null && typeof input === 'object' && !Array.isArray(input)
  && Object.keys(input).every(key => keys.includes(key))
const text = value => typeof value === 'string' && value.trim().length > 0
// F3: ownership is the projected target set, not a directory prefix — a valid registry may nest one
// runtime's directory inside another's, and a prefix match would hold the wrong runtime.
const changedOwnFiles = (plan, harness) => {
  const owned = new Set(runtimeTargets(plan.targets)[harness].map(file => resolve(file).toLowerCase()))
  return plan.writes.some(({ file, content, before }) => content !== before && owned.has(resolve(file).toLowerCase()))
}
// The first publication is only offered where nothing is published yet or the projection drifted.
const setupStates = ['uninitialized', 'stale']

const setupCopies = {
  // The copy the dashboard already shows to a signed-out owner; a ChatGPT route cannot publish first.
  signIn: 'ChatGPT セッションを作成するには、ダッシュボードでログインしてください。',
  hermesRunning: 'Hermes is already running; stop it explicitly before generating configuration.',
  defect: 'Configuration cannot be prepared. Check models.yml and .env, then try again.',
  // Refused by the live apply too, so both routes name the same condition with the same words.
  foreignProfile: foreignProfileRefusal,
  foreignHermesHome: 'The Hermes directory is not this machine\'s Hermes home; no second installation may be configured.',
  publication: 'Configuration publication did not complete; inspect the native files and pending state before retrying.',
}
// Only the defect channel's own text is rendered; raw parser/native payloads never are.
const defectCopy = error => typeof error?.message === 'string' && error.message.startsWith('Model configuration: ')
  ? error.message : setupCopies.defect
function display(status) {
  return { generation: status.generation, active: status.active, state: status.state,
    registrations: status.registrations.map(({ id, label, pending, connected, remoteRevocation }) =>
      ({ id, label, pending, connected, remoteRevocation })) }
}

export function installDashboardService(ctx, { directory, applyEngine, ready = { state: 'active' }, dshEntry, liveLocations, localProviderDirectory }, {
  createAuth = createCentralAuth, openBrowser = openOsBrowser, discover = discoverBackend, validateNative,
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

  // The CLI's fail-fast preflight, moved where the first publication now happens. `dshEntry` is
  // the Host's own entry (`host-modules.js` resolves dsh modules from the same root); without one
  // the native schema check cannot run and publication is refused.
  const validateNativeConfigurationOrFail = validateNative ?? (target => validateNativeConfiguration(target, dshEntry))
  // F4: the CLI startup checked that the projection targets THIS profile and THIS Hermes home; the
  // route must keep that check, or a first publish could configure a second installation.
  const setupLocations = liveLocations ?? {}
  const foreignLocation = plan => {
    const dsh = setupLocations.profilePatch
    if (dsh !== undefined && !sameLocation(plan.registry.runtimes.dsh.configFile, dsh)) return setupCopies.foreignProfile
    const hermes = setupLocations.hermesHome ?? liveHermesHome()
    if (!sameLocation(plan.registry.runtimes.hermes.directory, hermes)) return setupCopies.foreignHermesHome
    return undefined
  }
  const publishSequence = async () => {
    let plan
    try { plan = await prepareModelConfiguration(directory) } catch (error) { return respond({ error: defectCopy(error) }, 409) }
    const foreign = foreignLocation(plan)
    if (foreign !== undefined) return respond({ error: foreign }, 409)
    if (referencedChatgptProviders(plan).length) {
      const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
      if ((await auth.status()).state !== 'stored') return respond({ error: setupCopies.signIn }, 409)
    }
    if (await discover()) return respond({ error: setupCopies.hermesRunning }, 409)
    try { await validateNativeConfigurationOrFail(plan) } catch (error) { return respond({ error: defectCopy(error) }, 409) }
    // dsh adopts through the marker on the next Host start, so it gets no hold of its own.
    const holds = Object.fromEntries(['pi', 'hermes'].filter(harness => changedOwnFiles(plan, harness))
      .map(harness => [harness, 'model']))
    try {
      // F2: intent first. A publication that lands without a hold is the state an apply never
      // produces, and the retry's `content === before` no-op would never raise one. Staging the
      // change-intent before the rename makes the retry safe: the evidence is already standing.
      // A crash before the publication leaves holds for a change that never landed — conservative,
      // and a later apply clears them (raise-only); the reverse loss is unrecoverable.
      await publishWithHolds(directory, holds, async () => {
        await publishModelConfiguration(plan)
        return publishedConfigurationIdentity(plan.writes)
      })
    } catch { return respond({ error: setupCopies.publication }, 500) }
    // Nothing here restarts a runtime, so hermes keeps its hold until the engine's apply verifies one.
    return respond({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'pending-host-restart' },
      hostRestartRequired: true })
  }
  const publishSetup = async () => {
    // F1: a stale mount also carries the engine, which is the one authority over publication while
    // runtimes serve. Its busy surface is the apply route's own, so both routes refuse alike.
    if (applyEngine && (applyEngine.busy || !(await applyEngine.isIdle()))) {
      return respond({ error: applyEngine.applying ? applyRunningError : applyBusyError }, 409)
    }
    // R2-1: the entry gate alone only proves nothing was running a moment ago. Holding the engine's
    // own lease makes this publication the reason a concurrent `/apply` refuses, and refuses here if
    // one started first. An uninitialized mount has no engine: a fresh Host has no conversations and
    // no apply route to contend with, and its first publish is the whole point of the route.
    if (applyEngine) {
      try { return await applyEngine.withPublication(publishSequence) } catch (error) {
        if (!error?.notDispatched) throw error
        return respond({ error: applyRunningError }, 409)
      }
    }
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
      const pending = await readPending(directory)
      const status = await inspectRegistry(directory)
      const auth = await createAuth({ directory: join(directory, '.pshermes-auth') })
      return respond({ ...status, ...(localProviderDirectory ? { canAddProvider: true } : {}), auth: display(await auth.status()), pending: pending.holds, ready })
    }],
    ['apply', 'POST', input => shape(input, []), apply],
    ...(setupStates.includes(ready.state) ? [['setup/publish', 'POST', input => shape(input, []), publishSetup]] : []),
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

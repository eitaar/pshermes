import { join, resolve } from 'node:path'
import { lstat, readFile } from 'node:fs/promises'
import { createCentralAuth } from './central-auth.js'
import { authError } from './central-auth-store.js'
import { openOsBrowser } from './open-browser.js'
import { discoverBackend } from './backend.js'
import { publishedConfigurationIdentity, applyRunningError, applyBusyError, settingsConflictCode,
  liveRefusedCode } from './apply-engine.js'
import { prepareModelConfiguration, publishModelConfiguration, runtimeTargets, hasNonVolatileDshDrift,
  dshSettingsSections } from './model-configuration.js'
import { validateNativeConfiguration } from './native-model-validation.js'
import { openHostAdmissions } from './native-auth.js'
import { discoverProviderModels, discoveryCopies } from './model-discovery.js'
import { withPendingWriter, readPending } from './pending-holds.js'
import { absoluteDirectoryDefect, liveHermesHome, referencedChatgptProviders, foreignProfileRefusal,
  sameLocation } from './readiness.js'
import { addProvider, writeProviderSecret, addModel, updateModel, removeModel, setRuntimeDefault,
  saveRegistry, readDashboardState, readDashboardSecrets } from './dashboard-registry.js'

const shape = (input, keys) => input !== null && typeof input === 'object' && !Array.isArray(input)
  && Object.keys(input).every(key => keys.includes(key))
const text = value => typeof value === 'string' && value.trim().length > 0
const modelFields = ['id', 'provider', 'model', 'name', 'capabilities', 'exclude', 'native']
const modelInput = input => shape(input, modelFields) && text(input.id) && text(input.provider)
  && text(input.model) && shape(input.capabilities, ['input', 'contextWindow', 'maxTokens', 'reasoning'])

// A catalog endpoint is the provider's, not ours: one hung host must not hold the dashboard.
const catalogTimeoutMs = 15000
// Discovery cannot read real limits or reasoning support, so it registers a safe editable default.
const discoveryCapabilities = { input: ['text'], contextWindow: 128000, maxTokens: 16384, reasoning: [] }
const discoveryCopy = reason => discoveryCopies[reason === 'invalid-catalog' ? 'invalidCatalog' : reason]
const missingApiKey = 'Provider API key is missing'
// Fetch strips surrounding whitespace from a header value, so a key that carries it would be sent as
// a different string than the one this route compares a provider's echo against.
const untrimmedApiKey = 'Provider API key has surrounding whitespace'
// The same words every mutation route uses when something was written and something failed.
const partialSave = 'Configuration operation failed. Check the configuration and try again.'
// Only these states mean "a sign-in would fix this"; every other failure is a credential refusal.
const signInStates = ['auth/login-required', 'auth/reauth-required']

const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]))
const runtimes = ['hermes', 'pi', 'dsh']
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

export function installDashboardService(ctx, { directory, applyEngine, ready = { state: 'active' }, dshEntry, liveLocations }, {
  createAuth = createCentralAuth, openBrowser = openOsBrowser, discover = discoverBackend, validateNative,
  catalogFetch, firstPublishLiveApply,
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
  // The live settings seam carries dsh's two volatile namespaces only, so a row-level difference has
  // no live path; a plan naming dsh's ChatGPT model needs the admission hooks a boot installs.
  const liveFirstPublishSections = plan => firstPublishLiveApply !== undefined
    && !referencedChatgptProviders(plan).length && !hasNonVolatileDshDrift(plan)
    ? dshSettingsSections(plan) : undefined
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
    // The seam is the refuse-capable step, so it runs before any raw write: a refusal leaves nothing
    // published and no hold staged, and the profile bytes it owns are then never republished raw.
    // A marker from an earlier raw request on this same mount owns the restart the owner still waits
    // on; publishing live would report applied while it stays standing, unadopted (the same
    // captured.dshActivation gate apply-engine keeps for its own live branch).
    const sections = liveFirstPublishSections(plan)
    if (sections !== undefined && (await readPending(directory)).dshActivation === undefined) {
      try {
        if (await firstPublishLiveApply(sections, plan) === 'applied') {
          try {
            await withPendingWriter(directory, async (_pending, stage) => {
              await stage(holds)
              // The seam already serialized the profile: republishing it would be refused as changed.
              await publishModelConfiguration({ ...plan,
                writes: plan.writes.filter(write => write.file !== plan.targets.dsh) })
              // No dsh marker: dsh serves this configuration already, so nothing waits for a restart.
              return { holds }
            })
          } catch { return respond({ error: setupCopies.publication }, 500) }
          return respond({ ok: true, perRuntime: { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'applied' } })
        }
      } catch (error) {
        const refusal = error?.code === settingsConflictCode || error?.code === liveRefusedCode
        return respond({ error: refusal ? error.message : setupCopies.publication, ...(refusal ? { refused: true } : {}) },
          refusal ? 409 : 500)
      }
    }
    try {
      // F2: intent first. A publication that lands without a hold is the state an apply never
      // produces, and the retry's `content === before` no-op would never raise one. Staging the
      // change-intent before the rename makes the retry safe: the evidence is already standing.
      // A crash before the publication leaves holds for a change that never landed — conservative,
      // and a later apply clears them (raise-only); the reverse loss is unrecoverable.
      await withPendingWriter(directory, async (pending, stage) => {
        await stage(holds)
        await publishModelConfiguration(plan)
        return { dshActivation: { generation: pending.generations.dsh, fingerprint: publishedConfigurationIdentity(plan.writes) }, holds }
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
  // A catalog read is the provider's answer, never ours: no upstream text, status or URL survives
  // into a response, and a credential problem and an unreachable host stay distinguishable.
  // No coercion: a timeout DOMException carries a numeric code, and any string operation on it would
  // throw out of this catch and become a generic 500 instead of the refusal the owner can act on.
  const catalogCredential = async (provider, secrets) => {
    if (provider.auth !== 'chatgpt') {
      const apiKey = secrets[provider.apiKeyEnv]
      if (!text(apiKey)) return { error: missingApiKey }
      return apiKey === apiKey.trim() ? { apiKey } : { error: untrimmedApiKey }
    }
    try {
      // A state that needs a sign-in is the answer itself, so it is read as one rather than
      // escaping as a 500 the owner cannot act on. There is deliberately no isConfigured() fast
      // path here: the unbound wrapper caches its bound state, so a login that lands between the
      // gate and this call reads false while the fresh binding below would succeed, turning a
      // usable account into a spurious refusal. The fresh binding's typed error classifies every
      // state instead.
      const host = await openHostAdmissions(directory, { createAuth, required: false })
      // The scoped authority is the one that may mint a credential; binding throws while signed out.
      const authority = await host.forBinding(await host.binding())
      return { accessToken: (await authority.admit({ signal: AbortSignal.timeout(catalogTimeoutMs) })).accessToken }
    } catch (error) {
      // A logout between the configured gate and the binding names the same sign-in as being signed
      // out would; any other minting failure really is a credential the provider refused.
      if (signInStates.includes(error?.code)) return { error: setupCopies.signIn }
      return { error: discoveryCopy('unauthorized') }
    }
  }
  const discoverModels = async input => {
    const state = await readDashboardState(directory)
    if (!state.valid) return respond({ error: 'Repair the registry before editing models.' }, 400)
    const provider = Object.hasOwn(state.registry.providers, input.providerId) ? state.registry.providers[input.providerId] : undefined
    if (!provider) return respond({ error: 'Unknown provider ID' }, 404)
    // Read once: both the credential and the composed-ID check need the same resolved values.
    const secrets = await readDashboardSecrets(directory)
    const credential = await catalogCredential(provider, secrets)
    if (credential.error) return respond({ error: credential.error }, 400)
    const catalog = await discoverProviderModels({ provider, ...credential,
      fetch: (url, init) => (catalogFetch ?? globalThis.fetch)(url, { ...init, signal: AbortSignal.timeout(catalogTimeoutMs) }) })
    if (!catalog.ok) return respond({ error: discoveryCopy(catalog.reason) }, 400)
    // Task 1 checks a candidate's own fields; the ID composed here is only checked by rebuilding it.
    // A provider whose key reads `id/suffix` and lists `suffix` reconstructs that key in the ID, and
    // so does one provider's unused key matching another provider's `id/model` — the route builds
    // that string itself, so no provider need echo anything. Every composed ID is refused before the
    // first write. Only registry-declared credentials count; an unrelated .env value is not one.
    const composed = catalog.candidates.map(({ model, name }) => ({ id: `${input.providerId}/${model}`, model, name }))
    // A key either equals the composed ID or contains it (`id/suffix` reconstitutes the key); an ID
    // that contains a key is the same leak from the other side, so both directions are refused.
    const credentials = [...Object.values(state.registry.providers)
      .map(other => other.apiKeyEnv).filter(Boolean).map(envKey => secrets[envKey]),
      credential.apiKey, credential.accessToken].filter(value => text(value))
    // The composed ID keeps its two-way check: another provider's key can equal it (the route
    // built that string itself) or sit inside it.
    const leaksId = ({ id }) => credentials.some(secret => secret.includes(id) || id.includes(secret))
    // Every other field that reaches models.yml is refused when it carries a whole credential. Only
    // containment this way: `model` and `name` are arbitrary provider-chosen strings, so the reverse
    // direction would refuse an ordinary short display name for merely occurring inside a long token.
    const leaksField = ({ model, name }) => [model, name]
      .some(field => credentials.some(secret => field.includes(secret)))
    if (composed.some(row => leaksId(row) || leaksField(row))) {
      return respond({ error: discoveryCopy('invalid-catalog') }, 400)
    }
    const added = [], skipped = []
    let committed
    // Registration goes through the same addModel path a manual edit uses, so holds and the
    // registry authority are unchanged. A duplicate is the expected re-run; any other rejection is
    // reported the same way rather than stopping the batch, and none of them says why.
    for (const { id, model, name } of composed) {
      const result = await addModel(directory, { id, provider: input.providerId, model, name, capabilities: discoveryCapabilities })
      ;(result.ok ? added : skipped).push(id)
      // A YAML write that never raised its hold is a committed change a retry reports as nothing
      // but duplicates, so the batch finishes and the response names the partial save instead.
      if (result.committed) committed = result.committed
    }
    if (committed) {
      return respond({ error: partialSave, committed }, 500)
    }
    return respond({ ok: true, added, skipped })
  }
  const resultResponse = (result, applying = false) => {
    if (!result.ok) {
      const busy = applying && [applyRunningError, applyBusyError].includes(result.error)
      // A refusal before any write is the seam's own answer (another profile's plan, a namespace
      // edited since it was read): the same 409 and the same words Setup would use. A partial save
      // stays a 500 failure, because something was written.
      return respond({ error: busy || result.refused ? result.error : partialSave,
        ...(result.committed ? { committed: result.committed } : {}), ...(result.refused ? { refused: true } : {}) },
      result.committed ? 500 : busy || result.refused ? 409 : 400)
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
    ['models/discover', 'POST', input => shape(input, ['providerId']) && text(input.providerId), discoverModels],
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
    ...(setupStates.includes(ready.state) ? [['setup/publish', 'POST', input => shape(input, []), publishSetup]] : []),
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

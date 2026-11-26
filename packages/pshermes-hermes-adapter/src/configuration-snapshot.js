import { localNativeProvider } from './model-configuration.js'

export function createConfigurationSnapshot(initial) {
  // Each built slice carries the list it owns: publication alone does not change the active slice
  // (adoption happens at activate()), and the Active slice decides the admission gate.
  const build = prepared => ({
    // The loopback route is a property of the provider declaration, so it survives an install that
    // declares no models at all; the live catalog supplies every model name.
    local: prepared?.localDsh !== undefined,
    entriesFor: harness => prepared?.entries[harness],
    catalogFor: harness => entryCatalog(prepared?.entries[harness], harness),
    defaultEntryFor(harness) {
      const entry = prepared?.entries[harness].find(entry => entry.id === prepared.registry.defaults[harness])
      if (entry !== undefined) return { model: entry.model, provider: entry.provider }
      // No declared model for this harness: the loopback row serves the name from its catalog.
      return prepared?.localDsh === undefined ? undefined
        : { model: prepared.registry.defaults[harness], provider: localNativeProvider(harness) }
    },
    piEnvironment: prepared?.environments.pi ?? {},
    hermesEnvironment: prepared?.environments.hermes ?? {},
    // The map the launcher used to inject into the dsh child. dsh's own resolution chain cannot
    // see it, so the credential override answers from here at admission time instead.
    dshEnvironment: prepared?.environments.dsh ?? {},
    unsetEnv: Object.fromEntries(Object.values(prepared?.registry.providers ?? {})
      .filter(provider => provider.apiKeyEnv !== undefined).map(provider => [provider.apiKeyEnv, undefined])),
    piAgentDir: prepared?.registry.runtimes.pi.directory,
    centralAuthenticationProvider: prepared?.entries.pi.find(needsManagedAuthentication)?.provider,
    chatgptModelsForDsh: Object.freeze((prepared?.entries.dsh ?? [])
      .filter(needsManagedAuthentication).map(entry => entry.model)),
    needsAuthentication: (provider, model, harness) => needsManagedAuthentication(prepared?.entries[harness]
      .find(entry => entry.provider === provider && entry.model === model)),
  })
  let current = build(initial)
  const active = new Map(['hermes', 'pi', 'dsh'].map(harness => [harness, current]))
  return {
    get current() { return current },
    swap(fresh) { current = build(fresh) },
    activeFor: harness => active.get(harness),
    // Publication alone is not activation; callers must verify and clear this runtime's hold.
    activate(harness, verified) {
      if (initial === undefined) return
      if (verified !== current) throw new Error('Activation requires the currently published snapshot')
      active.set(harness, verified)
    },
  }
}

/** The reasoning levels one eligible model accepts on its own harness. */
/** The reasoning levels one eligible model accepts on its own harness. */
export const allowedEfforts = (entry, harness) => entry === undefined ? undefined : Object.keys(entry.reasoning)
  // Hermes declares `none: null` to mean "no reasoning", so every declared level is usable there;
  // Pi maps an unavailable level to null, and only a representable level may be offered.
  .filter(level => harness === 'hermes' || entry.reasoning[level] !== null
    || !Object.values(entry.reasoning).some(value => value !== null))

/** What a harness can run: the registry's eligible entries, with the efforts each accepts. */
const entryCatalog = (entries, harness) => (entries ?? []).map(entry => ({
  model: entry.model, provider: entry.provider,
  reasoning: { efforts: allowedEfforts(entry, harness)
    .map(id => ({ id, name: ['none', 'off'].includes(id) ? 'Off' : id[0].toUpperCase() + id.slice(1) })) },
}))

/** Only a ChatGPT entry carries the managed credential; everything else brings its own key. */
export const needsManagedAuthentication = entry => entry?.definition?.auth === 'chatgpt'

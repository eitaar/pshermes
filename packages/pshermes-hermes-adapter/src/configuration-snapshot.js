import { localNativeProvider } from './model-configuration.js'

export function createConfigurationSnapshot(initial) {
  // Each built slice carries the list it owns; a publish swaps the whole slice, because nothing a
  // harness reads is staged for a later activation any more.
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
    hermesAgentDir: prepared?.registry?.runtimes?.hermes?.directory,
  })
  let current = build(initial)
  return {
    get current() { return current },
    swap(fresh) { current = build(fresh) },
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
